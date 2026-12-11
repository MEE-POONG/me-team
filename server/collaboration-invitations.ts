import { randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import type { IncomingMessage } from 'node:http';
import { normalizeUsername } from '../shared/account.ts';
import {
  collaborationActions, collaborationRoles, collaborationScopeTypes, projectGuestRoles,
  type CollaborationAction, type CollaborationDelivery, type CollaborationEntry,
  type CollaborationInbox, type CollaborationRole, type CollaborationScopeType, type CollaborationStatus,
  type ProjectGuest, type ProjectGuestRole,
} from '../shared/collaboration.ts';
import { workspaceRoutePath } from '../shared/routes.ts';
import { currentUser, detachMember, emailAddress } from './accounts.ts';
import { hasCollaborationProjectGrant, hasCollaborationTaskGrant } from './collaboration-access.ts';
import { atomic, nextSeq, rows, type Store } from './mongo.ts';
import { recordTaskActivity } from './notifications.ts';
import { updateProjectActivity } from './project-activity.ts';
import { recordProjectAudit } from './project-audit.ts';
import { projectManagementAccess } from './project-permissions.ts';
import { requireJoinedProjectSlot } from './project-quota.ts';
import { taskShareAccess } from './task-shares.ts';
import type { TaskShareMail } from './task-invitations.ts';
import { ApiError, choice, idField, noAccess, stringField } from './task-validation.ts';
import { canReadWork, workPolicies } from './work-visibility.ts';

export const collaborationCollection = 'collaboration_invitations';
const invitationLifetime = 7 * 86400000;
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
  emailLeaseUntil?:number;
  requiresVerifiedEmail?:boolean;
  deliveredAt?:number;
  deliveryFailed?:boolean;
  applied?:AppliedRole;
  audit:AuditEntry[];
};

type Scope = {
  scopeType:CollaborationScopeType; scopeId:string; workspaceId:string; title:string;
  project:Project|null; task:Task|null;
};
type Input = { scopeType?:unknown; scopeId?:unknown; identifier?:unknown; recipientId?:unknown; role?:unknown; includeDescendants?:unknown; sourceProjectId?:unknown; delivery?:unknown };
type Target = { id?:string; email:string; emailAddressSelected?:boolean; requireTeamMember?:boolean };
const opt = (store:Store) => ({session:store.session});
const invitations = (store:Store) => store.db.collection<CollaborationInvitation>(collaborationCollection);
const blocked = () => new ApiError(403, 'คุณไม่มีสิทธิ์ดำเนินการกับคำเชิญนี้');
const teamLeader = (role?:string) => role === 'owner' || role === 'manager';
const linkFor = (id:string) => workspaceRoutePath('shared') + '?collaboration=' + encodeURIComponent(id);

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

async function canStartInvitation(
  store:Store, scope:Scope, userId:string, role:CollaborationRole, targetIsMember:boolean, sourceProjectId?:string,
) {
  const member = await memberRole(store,scope.workspaceId,userId);
  if (!member) return false;
  const leadership = teamLeader(member);
  if (scope.scopeType === 'team') {
    if (!sourceProjectId) return leadership;
    const source = await rows(store,'projects').findOne<Project>({
      _id:sourceProjectId,workspaceId:scope.workspaceId,demoSeed:{$ne:true},
      ...(leadership ? {} : {creatorId:userId,memberIds:userId}),
    },opt(store));
    return Boolean(source);
  }
  if (leadership) return true;
  const managed = scope.project ? projectManagementAccess(scope.project,userId,member) : null;
  if (scope.scopeType === 'project') {
    if (role === 'manager') return Boolean(managed?.canManageManagers);
    if (role === 'member') return Boolean(managed?.canManage);
    return (role === 'responsible' && targetIsMember) || Boolean(managed?.canManage || scope.project?.assigneeIds?.includes(userId));
  }
  return Boolean(managed?.canManage || (scope.task?.creatorId === userId && !scope.task?.advisorCreated)
    || (scope.task && await assigned(store,scope.task._id,userId)));
}

async function lookupRecipient(store:Store, identifier:unknown):Promise<Target> {
  const input = stringField(identifier,'อีเมลหรือชื่อผู้ใช้',254,true);
  const email = emailAddress(input);
  const username = normalizeUsername(input.replace(/^@/,''));
  if (!email && !username) throw new ApiError(400,'กรุณาระบุอีเมลหรือชื่อผู้ใช้ที่ถูกต้อง');
  const person = await rows(store,'users').findOne<Person>(
    {...(email ? {email} : {username}),demo:{$nin:[1,true]}},
    {...opt(store),projection:{email:1},...(email ? {collation:{locale:'en',strength:2}} : {})},
  );
  if (person) {
    const accountEmail = emailAddress(person.email);
    if (accountEmail) return {id:person._id,email:accountEmail,emailAddressSelected:Boolean(email)};
  }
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
    if (role === 'member') return Boolean(project.memberIds?.includes(targetId));
    if (role === 'manager') return project.creatorId === targetId || Boolean(project.managerIds?.includes(targetId));
    if (role === 'responsible') return Boolean(project.assigneeIds?.includes(targetId));
    if (role === 'advisor') return hasCollaborationProjectGrant(store,targetId,scope.workspaceId,scope.scopeId,member,['advisor']);
    const membershipRole = member ? await memberRole(store,scope.workspaceId,targetId) : undefined;
    return teamLeader(membershipRole) || projectManagementAccess(project,targetId,membershipRole).canManage
      || Boolean(project.assigneeIds?.includes(targetId))
      || await hasCollaborationProjectGrant(store,targetId,scope.workspaceId,scope.scopeId,member,['helper','responsible']);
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

function effectiveStatus(invite:CollaborationInvitation, now = Date.now()):CollaborationStatus {
  return openStatuses.includes(invite.status) && invite.expiresAt <= now ? 'expired' : invite.status;
}

function audit(actorId:string, action:string, reason?:string):AuditEntry {
  return {actorId,action,at:new Date().toISOString(),...(reason ? {reason} : {})};
}

async function queue(
  store:Store, actor:Actor, scope:Scope, role:CollaborationRole, target:Target,
  includeDescendants:boolean, delivery:CollaborationDelivery, sourceProjectId?:string,
):Promise<{id:string;status:CollaborationStatus;link?:string;sendEmail?:boolean}> {
  if (!roleFitsScope(scope.scopeType,role)) throw new ApiError(400,'บทบาทนี้ใช้กับรายการที่เลือกไม่ได้');
  await lockScope(store,scope.workspaceId);
  // Read current membership and scope again after taking the same workspace lock as role changes.
  const current = await loadScope(store,scope.scopeType,scope.scopeId);
  if (!current || current.workspaceId !== scope.workspaceId) throw noAccess();
  const targetRole = target.id ? await memberRole(store,current.workspaceId,target.id) : undefined;
  const targetMember = Boolean(targetRole);
  if (!await canStartInvitation(store,current,actor.id,role,targetMember,sourceProjectId)) throw blocked();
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
      const mayRedeliver = status === 'pending_acceptance' && active.inviterId === actor.id;
      if (mayRedeliver && delivery !== 'account' && delivery !== active.delivery) {
        await collection.updateOne({_id:active._id},{$set:{delivery},$unset:{deliveredAt:'',deliveryFailed:''}},opt(store));
      }
      return {id:active._id,status,...(mayRedeliver && delivery === 'link' ? {link:linkFor(active._id)} : {}),
        ...(mayRedeliver && delivery === 'email' ? {sendEmail:true} : {})};
    }
  }
  if (target.id && await targetHasRole(store,current,target.id,role,targetMember,includeDescendants)) {
    return {id:'',status:'accepted'};
  }
  const leadership = teamLeader(await memberRole(store,current.workspaceId,actor.id));
  const external = current.scopeType === 'team' || !targetMember;
  const shouldReview = external && current.scopeType === 'task' && Boolean(current.project);
  const status:CollaborationStatus = shouldReview ? 'pending_review'
    : external && !leadership ? 'pending_approval' : 'pending_acceptance';
  const invite:CollaborationInvitation = {
    _id:randomUUID(),scopeType:current.scopeType,scopeId:current.scopeId,workspaceId:current.workspaceId,
    projectId:current.project?._id ?? null,parentId:current.task?.parentId ?? null,
    ...(sourceProjectId ? {sourceProjectId} : {}),title:current.title,role,includeDescendants,delivery,
    requiresMembership:current.scopeType !== 'team' && targetMember,
    recipientEmail:target.email,...(target.id ? {recipientId:target.id} : {}),
    ...(external && target.emailAddressSelected ? {requiresVerifiedEmail:true} : {}),
    inviterId:actor.id,inviterName:actor.name,
    ...(external && status === 'pending_acceptance' && leadership ? {approvedBy:actor.id} : {}),
    activeKey:key,status,createdAt:new Date(now).toISOString(),expiresAt:now+invitationLifetime,
    audit:[audit(actor.id,'create')],
  };
  await collection.insertOne(invite,opt(store));
  await recordProjectAudit(store,{projectId:invite.projectId ?? invite.sourceProjectId,workspaceId:invite.workspaceId,
    actorId:actor.id,entity:'sharing',entityId:invite.scopeId,action:'invite',title:invite.title,before:{},after:{status,role}});
  return {id:invite._id,status,...(delivery === 'link' && status === 'pending_acceptance' ? {link:linkFor(invite._id)} : {}),
    ...(delivery === 'email' && status === 'pending_acceptance' ? {sendEmail:true} : {})};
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
  if (!targetEmail || !await memberRole(store,scope.workspaceId,userId)) throw new ApiError(400,'เลือกผู้รับคำเชิญจากสมาชิกในทีม');
  return queue(store,{...actor,id:actorId,demo:Boolean(actor.demo)},scope,role,{id:userId,email:targetEmail},
    scopeType === 'project' || options.includeDescendants === true,'account');
}

function invitationActions(invite:CollaborationInvitation, actor:Actor, role:string|undefined, projectHead:boolean):CollaborationAction[] {
  const leadership = teamLeader(role);
  const sender = invite.inviterId === actor.id;
  const recipient = actorIsRecipient(invite,actor);
  switch (effectiveStatus(invite)) {
    case 'pending_review': return [
      ...(projectHead ? ['review','object'] as const : []),
      ...(leadership ? ['override','deny','cancel'] as const : sender ? ['cancel'] as const : []),
    ];
    case 'pending_approval': return leadership ? ['approve','deny','cancel'] : sender ? ['cancel'] : [];
    case 'objected': return leadership ? ['override','deny','cancel'] : sender ? ['cancel'] : [];
    case 'pending_acceptance': return [
      ...(recipient ? ['accept','decline'] as const : []),
      ...(leadership || sender ? ['cancel'] as const : []),
      ...(invite.delivery === 'email' && (leadership || (sender && role)) ? ['resend'] as const : []),
    ];
    case 'accepted': return leadership || (invite.requiresMembership && (projectHead || (role && sender && invite.scopeType === 'task'))) ? ['revoke'] : [];
    default: return [];
  }
}

export async function listCollaborationInvitations(store:Store, actor:Actor, emailAvailable:boolean):Promise<CollaborationInbox> {
  const empty = {received:[],review:[],sent:[],emailAvailable};
  if (actor.demo) return empty;
  const opts = opt(store);
  const memberships = await rows(store,'members').find<{workspaceId:string;role:string}>({userId:actor.id},
    {...opts,projection:{workspaceId:1,role:1}}).toArray();
  const roles = new Map(memberships.map(item => [item.workspaceId,item.role]));
  const leadWorkspaces = memberships.filter(item => teamLeader(item.role)).map(item => item.workspaceId);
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
  const awaitReview:Filter<CollaborationInvitation> = {$or:[
    {workspaceId:{$in:leadWorkspaces},status:{$in:['pending_review','pending_approval','objected','pending_acceptance','accepted']}},
    {projectId:{$in:[...headWorkspace.keys()]},status:{$in:['pending_review','accepted']}},
  ]};
  const find = (filter:Filter<CollaborationInvitation>) => collection.find(filter,opts)
    .sort({createdAt:-1,_id:-1}).limit(150).toArray();
  // Execute sequentially because the HTTP handler supplies a Mongo session.
  const received = await find({...recipientFilter,status:{$nin:['pending_review','pending_approval','objected']}});
  const review = await find(awaitReview);
  const sent = await find({inviterId:actor.id});
  const taskIds = [...new Set([...received,...review,...sent].filter(row=>row.scopeType === 'task').map(row=>row.scopeId))];
  const scopedTasks = taskIds.length ? await rows(store,'tasks').find({_id:{$in:taskIds},workAccessRootId:{$exists:true}},
    {...opts,projection:{workspaceId:1,workAccessRootId:1}}).toArray() : [];
  const scoped = scopedTasks.map(row=>({_id:row._id,workspaceId:row.workspaceId,workAccessRootId:row.workAccessRootId}));
  const policies = await workPolicies(store,scoped);
  const hidden = new Set(scoped.filter(task=>!canReadWork(task,actor.id,roles.get(task.workspaceId),policies)).map(task=>task._id));
  const visible = (row:CollaborationInvitation) => row.scopeType !== 'task' || !hidden.has(row.scopeId);
  const entry = (invite:CollaborationInvitation):CollaborationEntry => ({
    id:invite._id,scopeType:invite.scopeType,scopeId:invite.scopeId,workspaceId:invite.workspaceId,title:invite.title,
    recipientEmail:invite.recipientEmail,role:invite.role,status:effectiveStatus(invite),
    actions:invitationActions(invite,actor,roles.get(invite.workspaceId),Boolean(invite.projectId && headWorkspace.get(invite.projectId) === invite.workspaceId)),
    includeDescendants:invite.includeDescendants,createdAt:invite.createdAt,
    ...(invite.reason ? {reason:invite.reason} : {}),
    ...(invite.inviterName ? {inviterName:invite.inviterName} : {}),
    ...(invite.deliveryFailed && (invite.inviterId === actor.id || leadWorkspaces.includes(invite.workspaceId)) ? {deliveryFailed:true} : {}),
    ...(invite.delivery === 'link' && invite.inviterId === actor.id && effectiveStatus(invite) === 'pending_acceptance' ? {link:linkFor(invite._id)} : {}),
  });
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
  if (!await canStartInvitation(store,scope,invite.inviterId,invite.role,Boolean(workspaceRole),invite.sourceProjectId)) {
    throw new ApiError(409,'สิทธิ์ของผู้เชิญเปลี่ยนไป กรุณาขอคำเชิญใหม่');
  }
  if (workspaceRole && restoresProjectCreator(scope,invite.role,actor.id)
      && !teamLeader(await memberRole(store,scope.workspaceId,invite.inviterId))) throw blocked();
  if (!invite.requiresMembership && (!invite.approvedBy || !teamLeader(await memberRole(store,scope.workspaceId,invite.approvedBy)))) {
    throw new ApiError(409,'คำอนุมัติเดิมไม่มีผลแล้ว กรุณาขอคำเชิญใหม่');
  }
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
    const removals:{assigneeIds?:string;managerIds?:string;memberIds?:string} = {};
    if (applied.projectResponsible) removals.assigneeIds = recipientId;
    if (applied.projectManager) removals.managerIds = recipientId;
    if (applied.projectMember) {
      const other = await invitations(store).findOne({
        _id:{$ne:invite._id},workspaceId:invite.workspaceId,scopeType:'project',scopeId:scope.scopeId,recipientId,
        status:'accepted',role:{$in:['member','responsible','manager']},requiresMembership:true,
      },options);
      if (other) await invitations(store).updateOne({_id:other._id},{$set:{'applied.projectMember':true}},options);
      else removals.memberIds = recipientId;
    }
    if (Object.keys(removals).length) await store.db.collection<Project>('projects').updateOne({_id:scope.project._id},{$pull:removals},options);
  }
  await updateProjectActivity(store,scope.project?._id);
}

type CloseFilter = {
  workspaceId:string; scopeType?:CollaborationScopeType; scopeId?:string; scopeIds?:string[];
  projectId?:string; recipientId?:string; roles?:CollaborationRole[]; excludeId?:string; pendingOnly?:boolean;
};

async function projectGuestScope(store:Store, actorId:string, scopeId:string) {
  const scope = await loadScope(store,'project',scopeId);
  if (!scope?.project) throw noAccess();
  const role = await memberRole(store,scope.workspaceId,actorId);
  const leadership = teamLeader(role);
  const access = projectManagementAccess(scope.project,actorId,role);
  if (!leadership && !access.canManage) throw noAccess();
  return {scope,leadership,canRemove:leadership || access.canManageManagers};
}

export async function listProjectGuests(store:Store, actorId:string, projectId:string):Promise<ProjectGuest[]> {
  const {scope,leadership,canRemove} = await projectGuestScope(store,actorId,projectId);
  const grants = await invitations(store).find({workspaceId:scope.workspaceId,scopeType:'project',scopeId:projectId,
    status:'accepted',recipientId:{$exists:true},role:{$in:[...projectGuestRoles]},
    $or:[{requiresMembership:false},{role:{$in:['helper','advisor']}}]},opt(store)).sort({createdAt:1}).toArray();
  if (!grants.length) return [];
  const people = await rows(store,'users').find<{_id:string;name:string}>({_id:{$in:grants.map(grant=>grant.recipientId)}},
    {...opt(store),projection:{name:1}}).toArray();
  const names = new Map(people.map(person=>[person._id,person.name]));
  return grants.filter(grant=>names.has(grant.recipientId)).map(grant=>({
    id:grant._id,name:names.get(grant.recipientId)!,role:grant.role as ProjectGuestRole,
    canManage:leadership || canRemove && grant.requiresMembership,canRemove,teamMember:grant.requiresMembership,
  }));
}

export async function editProjectGuest(store:Store, actorId:string, projectId:string, input:{id?:unknown;action?:unknown;role?:unknown}) {
  const {scope,leadership,canRemove} = await projectGuestScope(store,actorId,projectId);
  if (!canRemove) throw blocked();
  const id = idField(input.id);
  const action = choice(input.action,['remove','set-role'] as const);
  await lockScope(store,scope.workspaceId);
  const collection = invitations(store);
  const invite = await collection.findOne({_id:id,workspaceId:scope.workspaceId,scopeType:'project',scopeId:projectId,
    role:{$in:[...projectGuestRoles]},$or:[{requiresMembership:false},{role:{$in:['helper','advisor']}}]},opt(store));
  if (!invite || !matchesScope(invite,scope) || !invite.recipientId) throw noAccess();
  if (action === 'remove') {
    await closeCollaborationGrants(store,{workspaceId:scope.workspaceId,scopeType:'project',scopeId:projectId,
      recipientId:invite.recipientId,roles:[invite.role]},actorId);
    await updateProjectActivity(store,projectId,true);
    return {ok:true};
  }
  if (invite.status !== 'accepted' || !leadership && !invite.requiresMembership) throw blocked();
  const role = choice(input.role,invite.requiresMembership ? ['advisor','helper'] as const : projectGuestRoles);
  if (role === invite.role) return {ok:true};
  const key = JSON.stringify([scope.workspaceId,'project',projectId,invite.recipientEmail,role,true]);
  const conflict = await collection.findOne({activeKey:key},opt(store));
  if (conflict && effectiveStatus(conflict) !== 'expired') throw new ApiError(409,'ผู้รับมีบทบาทนี้หรือมีคำเชิญอยู่แล้ว');
  if (conflict) await collection.updateOne({_id:conflict._id},{$set:{status:'expired'},$unset:{activeKey:''}},opt(store));
  await collection.updateOne({_id:id,status:'accepted'},{$set:{role,activeKey:key,approvedBy:actorId},
    $push:{audit:audit(actorId,'change-role',invite.role + ' → ' + role)}},opt(store));
  await recordProjectAudit(store,{projectId,workspaceId:invite.workspaceId,actorId,entity:'sharing',entityId:invite.scopeId,
    action:'role',title:invite.title,before:{role:invite.role},after:{role}});
  await updateProjectActivity(store,projectId,true);
  return {ok:true};
}

// Called alongside legacy removals and moves, where the original domain rows are already adjusted.
export async function closeCollaborationGrants(store:Store, target:CloseFilter, actorId:string) {
  const {scopeId,scopeType,workspaceId,projectId,scopeIds,recipientId,roles,excludeId,pendingOnly} = target;
  const filter:Filter<CollaborationInvitation> = {
    workspaceId,...(scopeType ? {scopeType} : {}),...(scopeId ? {scopeId} : scopeIds ? {scopeId:{$in:scopeIds}} : {}),
    ...(recipientId ? {recipientId} : {}),...(roles ? {role:{$in:roles}} : {}),
    ...(excludeId ? {_id:{$ne:excludeId}} : {}),
  };
  const collection = invitations(store);
  const pending = projectId ? (scopeType ? {...filter,projectId} : {...filter,$or:[{projectId},{sourceProjectId:projectId}]}) : filter;
  await collection.updateMany({...pending,status:{$in:openStatuses}},
    {$set:{status:'cancelled'},$unset:{activeKey:''},$push:{audit:audit(actorId,'cancel')}},opt(store));
  if (!pendingOnly) {
    await collection.updateMany({...filter,...(projectId ? {projectId} : {}),status:'accepted'},
      {$set:{status:'revoked'},$unset:{activeKey:''},$push:{audit:audit(actorId,'revoke')}},opt(store));
  }
}

async function changeInvitation(store:Store, actor:Actor, id:string, input:{action?:unknown;reason?:unknown}) {
  const action = choice(input.action,collaborationActions);
  const reason = input.reason === undefined ? '' : stringField(input.reason,'เหตุผล',500,['object','override'].includes(action));
  if (['object','override'].includes(action) && !reason) throw new ApiError(400,'กรุณาระบุเหตุผล');
  const collection = invitations(store);
  const invite = await collection.findOne({_id:id},opt(store));
  if (!invite) throw noAccess();
  if (invite.scopeType === 'task' && await rows(store,'tasks').findOne({_id:invite.scopeId,workAccessRootId:{$exists:true}},
    {...opt(store),projection:{_id:1}})) throw noAccess();
  if (['accept','decline'].includes(action) && invite.requiresVerifiedEmail && !actor.emailVerified
      && invite.recipientId === actor.id && invite.recipientEmail === emailAddress(actor.email)) {
    throw new ApiError(403,'กรุณายืนยันอีเมลที่ได้รับคำเชิญก่อนตอบรับ');
  }
  const role = await memberRole(store,invite.workspaceId,actor.id);
  const rawScope = await loadScope(store,invite.scopeType,invite.scopeId);
  const scope = matchesScope(invite,rawScope) ? rawScope : null;
  const projectHead = Boolean(role && scope?.project?.creatorId === actor.id && scope.project.memberIds?.includes(actor.id));
  if (action === 'accept' && invite.status === 'accepted' && actorIsRecipient(invite,actor)) {
    return {id,status:invite.status};
  }
  if (!invitationActions(invite,actor,role,projectHead).includes(action)) {
    if (!actorIsRecipient(invite,actor) && invite.inviterId !== actor.id && !teamLeader(role) && !projectHead) throw noAccess();
    throw blocked();
  }
  await lockScope(store,invite.workspaceId);
  if (!scope && !['cancel','revoke','decline','deny'].includes(action)) throw new ApiError(409,'รายการในคำเชิญเปลี่ยนไป กรุณาขอคำเชิญใหม่');
  if (action === 'revoke' && !teamLeader(role) && !projectHead
      && (!scope || !await canStartInvitation(store,scope,actor.id,invite.role,true))) throw blocked();
  if (scope && ['approve','override','resend'].includes(action) &&
      !await canStartInvitation(store,scope,invite.inviterId,invite.role,invite.requiresMembership,invite.sourceProjectId)) {
    throw new ApiError(409,'สิทธิ์ของผู้เชิญเปลี่ยนไป กรุณาขอคำเชิญใหม่');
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
  }
  if (action === 'revoke') await revokeInvitation(store,invite,scope,actor.id);
  const result = await collection.updateOne({_id:id,status:invite.status},{
    $set:changes,$push:{audit:audit(actor.id,action,reason)},
    ...(!openStatuses.includes(status) && status !== 'accepted' ? {$unset:{activeKey:''}} : {}),
  },opt(store));
  if (result.modifiedCount) await recordProjectAudit(store,{projectId:invite.projectId ?? invite.sourceProjectId,
    workspaceId:invite.workspaceId,actorId:actor.id,entity:'sharing',entityId:invite.scopeId,action:'decision',title:invite.title,
    before:{status:invite.status},after:{status,role:invite.role}});
  return {id,status};
}

async function deliverEmail(store:Store, id:string, getMail:()=>TaskShareMail|null, resend = false) {
  if (!id) return false;
  const now = Date.now();
  const collection = invitations(store);
  const leaseUntil = now + 60000;
  const invite = await collection.findOneAndUpdate({
    _id:id,status:'pending_acceptance',expiresAt:{$gt:now},delivery:'email',
    $or:[{emailLeaseUntil:{$exists:false}},{emailLeaseUntil:{$lte:now}}],
    ...(resend ? {} : {deliveredAt:{$exists:false}}),
  },{$set:{emailLeaseUntil:leaseUntil}});
  if (!invite) return false;
  try {
    const mail = getMail();
    if (!mail) throw new Error('Email delivery is unavailable');
    const url = new URL(linkFor(id),mail.base);
    await mail.send(invite.recipientEmail,url.href,invite.scopeType);
    await collection.updateOne({_id:id,emailLeaseUntil:leaseUntil},{$set:{deliveredAt:Date.now()},$unset:{emailLeaseUntil:'',deliveryFailed:''}});
    return false;
  } catch {
    await collection.updateOne({_id:id,emailLeaseUntil:leaseUntil},{$set:{deliveryFailed:true},$unset:{emailLeaseUntil:''}});
    return true;
  }
}

export async function createCollaborationInvitation(store:Store, req:IncomingMessage, input:Input, getMail:()=>TaskShareMail|null) {
  const scopeType = choice(input.scopeType,collaborationScopeTypes);
  const scopeId = idField(input.scopeId);
  const role = choice(input.role,collaborationRoles);
  const delivery = choice(input.delivery ?? 'account',['account','link','email'] as const);
  const sourceProjectId = input.sourceProjectId === undefined ? undefined : idField(input.sourceProjectId);
  const recipientId = input.recipientId === undefined ? undefined : idField(input.recipientId);
  if (recipientId && (scopeType !== 'project' || input.identifier !== undefined)) throw new ApiError(400,'ผู้รับที่เลือกใช้กับคำเชิญโปรเจกต์เท่านั้น');
  if (input.includeDescendants !== undefined && typeof input.includeDescendants !== 'boolean') {
    throw new ApiError(400,'กรุณาระบุขอบเขตงานย่อย');
  }
  if (sourceProjectId && scopeType !== 'team') throw new ApiError(400,'โปรเจกต์ต้นทางใช้กับคำขอเข้าทีมเท่านั้น');
  const result = await atomic(store,async tx => {
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    requireRealAccount(actor);
    const scope = await loadScope(tx,scopeType,scopeId);
    if (!scope || !await memberRole(tx,scope.workspaceId,actor.id)) throw noAccess();
    let target: Target;
    if (recipientId) {
      const person = await rows(tx,'users').findOne<Person>({_id:recipientId,demo:{$nin:[1,true]}},opt(tx));
      const email = emailAddress(person?.email);
      if (!email) throw new ApiError(400,'เลือกผู้รับคำเชิญจากสมาชิกในทีม');
      target = {id:recipientId,email,requireTeamMember:true};
    } else target = await lookupRecipient(tx,input.identifier);
    if (delivery === 'email' && !getMail()) throw new ApiError(503,'ระบบส่งอีเมลยังไม่พร้อม กรุณาใช้คำเชิญในแอปหรือลิงก์');
    const includeDescendants = scopeType === 'project' || (scopeType === 'task' && input.includeDescendants === true);
    return queue(tx,actor,scope,role,target,includeDescendants,delivery,sourceProjectId);
  });
  const {sendEmail,...publicResult} = result;
  const deliveryFailed = sendEmail && await deliverEmail(store,result.id,getMail);
  return {...publicResult,...(deliveryFailed ? {deliveryFailed:true} : {})};
}

export async function updateCollaborationInvitation(
  store:Store, req:IncomingMessage, id:string, input:{action?:unknown;reason?:unknown}, getMail:()=>TaskShareMail|null,
) {
  const result = await atomic(store,async tx => {
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    requireRealAccount(actor);
    return changeInvitation(tx,actor,id,input);
  });
  const notify = input.action === 'approve' || input.action === 'override' || input.action === 'resend';
  const deliveryFailed = notify && await deliverEmail(store,id,getMail,input.action === 'resend');
  return {...result,...(deliveryFailed ? {deliveryFailed:true} : {})};
}
