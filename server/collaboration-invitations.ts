import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { MongoServerError, type Filter } from 'mongodb';
import type { IncomingMessage } from 'node:http';
import { normalizeUsername } from '../shared/account.ts';
import {
  collaborationActions, collaborationQuery, collaborationRoles, collaborationScopeTypes, collaborationStatusChangedCode, collaborationStatuses,
  projectAssistRoleConflictCode, projectAssistRoles, projectGuestRoles, projectJoinFragment, projectRoleChangedCode,
  type CollaborationAction, type CollaborationDelivery, type CollaborationEmailFeedback, type CollaborationEntry,
  type CollaborationInbox, type CollaborationRole, type CollaborationScopeType, type CollaborationStatus,
  type PendingProjectInvitation, type ProjectAssistRole, type ProjectGuest, type ProjectGuestRole, type ProjectInvitationCandidates, type ProjectPeopleRoster,
} from '../shared/collaboration.ts';
import { taskLinkPath, workspacePath, workspaceRoutePath } from '../shared/routes.ts';
import { currentUser, detachMember, emailAddress, maskedEmail } from './accounts.ts';
import { hasCollaborationProjectGrant, hasCollaborationTaskGrant } from './collaboration-access.ts';
import { creationRequestHash, readCreationRequest } from './creation-request.ts';
import { atomic, nextSeq, rows, type Store } from './mongo.ts';
import { recordAccessNotification, recordTaskActivity } from './notifications.ts';
import { updateProjectActivity } from './project-activity.ts';
import { recordProjectAudit } from './project-audit.ts';
import { isProjectVisitor, projectManagementAccess } from './project-permissions.ts';
import { requireJoinedProjectSlot } from './project-quota.ts';
import { taskShareAccess } from './task-shares.ts';
import type { TaskShareMail } from './task-invitations.ts';
import type { UploadedImage } from './resource.ts';
import { ApiError, choice, idField, noAccess, stringField } from './task-validation.ts';
import { canReadWork, workPolicies } from './work-visibility.ts';

export const collaborationCollection = 'collaboration_invitations';
const invitationLifetime = 7 * 86400000;
const requestReceiptLifetime = 30 * 86400000;
const openStatuses:CollaborationStatus[] = ['pending_review', 'pending_approval', 'objected', 'pending_acceptance'];

type Actor = { id:string; email:string; name:string; demo:boolean; emailVerified?:boolean };
type Person = { _id:string; email:string; emailVerifiedAt?:number };
type Project = { _id:string; workspaceId:string; name:string; creatorId?:string; memberIds?:string[]; managerIds?:string[]; assigneeIds?:string[] };
type Task = { _id:string; id:string; workspaceId:string; projectId?:string|null; parentId?:string|null; title:string; creatorId?:string; advisorCreated?:boolean };
type AppliedRole = { teamMember?:boolean; projectMember?:boolean; projectResponsible?:boolean; projectManager?:boolean; taskAssigned?:boolean };
type AuditEntry = { actorId:string; at:string; action:string; reason?:string };

export type CollaborationInvitation = {
  _id:string;
  scopeType:CollaborationScopeType;
  scopeId:string;
  workspaceId:string;
  projectId:string|null;
  parentId:string|null;
  sourceProjectId?:string;
  requiresOwnerApproval?:boolean;
  title:string;
  role:CollaborationRole;
  requiresMembership:boolean;
  includeDescendants:boolean;
  recipientEmail:string;
  recipientId?:string;
  inviterId:string;
  inviterName?:string;
  approvedBy?:string;
  activeKey?:string;
  status:CollaborationStatus;
  createdAt:string;
  expiresAt:number;
  reason?:string;
  delivery:CollaborationDelivery;
  automaticEmail?:boolean;
  joinedEmail?:string;
  joinedEmailStarted?:boolean;
  emailLeaseUntil?:number;
  emailAttemptId?:string;
  requiresVerifiedEmail?:boolean;
  deliveredAt?:number;
  deliveryFailed?:boolean;
  deliveryUnconfirmed?:boolean;
  applied?:AppliedRole;
  audit:AuditEntry[];
};

type Scope = {
  scopeType:CollaborationScopeType; scopeId:string; workspaceId:string; title:string;
  project:Project|null; task:Task|null;
};
type Input = { scopeType?:unknown; scopeId?:unknown; identifier?:unknown; recipientId?:unknown; expectedRecipientId?:unknown;
  role?:unknown; includeDescendants?:unknown; sourceProjectId?:unknown; delivery?:unknown; requestId?:unknown; externalOnly?:unknown };
type Target = { id?:string; email:string; emailAddressSelected?:boolean; requireTeamMember?:boolean };
type InvitationResult = CollaborationEmailFeedback & { id:string; status:CollaborationStatus; link?:string; sendEmail?:boolean };
type InvitationUpdate = {action?:unknown;reason?:unknown;expectedStatus?:unknown;emailAttemptId?:unknown;confirmUnconfirmed?:unknown};
type InvitationReceipt = {
  _id:string; workspaceId:string; hash:string; invitationId:string; recipientId?:string; expiresAt:Date;
};
const opt = (store:Store) => ({session:store.session});
const invitations = (store:Store) => store.db.collection<CollaborationInvitation>(collaborationCollection);
const blocked = () => new ApiError(403, 'คุณไม่มีสิทธิ์ดำเนินการกับคำเชิญนี้');
const teamLeader = (role?:string) => role === 'owner' || role === 'manager';
const linkFor = (id:string) => workspaceRoutePath('shared') + '?' + new URLSearchParams({[collaborationQuery]:id});

function isProjectAssistRole(role:CollaborationRole):role is ProjectAssistRole {
  return role === 'helper' || role === 'advisor';
}

function projectAssistFilter(scope:Scope,recipientId:string|undefined,email:string):Filter<CollaborationInvitation> {
  return {workspaceId:scope.workspaceId,scopeType:'project',scopeId:scope.scopeId,projectId:scope.scopeId,parentId:null,
    role:{$in:[...projectAssistRoles]},$or:[...(recipientId ? [{recipientId}] : []),{recipientId:{$exists:false},recipientEmail:email}]};
}

function assistRoleConflict() {
  return new ApiError(409,'ผู้รับมีคำเชิญหรือบทบาทผู้ช่วยหรือที่ปรึกษาในโปรเจกต์นี้อยู่แล้ว กรุณาตรวจสอบก่อนส่งอีกครั้ง',projectAssistRoleConflictCode);
}

async function checkOppositeAssistRole(store:Store,scope:Scope,role:CollaborationRole,target:Target,includePending = false) {
  if (scope.scopeType !== 'project' || !isProjectAssistRole(role)) return;
  const active:Filter<CollaborationInvitation> = includePending
    ? {$or:[{status:'accepted'},{status:{$in:openStatuses},expiresAt:{$gt:Date.now()}}]} : {status:'accepted'};
  if (await invitations(store).findOne({...projectAssistFilter(scope,target.id,target.email),
    role:role === 'helper' ? 'advisor' : 'helper',$and:[active],
  },{...opt(store),projection:{_id:1}})) throw assistRoleConflict();
}

function requireRealAccount(actor:Actor) {
  if (actor.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อใช้คำเชิญ');
}

async function memberRole(store:Store, workspaceId:string, userId:string) {
  const member = await rows(store,'members').findOne({workspaceId,userId},{...opt(store),projection:{role:1}});
  return member?.role as string|undefined;
}

async function loadScope(store:Store, scopeType:CollaborationScopeType, scopeId:string):Promise<Scope|null> {
  const task = scopeType === 'task' ? await rows(store,'tasks').findOne<Task>({_id:scopeId,deletedBatch:null,demoSeed:{$ne:true},workAccessRootId:{$exists:false}},opt(store)) : null;
  if (scopeType === 'task' && !task) return null;
  const projectId = scopeType === 'project' ? scopeId : task?.projectId;
  const project = projectId ? await rows(store,'projects').findOne<Project>({_id:projectId,demoSeed:{$ne:true}},opt(store)) : null;
  if (projectId && !project) return null;
  const workspaceId = task?.workspaceId ?? project?.workspaceId ?? scopeId;
  if (project && project.workspaceId !== workspaceId) return null;
  const workspace = await rows(store,'workspaces').findOne<{name:string}>({_id:workspaceId,type:'group'},opt(store));
  return workspace ? { scopeType,scopeId,workspaceId,project,task,title:task?.title ?? project?.name ?? workspace.name } : null;
}

function matchesScope(invite:CollaborationInvitation, scope:Scope|null):scope is Scope {
  return Boolean(scope && scope.workspaceId === invite.workspaceId && (scope.project?._id ?? null) === invite.projectId
    && (scope.task?.parentId ?? null) === invite.parentId);
}

async function lockScope(store:Store, workspaceId:string) {
  const result = await rows(store,'workspaces').updateOne({_id:workspaceId,type:'group'},{$inc:{mutationVersion:1}},opt(store));
  if (!result.matchedCount) throw noAccess();
}

function roleFitsScope(scopeType:CollaborationScopeType, role:CollaborationRole) {
  if (scopeType === 'team') return role === 'member';
  if (scopeType === 'task') return role === 'responsible' || role === 'helper';
  return true;
}

function restoresProjectCreator(scope:Scope, role:CollaborationRole, targetId:string|undefined) {
  return scope.scopeType === 'project' && Boolean(targetId && role !== 'helper' && role !== 'advisor' && scope.project?.creatorId === targetId
    && !scope.project.memberIds?.includes(targetId));
}

async function assigned(store:Store, taskId:string, userId:string) {
  return Boolean(await rows(store,'assignments').findOne({taskId,userId},{...opt(store),projection:{_id:1}}));
}

function canStartProjectInvitation(project:Project,userId:string,memberRole:string,role:CollaborationRole,targetIsMember:boolean) {
  if (teamLeader(memberRole)) return true;
  if (isProjectVisitor(project,userId,memberRole)) return false;
  const managed = projectManagementAccess(project,userId,memberRole);
  if (role === 'manager') return managed.canManageManagers;
  if (role === 'member') return managed.canManage;
  return (role === 'responsible' && targetIsMember) || managed.canManage || Boolean(project.assigneeIds?.includes(userId));
}

async function canStartInvitation(
  store:Store, scope:Scope, userId:string, role:CollaborationRole, targetIsMember:boolean, sourceProjectId?:string, canRequestTeamInvitation = false,
) {
  const member = await memberRole(store,scope.workspaceId,userId);
  if (!member) return false;
  const leadership = teamLeader(member);
  if (scope.scopeType === 'team') {
    if (!sourceProjectId) return leadership || canRequestTeamInvitation;
    const source = await rows(store,'projects').findOne<Project>({
      _id:sourceProjectId,workspaceId:scope.workspaceId,demoSeed:{$ne:true},
      ...(leadership ? {} : {creatorId:userId,memberIds:userId}),
    },opt(store));
    return Boolean(source);
  }
  if (scope.scopeType === 'project' && scope.project) return canStartProjectInvitation(scope.project,userId,member,role,targetIsMember);
  if (leadership) return true;
  const managed = scope.project ? projectManagementAccess(scope.project,userId,member) : null;
  return Boolean(managed?.canManage || (scope.task?.creatorId === userId && !scope.task?.advisorCreated)
    || (scope.task && await assigned(store,scope.task._id,userId)));
}

async function lookupRecipient(store:Store, identifier:unknown, expectedRecipientId?:string):Promise<Target> {
  const input = stringField(identifier,'อีเมลหรือชื่อผู้ใช้',254,true);
  const email = emailAddress(input);
  const username = normalizeUsername(input.replace(/^@/,''));
  if (!email && !username) throw new ApiError(400,'กรุณาระบุอีเมลหรือชื่อผู้ใช้ที่ถูกต้อง');
  const person = await rows(store,'users').findOne<Person>(
    {...(email ? {email} : {username}),demo:{$nin:[1,true]}},
    {...opt(store),projection:{email:1},...(email ? {collation:{locale:'en',strength:2}} : {})},
  );
  const accountEmail = emailAddress(person?.email);
  if (expectedRecipientId && (person?._id !== expectedRecipientId || !accountEmail)) {
    throw new ApiError(409,'บัญชีที่เลือกเปลี่ยนแล้ว กรุณาค้นหาและเลือกผู้รับอีกครั้ง','collaboration_recipient_changed');
  }
  if (person && accountEmail) return {id:person._id,email:accountEmail,emailAddressSelected:Boolean(email)};
  if (email) return {email,emailAddressSelected:true};
  throw new ApiError(404,'ไม่พบบัญชี MeTeam ที่ระบุ');
}

function actorIsRecipient(invite:CollaborationInvitation, actor:Actor) {
  if (invite.requiresVerifiedEmail && !actor.emailVerified) return false;
  if (invite.recipientId && !invite.requiresVerifiedEmail) return invite.recipientId === actor.id;
  return Boolean(actor.emailVerified) && invite.recipientEmail === emailAddress(actor.email)
    && (!invite.recipientId || invite.recipientId === actor.id);
}

async function targetHasRole(store:Store, scope:Scope, targetId:string, role:CollaborationRole, member:boolean, descendants:boolean) {
  if (scope.scopeType === 'team') return member;
  const project = scope.project;
  if (scope.scopeType === 'project' && project) {
    const membershipRole = member && role === 'helper' ? await memberRole(store,scope.workspaceId,targetId) : undefined;
    if (hasDirectProjectRole(project,targetId,role,membershipRole)) return true;
    return (role === 'helper' || role === 'advisor') && await hasCollaborationProjectGrant(store,targetId,scope.workspaceId,scope.scopeId,
      member,role === 'helper' ? ['helper','responsible'] : ['advisor']);
  }
  if (!scope.task) return false;
  if (role === 'responsible') return !descendants && await assigned(store,scope.scopeId,targetId);
  const workspaceRole = member ? await memberRole(store,scope.workspaceId,targetId) : undefined;
  if (teamLeader(workspaceRole) || (project && (projectManagementAccess(project,targetId,workspaceRole).canManage
      || (member && project.assigneeIds?.includes(targetId))))) return true;
  if (!descendants && member && ((scope.task.creatorId === targetId && !scope.task.advisorCreated) || await assigned(store,scope.scopeId,targetId))) return true;
  return (!member && await taskShareAccess(store,targetId,scope.task) === 'edit') ||
    await hasCollaborationTaskGrant(store,targetId,scope.task,member,descendants);
}

function hasDirectProjectRole(project:Project,targetId:string,role:CollaborationRole,membershipRole?:string) {
  if (role === 'member') return Boolean(project.memberIds?.includes(targetId));
  if (role === 'manager') return project.creatorId === targetId || Boolean(project.managerIds?.includes(targetId));
  if (role === 'responsible') return Boolean(project.assigneeIds?.includes(targetId));
  return role === 'helper' && (teamLeader(membershipRole) || projectManagementAccess(project,targetId,membershipRole).canManage
    || Boolean(project.assigneeIds?.includes(targetId)));
}

export async function listProjectInvitationCandidates(store:Store,actorId:string,projectId:string,includeIdentity = false):Promise<ProjectInvitationCandidates> {
  const scope = await loadScope(store,'project',projectId);
  if (!scope?.project) throw noAccess();
  const project = scope.project;
  const member = await memberRole(store,scope.workspaceId,actorId);
  if (!member) throw noAccess();
  const roles = collaborationRoles.filter(role=>canStartProjectInvitation(project,actorId,member,role,true));
  const people = await rows(store,'members').find<{userId:string;role:string}>({workspaceId:scope.workspaceId,userId:{$ne:actorId}},
    {...opt(store),projection:{userId:1,role:1}}).toArray();
  const active = await invitations(store).find({workspaceId:scope.workspaceId,projectId,scopeType:'project',scopeId:projectId,parentId:null,
    recipientId:{$in:people.map(person=>person.userId)},$or:[{status:'accepted'},
      {inviterId:actorId,status:{$in:openStatuses},expiresAt:{$gt:Date.now()}}]},
  {...opt(store),projection:{recipientId:1,role:1,status:1}}).toArray();
  const unavailable = new Map<CollaborationRole,Set<string>>(collaborationRoles.map(role=>[role,new Set()]));
  for (const invite of active) {
    if (!invite.recipientId) continue;
    unavailable.get(invite.role)?.add(invite.recipientId);
    if (isProjectAssistRole(invite.role)) unavailable.get(invite.role === 'helper' ? 'advisor' : 'helper').add(invite.recipientId);
    if (invite.status === 'accepted' && invite.role === 'responsible') unavailable.get('helper').add(invite.recipientId);
  }
  const result:ProjectInvitationCandidates = {};
  for (const role of roles) {
    result[role] = people.filter(person=>!unavailable.get(role).has(person.userId) &&
      !(role === 'responsible' && (person.role === 'owner' || person.userId === project.creatorId)) &&
      (teamLeader(member) || !restoresProjectCreator(scope,role,person.userId)) &&
      !hasDirectProjectRole(project,person.userId,role,person.role)).map(person=>person.userId);
  }
  if (!includeIdentity) return result;
  const eligibleIds = [...new Set(roles.flatMap(role=>result[role] ?? []))];
  if (!eligibleIds.length) return {...result,people:[]};
  const accounts = await rows(store,'users').find<{_id:string;username?:string;email?:string}>(
    {_id:{$in:eligibleIds}},{...opt(store),projection:{username:1,email:1}},
  ).toArray();
  return {...result,people:accounts.map(account=>{
    const username = normalizeUsername(account.username);
    if (username) return {id:account._id,username};
    const email = emailAddress(account.email);
    return {id:account._id,...(email ? {emailHint:maskedEmail(email)} : {})};
  })};
}

async function pendingProjectScope(store:Store,actorId:string,projectId:string) {
  const scope = await loadScope(store,'project',projectId);
  if (!scope?.project) throw noAccess();
  const role = await memberRole(store,scope.workspaceId,actorId);
  if (!role) throw noAccess();
  const canSeeProjectInvitations = teamLeader(role) || projectManagementAccess(scope.project,actorId,role).canManage;
  const own = {inviterId:actorId};
  const visible:Filter<CollaborationInvitation> = role === 'owner' ? {} : canSeeProjectInvitations
    ? {$or:[own,{$nor:[{requiresOwnerApproval:true,approvedBy:{$exists:false}}]}]} : own;
  const now = Date.now();
  const filter:Filter<CollaborationInvitation> = {workspaceId:scope.workspaceId,scopeType:'project',scopeId:projectId,
    projectId,parentId:null,status:{$in:openStatuses},expiresAt:{$gt:now},...visible};
  return {role,filter,now};
}

export async function listPendingProjectInvitations(store:Store,actor:Actor,projectId:string):Promise<PendingProjectInvitation[]> {
  const {role,filter,now} = await pendingProjectScope(store,actor.id,projectId);
  const options = opt(store);
  const pending = await invitations(store).find(filter,{...options,projection:{
    recipientId:1,recipientEmail:1,role:1,status:1,requiresOwnerApproval:1,inviterId:1,expiresAt:1,requiresVerifiedEmail:1,
  }}).sort({createdAt:-1,_id:-1}).toArray();
  if (!pending.length) return [];
  const recipientIds = [...new Set(pending.flatMap(invite=>invite.recipientId ? [invite.recipientId] : []))];
  const people = recipientIds.length ? await rows(store,'users').find<{_id:string;name:string;image?:UploadedImage;profileDisplay?:{showPhoto?:boolean}}>({_id:{$in:recipientIds}},
    {...options,projection:{name:1,'image.resourceId':1,'profileDisplay.showPhoto':1}}).toArray() : [];
  const byId = new Map(people.map(person=>[person._id,person]));
  return pending.map(invite=>{
    const person = byId.get(invite.recipientId);
    return {id:invite._id,name:person?.name || maskedEmail(invite.recipientEmail),role:invite.role,status:invite.status,
      ...(invite.requiresOwnerApproval && {requiresOwnerApproval:true}),
      ...(person?.image?.resourceId && person.profileDisplay?.showPhoto !== false && {hasPhoto:true}),
      ...(invitationActions(invite,actor,role,false,now).includes('cancel') && {canCancel:true}),
    };
  });
}

export async function readPendingProjectInvitationImage(store:Store,actorId:string,projectId:string,invitationId:string) {
  const {filter} = await pendingProjectScope(store,actorId,projectId);
  const invite = await invitations(store).findOne({...filter,_id:invitationId}, {...opt(store),projection:{recipientId:1}});
  if (!invite?.recipientId) return;
  const person = await rows(store,'users').findOne<{image?:UploadedImage}>({_id:invite.recipientId,'profileDisplay.showPhoto':{$ne:false}},
    {...opt(store),projection:{image:1}});
  return person?.image;
}

function effectiveStatus(invite:CollaborationInvitation, now = Date.now()):CollaborationStatus {
  return openStatuses.includes(invite.status) && invite.expiresAt <= now ? 'expired' : invite.status;
}

function emailFeedback(invite:CollaborationInvitation|null, now = Date.now()):CollaborationEmailFeedback {
  if (!invite || (invite.delivery !== 'email' && !invite.automaticEmail) || effectiveStatus(invite,now) !== 'pending_acceptance') return {};
  if (invite.automaticEmail && !invite.emailAttemptId) return {};
  if (invite.emailLeaseUntil !== undefined) return invite.emailLeaseUntil <= now
    ? {deliveryUnconfirmed:true} : {deliveryPending:true};
  if (invite.deliveryUnconfirmed || (invite.deliveryFailed && !invite.emailAttemptId)) return {deliveryUnconfirmed:true};
  if (invite.deliveryFailed) return {deliveryFailed:true};
  return invite.deliveredAt ? {} : {deliveryPending:true};
}

function audit(actorId:string, action:string, reason?:string):AuditEntry {
  return {actorId,action,at:new Date().toISOString(),...(reason ? {reason} : {})};
}

async function queue(
  store:Store, actor:Actor, scope:Scope, role:CollaborationRole, target:Target,
  includeDescendants:boolean, delivery:CollaborationDelivery, sourceProjectId?:string,
):Promise<InvitationResult> {
  if (!roleFitsScope(scope.scopeType,role)) throw new ApiError(400,'บทบาทนี้ใช้กับรายการที่เลือกไม่ได้');
  // Callers hold the workspace lock used by membership and invitation changes.
  const current = await loadScope(store,scope.scopeType,scope.scopeId);
  if (!current || current.workspaceId !== scope.workspaceId) throw noAccess();
  const targetRole = target.id ? await memberRole(store,current.workspaceId,target.id) : undefined;
  const targetMember = Boolean(targetRole);
  if (!await canStartInvitation(store,current,actor.id,role,targetMember,sourceProjectId,true)) throw blocked();
  if (current.scopeType === 'team' && targetMember) return {id:'',status:'accepted'};
  if (current.scopeType === 'project' && role === 'responsible' && targetMember &&
      (targetRole === 'owner' || target.id === current.project?.creatorId)) return {id:'',status:'accepted'};
  if (target.requireTeamMember && !targetMember) throw new ApiError(400,'เลือกผู้รับคำเชิญจากสมาชิกในทีม');
  if (current.scopeType === 'project' && (role === 'manager' || role === 'member') && !targetMember) {
    throw new ApiError(400,'เลือกบัญชีจากสมาชิกในทีมสำหรับบทบาทนี้');
  }
  if (targetMember && restoresProjectCreator(current,role,target.id)
      && !teamLeader(await memberRole(store,current.workspaceId,actor.id))) throw blocked();
  if (target.id === actor.id || target.email === emailAddress(actor.email)) {
    throw new ApiError(400,'กรุณาเลือกผู้รับคำเชิญคนอื่น');
  }
  const senderRole = await memberRole(store,current.workspaceId,actor.id);
  const requiresOwnerApproval = current.scopeType === 'team' && senderRole !== 'owner';
  const now = Date.now();
  const collection = invitations(store);
  const subject = [current.workspaceId,current.scopeType,current.scopeId,target.email,role];
  const key = JSON.stringify([...subject,includeDescendants]);
  const broader = includeDescendants ? null : await collection.findOne({activeKey:JSON.stringify([...subject,true])},opt(store));
  if (broader && effectiveStatus(broader,now) === 'accepted') return {id:broader._id,status:'accepted'};
  const otherScope = includeDescendants ? false : true;
  const otherPending = await collection.findOne({activeKey:JSON.stringify([...subject,otherScope]),status:{$in:openStatuses},expiresAt:{$gt:now}},opt(store));
  if (otherPending) throw new ApiError(409,'มีคำเชิญที่ระบุขอบเขตต่างกันอยู่แล้ว กรุณายกเลิกคำเชิญเดิมก่อน');
  const active = await collection.findOne({activeKey:key},opt(store));
  if (active) {
    const status = effectiveStatus(active,now);
    if (status === 'expired') {
      await collection.updateOne({_id:active._id},{$set:{status},$unset:{activeKey:''},$push:{audit:audit(actor.id,status)}},opt(store));
    } else {
      if (requiresOwnerApproval && active.inviterId !== actor.id) {
        throw new ApiError(409,'ผู้รับมีคำขอหรือคำเชิญเข้าทีมอยู่แล้ว');
      }
      const mayRedeliver = status === 'pending_acceptance' && active.inviterId === actor.id &&
        (!requiresOwnerApproval || Boolean(active.requiresOwnerApproval && active.approvedBy));
      if (mayRedeliver && delivery !== 'account' && delivery !== active.delivery) {
        await collection.updateOne({_id:active._id},{$set:{delivery}},opt(store));
      }
      return {id:active._id,status,...(mayRedeliver && delivery === 'link' ? {link:linkFor(active._id)} : {}),
        ...(mayRedeliver && delivery === 'email' ? {sendEmail:true} : {})};
    }
  }
  if (target.id && await targetHasRole(store,current,target.id,role,targetMember,includeDescendants)) {
    return {id:'',status:'accepted'};
  }
  await checkOppositeAssistRole(store,current,role,target,true);
  const leadership = teamLeader(senderRole);
  const external = current.scopeType === 'team' || !targetMember;
  const shouldReview = external && current.scopeType === 'task' && Boolean(current.project);
  const status:CollaborationStatus = shouldReview ? 'pending_review'
    : requiresOwnerApproval || external && !leadership ? 'pending_approval' : 'pending_acceptance';
  const invite:CollaborationInvitation = {
    _id:randomUUID(),scopeType:current.scopeType,scopeId:current.scopeId,workspaceId:current.workspaceId,
    projectId:current.project?._id ?? null,parentId:current.task?.parentId ?? null,
    ...(sourceProjectId ? {sourceProjectId} : {}),...(requiresOwnerApproval ? {requiresOwnerApproval} : {}),
    title:current.title,role,includeDescendants,delivery,
    ...(delivery === 'account' && {automaticEmail:true}),
    requiresMembership:current.scopeType !== 'team' && targetMember,
    recipientEmail:target.email,...(target.id ? {recipientId:target.id} : {}),
    ...(external && target.emailAddressSelected ? {requiresVerifiedEmail:true} : {}),
    inviterId:actor.id,inviterName:actor.name,
    ...(external && status === 'pending_acceptance' && leadership ? {approvedBy:actor.id} : {}),
    activeKey:key,status,createdAt:new Date(now).toISOString(),expiresAt:now+invitationLifetime,
    audit:[audit(actor.id,'create')],
  };
  await collection.insertOne(invite,opt(store));
  if (status === 'pending_acceptance') {
    await recordAccessNotification(store,invite.recipientId,actor.id,{kind:'access-invited',invitationId:invite._id});
  }
  await recordProjectAudit(store,{projectId:invite.projectId ?? invite.sourceProjectId,workspaceId:invite.workspaceId,
    actorId:actor.id,entity:'sharing',entityId:invite.scopeId,action:'invite',title:invite.title,before:{},after:{status,role}});
  return {id:invite._id,status,...(delivery === 'link' && status === 'pending_acceptance' ? {link:linkFor(invite._id)} : {}),
    ...(delivery !== 'link' && status === 'pending_acceptance' ? {sendEmail:true} : {})};
}

export async function queueCollaborationForMember(
  store:Store, actorId:string, scopeType:'project'|'task', scopeId:string, userId:string, role:CollaborationRole,
  options:{includeDescendants?:boolean} = {},
) {
  const collection = rows(store,'users');
  const actor = await collection.findOne<{_id:string;name:string;email:string;demo?:boolean|number}>({_id:actorId},opt(store));
  const target = await collection.findOne<Person>({_id:userId,demo:{$nin:[1,true]}},opt(store));
  const targetEmail = emailAddress(target?.email);
  const scope = await loadScope(store,scopeType,scopeId);
  if (!actor || actor.demo || !scope) throw noAccess();
  await lockScope(store,scope.workspaceId);
  if (!targetEmail || !await memberRole(store,scope.workspaceId,userId)) throw new ApiError(400,'เลือกผู้รับคำเชิญจากสมาชิกในทีม');
  return queue(store,{...actor,id:actorId,demo:Boolean(actor.demo)},scope,role,{id:userId,email:targetEmail},
    scopeType === 'project' || options.includeDescendants === true,'account');
}

function invitationActions(invite:CollaborationInvitation, actor:Actor, role:string|undefined, projectHead:boolean, now = Date.now()):CollaborationAction[] {
  const leadership = teamLeader(role);
  const canApprove = invite.requiresOwnerApproval ? role === 'owner' : leadership;
  const sender = invite.inviterId === actor.id;
  const recipient = actorIsRecipient(invite,actor);
  switch (effectiveStatus(invite,now)) {
    case 'pending_review': return [
      ...(projectHead ? ['review','object'] as const : []),
      ...(canApprove ? ['override','deny','cancel'] as const : sender ? ['cancel'] as const : []),
    ];
    case 'pending_approval': return canApprove ? ['approve','deny','cancel'] : sender ? ['cancel'] : [];
    case 'objected': return canApprove ? ['override','deny','cancel'] : sender ? ['cancel'] : [];
    case 'pending_acceptance': return [
      ...(recipient ? ['accept','decline'] as const : []),
      ...(leadership || sender ? ['cancel'] as const : []),
      ...((invite.delivery === 'email' || invite.automaticEmail && invite.emailAttemptId) && (leadership || (sender && role)) ? ['resend'] as const : []),
    ];
    case 'accepted': return leadership || (invite.requiresMembership && (projectHead || (role && sender && invite.scopeType === 'task'))) ? ['revoke'] : [];
    default: return [];
  }
}

const projectMembershipInvitation:Filter<CollaborationInvitation> = {
  scopeType:'project',status:'accepted',requiresMembership:true,role:{$in:['member','responsible','manager']},
};

function hasProtectedProjectRole(project:Project,userId:string,workspaceRole?:string) {
  return workspaceRole === 'owner' || Boolean(workspaceRole && project.creatorId === userId);
}

function projectRevocationRemovals(invite:CollaborationInvitation,project:Project,keepsMembership:boolean) {
  const {applied,recipientId} = invite;
  const removals:{assigneeIds?:string;managerIds?:string;memberIds?:string} = {};
  if (!applied || !recipientId) return removals;
  if (applied.projectResponsible && project.assigneeIds?.includes(recipientId)) removals.assigneeIds = recipientId;
  if (applied.projectManager && project.managerIds?.includes(recipientId)) removals.managerIds = recipientId;
  if (applied.projectMember && !keepsMembership && project.memberIds?.includes(recipientId)) removals.memberIds = recipientId;
  return removals;
}

async function protectedProjectRevocations(store:Store,eligible:CollaborationInvitation[]) {
  const candidates = eligible.filter(invite=>invite.requiresMembership && invite.scopeType === 'project' && invite.recipientId &&
    (invite.applied?.projectMember || invite.applied?.projectManager || invite.applied?.projectResponsible));
  const blockedIds = new Set<string>();
  if (!candidates.length) return blockedIds;
  const projectIds = [...new Set(candidates.map(invite=>invite.scopeId))];
  const projects = await rows(store,'projects').find<Project>({_id:{$in:projectIds},demoSeed:{$ne:true}},
    {...opt(store),projection:{workspaceId:1,creatorId:1,memberIds:1,managerIds:1,assigneeIds:1}}).toArray();
  const byProjectId = new Map(projects.map(project=>[project._id,project]));
  const memberKey = (workspaceId:string,userId:string) => JSON.stringify([workspaceId,userId]);
  const members = await rows(store,'members').find<{workspaceId:string;userId:string;role:string}>({
    $or:candidates.map(invite=>({workspaceId:invite.workspaceId,userId:invite.recipientId})),
  },{...opt(store),projection:{workspaceId:1,userId:1,role:1}}).toArray();
  const roles = new Map(members.map(member=>[memberKey(member.workspaceId,member.userId),member.role]));
  const membershipOnly:CollaborationInvitation[] = [];
  for (const invite of candidates) {
    const project = byProjectId.get(invite.scopeId);
    const role = roles.get(memberKey(invite.workspaceId,invite.recipientId));
    if (!project || project.workspaceId !== invite.workspaceId || invite.projectId !== project._id || invite.parentId !== null ||
      !hasProtectedProjectRole(project,invite.recipientId,role)) continue;
    const effects = projectRevocationRemovals(invite,project,false);
    if (effects.assigneeIds || effects.managerIds) blockedIds.add(invite._id);
    else if (effects.memberIds) membershipOnly.push(invite);
  }
  if (!membershipOnly.length) return blockedIds;
  const grantKey = (row:Pick<CollaborationInvitation,'workspaceId'|'scopeId'|'recipientId'>) =>
    JSON.stringify([row.workspaceId,row.scopeId,row.recipientId]);
  const alternates = await invitations(store).find({
    ...projectMembershipInvitation,
    $or:membershipOnly.map(invite=>({workspaceId:invite.workspaceId,scopeId:invite.scopeId,recipientId:invite.recipientId})),
  },{...opt(store),projection:{workspaceId:1,scopeId:1,recipientId:1}}).toArray();
  const grantIds = new Map<string,Set<string>>();
  for (const grant of alternates) {
    const key = grantKey(grant);
    const ids = grantIds.get(key) ?? new Set<string>();
    ids.add(grant._id);
    grantIds.set(key,ids);
  }
  for (const invite of membershipOnly) {
    const ids = grantIds.get(grantKey(invite));
    if (!ids || ids.size === 1 && ids.has(invite._id)) blockedIds.add(invite._id);
  }
  return blockedIds;
}

export async function listCollaborationInvitations(store:Store, actor:Actor, emailAvailable:boolean, linkedId:string | null = null):Promise<CollaborationInbox> {
  const empty = {received:[],review:[],sent:[],emailAvailable};
  if (actor.demo) return empty;
  const opts = opt(store);
  const now = Date.now();
  const memberships = await rows(store,'members').find<{workspaceId:string;role:string}>({userId:actor.id},
    {...opts,projection:{workspaceId:1,role:1}}).toArray();
  const roles = new Map(memberships.map(item => [item.workspaceId,item.role]));
  const leadWorkspaces = memberships.filter(item => teamLeader(item.role)).map(item => item.workspaceId);
  const ownerWorkspaces = memberships.filter(item=>item.role === 'owner').map(item=>item.workspaceId);
  const headProjects = await rows(store,'projects').find<Project>({
    workspaceId:{$in:[...roles.keys()]},creatorId:actor.id,memberIds:actor.id,demoSeed:{$ne:true},
  },{...opts,projection:{_id:1,workspaceId:1}}).toArray();
  const headWorkspace = new Map(headProjects.map(project => [project._id,project.workspaceId]));
  const email = emailAddress(actor.email);
  const accountRecipient:Filter<CollaborationInvitation> = {recipientId:actor.id,requiresVerifiedEmail:{$ne:true}};
  const recipientFilter:Filter<CollaborationInvitation> = actor.emailVerified
    ? {$or:[accountRecipient,{recipientEmail:email ?? '',$or:[{recipientId:actor.id},{recipientId:{$exists:false}}]}]}
    : accountRecipient;
  const collection = invitations(store);
  const open:Filter<CollaborationInvitation> = {status:{$in:openStatuses},expiresAt:{$gt:now}};
  const privateRequest:Filter<CollaborationInvitation> = {requiresOwnerApproval:true,approvedBy:{$exists:false}};
  const awaitReview:Filter<CollaborationInvitation> = {$and:[
    {$or:[
      {workspaceId:{$in:leadWorkspaces},status:{$in:['pending_review','pending_approval','objected','accepted']},
        $or:[{workspaceId:{$in:ownerWorkspaces}},{$nor:[privateRequest]}]},
      {projectId:{$in:[...headWorkspace.keys()]},status:{$in:['pending_review','accepted']}},
    ]},
    {$or:[open,{status:'accepted'}]},
  ]};
  const queueLimit = 150;
  const newest = (filter:Filter<CollaborationInvitation>,limit:number) => collection.find(filter,opts)
    .sort({createdAt:-1,_id:-1}).limit(limit).toArray();
  const find = async (scope:Filter<CollaborationInvitation>,priority:Filter<CollaborationInvitation>) => {
    const active = await newest({$and:[scope,priority]},queueLimit);
    const history = active.length === queueLimit ? [] : await newest({$and:[scope,{$nor:[priority]}]},queueLimit-active.length);
    const recent = [...active,...history];
    if (!linkedId) return recent;
    const linked = recent.find(invite=>invite._id===linkedId) ?? await collection.findOne({_id:linkedId,$and:[scope]},opts);
    return linked ? [linked,...recent.filter(invite=>invite._id!==linkedId)] : recent;
  };
  // Execute sequentially because the HTTP handler supplies a Mongo session.
  const received = await find({...recipientFilter,status:{$nin:['pending_review','pending_approval','objected']},$nor:[privateRequest]},
    {status:'pending_acceptance',expiresAt:{$gt:now}});
  const review = await find(awaitReview,open);
  const sent = await find({inviterId:actor.id},open);
  const availableActions = (invite:CollaborationInvitation) => invitationActions(invite,actor,roles.get(invite.workspaceId),
    Boolean(invite.projectId && headWorkspace.get(invite.projectId) === invite.workspaceId),now);
  const visibleInvites = [...new Map([...received,...review,...sent].map(invite=>[invite._id,invite])).values()];
  const blockedRevocations = await protectedProjectRevocations(store,visibleInvites.filter(invite=>availableActions(invite).includes('revoke')));
  const taskIds = [...new Set([...received,...review,...sent].filter(row=>row.scopeType === 'task').map(row=>row.scopeId))];
  const scopedTasks = taskIds.length ? await rows(store,'tasks').find({_id:{$in:taskIds},workAccessRootId:{$exists:true}},
    {...opts,projection:{workspaceId:1,workAccessRootId:1}}).toArray() : [];
  const scoped = scopedTasks.map(row=>({_id:row._id,workspaceId:row.workspaceId,workAccessRootId:row.workAccessRootId}));
  const policies = await workPolicies(store,scoped);
  const hidden = new Set(scoped.filter(task=>!canReadWork(task,actor.id,roles.get(task.workspaceId),policies)).map(task=>task._id));
  const visible = (row:CollaborationInvitation) => row.scopeType !== 'task' || !hidden.has(row.scopeId);
  const entry = (invite:CollaborationInvitation):CollaborationEntry => {
    const sender = invite.inviterId === actor.id;
    const lead = leadWorkspaces.includes(invite.workspaceId);
    const feedback = sender || lead ? emailFeedback(invite,now) : {};
    const status = effectiveStatus(invite,now);
    const copyLink = sender && status === 'pending_acceptance'
      && (invite.delivery === 'link' || feedback.deliveryUnconfirmed || feedback.deliveryFailed);
    return {
      id:invite._id,scopeType:invite.scopeType,scopeId:invite.scopeId,workspaceId:invite.workspaceId,title:invite.title,
      recipientEmail:invite.recipientEmail,role:invite.role,status,
      actions:availableActions(invite).filter(action=>action !== 'revoke' || !blockedRevocations.has(invite._id)),
      includeDescendants:invite.includeDescendants,createdAt:invite.createdAt,
      ...(invite.requiresOwnerApproval ? {requiresOwnerApproval:true} : {}),
      ...(invite.reason ? {reason:invite.reason} : {}),
      ...(invite.inviterName ? {inviterName:invite.inviterName} : {}),
      ...feedback,
      ...((sender || lead) && invite.emailAttemptId ? {emailAttemptId:invite.emailAttemptId} : {}),
      ...(copyLink ? {link:linkFor(invite._id)} : {}),
    };
  };
  return {
    received:received.filter(visible).map(entry),
    review:review.filter(visible).map(entry).filter(row => row.actions.some(action => ['review','object','approve','override','deny','revoke'].includes(action))),
    sent:sent.filter(visible).map(entry),
    emailAvailable,
  };
}

async function applyInvitation(store:Store, invite:CollaborationInvitation, scope:Scope, actor:Actor):Promise<AppliedRole> {
  const options = opt(store);
  const workspaceRole = await memberRole(store,scope.workspaceId,actor.id);
  if (scope.scopeType !== 'team' && Boolean(workspaceRole) !== invite.requiresMembership) {
    throw new ApiError(409,'สถานะสมาชิกทีมเปลี่ยนไป กรุณาขอให้ผู้เชิญส่งคำเชิญใหม่');
  }
  if (!await canStartInvitation(store,scope,invite.inviterId,invite.role,Boolean(workspaceRole),invite.sourceProjectId,invite.requiresOwnerApproval)) {
    throw new ApiError(409,'สิทธิ์ของผู้เชิญเปลี่ยนไป กรุณาขอคำเชิญใหม่');
  }
  if (workspaceRole && restoresProjectCreator(scope,invite.role,actor.id)
      && !teamLeader(await memberRole(store,scope.workspaceId,invite.inviterId))) throw blocked();
  if (!invite.requiresMembership) {
    const approverRole = invite.approvedBy ? await memberRole(store,scope.workspaceId,invite.approvedBy) : undefined;
    if (invite.requiresOwnerApproval ? approverRole !== 'owner' : !teamLeader(approverRole)) {
      throw new ApiError(409,'คำอนุมัติเดิมไม่มีผลแล้ว กรุณาขอคำเชิญใหม่');
    }
  }
  await checkOppositeAssistRole(store,scope,invite.role,{id:actor.id,email:emailAddress(actor.email) ?? invite.recipientEmail});
  const applied:AppliedRole = {};
  if (scope.scopeType === 'team' && !workspaceRole) {
    await rows(store,'members').insertOne({
      _id:JSON.stringify([scope.workspaceId,actor.id]),workspaceId:scope.workspaceId,userId:actor.id,role:'member',seq:nextSeq(),
    },options);
    applied.teamMember = true;
  }
  const project = scope.project;
  if (scope.scopeType === 'project' && project && !project.memberIds?.includes(actor.id)) {
    await requireJoinedProjectSlot(store,actor.id,project);
  }
  if (scope.scopeType === 'project' && project && invite.requiresMembership && invite.role !== 'helper' && invite.role !== 'advisor') {
    const additions:Record<string,string> = {memberIds:actor.id};
    if (invite.role === 'manager') additions.managerIds = actor.id;
    const responsibilities = invite.role === 'responsible'
      ? {$set:{assigneeIds:[...new Set([...(project.assigneeIds ?? []),actor.id])].sort()}} : {};
    await rows(store,'projects').updateOne({_id:project._id},{$addToSet:additions,...responsibilities},options);
    applied.projectMember = !project.memberIds?.includes(actor.id);
    applied.projectResponsible = invite.role === 'responsible' && !project.assigneeIds?.includes(actor.id);
    applied.projectManager = invite.role === 'manager' && !project.managerIds?.includes(actor.id);
    await updateProjectActivity(store,project._id);
  }
  if (scope.scopeType === 'task' && invite.requiresMembership && invite.role === 'responsible' && !await assigned(store,scope.scopeId,actor.id)) {
    await rows(store,'assignments').insertOne({_id:JSON.stringify([scope.scopeId,actor.id]),taskId:scope.scopeId,userId:actor.id,seq:nextSeq()},options);
    await rows(store,'tasks').updateOne({_id:scope.scopeId},{$inc:{version:1}},options);
    await updateProjectActivity(store,project?._id);
    applied.taskAssigned = true;
  }
  if (scope.scopeType === 'task' && invite.role === 'responsible' && (applied.taskAssigned || !invite.requiresMembership)) {
    await recordTaskActivity(store,scope.scopeId,invite.inviterId,[actor.id],{kind:'assigned'});
  }
  return applied;
}

async function revokeInvitation(store:Store, invite:CollaborationInvitation, scope:Scope|null, actorId:string) {
  const recipientId = invite.recipientId;
  if (!recipientId || !invite.applied) return;
  const options = opt(store);
  const {applied} = invite;
  if (applied.teamMember) {
    if (await memberRole(store,invite.workspaceId,recipientId) === 'member') {
      await detachMember(store,invite.workspaceId,recipientId,actorId,invite._id);
    }
    return;
  }
  if (!matchesScope(invite,scope)) return;
  if (applied.taskAssigned) {
    const other = await invitations(store).findOne({
      _id:{$ne:invite._id},workspaceId:invite.workspaceId,scopeType:'task',scopeId:scope.scopeId,recipientId,
      status:'accepted',role:'responsible',requiresMembership:true,
    },options);
    if (other) await invitations(store).updateOne({_id:other._id},{$set:{'applied.taskAssigned':true}},options);
    else {
      const result = await rows(store,'assignments').deleteOne({taskId:scope.scopeId,userId:recipientId},options);
      if (result.deletedCount) await rows(store,'tasks').updateOne({_id:scope.scopeId},{$inc:{version:1}},options);
    }
  }
  if (scope.scopeType === 'project' && scope.project) {
    const other = applied.projectMember && await invitations(store).findOne({
      ...projectMembershipInvitation,_id:{$ne:invite._id},workspaceId:invite.workspaceId,scopeId:scope.scopeId,recipientId,
    },options);
    const removals = projectRevocationRemovals(invite,scope.project,Boolean(other));
    if (invite.requiresMembership && Object.keys(removals).length &&
      hasProtectedProjectRole(scope.project,recipientId,await memberRole(store,scope.workspaceId,recipientId))) {
      throw new ApiError(403,'เพิกถอนบทบาทของเจ้าของทีมหรือผู้สร้างโปรเจกต์ไม่ได้');
    }
    if (other) await invitations(store).updateOne({_id:other._id},{$set:{'applied.projectMember':true}},options);
    if (Object.keys(removals).length) await store.db.collection<Project>('projects').updateOne({_id:scope.project._id},{$pull:removals},options);
  }
  await updateProjectActivity(store,scope.project?._id);
}

type CloseFilter = {
  workspaceId:string; scopeType?:CollaborationScopeType; scopeId?:string; scopeIds?:string[];
  projectId?:string; recipientId?:string; roles?:CollaborationRole[]; excludeId?:string; pendingOnly?:boolean;
};

async function projectGuestScope(store:Store, actorId:string, scopeId:string, allowMember = false) {
  const scope = await loadScope(store,'project',scopeId);
  if (!scope?.project) throw noAccess();
  const role = await memberRole(store,scope.workspaceId,actorId);
  const leadership = teamLeader(role);
  const access = projectManagementAccess(scope.project,actorId,role);
  if (!leadership && !access.canManage && !(allowMember && role && scope.project.memberIds?.includes(actorId))) throw noAccess();
  return {scope,leadership,canRemove:leadership || access.canManageManagers};
}

export async function listProjectGuests(store:Store, actorId:string, projectId:string):Promise<ProjectGuest[]> {
  return readProjectGuests(store,await projectGuestScope(store,actorId,projectId));
}

export async function listProjectPeopleRoster(store:Store, actorId:string, projectId:string):Promise<ProjectPeopleRoster> {
  const access = await projectGuestScope(store,actorId,projectId,true);
  const {scope} = access;
  const acceptedMemberIds = await invitations(store).distinct('recipientId',{
    ...projectMembershipInvitation,workspaceId:scope.workspaceId,scopeId:projectId,projectId,parentId:null,
    recipientId:{$in:scope.project.memberIds ?? []},
  },opt(store));
  const approvedRequests = await rows(store,'project_join_requests').distinct<string>('userId',{
    workspaceId:scope.workspaceId,projectId,status:'approved',userId:{$in:scope.project.memberIds ?? []},
  },opt(store));
  return {acceptedMemberIds:[...new Set([...acceptedMemberIds,...approvedRequests])],guests:await readProjectGuests(store,access)};
}

export function acceptedProjectGuests(workspaceId:string):Filter<CollaborationInvitation> {
  return {workspaceId,scopeType:'project',parentId:null,status:'accepted',recipientId:{$type:'string'},role:{$in:[...projectGuestRoles]},
    $or:[{requiresMembership:false},{role:{$in:[...projectAssistRoles]}}]};
}

async function readProjectGuests(store:Store, {scope,leadership,canRemove}:Awaited<ReturnType<typeof projectGuestScope>>):Promise<ProjectGuest[]> {
  const projectId = scope.scopeId;
  const grants = await invitations(store).find({...acceptedProjectGuests(scope.workspaceId),scopeId:projectId,projectId},
    opt(store)).sort({createdAt:1,_id:1}).toArray();
  if (!grants.length) return [];
  const ids = grants.map(grant=>grant.recipientId);
  const [people,memberIds] = await Promise.all([
    rows(store,'users').find<{_id:string;name:string}>({_id:{$in:ids}},{...opt(store),projection:{name:1}}).toArray(),
    rows(store,'members').distinct('userId',{workspaceId:scope.workspaceId,userId:{$in:ids}},opt(store)),
  ]);
  const names = new Map(people.map(person=>[person._id,person.name]));
  const members = new Set(memberIds);
  const active = grants.filter(grant=>!grant.requiresMembership || members.has(grant.recipientId));
  const byAssistRecipient = new Map<string,CollaborationInvitation[]>();
  for (const grant of active) {
    if (!isProjectAssistRole(grant.role)) continue;
    const group = byAssistRecipient.get(grant.recipientId) ?? [];
    group.push(grant);
    byAssistRecipient.set(grant.recipientId,group);
  }
  return active.flatMap(grant=>{
    const name = names.get(grant.recipientId);
    if (name === undefined) return [];
    const group = isProjectAssistRole(grant.role) ? byAssistRecipient.get(grant.recipientId) : undefined;
    const assistRoles = group && projectAssistRoles.filter(role=>group.some(item=>item.role === role));
    const paired = assistRoles && assistRoles.length > 1;
    if (paired && group[0] !== grant) return [];
    return [{id:grant._id,recipientId:grant.recipientId,name,role:grant.role as ProjectGuestRole,
      teamMember:members.has(grant.recipientId),requiresMembership:grant.requiresMembership,
      canManage:leadership || canRemove && (paired ? group.every(item=>item.requiresMembership) : grant.requiresMembership),
      canRemove:canRemove && !paired,...(paired ? {assistRoles,assistRevision:projectAssistRevision(group)} : {}),
    }];
  });
}

function projectAssistRevision(grants:CollaborationInvitation[]) {
  const fingerprint = [...grants].sort((left,right)=>left._id.localeCompare(right._id)).map(grant=>[
    grant._id,grant.role,grant.requiresMembership,grant.audit?.filter(entry=>entry.action === 'change-role').length ?? 0,
  ]);
  return createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
}

const projectRoleChanged = () => new ApiError(409,'บทบาทเปลี่ยนไปแล้ว กรุณาตรวจรายชื่อล่าสุดก่อนเลือกอีกครั้ง',projectRoleChangedCode);

export function checkProjectRoleExpectation(expected:unknown, current:CollaborationRole | null) {
  if (expected !== undefined && choice(expected,collaborationRoles) !== current) {
    throw projectRoleChanged();
  }
}

function recordCollaborationDecision(store:Store, invite:CollaborationInvitation, actorId:string, status:CollaborationStatus, reason?:string) {
  return recordProjectAudit(store,{projectId:invite.projectId ?? invite.sourceProjectId,
    workspaceId:invite.workspaceId,actorId,entity:'sharing',entityId:invite.scopeId,action:'decision',title:invite.title,
    before:{status:invite.status},after:{status,role:invite.role,...(reason ? {reason} : {})}});
}

async function cancelPendingProjectAssists(store:Store,scope:Scope,invite:CollaborationInvitation,actorId:string) {
  await invitations(store).updateMany({...projectAssistFilter(scope,invite.recipientId,invite.recipientEmail),
    status:{$in:openStatuses},expiresAt:{$gt:Date.now()},
  },{$set:{status:'cancelled'},$unset:{activeKey:''},$push:{audit:audit(actorId,'cancel')}},opt(store));
}

export async function editProjectGuest(store:Store, actorId:string, projectId:string,
  input:{id?:unknown;action?:unknown;role?:unknown;expectedRole?:unknown;expectedAssistRevision?:unknown}) {
  const {scope,leadership,canRemove} = await projectGuestScope(store,actorId,projectId);
  if (!canRemove) throw blocked();
  const id = idField(input.id);
  const action = choice(input.action,['remove','set-role'] as const);
  await lockScope(store,scope.workspaceId);
  const collection = invitations(store);
  const invite = await collection.findOne({_id:id,workspaceId:scope.workspaceId,scopeType:'project',scopeId:projectId,
    role:{$in:[...projectGuestRoles]},$or:[{requiresMembership:false},{role:{$in:['helper','advisor']}}]},opt(store));
  if (!invite || !matchesScope(invite,scope) || !invite.recipientId) throw noAccess();
  if (action === 'set-role' && !leadership && !invite.requiresMembership) throw blocked();
  checkProjectRoleExpectation(input.expectedRole,invite.status === 'accepted' ? invite.role : null);
  if (action === 'remove' && invite.status === 'revoked') return {ok:true};
  if (invite.status !== 'accepted') throw blocked();
  const assists = isProjectAssistRole(invite.role) ? await collection.find({
    ...projectAssistFilter(scope,invite.recipientId,invite.recipientEmail),status:'accepted',recipientId:invite.recipientId,
  },opt(store)).sort({createdAt:1,_id:1}).toArray() : [];
  const paired = assists.some(grant=>grant.role !== invite.role);
  if (paired) {
    if (action !== 'set-role' || input.expectedRole === undefined || input.expectedAssistRevision !== projectAssistRevision(assists)) {
      throw projectRoleChanged();
    }
    if (!leadership && assists.some(grant=>!grant.requiresMembership)) throw blocked();
    const role = choice(input.role,projectAssistRoles);
    const chosen = assists.find(grant=>grant.role === role);
    const discarded = assists.filter(grant=>grant._id !== chosen._id);
    await cancelPendingProjectAssists(store,scope,invite,actorId);
    await collection.updateMany({_id:{$in:discarded.map(grant=>grant._id)},status:'accepted'},
      {$set:{status:'revoked'},$unset:{activeKey:''},$push:{audit:audit(actorId,'revoke')}},opt(store));
    for (const grant of discarded) await recordCollaborationDecision(store,grant,actorId,'revoked');
    await updateProjectActivity(store,projectId,true);
    return {ok:true};
  }
  if (input.expectedAssistRevision !== undefined) throw projectRoleChanged();
  if (action === 'remove') {
    const revoked = await collection.updateOne({_id:id,status:'accepted',role:invite.role},{
      $set:{status:'revoked'},$unset:{activeKey:''},$push:{audit:audit(actorId,'revoke')},
    },opt(store));
    if (revoked.modifiedCount) {
      await recordCollaborationDecision(store,invite,actorId,'revoked');
      await updateProjectActivity(store,projectId,true);
    }
    return {ok:true};
  }
  const role = choice(input.role,invite.requiresMembership ? projectAssistRoles : projectGuestRoles);
  if (role === invite.role) return {ok:true};
  if (isProjectAssistRole(role) && await collection.findOne({
    ...projectAssistFilter(scope,invite.recipientId,invite.recipientEmail),status:'accepted',_id:{$ne:id},
  },{...opt(store),projection:{_id:1}})) throw assistRoleConflict();
  if (isProjectAssistRole(invite.role) || isProjectAssistRole(role)) await cancelPendingProjectAssists(store,scope,invite,actorId);
  const key = JSON.stringify([scope.workspaceId,'project',projectId,invite.recipientEmail,role,true]);
  const conflict = await collection.findOne({activeKey:key},opt(store));
  if (conflict && effectiveStatus(conflict) !== 'expired') throw new ApiError(409,'ผู้รับมีบทบาทนี้หรือมีคำเชิญอยู่แล้ว');
  if (conflict) await collection.updateOne({_id:conflict._id},{$set:{status:'expired'},$unset:{activeKey:''}},opt(store));
  await collection.updateOne({_id:id,status:'accepted'},{$set:{role,activeKey:key,approvedBy:actorId},
    $push:{audit:audit(actorId,'change-role',invite.role + ' → ' + role)}},opt(store));
  await recordProjectAudit(store,{projectId,workspaceId:invite.workspaceId,actorId,entity:'sharing',entityId:invite.scopeId,
    action:'role',title:invite.title,before:{role:invite.role},after:{role}});
  await recordAccessNotification(store,invite.recipientId,actorId,{kind:'access-granted',accessProjectId:projectId});
  await updateProjectActivity(store,projectId,true);
  return {ok:true};
}

function collaborationGrantClosure(target:CloseFilter):{pending:Filter<CollaborationInvitation>; accepted:Filter<CollaborationInvitation>} {
  const {scopeId,scopeType,workspaceId,projectId,scopeIds,recipientId,roles,excludeId} = target;
  const filter:Filter<CollaborationInvitation> = {
    workspaceId,...(scopeType ? {scopeType} : {}),...(scopeId ? {scopeId} : scopeIds ? {scopeId:{$in:scopeIds}} : {}),
    ...(recipientId ? {recipientId} : {}),...(roles ? {role:{$in:roles}} : {}),
    ...(excludeId ? {_id:{$ne:excludeId}} : {}),
  };
  const pending = projectId ? (scopeType ? {...filter,projectId} : {...filter,$or:[{projectId},{sourceProjectId:projectId}]}) : filter;
  return {
    pending:{...pending,status:{$in:openStatuses}},
    accepted:{...filter,...(projectId ? {projectId} : {}),status:'accepted'},
  };
}

export async function readProjectCollaborationClosure(store:Store,workspaceId:string,projectId:string,now:number) {
  const {pending,accepted} = collaborationGrantClosure({workspaceId,projectId});
  const affected = await invitations(store).find({$or:[pending,accepted]},{...opt(store),projection:{
    scopeType:1,scopeId:1,projectId:1,parentId:1,sourceProjectId:1,role:1,status:1,expiresAt:1,recipientId:1,recipientEmail:1,
    includeDescendants:1,requiresMembership:1,requiresVerifiedEmail:1,inviterId:1,approvedBy:1,applied:1,
  }}).sort({_id:1}).toArray();
  const live = affected.filter(invite=>effectiveStatus(invite,now) !== 'expired');
  const grants = live.filter(invite=>invite.status === 'accepted');
  return {
    counts:{pendingInvitations:live.length-grants.length,activeGrants:grants.length,
      helpers:grants.filter(invite=>invite.scopeType === 'project' && invite.role === 'helper').length,
      advisors:grants.filter(invite=>invite.scopeType === 'project' && invite.role === 'advisor').length},
    signature:live.map(invite=>[
      invite._id,invite.status,invite.scopeType,invite.scopeId,invite.projectId,invite.parentId,invite.sourceProjectId ?? null,
      invite.role,invite.recipientId ?? null,invite.recipientEmail,invite.requiresMembership,invite.includeDescendants,
      Boolean(invite.requiresVerifiedEmail),
      invite.status === 'accepted' ? invite.applied ?? null : [invite.expiresAt,invite.inviterId,invite.approvedBy ?? null],
    ]),
  };
}

// Called alongside legacy removals and moves, where the original domain rows are already adjusted.
export async function closeCollaborationGrants(store:Store, target:CloseFilter, actorId:string) {
  const collection = invitations(store);
  const {pending,accepted} = collaborationGrantClosure(target);
  await collection.updateMany(pending,
    {$set:{status:'cancelled'},$unset:{activeKey:''},$push:{audit:audit(actorId,'cancel')}},opt(store));
  if (!target.pendingOnly) {
    await collection.updateMany(accepted,
      {$set:{status:'revoked'},$unset:{activeKey:''},$push:{audit:audit(actorId,'revoke')}},opt(store));
  }
}

export async function withdrawProjectGrants(store:Store,ids:string[],actorId:string) {
  if (!ids.length) return;
  await invitations(store).updateMany({_id:{$in:ids},recipientId:actorId,status:'accepted',role:'responsible'},
    {$set:{status:'revoked'},$unset:{activeKey:''},$push:{audit:audit(actorId,'revoke')}},opt(store));
}

async function changeInvitation(store:Store, actor:Actor, id:string, input:InvitationUpdate) {
  const action = choice(input.action,collaborationActions);
  const expected = input.expectedStatus === undefined ? undefined : choice(input.expectedStatus,collaborationStatuses);
  const reason = input.reason === undefined ? '' : stringField(input.reason,'เหตุผล',500,['object','override'].includes(action));
  if (['object','override'].includes(action) && !reason) throw new ApiError(400,'กรุณาระบุเหตุผล');
  const collection = invitations(store);
  const invite = await collection.findOne({_id:id},opt(store));
  if (!invite) throw noAccess();
  const role = await memberRole(store,invite.workspaceId,actor.id);
  if (invite.requiresOwnerApproval && !invite.approvedBy && invite.inviterId !== actor.id && role !== 'owner') throw noAccess();
  if (invite.scopeType === 'task' && await rows(store,'tasks').findOne({_id:invite.scopeId,workAccessRootId:{$exists:true}},
    {...opt(store),projection:{_id:1}})) throw noAccess();
  if (['accept','decline'].includes(action) && invite.requiresVerifiedEmail && !actor.emailVerified
      && invite.recipientId === actor.id && invite.recipientEmail === emailAddress(actor.email)) {
    throw new ApiError(403,'กรุณายืนยันอีเมลที่ได้รับคำเชิญก่อนตอบรับ');
  }
  const rawScope = await loadScope(store,invite.scopeType,invite.scopeId);
  const scope = matchesScope(invite,rawScope) ? rawScope : null;
  const projectHead = Boolean(role && scope?.project?.creatorId === actor.id && scope.project.memberIds?.includes(actor.id));
  const recipient = actorIsRecipient(invite,actor);
  if (action === 'accept' && invite.status === 'accepted' && recipient) {
    return {id,status:invite.status};
  }
  const now = Date.now();
  const allowed = invitationActions(invite,actor,role,projectHead,now).includes(action);
  const knowsInvitation = recipient || invite.inviterId === actor.id || teamLeader(role) || projectHead;
  if (!allowed && !knowsInvitation) throw noAccess();
  if (expected !== undefined && expected !== effectiveStatus(invite,now)) {
    throw new ApiError(409,'สถานะคำเชิญเปลี่ยนแล้ว กรุณาตรวจรายการล่าสุดก่อนดำเนินการอีกครั้ง',collaborationStatusChangedCode);
  }
  if (!allowed) throw blocked();
  await lockScope(store,invite.workspaceId);
  if (!scope && !['cancel','revoke','decline','deny'].includes(action)) throw new ApiError(409,'รายการในคำเชิญเปลี่ยนไป กรุณาขอคำเชิญใหม่');
  if (action === 'revoke' && !teamLeader(role) && !projectHead
      && (!scope || !await canStartInvitation(store,scope,actor.id,invite.role,true))) throw blocked();
  if (scope && ['approve','override','resend'].includes(action) &&
      !await canStartInvitation(store,scope,invite.inviterId,invite.role,invite.requiresMembership,invite.sourceProjectId,invite.requiresOwnerApproval)) {
    throw new ApiError(409,'สิทธิ์ของผู้เชิญเปลี่ยนไป กรุณาขอคำเชิญใหม่');
  }
  if (scope && ['approve','override','resend'].includes(action)) {
    await checkOppositeAssistRole(store,scope,invite.role,{id:invite.recipientId,email:invite.recipientEmail});
  }
  if (action === 'resend') return {id,status:invite.status};
  const byAction:Record<Exclude<CollaborationAction,'resend'>,CollaborationStatus> = {
    review:'pending_approval',object:'objected',approve:'pending_acceptance',override:'pending_acceptance',deny:'denied',
    accept:'accepted',decline:'declined',cancel:'cancelled',revoke:'revoked',
  };
  const status = byAction[action];
  const changes:Partial<CollaborationInvitation> = {status};
  if (reason) changes.reason = reason;
  if (action === 'approve' || action === 'override') {
    changes.approvedBy = actor.id;
    changes.expiresAt = Date.now() + invitationLifetime;
  }
  if (action === 'accept' && scope) {
    changes.recipientId = actor.id;
    changes.applied = await applyInvitation(store,invite,scope,actor);
    if (actor.emailVerified) changes.joinedEmail = emailAddress(actor.email) ?? undefined;
  }
  if (action === 'revoke') await revokeInvitation(store,invite,scope,actor.id);
  const result = await collection.updateOne({_id:id,status:invite.status},{
    $set:changes,$push:{audit:audit(actor.id,action,reason)},
    ...(!openStatuses.includes(status) && status !== 'accepted' ? {$unset:{activeKey:''}} : {}),
  },opt(store));
  if (result.modifiedCount) {
    if (scope && invite.scopeType === 'task' && !invite.requiresMembership && (status === 'accepted' || status === 'revoked' && !invite.applied)) {
      await updateProjectActivity(store,scope.project?._id);
    }
    await recordCollaborationDecision(store,invite,actor.id,status,reason || undefined);
    if (action === 'approve' || action === 'override') {
      await recordAccessNotification(store,invite.recipientId,actor.id,{kind:'access-approved',invitationId:id});
    }
  }
  return {id,status};
}

function emailWasRejected(error:unknown) {
  if (typeof error !== 'object' || !error) return false;
  const {responseCode, code, timeoutType, originalCode} = error as Record<string,unknown>;
  return (typeof responseCode === 'number' && responseCode >= 400 && responseCode < 600)
    || ['EDNS','EAUTH','ENOAUTH','EOAUTH2','ETLS','EREQUIRETLS','EENVELOPE','ECONFIG'].includes(String(code))
    || ['CONNECT_TIMEOUT','GREETING_TIMEOUT','UPGRADE_TIMEOUT'].includes(String(timeoutType))
    || originalCode === 'ECONNREFUSED';
}

async function deliverEmail(store:Store, id:string, getMail:()=>TaskShareMail|null, resend?: InvitationUpdate):Promise<CollaborationEmailFeedback> {
  if (!id) return {};
  const mail = getMail();
  if (!mail && !resend) return {};
  const now = Date.now();
  const collection = invitations(store);
  const leaseUntil = now + 60000;
  const attempt = randomUUID();
  const confirmed = resend?.confirmUnconfirmed === true && resend.emailAttemptId !== undefined;
  const expected = resend?.emailAttemptId;
  const invite = await collection.findOneAndUpdate({
    _id:id,status:'pending_acceptance',expiresAt:{$gt:now},
    $or:[{delivery:'email'},{automaticEmail:true}],
    ...(confirmed ? {$and:[{$or:[{emailLeaseUntil:{$exists:false}},{emailLeaseUntil:{$lte:now}}]}]}
      : {emailLeaseUntil:{$exists:false},deliveryUnconfirmed:{$ne:true},
        $nor:[{deliveryFailed:true,emailAttemptId:{$exists:false}}]}),
    ...(resend ? {} : {deliveredAt:{$exists:false},deliveryFailed:{$ne:true}}),
    ...(typeof expected === 'string' || expected === null ? {emailAttemptId:expected} : {}),
  },{$set:{emailLeaseUntil:leaseUntil,emailAttemptId:attempt}});
  if (!invite) return emailFeedback(await collection.findOne({_id:id}));
  let feedback:CollaborationEmailFeedback = {};
  if (!mail) feedback = {deliveryFailed:true};
  else {
    try {
      await mail.send(invite.recipientEmail,new URL(linkFor(id),mail.base).href,invite.scopeType);
    } catch (error) {
      feedback = emailWasRejected(error) ? {deliveryFailed:true} : {deliveryUnconfirmed:true};
    }
  }
  // A rejected retry cannot resolve whether the earlier transmission was accepted.
  if (feedback.deliveryFailed && emailFeedback(invite,now).deliveryUnconfirmed) feedback = {deliveryUnconfirmed:true};
  await collection.updateOne({_id:id,emailAttemptId:attempt},{
    $set:feedback.deliveryFailed || feedback.deliveryUnconfirmed ? feedback : {deliveredAt:Date.now()},
    $unset:{emailLeaseUntil:'',...(!feedback.deliveryUnconfirmed ? {deliveryUnconfirmed:''} : {}),
      ...(!feedback.deliveryFailed ? {deliveryFailed:''} : {})},
  });
  return feedback;
}

async function deliverJoinedEmail(store:Store, id:string, getMail:()=>TaskShareMail|null) {
  const mail = getMail();
  if (!mail?.sendJoined) return;
  const invite = await invitations(store).findOneAndUpdate({
    _id:id,status:'accepted',joinedEmail:{$type:'string'},joinedEmailStarted:{$ne:true},
  },{$set:{joinedEmailStarted:true}});
  if (!invite?.joinedEmail) return;
  const scope = await loadScope(store,invite.scopeType,invite.scopeId);
  if (!matchesScope(invite,scope)) return;
  const href = invite.scopeType === 'project' ? workspaceRoutePath(invite.requiresMembership ? 'project' : 'shared',invite.scopeId)
    : invite.scopeType === 'task' ? taskLinkPath(invite.scopeId) : workspacePath;
  try { await mail.sendJoined(invite.joinedEmail,new URL(href,mail.base).href,invite.scopeType,scope.title); }
  catch { console.error('MeTeam collaboration join confirmation delivery failed'); }
}

export async function processCollaborationMail(store:Store,getMail:()=>TaskShareMail|null) {
  if (!getMail()) return;
  const collection = invitations(store);
  const pending = await collection.find({automaticEmail:true,status:'pending_acceptance',expiresAt:{$gt:Date.now()},
    emailAttemptId:{$exists:false},deliveredAt:{$exists:false}}, {projection:{_id:1}}).sort({createdAt:1}).limit(12).toArray();
  const joined = await collection.find({status:'accepted',joinedEmail:{$type:'string'},joinedEmailStarted:{$ne:true}},
    {projection:{_id:1}}).limit(12).toArray();
  await Promise.all(pending.map(({_id})=>deliverEmail(store,_id,getMail)));
  await Promise.all(joined.map(({_id})=>deliverJoinedEmail(store,_id,getMail)));
}

function changedInvitationRequest() {
  return new ApiError(409,'รายละเอียดคำเชิญเปลี่ยนไป กรุณาส่งคำขอใหม่');
}

async function replayInvitation(
  store:Store, receipt:InvitationReceipt, actor:Actor, scope:Scope, role:CollaborationRole,
  delivery:CollaborationDelivery, sourceProjectId?:string,
):Promise<InvitationResult> {
  const targetMember = Boolean(receipt.recipientId && await memberRole(store,scope.workspaceId,receipt.recipientId));
  if (!await canStartInvitation(store,scope,actor.id,role,targetMember,sourceProjectId,true)) throw blocked();
  if (!receipt.invitationId) return {id:'',status:'accepted'};
  const invite = await invitations(store).findOne({_id:receipt.invitationId},opt(store));
  if (!invite || !matchesScope(invite,scope)) throw changedInvitationRequest();
  const status = effectiveStatus(invite);
  const result:InvitationResult = {id:invite._id,status};
  if (status === 'pending_acceptance' && actor.id === invite.inviterId && delivery === invite.delivery &&
    (scope.scopeType !== 'team' || Boolean(invite.requiresOwnerApproval && invite.approvedBy) || await memberRole(store,scope.workspaceId,actor.id) === 'owner')) {
    if (delivery === 'link') result.link = linkFor(invite._id);
    if (delivery !== 'link') Object.assign(result,emailFeedback(invite));
  }
  return result;
}

export async function createCollaborationInvitation(store:Store, req:IncomingMessage, input:Input, getMail:()=>TaskShareMail|null) {
  const {requestId} = readCreationRequest(input,'คำเชิญ');
  const scopeType = choice(input.scopeType,collaborationScopeTypes);
  const scopeId = idField(input.scopeId);
  const role = choice(input.role,collaborationRoles);
  const delivery = choice(input.delivery ?? 'account',['account','link','email'] as const);
  const externalOnly = input.externalOnly === true;
  if ((input.externalOnly !== undefined && typeof input.externalOnly !== 'boolean') ||
      (externalOnly && (scopeType !== 'project' || !isProjectAssistRole(role)))) {
    throw new ApiError(400,'คำเชิญผู้มีส่วนร่วมใช้กับผู้ช่วยหรือที่ปรึกษาโปรเจกต์');
  }
  const sourceProjectId = input.sourceProjectId === undefined ? undefined : idField(input.sourceProjectId);
  const recipientId = input.recipientId === undefined ? undefined : idField(input.recipientId);
  if (recipientId && (scopeType !== 'project' || input.identifier !== undefined)) throw new ApiError(400,'ผู้รับที่เลือกใช้กับคำเชิญโปรเจกต์เท่านั้น');
  const expectedRecipientId = input.expectedRecipientId === undefined ? undefined : idField(input.expectedRecipientId);
  if (expectedRecipientId && (scopeType === 'task' || recipientId)) throw new ApiError(400,'บัญชีที่ตรวจสอบใช้กับคำเชิญทีมและโปรเจกต์');
  if (input.includeDescendants !== undefined && typeof input.includeDescendants !== 'boolean') {
    throw new ApiError(400,'กรุณาระบุขอบเขตงานย่อย');
  }
  if (sourceProjectId && scopeType !== 'team') throw new ApiError(400,'โปรเจกต์ต้นทางใช้กับคำขอเข้าทีมเท่านั้น');
  const identifier = recipientId ? undefined : stringField(input.identifier,'อีเมลหรือชื่อผู้ใช้',254,true);
  const includeDescendants = scopeType === 'project' || (scopeType === 'task' && input.includeDescendants === true);
  const hashFields = [scopeType,scopeId,role,delivery,sourceProjectId,recipientId,identifier,includeDescendants];
  if (expectedRecipientId) hashFields.push(expectedRecipientId);
  if (externalOnly) hashFields.push('external-only');
  const hash = requestId ? creationRequestHash(hashFields) : '';
  const result = await atomic(store,async tx => {
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    requireRealAccount(actor);
    const scope = await loadScope(tx,scopeType,scopeId);
    if (!scope || !await memberRole(tx,scope.workspaceId,actor.id)) throw noAccess();
    await lockScope(tx,scope.workspaceId);
    const receipts = tx.db.collection<InvitationReceipt>('collaboration_invitation_receipts');
    const receiptId = requestId ? actor.id + ':' + requestId : undefined;
    if (receiptId) {
      const receipt = await receipts.findOne({_id:receiptId},opt(tx));
      if (receipt) {
        if (receipt.hash !== hash || receipt.workspaceId !== scope.workspaceId) throw changedInvitationRequest();
        return replayInvitation(tx,receipt,actor,scope,role,delivery,sourceProjectId);
      }
    }
    let target: Target;
    if (recipientId) {
      const person = await rows(tx,'users').findOne<Person>({_id:recipientId,demo:{$nin:[1,true]}},opt(tx));
      const email = emailAddress(person?.email);
      if (!email) throw new ApiError(400,'เลือกผู้รับคำเชิญจากสมาชิกในทีม');
      target = {id:recipientId,email,requireTeamMember:true};
    } else target = await lookupRecipient(tx,identifier,expectedRecipientId);
    if (externalOnly && target.id && await memberRole(tx,scope.workspaceId,target.id)) {
      throw new ApiError(400,'บัญชีนี้เป็นสมาชิกพื้นที่ทำงานแล้ว เลือกบทบาทจากรายชื่อสมาชิก');
    }
    if (delivery === 'email' && !getMail()) throw new ApiError(503,'ระบบส่งอีเมลยังไม่พร้อม กรุณาใช้คำเชิญในแอปหรือลิงก์');
    const invitation = await queue(tx,actor,scope,role,target,includeDescendants,delivery,sourceProjectId);
    if (receiptId) {
      try {
        await receipts.insertOne({_id:receiptId,workspaceId:scope.workspaceId,hash,invitationId:invitation.id,
          ...(target.id ? {recipientId:target.id} : {}),expiresAt:new Date(Date.now()+requestReceiptLifetime)},opt(tx));
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 11000) throw changedInvitationRequest();
        throw error;
      }
    }
    return invitation;
  });
  const {sendEmail,...publicResult} = result;
  return sendEmail ? {...publicResult,...await deliverEmail(store,result.id,getMail)} : publicResult;
}

export async function updateCollaborationInvitation(
  store:Store, req:IncomingMessage, id:string, input:InvitationUpdate, getMail:()=>TaskShareMail|null,
) {
  if (input.action === 'resend' && input.emailAttemptId !== undefined && input.emailAttemptId !== null) idField(input.emailAttemptId);
  const result = await atomic(store,async tx => {
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    requireRealAccount(actor);
    return changeInvitation(tx,actor,id,input);
  });
  if (input.action === 'accept') await deliverJoinedEmail(store,id,getMail);
  const notify = input.action === 'approve' || input.action === 'override' || input.action === 'resend';
  return notify ? {...result,...await deliverEmail(store,id,getMail,input.action === 'resend' ? input : undefined)} : result;
}

type ProjectJoinCode = {
  _id:string; projectId:string; workspaceId:string; inviterId:string; role:CollaborationRole;
  teamOnly:boolean; expiresAt:Date; claimedBy?:string; invitationId?:string;
};

export async function createProjectJoinCode(store:Store, actor:Actor, projectId:string, input:Input) {
  requireRealAccount(actor);
  const role = choice(input.role,collaborationRoles);
  const scope = await loadScope(store,'project',projectId);
  if (!scope?.project) throw noAccess();
  await lockScope(store,scope.workspaceId);
  const senderRole = await memberRole(store,scope.workspaceId,actor.id);
  if (!senderRole || !canStartProjectInvitation(scope.project,actor.id,senderRole,role,true)) throw blocked();
  const teamOnly = role === 'member' || role === 'manager' || !teamLeader(senderRole);
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now()+invitationLifetime);
  await store.db.collection<ProjectJoinCode>('project_join_codes').insertOne({
    _id:createHash('sha256').update(token).digest('hex'),projectId,workspaceId:scope.workspaceId,inviterId:actor.id,role,teamOnly,expiresAt,
  },opt(store));
  await recordProjectAudit(store,{projectId,workspaceId:scope.workspaceId,actorId:actor.id,entity:'sharing',entityId:projectId,
    action:'invite',title:scope.title,before:{},after:{role,status:'pending_acceptance'}});
  return {link:`${workspacePath}#${projectJoinFragment}=${token}`,expiresAt:expiresAt.toISOString(),teamOnly};
}

const invalidProjectJoinCode = () => new ApiError(400,'ลิงก์เข้าร่วมโปรเจกต์ใช้ไม่ได้หรือหมดอายุแล้ว');

async function projectJoinScope(store:Store, actor:Actor, token:unknown) {
  requireRealAccount(actor);
  if (!actor.emailVerified) throw new ApiError(403,'กรุณายืนยันอีเมลก่อนเข้าร่วมโปรเจกต์');
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw invalidProjectJoinCode();
  const key = createHash('sha256').update(token).digest('hex');
  const codes = store.db.collection<ProjectJoinCode>('project_join_codes');
  const record = await codes.findOne({_id:key,expiresAt:{$gt:new Date()}},opt(store));
  if (!record || record.claimedBy && record.claimedBy !== actor.id || record.inviterId === actor.id) throw invalidProjectJoinCode();
  const scope = await loadScope(store,'project',record.projectId);
  if (!scope?.project || scope.workspaceId !== record.workspaceId) throw invalidProjectJoinCode();
  const targetRole = await memberRole(store,scope.workspaceId,actor.id);
  if (record.claimedBy) {
    const saved = await invitations(store).findOne({_id:record.invitationId,recipientId:actor.id,status:'accepted'},opt(store));
    if (!saved || !matchesScope(saved,scope) || saved.requiresMembership !== Boolean(targetRole)) throw invalidProjectJoinCode();
    return {scope,record,codes,claimed:true};
  }
  const senderRole = await memberRole(store,scope.workspaceId,record.inviterId);
  if (!senderRole || !canStartProjectInvitation(scope.project,record.inviterId,senderRole,record.role,Boolean(targetRole))) throw invalidProjectJoinCode();
  if (!targetRole && (record.teamOnly || !teamLeader(senderRole))) throw new ApiError(403,'ลิงก์นี้ใช้ได้เฉพาะสมาชิกทีม');
  return {scope,record,codes,claimed:false};
}

export async function previewProjectJoinCode(store:Store, actor:Actor, token:unknown) {
  const {scope,record} = await projectJoinScope(store,actor,token);
  return {title:scope.title,role:record.role};
}

export async function redeemProjectJoinCode(store:Store, req:IncomingMessage, token:unknown, getMail:()=>TaskShareMail|null) {
  const result = await atomic(store,async tx=>{
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    const {scope,record,codes,claimed} = await projectJoinScope(tx,actor,token);
    if (claimed) return {projectId:scope.scopeId,invitationId:record.invitationId};
    await lockScope(tx,scope.workspaceId);
    const inviter = await rows(tx,'users').findOne<Actor & {_id:string}>({_id:record.inviterId,demo:{$nin:[1,true]}},opt(tx));
    const email = emailAddress(actor.email);
    if (!inviter || !email) throw invalidProjectJoinCode();
    const invite = await queue(tx,{...inviter,id:record.inviterId},scope,record.role,{id:actor.id,email},true,'link');
    if (invite.status === 'accepted') return {projectId:scope.scopeId};
    if (invite.status !== 'pending_acceptance') throw new ApiError(409,'มีคำเชิญที่รอพิจารณาอยู่ กรุณาตรวจสถานะคำเชิญเดิม');
    await changeInvitation(tx,actor,invite.id,{action:'accept'});
    await codes.updateOne({_id:record._id},{$set:{claimedBy:actor.id,invitationId:invite.id}},opt(tx));
    return {projectId:scope.scopeId,invitationId:invite.id};
  });
  if (result.invitationId) await deliverJoinedEmail(store,result.invitationId,getMail);
  return {projectId:result.projectId};
}
