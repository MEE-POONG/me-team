import { cleanTaskDescription, commentMentionIds } from './task-description.ts';
import { randomUUID } from 'node:crypto';
import { isDecisionStage, nextStatus, statusLabel, statusOrder, workflowNames } from '../shared/workflow.ts';
import { boardMoveMembershipMessage, boardMoveNeedsProjectMembership, taskBoardColumn, taskBoardColumnIds, type BoardPlacement, type TaskBoard } from '../shared/task-board.ts';
import type { Plan, Status } from '../shared/workflow.ts';
import { ApiError, choice, stringField, resolvePlan, idField, noAccess, noDelete, checkVersion, checkTaskFieldExpectation, taskDescriptionRevision, canDelete,
  derivedStatus, terminal, validateFields, validateRange, fieldLabels, reversibleFields, fieldValue } from './task-validation.ts';
import { atomic, rows, nextSeq as seq } from './mongo.ts';
import type { Store } from './mongo.ts';
import type { UploadedImage } from './resource.ts';
import { taskShareAccess } from './task-shares.ts';
import { projectShareAccess } from './project-share-access.ts';
import { projectManagementAccess } from './project-permissions.ts';
import { setTaskFolder } from './task-folders.ts';
import { readProjectCreationQuota, requireJoinedProjectSlot, requireProjectSlot } from './project-quota.ts';
import { updateProjectActivity } from './project-activity.ts';
import { allocateTaskKeys } from './task-keys.ts';
import { requireProjectPredecessors } from './project-sequence.ts';
import { canReadWork, workPolicies, type WorkAccessFields, type WorkPolicy } from './work-visibility.ts';
import { recordProjectAudit, recordWorkAudit } from './project-audit.ts';
import type { AuditValues } from '../shared/project-audit.ts';
import type { WorkContribution } from '../shared/work-access.ts';
import { recordTaskActivity } from './notifications.ts';
import { attachmentPath, type Attachment } from '../shared/attachments.ts';
import { canCreateWorkspaceProject } from '../shared/workspace-permissions.ts';
import { canCreateProjectTask, collaborationTaskGrant, hasCollaborationProjectGrant, taskCollaborationPermissions } from './collaboration-access.ts';
import { closeCollaborationGrants, queueCollaborationForMember } from './collaboration-invitations.ts';
import { checkedProjectDetailChanges, projectDetails } from './project-details.ts';

export { ApiError, choice, stringField } from './task-validation.ts';
export { statusLabel as statusNames } from '../shared/workflow.ts';

type Input = Record<string, unknown>;
type Review = {stage:string, part:string, note:string};
type ChecklistItem = {id:string;title:string;done:boolean};
const basePlan:Plan = {workflow:'normal', requiresTest:false};
const opt = (s:Store) => ({session:s.session});
const composite = (...parts:string[]) => JSON.stringify(parts);

async function memberRole(s:Store, actorId:string, workspaceId:string, forWrite = false):Promise<string | undefined> {
  const member = await rows(s,'members').findOne({workspaceId:idField(workspaceId),userId:actorId},opt(s));
  // Serialize membership changes, descendant writes, and assignment edits in this workspace.
  if (member && forWrite) await rows(s,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},opt(s));
  return member?.role;
}

async function workspaceRole(s:Store, actorId:string, workspaceId:string, forWrite = false) {
  const role = await memberRole(s,actorId,workspaceId,forWrite);
  if (!role) throw noAccess();
  return role;
}

export async function createWorkspace(s:Store, actorId:string, {name,type,description=''}:Input) {
  const id = randomUUID();
  await rows(s,'workspaces').insertOne({_id:id,id,seq:seq(),name:stringField(name,'ชื่อพื้นที่',100,true),
    type:choice(type,['personal','group','organization']),description:stringField(description,'คำอธิบายพื้นที่',500)},opt(s));
  await rows(s,'members').insertOne({_id:composite(id,actorId),workspaceId:id,userId:actorId,role:'owner',seq:seq()},opt(s));
  return id;
}

export async function editTeam(s:Store,actorId:string,id:string,input:Input) {
  if (await workspaceRole(s,actorId,id,true) !== 'owner') throw new ApiError(403,'เฉพาะเจ้าของทีมเท่านั้นที่แก้ไขข้อมูลทีมได้');
  const updates:Record<string,string> = {};
  if (input.name !== undefined) updates.name = stringField(input.name,'ชื่อทีม',100,true);
  if (input.description !== undefined) updates.description = stringField(input.description,'คำอธิบายทีม',500);
  if (!Object.keys(updates).length) throw new ApiError(400,'กรุณาระบุข้อมูลทีม');
  const change = await rows(s,'workspaces').updateOne({_id:id,type:'group'},{$set:updates},opt(s));
  if (!change.matchedCount) throw noAccess();
  return {ok:true};
}

function projectColor(value:unknown) {
  if (typeof value !== 'string' || !/^(?:#[0-9a-fA-F]{6}|[a-zA-Z]{3,16})$/.test(value)) throw new ApiError(400,'สีของโปรเจกต์ไม่ถูกต้อง');
  return value;
}

type ProjectAssigneeMembership = {_id:string; workspaceId:string; creatorId?:string; memberIds?:string[]; assigneeIds?:string[]; creatorResponsibilityWithdrawn?:boolean};

async function teamWorkspace(s:Store, workspaceId:string) {
  return Boolean(await rows(s,'workspaces').findOne({_id:workspaceId,type:'group'},{...opt(s),projection:{_id:1}}));
}

async function projectMembersWithAssignees(s:Store, project:ProjectAssigneeMembership, assigneeIds:string[]) {
  const memberIds = project.memberIds ?? [];
  const members = new Set(memberIds);
  const addedMembers = assigneeIds.filter(userId => !members.has(userId));
  for (const userId of addedMembers) await requireJoinedProjectSlot(s,userId,project);
  return [...memberIds,...addedMembers];
}

export async function projectCreationWorkspace(s:Store, actorId:string, workspaceId:string, forWrite = false) {
  const role = await workspaceRole(s,actorId,workspaceId,forWrite);
  const workspace = await rows(s,'workspaces').findOne<{_id:string;name:string;type:string;paidUntil?:string;teamProLifetime?:boolean}>(
    {_id:workspaceId},{...opt(s),projection:{name:1,type:1,paidUntil:1,teamProLifetime:1}});
  if (!workspace) throw noAccess();
  if (!canCreateWorkspaceProject(role,workspace.type)) throw new ApiError(403,'คุณไม่มีสิทธิ์สร้างโปรเจกต์ในพื้นที่นี้');
  return {...workspace,role};
}

export async function projectCreationQuota(s:Store, actorId:string, workspaceId:string) {
  const workspace = await projectCreationWorkspace(s,actorId,workspaceId);
  return readProjectCreationQuota(s,actorId,workspace);
}

export async function createProject(s:Store, actorId:string, input:Input) {
  return atomic(s,async tx => {
    const workspaceId = idField(input.workspaceId);
    const workspace = await projectCreationWorkspace(tx,actorId,workspaceId,true);
    const color = input.color === undefined ? 'green' : projectColor(input.color);
    const plan = resolvePlan(input);
    const {name,description,repositoryUrls} = projectDetails({...input,name:input.name ?? ''});
    const selected = await checkedAssignees(tx,workspaceId,input.assigneeIds === undefined ? [] : input.assigneeIds);
    const consentRequired = workspace.type === 'group';
    const assigneeIds = consentRequired ? selected.filter(userId=>userId === actorId) : selected;
    await requireProjectSlot(tx,actorId,workspaceId);
    const id = randomUUID();
    const project = {_id:id,id,workspaceId,creatorId:actorId,memberIds:[actorId]};
    const memberIds = await projectMembersWithAssignees(tx,project,assigneeIds);
    const createdAt = new Date().toISOString();
    await rows(tx,'projects').insertOne({...project,name,color,assigneeIds,
      ...(description && {description}),...(repositoryUrls?.length && {repositoryUrls}),
      createdAt,lastActivityAt:createdAt,incompleteSince:createdAt,
      workflow:plan.workflow,requiresTest:Number(plan.requiresTest),memberIds,seq:seq()},opt(tx));
    await recordProjectAudit(tx,{projectId:id,workspaceId,actorId,entity:'project',entityId:id,
      action:'create',title:name,before:{},after:{name,color,workflow:plan.workflow,requiresTest:plan.requiresTest,
        ...(description && {description}),...(repositoryUrls?.length && {repositoryUrls})}});
    if (consentRequired) {
      for (const userId of selected.filter(userId=>userId !== actorId)) {
        await queueCollaborationForMember(tx,actorId,'project',id,userId,'responsible');
      }
    }
    return id;
  });
}

export async function editProject(s:Store, actorId:string, id:string, input:Input) {
  const project = await rows(s,'projects').findOne({_id:id},opt(s));
  if (!project) throw noAccess();
  const role = await workspaceRole(s,actorId,project.workspaceId,true);
  if (!projectManagementAccess(project,actorId,role).canManage) throw new ApiError(403,'คุณไม่มีสิทธิ์ตั้งค่าโปรเจกต์นี้');
  const current = {name:project.name,description:project.description ?? '',repositoryUrls:project.repositoryUrls ?? []};
  const requestedDetails = projectDetails(input);
  const details = checkedProjectDetailChanges(current,requestedDetails,input.expectedDetails);
  const plan = input.workflow !== undefined || input.requiresTest !== undefined
    ? resolvePlan(input,{workflow:project.workflow,requiresTest:project.requiresTest}) : null;
  const changes = {...details.after,...(plan && {workflow:plan.workflow,requiresTest:Number(plan.requiresTest)}),
    ...(input.color === undefined ? {} : {color:projectColor(input.color)})};
  if (!Object.keys(changes).length) return;
  const change = await rows(s,'projects').updateOne({_id:id},{$set:changes},opt(s));
  if (change.modifiedCount) {
    await recordProjectAudit(s,{projectId:id,workspaceId:project.workspaceId,actorId,entity:'project',entityId:id,
      action:'update',title:requestedDetails.name ?? project.name,
      before:{...details.before,...(plan && {workflow:project.workflow ?? null,requiresTest:Boolean(project.requiresTest)}),
        ...(changes.color && {color:project.color ?? null})},
      after:{...details.after,...(plan && {workflow:plan.workflow,requiresTest:plan.requiresTest}),...(changes.color && {color:changes.color})}});
    await updateProjectActivity(s,id);
  }
}

export async function editProjectAssignees(s:Store, actorId:string, projectId:string, input:Input) {
  const projects = s.db.collection<ProjectAssigneeMembership>('projects');
  const project = await projects.findOne({_id:projectId},opt(s));
  if (!project) throw noAccess();
  if (input.action === 'withdraw') {
    await rows(s,'workspaces').updateOne({_id:project.workspaceId},{$inc:{mutationVersion:1}},opt(s));
    const actorRole = await memberRole(s,actorId,project.workspaceId);
    const creator = Boolean(actorRole && project.creatorId === actorId && project.memberIds?.includes(actorId));
    const responsible = Boolean(actorRole && project.assigneeIds?.includes(actorId));
    const guest = await hasCollaborationProjectGrant(s,actorId,project.workspaceId,projectId,Boolean(actorRole),['responsible']);
    if ((!creator && actorRole === 'owner') || (!creator && !responsible && !guest)) throw noAccess();
    await closeCollaborationGrants(s,{workspaceId:project.workspaceId,scopeType:'project',scopeId:projectId,
      recipientId:actorId,roles:['responsible']},actorId);
    await projects.updateOne({_id:projectId},{$pull:{assigneeIds:actorId},...(creator ? {$set:{creatorResponsibilityWithdrawn:true}} : {})},opt(s));
    await updateProjectActivity(s,projectId,true);
    return {ok:true};
  }
  const role = await workspaceRole(s,actorId,project.workspaceId,true);
  if (!projectManagementAccess(project,actorId,role).canManageManagers) {
    throw new ApiError(403,'เฉพาะเจ้าของพื้นที่หรือผู้สร้างโปรเจกต์ที่จัดการผู้รับผิดชอบได้');
  }
  const requested = await checkedAssignees(s,project.workspaceId,input.action === 'invite'
    ? [...(project.assigneeIds ?? []),idField(input.userId)] : input.assigneeIds);
  const team = await teamWorkspace(s,project.workspaceId);
  const protectedIds = new Set<string>();
  if (team) {
    const owners = await rows(s,'members').distinct('userId',{workspaceId:project.workspaceId,role:'owner'},opt(s));
    for (const id of owners) protectedIds.add(id);
    if (project.creatorId) protectedIds.add(project.creatorId);
  }
  const selected = [...requested.filter(id=>!protectedIds.has(id)),
    ...(project.assigneeIds ?? []).filter(id=>protectedIds.has(id))].sort();
  let assigneeIds = selected;
  if (team) {
    const current = new Set(project.assigneeIds ?? []);
    for (const userId of current) {
      if (!selected.includes(userId)) {
        await closeCollaborationGrants(s,{workspaceId:project.workspaceId,scopeType:'project',scopeId:projectId,recipientId:userId,roles:['responsible']},actorId);
      }
    }
    for (const userId of selected) {
      if (userId !== actorId && !current.has(userId)) {
        await queueCollaborationForMember(s,actorId,'project',projectId,userId,'responsible');
      }
    }
    assigneeIds = selected.filter(userId=>userId === actorId || current.has(userId));
  }
  const memberIds = await projectMembersWithAssignees(s,project,assigneeIds);
  const change = await projects.updateOne({_id:projectId},{$set:{assigneeIds,memberIds}},opt(s));
  if (change.modifiedCount) await updateProjectActivity(s,projectId);
  return {ok:true};
}

export async function deleteProject(s:Store, actorId:string, id:string):Promise<UploadedImage | undefined> {
  const projectId = idField(id);
  const projects = rows(s,'projects');
  const project = await projects.findOne({_id:projectId},opt(s));
  if (!project) throw noAccess();
  if (await workspaceRole(s,actorId,project.workspaceId,true) !== 'owner') throw new ApiError(403,'เฉพาะเจ้าของพื้นที่เท่านั้นที่ลบโปรเจกต์ได้');
  const removed = await projects.deleteOne({_id:projectId,workspaceId:project.workspaceId},opt(s));
  if (!removed.deletedCount) throw noAccess();
  await recordProjectAudit(s,{projectId,workspaceId:project.workspaceId,actorId,entity:'project',entityId:projectId,
    action:'delete',title:project.name,before:{deleted:false},after:{deleted:true}});
  await rows(s,'project_shares').deleteMany({projectId},opt(s));
  await rows(s,'project_notifications').deleteMany({projectId},opt(s));
  const tasks = rows(s,'tasks');
  const affected = await tasks.find(
    {workspaceId:project.workspaceId,projectId},
    {...opt(s),projection:{_id:1}},
  ).toArray();
  if (affected.length) {
    const ids = affected.map(task => task._id);
    await removeInvitedTaskAssignees(s,project.workspaceId,ids);
    await tasks.updateMany({_id:{$in:ids}},{$set:{projectId:null},$inc:{version:1}},opt(s));
    await rows(s,'history').insertMany(
      ids.map(taskId => eventDocument(taskId,actorId,`นำออกจากโปรเจกต์ “${project.name}” ที่ถูกลบ`)),
      opt(s),
    );
  }
  await closeCollaborationGrants(s,{workspaceId:project.workspaceId,projectId},actorId);
  if (project.image?.resourceId) {
    await rows(s,'image_cleanup').updateOne(
      {_id:project.image.resourceId},
      {$set:{queuedAt:new Date()}},
      {...opt(s),upsert:true},
    );
    return project.image as UploadedImage;
  }
}

async function checkedProject(s:Store, workspaceId:string, id:unknown) {
  if (id === null || id === undefined || id === '') return null;
  const project = await rows(s,'projects').findOne({_id:idField(id),workspaceId},opt(s));
  if (!project) throw noAccess();
  return project;
}

export async function editProjectMember(s:Store, actorId:string, projectId:string, input:Input) {
  const projects = s.db.collection<ProjectAssigneeMembership & {name:string;managerIds?:string[];assigneeIds?:string[]}>('projects');
  const project = await projects.findOne({_id:projectId},opt(s));
  if (!project) throw noAccess();
  const role = await workspaceRole(s,actorId,project.workspaceId,true);
  const {canManage,canManageManagers} = projectManagementAccess(project,actorId,role);
  if (!canManage) throw new ApiError(403,'คุณไม่มีสิทธิ์จัดการสมาชิกโปรเจกต์นี้');
  const userId = idField(input.userId);
  const action = choice(input.action,['add','remove','appoint-manager','remove-manager','set-role'] as const);
  const memberIds:string[] = project.memberIds ?? [];
  const managerIds:string[] = project.managerIds ?? [];
  const previousRole = managerIds.includes(userId) ? 'manager' : project.assigneeIds?.includes(userId) ? 'responsible' : memberIds.includes(userId) ? 'member' : null;
  const trackRole = (next:string | null) => previousRole === next ? undefined : recordProjectAudit(s,{
    projectId,workspaceId:project.workspaceId,actorId,entity:'membership',entityId:userId,action:'role',title:project.name,
    before:{role:previousRole},after:{role:next},
  });
  const appoint = action === 'appoint-manager';
  const isPrivilegedTarget = userId === project.creatorId || managerIds.includes(userId);
  if (!canManageManagers && (appoint || action === 'remove-manager' || isPrivilegedTarget)) {
    throw new ApiError(403,'เฉพาะเจ้าของพื้นที่หรือผู้สร้างโปรเจกต์ที่เปลี่ยนสมาชิกที่มีสิทธิ์จัดการได้');
  }
  if (appoint && userId === project.creatorId) throw new ApiError(400,'ผู้สร้างโปรเจกต์มีสิทธิ์จัดการโปรเจกต์อยู่แล้ว');
  const targetRole = await memberRole(s,userId,project.workspaceId);
  if (!targetRole) throw new ApiError(400,'เลือกผู้ใช้จากสมาชิกในพื้นที่นี้');
  if (action === 'set-role') {
    if (!canManageManagers || targetRole === 'owner' || userId === project.creatorId || !memberIds.includes(userId)) {
      throw new ApiError(403,'เปลี่ยนบทบาทของสมาชิกคนนี้ไม่ได้');
    }
    const nextRole = choice(input.role,['member','responsible','manager'] as const);
    await closeCollaborationGrants(s,{workspaceId:project.workspaceId,scopeType:'project',scopeId:projectId,recipientId:userId,
      roles:['responsible','manager']},actorId);
    const nextManagers = managerIds.filter(id=>id !== userId);
    const nextAssignees = (project.assigneeIds ?? []).filter(id=>id !== userId);
    if (nextRole === 'manager') nextManagers.push(userId);
    if (nextRole === 'responsible') nextAssignees.push(userId);
    await projects.updateOne({_id:projectId},{$set:{managerIds:nextManagers,assigneeIds:nextAssignees}},opt(s));
    await trackRole(nextRole);
    await updateProjectActivity(s,projectId,true);
    return {ok:true};
  }
  if (action === 'remove-manager') {
    await closeCollaborationGrants(s,{workspaceId:project.workspaceId,scopeType:'project',scopeId:projectId,recipientId:userId,roles:['manager']},actorId);
    if (!managerIds.includes(userId)) return {ok:true};
    await projects.updateOne({_id:projectId},{$set:{managerIds:managerIds.filter(id=>id!==userId)}},opt(s));
    await trackRole(project.assigneeIds?.includes(userId) ? 'responsible' : 'member');
    await updateProjectActivity(s,projectId);
    return {ok:true};
  }
  if (action === 'add' || appoint) {
    const isMember = memberIds.includes(userId);
    if (isMember && (!appoint || managerIds.includes(userId))) return {ok:true};
    if (await teamWorkspace(s,project.workspaceId)) {
      return {ok:true,...await queueCollaborationForMember(s,actorId,'project',projectId,userId,appoint ? 'manager' : 'member')};
    }
    if (!isMember) await requireJoinedProjectSlot(s,userId,{_id:projectId,creatorId:project.creatorId,workspaceId:project.workspaceId});
    const change = await projects.updateOne({_id:projectId},{$set:{
      memberIds:isMember ? memberIds : [...memberIds,userId],
      ...(appoint ? {managerIds:[...new Set([...managerIds,userId])]} : {}),
    }},opt(s));
    if (change.modifiedCount) {
      await trackRole(appoint ? 'manager' : 'member');
      await updateProjectActivity(s,projectId);
    }
    return {ok:true};
  }
  const wasManager = managerIds.includes(userId);
  await closeCollaborationGrants(s,{workspaceId:project.workspaceId,projectId,recipientId:userId},actorId);
  await projects.updateOne({_id:projectId},{$set:{memberIds:memberIds.filter(id=>id!==userId),
    ...(wasManager ? {managerIds:managerIds.filter(id=>id!==userId)} : {}),
  },$pull:{assigneeIds:userId}},opt(s));
  const tasks = rows(s,'tasks');
  const projectTasks = await tasks.find({workspaceId:project.workspaceId,projectId},{...opt(s),projection:{_id:1}}).toArray();
  const assignments = rows(s,'assignments');
  const assigned = {taskId:{$in:projectTasks.map(task=>task._id)},userId};
  const affected = await assignments.distinct('taskId',assigned,opt(s));
  await assignments.deleteMany(assigned,opt(s));
  await tasks.updateMany({_id:{$in:affected}},{$inc:{version:1}},opt(s));
  for (const taskId of affected) await recordEvent(s,taskId,actorId,'นำผู้รับผิดชอบออกจากงานเมื่อถอดออกจากสมาชิกโปรเจกต์');
  await trackRole(null);
  if (memberIds.includes(userId) || wasManager || affected.length) await updateProjectActivity(s,projectId);
  return {ok:true};
}

async function checkedAssignees(s:Store, workspaceId:string, ids:unknown, project?:{memberIds?:string[]} | null):Promise<string[]> {
  if (!Array.isArray(ids)) throw new ApiError(400,'รายชื่อผู้รับผิดชอบไม่ถูกต้อง');
  const selected = [...new Set(ids.map(idField))].sort();
  if (!selected.length) return selected;
  const memberCount = await rows(s,'members').countDocuments({workspaceId,userId:{$in:selected}},opt(s));
  if (memberCount !== selected.length) throw new ApiError(400,'เลือกผู้รับผิดชอบจากสมาชิกในพื้นที่นี้');
  if (project) {
    const projectMembers = new Set(project.memberIds);
    if (selected.some(id => !projectMembers.has(id))) throw new ApiError(400,'เลือกผู้รับผิดชอบจากสมาชิกโปรเจกต์');
  }
  return selected;
}

async function checkedWorkPeople(s:Store, task:{workspaceId:string;workPolicy?:WorkPolicy}, ids:unknown) {
  const selected = await checkedAssignees(s,task.workspaceId,ids);
  if (!task.workPolicy || !selected.length) return selected;
  const allowed = await allowedWorkPeople(s,task.workspaceId,task.workPolicy);
  if (selected.some(id=>!allowed.has(id))) throw new ApiError(400,'เลือกเฉพาะสมาชิกของงานนี้');
  return selected;
}

async function allowedWorkPeople(s:Store, workspaceId:string, policy:WorkPolicy) {
  const owners = await rows(s,'members').distinct('userId',{workspaceId,role:'owner'},opt(s));
  return new Set<string>([...owners,...policy.memberIds]);
}

async function setAssignees(s:Store, taskId:string, ids:string[]) {
  const assignments = rows(s,'assignments');
  await assignments.deleteMany({taskId},opt(s));
  if (ids.length) await assignments.insertMany(ids.map(userId => ({
    _id:composite(taskId,userId),taskId,userId,seq:seq()
  })),opt(s));
}

async function removeInvitedTaskAssignees(s:Store, workspaceId:string, scopeIds:string[]) {
  const invites = await rows(s,'collaboration_invitations').find({workspaceId,scopeType:'task',scopeId:{$in:scopeIds},
    status:'accepted','applied.taskAssigned':true},{...opt(s),projection:{scopeId:1,recipientId:1}}).toArray();
  if (invites.length) {
    await rows(s,'assignments').deleteMany({_id:{$in:invites.map(invite=>composite(invite.scopeId,invite.recipientId))}},opt(s));
  }
}

async function addAssignee(s:Store, taskId:string, userId:string) {
  const result = await rows(s,'assignments').updateOne({_id:composite(taskId,userId)},{
    $setOnInsert:{taskId,userId,seq:seq()}
  },{...opt(s),upsert:true});
  return result.upsertedCount > 0;
}

async function taskParticipants(s:Store, taskId:string, creatorId:string, contributions:WorkContribution[] = []):Promise<string[]> {
  const assigned = await rows(s,'assignments').distinct('userId',{taskId},opt(s));
  return [creatorId, ...assigned,...contributions.map(item=>item.userId)];
}

async function confirmBoardResponsibility(s:Store, actorId:string, task:{id:string;workspaceId:string;projectId?:string;shared:boolean;workAccessRootId?:string}, confirmed:unknown) {
  if (task.shared) return false;
  if (await rows(s,'assignments').findOne({_id:composite(task.id,actorId)},opt(s))) return false;
  const project = await checkedProject(s,task.workspaceId,task.projectId);
  if (boardMoveNeedsProjectMembership(project,actorId,Boolean(task.workAccessRootId))) throw new ApiError(403,boardMoveMembershipMessage);
  if (confirmed !== true) throw new ApiError(409,'กรุณายืนยันการรับผิดชอบก่อนย้ายการ์ด');
  return true;
}

type TaskAccess = 'read' | 'edit' | 'write' | 'board' | 'child' | 'advisor-details';

export async function getTask(s:Store, actorId:string, id:unknown, deleted = false, access:TaskAccess = 'read') {
  const task = await rows(s,'tasks').findOne({_id:idField(id),deletedBatch:deleted ? {$ne:null} : null},opt(s));
  if (!task) throw noAccess();
  const write = access === 'write' || access === 'board' || access === 'child' || access === 'advisor-details';
  const member = await memberRole(s,actorId,task.workspaceId,write);
  const workspace = await rows(s,'workspaces').findOne({_id:task.workspaceId},{...opt(s),projection:{type:1}});
  if (!workspace) throw noAccess();
  const scope = {id:task.id,workspaceId:task.workspaceId,projectId:task.projectId,parentId:task.parentId,creatorId:task.creatorId,advisorCreated:task.advisorCreated};
  const team = workspace.type === 'group';
  if (task.workAccessRootId) {
    const policies = await workPolicies(s,[{workspaceId:task.workspaceId,workAccessRootId:task.workAccessRootId}]);
    const policy = policies.get(task.workAccessRootId);
    if (!policy || !canReadWork({workspaceId:task.workspaceId,workAccessRootId:task.workAccessRootId},actorId,member,policies)) throw noAccess();
    if (access === 'advisor-details') throw noAccess();
    const manages = member === 'owner' || Boolean(task.parentId);
    if (!manages && access !== 'read' && access !== 'board' && access !== 'child') throw new ApiError(403,'เฉพาะเจ้าของทีมแก้ไขงานหลักนี้ได้');
    return {...task,role:member,shared:false,team,canEdit:manages,canManageStructure:manages,canApprove:member === 'owner',
      canDelete:manages,canClaim:false,canInvite:false,workPolicy:policy.workAccess} as AuthorizedTask;
  }
  const project = team && task.projectId ? await rows(s,'projects').findOne({_id:task.projectId,workspaceId:task.workspaceId},opt(s)) : null;
  const assigned = team && member ? Boolean(await rows(s,'assignments').findOne({taskId:task.id,userId:actorId},opt(s))) : false;
  const grant = team && !deleted && (!task.projectId || project) ? await collaborationTaskGrant(s,actorId,scope,Boolean(member)) : null;
  const legacy = !member && !deleted
    ? await taskShareAccess(s,actorId,scope,write) ??
      (task.projectId && await projectShareAccess(s,actorId,task.projectId,task.workspaceId) ? 'view' : null)
    : null;
  if (!member && !grant && !legacy) throw noAccess();
  const permissions = taskCollaborationPermissions(scope,actorId,{workspaceType:workspace.type,memberRole:member,project,assigned,grantRole:grant});
  const canEdit = permissions.canEdit || legacy === 'edit';
  const canManageStructure = permissions.canManageStructure || legacy === 'edit';
  const canClaim = Boolean(member && project?.memberIds?.includes(actorId) && grant !== 'edit');
  if (access === 'advisor-details') {
    if (!project || !task.advisorCreated || task.creatorId !== actorId ||
        !await hasCollaborationProjectGrant(s,actorId,task.workspaceId,project.id,Boolean(member),['advisor'])) {
      throw new ApiError(403,'ที่ปรึกษาแก้ไขรายละเอียดได้เฉพาะงานที่ตนสร้าง');
    }
  } else if (!canEdit && access !== 'read' && !(access === 'board' && canClaim)) throw new ApiError(403,'คุณมีสิทธิ์ดูงานนี้เท่านั้น');
  if (!member && write && (access === 'advisor-details' || grant === 'edit' && legacy !== 'edit')) {
    await rows(s,'workspaces').updateOne({_id:task.workspaceId,type:'group'},{$inc:{mutationVersion:1}},opt(s));
  }
  return {...task,...permissions,role:member ?? 'guest',shared:!member,canEdit,canManageStructure,canClaim,team} as AuthorizedTask;
}

type AuthorizedTask = Record<string,any> & {
  id:string; workspaceId:string; projectId:string | null; parentId:string | null; title:string;
  version:number; description?:string; descriptionHtml?:string | null;
  status:Status; workflow:Plan['workflow']; requiresTest:number; shared:boolean; canEdit:boolean;
  canManageStructure:boolean; canClaim:boolean; canApprove:boolean; canDelete:boolean; team:boolean;
  workAccessRootId?:string; workPolicy?:WorkPolicy;
};

function requireTaskStructure(task: { canManageStructure: boolean }) {
  if (!task.canManageStructure) throw new ApiError(403,'คุณไม่มีสิทธิ์จัดการโครงสร้างของงานนี้');
}

function checkGuestFields(input:Input) {
  if ((input.workspaceId != null && input.workspaceId !== '') ||
      (input.projectId != null && input.projectId !== '') ||
      (input.assigneeIds !== undefined && (!Array.isArray(input.assigneeIds) || input.assigneeIds.length))) {
    throw new ApiError(403,'ผู้รับเชิญไม่มีสิทธิ์เปลี่ยนพื้นที่ โปรเจกต์ หรือผู้รับผิดชอบ');
  }
}

function eventDocument(taskId:string, authorId:string | null, body:string) {
  const id = randomUUID();
  return {_id:id,id,taskId,authorId,body,createdAt:new Date().toISOString(),seq:seq()};
}

export async function recordEvent(s:Store, taskId:string, actorId:string | null, body:string) {
  const event = eventDocument(taskId,actorId,body);
  await rows(s,'history').insertOne(event,opt(s));
  return event.id;
}

async function recordTransition(s:Store,eventId:string,fromStatus:Status,toStatus:Status,decision:Review | null) {
  await rows(s,'task_transitions').insertOne({_id:eventId,eventId,fromStatus,toStatus,reviewPart:decision?.part ?? null,
    reviewNote:decision?.note ?? null},opt(s));
}

async function recalculateAncestors(s:Store, workspaceId:string, id:string | null, structureChanged = false) {
  if (!id) return;
  const tasks = rows(s,'tasks');
  const active = await tasks.find({workspaceId,deletedBatch:null},{
    ...opt(s),projection:{_id:0,id:1,parentId:1,status:1,manualStatus:1}
  }).toArray();
  const byId = new Map(active.map(task => [task.id,task]));
  const children = new Map<string, typeof active>();
  for (const task of active) {
    if (!children.has(task.parentId)) children.set(task.parentId,[]);
    children.get(task.parentId).push(task);
  }
  const updates = [];
  const events:ReturnType<typeof eventDocument>[] = [];
  const transitions = [];
  while (id) {
    const task = byId.get(id);
    if (!task) break;
    if (!task.parentId) {
      if (structureChanged) updates.push({updateOne:{filter:{_id:id},update:{$inc:{version:1}}}});
      break;
    }
    const activeChildren = children.get(id) ?? [];
    const manual = activeChildren.length && terminal.has(task.manualStatus) ? 'doing' : task.manualStatus;
    const status = derivedStatus(activeChildren,manual);
    if (status === task.status && !structureChanged && manual === task.manualStatus) break;
    updates.push({updateOne:{filter:{_id:id},update:{$set:{status,manualStatus:manual},$inc:{version:1}}}});
    if (status !== task.status) {
      const label = status === 'mixed' ? statusLabel.mixed + ' (ผลลัพธ์ผสม)' : statusLabel[status];
      const event = eventDocument(id,null,`อัปเดตสถานะตามงานย่อยเป็น “${label}”`);
      events.push(event);
      transitions.push({_id:event.id,eventId:event.id,fromStatus:task.status,toStatus:status,reviewPart:null,reviewNote:null});
    }
    task.status = status;
    id = task.parentId;
  }
  if (updates.length) await tasks.bulkWrite(updates,opt(s));
  if (events.length) {
    await rows(s,'history').insertMany(events,opt(s));
    await rows(s,'task_transitions').insertMany(transitions,opt(s));
  }
}

function requireAdvisorFields(input:Input, edit = false) {
  const fields = ['title','description','descriptionHtml',...(edit ? ['version','expectedField'] : [])];
  if (Object.keys(input).some(key=>!fields.includes(key))) {
    throw new ApiError(403,'ที่ปรึกษาระบุได้เฉพาะชื่องานและรายละเอียด');
  }
}

export async function createTask(s:Store, actorId:string, input:Input, options:{demoSeed?:boolean; advisorProjectId?:string} = {}) {
  const advisor = options.advisorProjectId !== undefined;
  if (advisor) {
    requireAdvisorFields(input);
    const project = await rows(s,'projects').findOne({_id:idField(options.advisorProjectId)},opt(s));
    if (!project) throw noAccess();
    const workspace = await rows(s,'workspaces').updateOne({_id:project.workspaceId,type:'group'},{$inc:{mutationVersion:1}},opt(s));
    if (!workspace.matchedCount || !await hasCollaborationProjectGrant(s,actorId,project.workspaceId,project.id,
      Boolean(await memberRole(s,actorId,project.workspaceId)),['advisor'])) throw noAccess();
    input = {...input,projectId:project.id,workspaceId:project.workspaceId};
  }
  const parent = input.parentId ? await getTask(s,actorId,input.parentId,false,'child') : null;
  if (parent && !parent.workAccessRootId) requireTaskStructure(parent);
  if (parent?.shared) checkGuestFields(input);
  const workspaceId = parent?.shared ? parent.workspaceId : idField(input.workspaceId ?? parent?.workspaceId);
  const role = advisor ? undefined : parent?.role ?? await workspaceRole(s,actorId,workspaceId,true);
  if (parent && workspaceId !== parent.workspaceId) throw noAccess();
  const project = await checkedProject(s,workspaceId,input.projectId || parent?.projectId);
  const projectId = project?.id ?? null;
  if (parent && projectId !== parent.projectId) throw new ApiError(400,'งานย่อยต้องอยู่ในโปรเจกต์เดียวกับงานแม่');
  const consentRequired = !advisor && !options.demoSeed && !parent?.shared && !parent?.workAccessRootId && await teamWorkspace(s,workspaceId);
  if (!parent && project && consentRequired && !canCreateProjectTask(project,actorId,role)) {
    throw new ApiError(403,'คุณไม่มีสิทธิ์สร้างงานในโปรเจกต์นี้');
  }
  const source = parent ?? project ?? basePlan;
  const plan = resolvePlan(input,{workflow:source.workflow,requiresTest:source.requiresTest});
  if (parent && (plan.workflow !== parent.workflow || plan.requiresTest !== Boolean(parent.requiresTest))) throw new ApiError(400,'กระบวนการของงานย่อยต้องตรงกับงานแม่');
  const fields = validateFields({description:'',status:'todo',priority:'normal',blocked:false,startDate:'',dueDate:'',...input});
  if (!fields.title) throw new ApiError(400,'กรุณากรอกชื่องาน');
  if (!options.demoSeed && fields.status !== 'todo') throw new ApiError(400,'งานใหม่ต้องเริ่มที่รอดำเนินการ');
  validateRange(fields);
  const selected = parent?.shared ? [] : parent?.workAccessRootId ? await checkedWorkPeople(s,parent,input.assigneeIds ?? []) :
    await checkedAssignees(s,workspaceId,input.assigneeIds ?? [],consentRequired ? null : project);
  const ids = consentRequired ? selected.filter(userId=>userId === actorId) : selected;
  const boardColumn = input.boardColumn;
  if (boardColumn !== undefined && !parent?.board?.columns?.some(column => column.id === boardColumn)) {
    throw new ApiError(400,'ไม่พบคอลัมน์ของงานแม่');
  }
  const id = randomUUID();
  const [taskKey] = await allocateTaskKeys(s,project && {id:project.id,name:project.name},1);
  await rows(s,'tasks').insertOne({_id:id,id,taskKey,seq:seq(),workspaceId,projectId,parentId:parent?.id ?? null,creatorId:actorId,...fields,
    manualStatus:fields.status,workflow:plan.workflow,requiresTest:Number(plan.requiresTest),version:1,
    deletedBatch:null,deletedRoot:null,deletedAt:null,expiresAt:null,
    ...(parent?.workAccessRootId ? {workAccessRootId:parent.workAccessRootId} : {}),
    ...(advisor ? {advisorCreated:true} : {}),
    ...(boardColumn === undefined ? {} : {boardPlacement:{column:boardColumn}})},opt(s));
  await setAssignees(s,id,ids);
  for (const userId of consentRequired ? selected.filter(userId=>userId !== actorId) : []) {
    await queueCollaborationForMember(s,actorId,'task',id,userId,'responsible');
  }
  await recordEvent(s,id,actorId,'สร้างงาน');
  if (!options.demoSeed) await recordWorkAudit(s,{id,projectId,workspaceId,parentId:parent?.id,title:fields.title,workAccessRootId:parent?.workAccessRootId},actorId,'create',{},
    {title:fields.title,status:fields.status,assigneeIds:ids});
  await recordTaskActivity(s,id,actorId,ids,{kind:'assigned'});
  if (input.folderId !== undefined && input.folderId !== null) await setTaskFolder(s,actorId,id,input.folderId);
  await recalculateAncestors(s,workspaceId,parent?.id,true);
  await updateProjectActivity(s,projectId,true);
  return id;
}

// Include separately deleted branches when propagating project and workflow metadata.
async function descendantIds(s:Store, workspaceId:string, root:string) {
  const ids:string[] = [];
  const edges = await rows(s,'tasks').find({workspaceId},{...opt(s),projection:{_id:0,id:1,parentId:1}}).toArray();
  const children = new Map<string,string[]>();
  for (const {parentId,id} of edges) {
    if (!children.has(parentId)) children.set(parentId,[]);
    children.get(parentId).push(id);
  }
  const stack = [root];
  while (stack.length) {
    for (const child of children.get(stack.pop()) ?? []) {
      ids.push(child);
      stack.push(child);
    }
  }
  return ids;
}

type Task = Awaited<ReturnType<typeof getTask>>;
function requireTeamStatusAuthority(task:Task, target:unknown) {
  if (!task.team || !task.projectId || !target || target === task.status) return;
  if (task.status === 'approval' && !task.canApprove) {
    throw new ApiError(403,'เฉพาะเจ้าของทีม หัวหน้าทีม หรือผู้จัดการโปรเจกต์เท่านั้นที่อนุมัติงานได้');
  }
  if (!task.canManageStructure && (isDecisionStage(task.status) || target === 'cancelled' || target === 'closed')) {
    throw new ApiError(403,'เฉพาะผู้ดูแลงานหรือผู้จัดการโปรเจกต์เท่านั้นที่ตัดสินใจขั้นตอนนี้ได้');
  }
}

async function planChange(s:Store, actorId:string, task:Task, input:Input):Promise<Plan | null> {
  if (input.workflow === undefined && input.requiresTest === undefined) return null;
  const plan = resolvePlan(input,task);
  if (plan.workflow === task.workflow && plan.requiresTest === Boolean(task.requiresTest)) return null;
  if (task.shared) throw new ApiError(403,'ผู้รับเชิญไม่มีสิทธิ์แก้ไขกระบวนการของงาน');
  if (task.role !== 'owner' && task.creatorId !== actorId) throw new ApiError(403,'เฉพาะเจ้าของพื้นที่หรือผู้สร้างงานที่แก้ไขกระบวนการได้');
  if (task.parentId) throw new ApiError(409,'งานย่อยใช้กระบวนการที่กำหนดจากงานแม่');
  if (task.status !== 'todo' || await rows(s,'tasks').findOne({
    _id:{$in:await descendantIds(s,task.workspaceId,task.id)},status:{$ne:'todo'}
  },opt(s))) throw new ApiError(409,'เปลี่ยนกระบวนการได้เมื่องานนี้และงานย่อยทั้งหมดยังรอดำเนินการ');
  return plan;
}

async function transitionDecision(s:Store, task:Task, plan:Plan, target:Status | undefined, input:Input):Promise<Review | null> {
  const rejection = target === 'rework' && isDecisionStage(task.status);
  if (!rejection && ('reviewPart' in input || 'reviewNote' in input)) throw new ApiError(400,'รายละเอียดการส่งกลับใช้เฉพาะเมื่อส่งงานกลับไปแก้ไข');
  if (!target || target === task.status) return null;
  requireTeamStatusAuthority(task,target);
  if (task.parentId && await rows(s,'tasks').findOne({parentId:task.id,deletedBatch:null},opt(s))) {
    throw new ApiError(409,'สถานะงานย่อยที่มีงานแตกออกไปอัปเดตตามงานด้านใน');
  }
  if (terminal.has(task.status)) {
    if (target === 'todo') return null;
    throw new ApiError(409,'กรุณาเปิดงานกลับไปที่รอดำเนินการก่อน');
  }
  if (target === 'cancelled' || target === 'closed') return null;
  if (task.status === 'approval' && !task.canApprove) throw new ApiError(403,'การอนุมัติหรือส่งกลับจากขั้นอนุมัติต้องดำเนินการโดยผู้ดูแลที่มีสิทธิ์');
  if (rejection) return {stage:task.status,part:stringField(input.reviewPart,'ส่วนที่ต้องแก้ไข',200,true),
    note:stringField(input.reviewNote,'คำอธิบายที่ต้องแก้ไข',4000,true)};
  if (target !== nextStatus({...plan,status:task.status})) throw new ApiError(409,'ไม่สามารถข้ามขั้นตอนของกระบวนการนี้ได้');
  return null;
}

async function propagate(s:Store, task:Task, actorId:string, fields:Input, message:string) {
  const ids = await descendantIds(s,task.workspaceId,task.id);
  if (!ids.length) return;
  await rows(s,'tasks').updateMany({_id:{$in:ids}},{$set:fields,$inc:{version:1}},opt(s));
  await rows(s,'history').insertMany(ids.map(id => eventDocument(id,actorId,message)),opt(s));
}

export async function editTask(s:Store, actorId:string, id:string, input:Input, undoOf:string | null = null, fromMainBoard = false, advisorDetails = false) {
  if (advisorDetails) requireAdvisorFields(input,true);
  const task = await getTask(s,actorId,id,false,advisorDetails ? 'advisor-details' : fromMainBoard ? 'board' : 'write');
  if (input.expectedField === undefined) checkVersion(task,input.version);
  if (fromMainBoard && (task.parentId || task.shared)) throw noAccess();
  if (fromMainBoard && !task.canManageStructure && !task.canClaim) requireTaskStructure(task);
  if (fromMainBoard) requireTeamStatusAuthority(task,input.status);
  if (task.shared) {
    checkGuestFields(input);
    if (input.parentId != null) throw new ApiError(403,'ผู้รับเชิญไม่มีสิทธิ์เปลี่ยนงานแม่');
  } else if (('parentId' in input && input.parentId !== task.parentId) || ('workspaceId' in input && input.workspaceId !== task.workspaceId)) {
    throw new ApiError(400,'ยังไม่รองรับการเปลี่ยนงานแม่หรือย้ายพื้นที่');
  }
  if (!task.shared && input.assigneeIds !== undefined) requireTaskStructure(task);
  const { descriptionHtml, ...fields } = validateFields(input);
  if (input.expectedField !== undefined) checkTaskFieldExpectation(task,input,{...fields,descriptionHtml});
  const staleDateEdit = input.expectedField !== undefined && task.version !== input.version && ('startDate' in fields || 'dueDate' in fields);
  validateRange({...task,...fields}, staleDateEdit);
  if (fields.status) await requireProjectPredecessors(s,{id:task.id,projectId:task.projectId,workspaceId:task.workspaceId,
    parentId:task.parentId,status:task.status,shared:task.shared,actorId},fields.status);
  const plan = await planChange(s,actorId,task,input);
  const decision = fromMainBoard ? null : await transitionDecision(s,task,plan ?? resolvePlan({},task),fields.status,input);
  if (!task.shared && 'projectId' in input) {
    const project = await checkedProject(s,task.workspaceId,input.projectId);
    fields.projectId = project?.id ?? null;
    if (task.parentId && task.projectId !== fields.projectId) throw new ApiError(400,'โปรเจกต์ของงานย่อยอิงตามงานแม่');
    if ((task.projectId ?? null) !== fields.projectId) {
      requireTaskStructure(task);
      if (task.team && project && !['owner','manager'].includes(task.role) && !projectManagementAccess(project,actorId,task.role).canManage) {
        throw new ApiError(403,'คุณไม่มีสิทธิ์ย้ายงานเข้าโปรเจกต์นี้');
      }
      if (fields.status) await requireProjectPredecessors(s,{id:task.id,projectId:fields.projectId,
        workspaceId:task.workspaceId,parentId:task.parentId,status:task.status,shared:task.shared,actorId},fields.status);
    }
  }
  const formattingChanged = descriptionHtml !== undefined && descriptionHtml !== (task.descriptionHtml ?? null);
  const changes = Object.entries(fields).filter(([key,value]) => task[key] !== value || (key === 'description' && formattingChanged));
  const assignOnMove = (fromMainBoard || input.boardMove === true) && fields.status && fields.status!==task.status
    && (task.canManageStructure || task.canClaim)
    && await confirmBoardResponsibility(s,actorId,task,input.confirmResponsibility);
  const labels:string[] = [];
  let newAssignees:string[] = [];
  let oldAssigneeIds:string[] | undefined;
  let currentAssigneeIds:string[] | undefined;
  const updates:Input = formattingChanged ? { descriptionHtml } : {};
  if (plan) {
    const label = `${workflowNames[plan.workflow]}${plan.requiresTest ? ' พร้อมขั้นทดสอบ' : ''}`;
    const stored = {workflow:plan.workflow,requiresTest:Number(plan.requiresTest)};
    Object.assign(updates,stored);
    await propagate(s,task,actorId,stored,`เปลี่ยนกระบวนการตามงานแม่เป็น ${label}`);
    labels.push(`กระบวนการเป็น ${label}`);
  }
  if (!task.shared && (input.assigneeIds !== undefined || fields.projectId !== undefined && fields.projectId!==task.projectId)) {
    const existing = await rows(s,'assignments').find({taskId:id},opt(s)).sort({userId:1}).toArray();
    const project = await checkedProject(s,task.workspaceId,fields.projectId===undefined ? task.projectId : fields.projectId);
    const consentRequired = !task.workAccessRootId && await teamWorkspace(s,task.workspaceId);
    const previousIds:string[] = existing.map(row=>row.userId);
    oldAssigneeIds = previousIds;
    const previous = new Set(previousIds);
    const requested = input.assigneeIds === undefined ? previousIds : input.assigneeIds;
    const selected = task.workAccessRootId ? await checkedWorkPeople(s,task,requested) :
      await checkedAssignees(s,task.workspaceId,requested,consentRequired && fields.projectId === undefined ? null : project);
    if (consentRequired) {
      for (const userId of previousIds.filter(userId=>!selected.includes(userId))) {
        await closeCollaborationGrants(s,{workspaceId:task.workspaceId,scopeType:'task',scopeId:id,recipientId:userId,roles:['responsible']},actorId);
      }
      for (const userId of selected.filter(userId=>userId !== actorId && !previous.has(userId))) {
        if (fields.projectId !== undefined && fields.projectId !== task.projectId) {
          throw new ApiError(409,'ย้ายงานก่อนส่งคำเชิญให้ผู้รับผิดชอบคนใหม่');
        }
        await queueCollaborationForMember(s,actorId,'task',id,userId,'responsible');
      }
    }
    const ids = consentRequired ? selected.filter(userId=>userId === actorId || previous.has(userId)) : selected;
    currentAssigneeIds = ids;
    if (JSON.stringify(ids) !== JSON.stringify(previousIds)) {
      newAssignees = ids.filter(userId => !previous.has(userId));
      await setAssignees(s,id,ids);
      labels.push('ผู้รับผิดชอบ');
    }
  }
  for (const [key,value] of changes) {
    updates[key] = value;
    if (key === 'status') {
      updates.manualStatus = value;
      labels.push(`สถานะจาก “${statusLabel[task.status]}” เป็น “${statusLabel[value]}”`);
    } else {
      if (key === 'projectId') {
        const project = await checkedProject(s,task.workspaceId,value);
        const descendants = await descendantIds(s,task.workspaceId,id);
        const scopeIds = [id,...descendants];
        await removeInvitedTaskAssignees(s,task.workspaceId,scopeIds);
        await closeCollaborationGrants(s,{workspaceId:task.workspaceId,scopeType:'task',scopeIds},actorId);
        if (project) {
          const conflicting = await rows(s,'assignments').findOne({taskId:{$in:descendants},userId:{$nin:project.memberIds ?? []}},opt(s));
          if (conflicting) throw new ApiError(400,'เพิ่มผู้รับผิดชอบของงานย่อยเป็นสมาชิกโปรเจกต์ปลายทางก่อนย้าย');
        }
        await propagate(s,task,actorId,{projectId:value},'ย้ายโปรเจกต์ตามงานแม่');
      }
      labels.push(fieldLabels[key]);
    }
  }
  if (!labels.length) return;
  const mutation = Object.keys(updates).length ? {$set:updates,$inc:{version:1},
    ...(fields.status && fields.status !== task.status ? {$unset:{boardPlacement:''}} : {})} : {$inc:{version:1}};
  const result = await rows(s,'tasks').updateOne({_id:id,version:task.version},mutation,opt(s));
  if (!result.matchedCount) throw new ApiError(409,'งานมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุดก่อนลองอีกครั้ง');
  if (assignOnMove) {
    const assigned = await addAssignee(s,id,actorId);
    if (assigned && !labels.includes('ผู้รับผิดชอบ')) labels.push('ผู้รับผิดชอบ');
    if (assigned && (task.projectId || fields.projectId)) {
      currentAssigneeIds = await rows(s,'assignments').distinct('userId',{taskId:id},opt(s));
      oldAssigneeIds ??= currentAssigneeIds.filter(userId=>userId !== actorId);
    }
  }
  const eventId = await recordEvent(s,id,actorId,(undoOf ? 'ย้อนคืน' : 'แก้ไข') + labels.join(', '));
  const beforeAudit:AuditValues = {}, afterAudit:AuditValues = {};
  for (const key of ['title','status','priority','blocked','startDate','dueDate','projectId','workflow','requiresTest']) {
    if (!(key in updates)) continue;
    const value = updates[key];
    beforeAudit[key] = task[key] ?? null;
    afterAudit[key] = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;
  }
  if (labels.includes('ผู้รับผิดชอบ') && oldAssigneeIds && currentAssigneeIds) {
    beforeAudit.assigneeIds = oldAssigneeIds;
    afterAudit.assigneeIds = currentAssigneeIds;
  }
  if (formattingChanged || 'description' in updates) afterAudit.detailsEdited = true;
  const moved = 'projectId' in afterAudit;
  await recordWorkAudit(s,task,actorId,moved ? 'move' : 'update',beforeAudit,afterAudit);
  if (moved && fields.projectId) await recordWorkAudit(s,{...task,projectId:fields.projectId},actorId,'move',beforeAudit,afterAudit);
  const revisions = changes.filter(([key]) => reversibleFields.has(key)).map(([field,value]) => ({
    _id:composite(eventId,field),eventId,field,beforeValue:JSON.stringify(fieldValue(field,task[field],task.descriptionHtml)),
    afterValue:JSON.stringify(fieldValue(field,value,descriptionHtml)),undoOf
  }));
  if (revisions.length) await rows(s,'history_changes').insertMany(revisions,opt(s));
  const statusChanged = fields.status && fields.status !== task.status;
  if (statusChanged) {
    await recordTransition(s,eventId,task.status,fields.status,decision);
    await recalculateAncestors(s,task.workspaceId,task.parentId);
  }
  await recordTaskActivity(s,id,actorId,newAssignees,{kind:'assigned'});
  const deadlineChanged = fields.dueDate !== undefined && fields.dueDate !== task.dueDate;
  if (statusChanged || deadlineChanged) {
    const recipients = await taskParticipants(s,id,task.creatorId,task.workContributions);
    await recordTaskActivity(s,id,actorId,recipients,{
      kind:'changed',historyId:eventId,
      ...(statusChanged ? {status:{from:task.status,to:fields.status}} : {}),
      ...(deadlineChanged ? {deadline:{from:task.dueDate ?? '',to:fields.dueDate}} : {}),
    });
  }
  await updateProjectActivity(s,task.projectId,Boolean(statusChanged || moved));
  if (moved) await updateProjectActivity(s,fields.projectId,true);
}

export async function moveTaskCard(s:Store, actorId:string, id:string, input:Input) {
  const card = await getTask(s,actorId,id,false,'write');
  checkVersion(card,input.version);
  requireTaskStructure(card);
  if (card.shared || !card.projectId || !card.parentId) throw noAccess();
  const source = await getTask(s,actorId,card.parentId,false,'write');
  const destination = await getTask(s,actorId,idField(input.parentId),false,'write');
  requireTaskStructure(source);
  requireTaskStructure(destination);
  if (source.parentId || destination.parentId || destination.shared || destination.workspaceId !== card.workspaceId ||
    destination.projectId !== card.projectId) throw new ApiError(400,'เลือกงานหลักปลายทางในโปรเจกต์เดียวกัน');
  if (source.id === destination.id) return {ok:true};
  if (destination.workflow !== card.workflow || Boolean(destination.requiresTest) !== Boolean(card.requiresTest)) {
    throw new ApiError(409,'กระบวนการของการ์ดต้องตรงกับงานหลักปลายทาง');
  }
  await requireProjectPredecessors(s,{id:card.id,workspaceId:card.workspaceId,projectId:card.projectId,parentId:destination.id,status:'todo',actorId},card.status);
  const collection = rows(s,'tasks');
  const moved = await collection.updateOne({_id:id,parentId:source.id,version:card.version},
    {$set:{parentId:destination.id},$unset:{boardPlacement:''},$inc:{version:1}},opt(s));
  if (!moved.matchedCount) throw new ApiError(409,'ตำแหน่งการ์ดเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  if (source.workAccessRootId || destination.workAccessRootId) {
    const ids = [id,...await descendantIds(s,card.workspaceId,id)];
    const scope = {_id:{$in:ids},workspaceId:card.workspaceId};
    await closeCollaborationGrants(s,{workspaceId:card.workspaceId,scopeType:'task',scopeIds:ids},actorId);
    if (destination.workAccessRootId) {
      const allowed = [...await allowedWorkPeople(s,card.workspaceId,destination.workPolicy)];
      await s.db.collection<WorkAccessFields>('tasks').updateMany(scope,{$set:{workAccessRootId:destination.workAccessRootId},
        $pull:{workContributions:{userId:{$nin:allowed}}},$inc:{version:1}},opt(s));
      await rows(s,'assignments').deleteMany({taskId:{$in:ids},userId:{$nin:allowed}},opt(s));
      await rows(s,'task_shares').deleteMany({taskId:{$in:ids}},opt(s));
      await rows(s,'task_invite_codes').deleteMany({taskId:{$in:ids}},opt(s));
      await rows(s,'project_audit').updateMany({projectId:card.projectId,workspaceId:card.workspaceId,
        entityId:{$in:ids},workRootId:{$exists:false}},{$set:{workRootId:destination.workAccessRootId}},opt(s));
    } else {
      await collection.updateMany(scope,{$unset:{workAccessRootId:'',workContributions:''},$inc:{version:1}},opt(s));
    }
    await recordEvent(s,id,actorId,'ย้ายการ์ดไปยังงานหลักอื่น');
    await recordWorkAudit(s,{...card,workAccessRootId:destination.workAccessRootId ?? source.workAccessRootId},actorId,'move',{},{});
  } else {
    await closeCollaborationGrants(s,{workspaceId:card.workspaceId,scopeType:'task',scopeId:id},actorId);
    await recordEvent(s,id,actorId,`ย้ายการ์ดจาก “${source.title}” ไป “${destination.title}”`);
    await recordWorkAudit(s,card,actorId,'move',{parent:source.title},{parent:destination.title});
  }
  await recalculateAncestors(s,card.workspaceId,source.id,true);
  await recalculateAncestors(s,card.workspaceId,destination.id,true);
  await updateProjectActivity(s,card.projectId,true);
  return {ok:true};
}

export async function editTaskBoard(s:Store, actorId:string, parentId:string, input:Input) {
  const parent = await getTask(s,actorId,parentId,false,'board');
  const board:TaskBoard = parent.board ?? {};
  const columns = board.columns ?? [];
  const collection = rows(s,'tasks');
  const columnId = input.columnId;
  const statusColumn = statusOrder.find(status => status === columnId);
  const customColumn = columns.find(column => column.id === columnId);
  const visible = taskBoardColumnIds(board);
  const activeCards = () => collection.find<{id:string;title:string;creatorId:string;status:Status;boardPlacement?:BoardPlacement;workAccessRootId?:string;workContributions?:WorkContribution[]}>(
    {parentId:parent.id,deletedBatch:null},opt(s)).sort({seq:1,_id:1}).toArray();
  const inColumn = (cards:Awaited<ReturnType<typeof activeCards>>,id:string) => cards
    .filter(card=>taskBoardColumn(card,visible)===id)
    .sort((a,b)=>(a.boardPlacement?.rank ?? Infinity)-(b.boardPlacement?.rank ?? Infinity));
  const saveOrder = async (cards:Awaited<ReturnType<typeof activeCards>>,column:string) => {
    await collection.bulkWrite(cards.map((card,rank)=>({updateOne:{filter:{_id:card.id},
      update:{$set:{boardPlacement:{column,rank}}}}})),opt(s));
  };
  const requireCardMove = async (id:string, crossColumn:boolean) => {
    if (!parent.workAccessRootId && (!parent.team || !parent.projectId || parent.shared)) return requireTaskStructure(parent);
    const task = await getTask(s,actorId,id,false,'board');
    if (!(crossColumn && task.canClaim)) requireTaskStructure(task);
    if (crossColumn && statusColumn) requireTeamStatusAuthority(task,statusColumn);
  };
  if (input.action === 'delete') {
    requireTaskStructure(parent);
    if (typeof columnId !== 'string' || !visible.includes(columnId)) throw new ApiError(404,'ไม่พบคอลัมน์');
    if (visible.length <= 1) throw new ApiError(400,'บอร์ดต้องมีอย่างน้อยหนึ่งคอลัมน์');
    const cards = await activeCards();
    const source = inColumn(cards,columnId);
    const destination = visible.find(id=>id===input.destinationId && id!==columnId);
    if (source.length && !destination) throw new ApiError(400,'กรุณาเลือกคอลัมน์ปลายทางสำหรับการ์ด');
    if (statusColumn) board.hiddenStatuses = [...(board.hiddenStatuses ?? []),statusColumn];
    else board.columns = columns.filter(column=>column.id!==columnId);
    await collection.updateOne({_id:parent.id},{$set:{board}},opt(s));
    if (source.length && destination) await saveOrder([...inColumn(cards,destination),...source],destination);
    await collection.updateMany({parentId:parent.id,'boardPlacement.column':columnId},{$unset:{boardPlacement:''}},opt(s));
    await updateProjectActivity(s,parent.projectId);
    return;
  }
  if (input.action === 'add' || input.action === 'rename') {
    requireTaskStructure(parent);
    const title = stringField(input.title,'ชื่อคอลัมน์',80,true);
    if (input.action === 'add') {
      if (columns.length >= 30) throw new ApiError(400,'เพิ่มได้สูงสุด 30 คอลัมน์');
      board.columns = [...columns,{id:randomUUID(),title}];
    } else if (statusColumn) {
      board.names = {...board.names,[statusColumn]:title};
    } else if (customColumn) {
      board.columns = columns.map(column => column.id === customColumn.id ? {...column,title} : column);
    } else throw new ApiError(404,'ไม่พบคอลัมน์');
    await collection.updateOne({_id:parent.id},{$set:{board}},opt(s));
    await updateProjectActivity(s,parent.projectId);
    return;
  }
  const moveCardStatusAndHistory = async (task:Awaited<ReturnType<typeof activeCards>>[number], targetColumn:string, assignOnMove:boolean) => {
    await requireProjectPredecessors(s,{id:task.id,parentId:parent.id,projectId:parent.projectId,
      workspaceId:parent.workspaceId,status:task.status,shared:parent.shared,actorId},statusColumn);
    const hasChildren = statusColumn && await collection.findOne({parentId:task.id,deletedBatch:null},opt(s));
    // Placement drives this board. A standard lane also updates a leaf task's status in the rest of MeTeam.
    const statusChanged = Boolean(statusColumn && statusColumn !== task.status && !hasChildren);
    await collection.updateOne({_id:task.id},{
      ...(statusChanged ? {$set:{status:statusColumn,manualStatus:statusColumn}} : {}),$inc:{version:1}
    },opt(s));
    const assigned = assignOnMove && await addAssignee(s,task.id,actorId);
    const title = board.names?.[targetColumn] ?? customColumn?.title ?? statusLabel[statusColumn];
    const eventId = await recordEvent(s,task.id,actorId,`ย้ายไปคอลัมน์ “${title}”${assigned ? ' และเพิ่มผู้รับผิดชอบ' : ''}`);
    const oldColumn = taskBoardColumn(task,visible);
    const previousTitle = board.names?.[oldColumn] ?? columns.find(column=>column.id === oldColumn)?.title ?? statusLabel[oldColumn];
    await recordWorkAudit(s,{...task,workspaceId:parent.workspaceId,projectId:parent.projectId,parentId,title:task.title},actorId,
      'move',{column:previousTitle,status:task.status},{column:title,status:statusChanged ? statusColumn : task.status});
    if (statusChanged && statusColumn) {
      await recordTransition(s,eventId,task.status,statusColumn,null);
      const recipients = await taskParticipants(s,task.id,task.creatorId,task.workContributions);
      await recordTaskActivity(s,task.id,actorId,recipients,{kind:'changed',historyId:eventId,status:{from:task.status,to:statusColumn}});
    }
    return statusChanged;
  };
  if (input.action === 'move') {
    if (typeof columnId !== 'string' || !visible.includes(columnId)) throw new ApiError(400,'ตำแหน่งการ์ดไม่ถูกต้อง');
    const sourceColumnId = input.sourceColumnId;
    if (typeof sourceColumnId !== 'string' || !visible.includes(sourceColumnId) || sourceColumnId === columnId) {
      throw new ApiError(400,'กรุณาเลือกคอลัมน์ปลายทางสำหรับการ์ด');
    }
    if (!Array.isArray(input.taskIds) || !input.taskIds.length) throw new ApiError(400,'กรุณาเลือกงานที่ต้องการย้าย');
    const requestedIds = [...new Set(input.taskIds.map(id => idField(id)))];
    const siblings = await activeCards();
    const byId = new Map(siblings.map(item => [item.id, item]));
    const requestedSet = new Set(requestedIds);
    for (const id of requestedIds) {
      const card = byId.get(id);
      if (!card) throw noAccess();
      if (taskBoardColumn(card,visible) !== sourceColumnId) throw new ApiError(409,'การ์ดย้ายไปแล้ว กรุณาลองอีกครั้ง');
    }
    const sourceCards = inColumn(siblings,sourceColumnId);
    const selected = sourceCards.filter(card => requestedSet.has(card.id));
    const remaining = sourceCards.filter(card => !requestedSet.has(card.id));
    const assignMap = new Map<string,boolean>();
    for (const card of selected) {
      await requireCardMove(card.id,true);
      const assign = await confirmBoardResponsibility(s,actorId,{
        id:card.id,workspaceId:parent.workspaceId,projectId:parent.projectId,shared:parent.shared,workAccessRootId:card.workAccessRootId,
      },input.confirmResponsibility);
      assignMap.set(card.id, assign);
    }
    const destinationLane = [...inColumn(siblings,columnId).filter(card => !requestedSet.has(card.id)), ...selected];
    await collection.updateOne({_id:parent.id},{$inc:{boardRevision:1}},opt(s));
    await saveOrder(destinationLane,columnId);
    if (remaining.length) await saveOrder(remaining,sourceColumnId);
    let anyStatusChanged = false;
    for (const card of selected) {
      if (await moveCardStatusAndHistory(card, columnId, Boolean(assignMap.get(card.id)))) anyStatusChanged = true;
    }
    if (anyStatusChanged) await recalculateAncestors(s,parent.workspaceId,parent.id);
    await updateProjectActivity(s,parent.projectId,anyStatusChanged);
    return;
  }
  if (input.action !== 'place' || typeof columnId !== 'string' || !visible.includes(columnId)) throw new ApiError(400,'ตำแหน่งการ์ดไม่ถูกต้อง');
  const taskId = idField(input.taskId);
  const siblings = await activeCards();
  const task = siblings.find(item => item.id === taskId);
  if (!task) throw noAccess();
  const fromColumn = taskBoardColumn(task,visible);
  await requireCardMove(taskId,fromColumn !== columnId);
  if (input.sourceColumnId !== undefined && input.sourceColumnId !== fromColumn) {
    throw new ApiError(409,'การ์ดย้ายไปแล้ว กรุณาลองอีกครั้ง');
  }
  const assignOnMove = fromColumn!==columnId && await confirmBoardResponsibility(s,actorId,{
    id:taskId,workspaceId:parent.workspaceId,projectId:parent.projectId,shared:parent.shared,workAccessRootId:task.workAccessRootId,
  },input.confirmResponsibility);
  const lane = inColumn(siblings,columnId).filter(item=>item.id!==taskId);
  const target = lane.findIndex(item => item.id === input.anchorId);
  if (input.anchorId != null && target < 0) throw new ApiError(409,'ตำแหน่งการ์ดเปลี่ยนแล้ว กรุณาลองอีกครั้ง');
  lane.splice(target < 0 ? lane.length : target + Number(input.after === true),0,task);
  await collection.updateOne({_id:parent.id},{$inc:{boardRevision:1}},opt(s));
  await saveOrder(lane,columnId);
  if (fromColumn === columnId) return updateProjectActivity(s,parent.projectId);

  const statusChanged = await moveCardStatusAndHistory(task, columnId, assignOnMove);
  if (statusChanged && statusColumn) await recalculateAncestors(s,parent.workspaceId,parent.id);
  await updateProjectActivity(s,parent.projectId,statusChanged);
}

async function recordBatch(s:Store, batch:string, actorId:string, body:string) {
  const tasks = await rows(s,'tasks').find({deletedBatch:batch},{...opt(s),projection:{id:1}}).toArray();
  if (tasks.length) await rows(s,'history').insertMany(tasks.map(task => eventDocument(task.id,actorId,body)),opt(s));
}

export async function deleteTask(s:Store, actorId:string, id:string, version:unknown) {
  const task = await getTask(s,actorId,id,false,'write');
  if (!canDelete(task)) throw noDelete();
  checkVersion(task,version);
  const batch = randomUUID();
  const now = Date.now();
  const ids = [id,...await descendantIds(s,task.workspaceId,id)];
  await rows(s,'tasks').updateMany({_id:{$in:ids},deletedBatch:null},{$set:{deletedBatch:batch,deletedRoot:id,
    deletedAt:new Date(now).toISOString(),expiresAt:new Date(now+30*86400000).toISOString()},$inc:{version:1}},opt(s));
  await closeCollaborationGrants(s,{workspaceId:task.workspaceId,scopeType:'task',scopeIds:ids,pendingOnly:true},actorId);
  await recordBatch(s,batch,actorId,'ย้ายงานเข้าถังขยะ');
  await recordWorkAudit(s,task,actorId,'delete',{deleted:false},{deleted:true,affectedCount:ids.length});
  await recalculateAncestors(s,task.workspaceId,task.parentId,true);
  await updateProjectActivity(s,task.projectId,true);
}

export async function restoreTask(s:Store, actorId:string, id:string, version:unknown) {
  const task = await getTask(s,actorId,id,true,'write');
  if (!canDelete(task)) throw noDelete();
  checkVersion(task,version);
  if (task.deletedRoot !== id) throw new ApiError(409,'กรุณากู้คืนที่งานหลักของชุดที่ลบ');
  if (task.expiresAt <= new Date().toISOString()) throw new ApiError(410,'เลยกำหนดเวลากู้คืนแล้ว');
  if (task.parentId && !await rows(s,'tasks').findOne({_id:task.parentId,deletedBatch:null},opt(s))) throw new ApiError(409,'กรุณากู้คืนงานแม่ก่อน');
  await recordBatch(s,task.deletedBatch,actorId,'กู้คืนงานจากถังขยะ');
  await recordWorkAudit(s,task,actorId,'restore',{deleted:true},{deleted:false});
  await rows(s,'tasks').updateMany({deletedBatch:task.deletedBatch},{$set:{deletedBatch:null,deletedRoot:null,deletedAt:null,expiresAt:null},$inc:{version:1}},opt(s));
  await recalculateAncestors(s,task.workspaceId,task.parentId,true);
  await updateProjectActivity(s,task.projectId,true);
}

export async function validateComment(s:Store, actorId:string, taskId:string, input:Input, withAttachment:boolean, forWrite = false) {
  const task = await getTask(s,actorId,taskId,false,forWrite ? 'write' : 'edit');
  const source = 'bodyHtml' in input ? stringField(input.bodyHtml,'รูปแบบความคิดเห็น',65536) : null;
  const tagged = task.shared || !source ? [] : commentMentionIds(source).filter(id => id !== actorId);
  const visible = task.workPolicy && tagged.length ? await allowedWorkPeople(s,task.workspaceId,task.workPolicy) : null;
  const selectable = visible ? tagged.filter(id=>visible.has(id)) : tagged;
  const memberIds = selectable.length ? await rows(s,'members').distinct('userId',{
    workspaceId:task.workspaceId,userId:{$in:selectable},
  },opt(s)) : [];
  const people = memberIds.length ? await rows(s,'users').find({_id:{$in:memberIds}},{
    ...opt(s),projection:{name:1},
  }).toArray() : [];
  const rich = source === null ? null : cleanTaskDescription(source,new Map(people.map(person => [person._id,person.name])));
  const body = stringField(rich ? rich.text : input.body ?? '','ความคิดเห็น',4000,!withAttachment && !rich?.hasStructure);
  const bodyHtml = rich && (body || rich.hasStructure) ? rich.html : undefined;
  const parentId = input.parentId ? idField(input.parentId) : null;
  const parent = parentId ? await rows(s,'comments').findOne({_id:parentId,taskId},opt(s)) : null;
  if (parentId && !parent) throw noAccess();
  return {body,bodyHtml,parentId,parentAuthorId:parent?.authorId,projectId:task.projectId,creatorId:task.creatorId,workContributions:task.workContributions,
    mentionIds:rich?.mentionIds ?? []};
}

export async function addComment(s:Store, actorId:string, taskId:string, input:Input,
  {id = randomUUID(), imageName, hasFiles = false}:{id?:string;imageName?:string;hasFiles?:boolean} = {},
) {
  const {body,bodyHtml,parentId,parentAuthorId,projectId,creatorId,workContributions,mentionIds} = await validateComment(s,actorId,taskId,input,Boolean(imageName || hasFiles),true);
  await rows(s,'comments').insertOne({_id:id,id,taskId,authorId:actorId,body,parentId,createdAt:new Date().toISOString(),
    ...(bodyHtml ? {bodyHtml} : {}),imageName:imageName ?? null,seq:seq()},opt(s));
  const recipients = await taskParticipants(s,taskId,creatorId,workContributions);
  const mentioned = new Set(mentionIds);
  await recordTaskActivity(s,taskId,actorId,recipients.filter(userId => userId !== parentAuthorId && !mentioned.has(userId)),{kind:'comment',commentId:id});
  if (parentAuthorId && !mentioned.has(parentAuthorId)) await recordTaskActivity(s,taskId,actorId,[parentAuthorId],{kind:'reply',commentId:id});
  await recordTaskActivity(s,taskId,actorId,mentionIds,{kind:'mention',commentId:id});
  await updateProjectActivity(s,projectId);
  return id;
}

async function historyForTask(s:Store, taskId:string) {
  return rows(s,'history').find({taskId},opt(s)).sort({seq:-1,createdAt:-1,_id:-1}).toArray();
}

async function fieldHistory(s:Store, task:Task, events:Record<string,any>[]) {
  const ids = events.map(row => row.id);
  const changes = await rows(s,'history_changes').find({eventId:{$in:ids}},opt(s)).toArray();
  const order = new Map(ids.map((id,index) => [id,index]));
  changes.sort((a,b) => order.get(a.eventId) - order.get(b.eventId));
  const seen = new Set<string>();
  return changes.map(({eventId,field,beforeValue,afterValue,undoOf}) => {
    const before = JSON.parse(beforeValue), after = JSON.parse(afterValue);
    const start = field === 'startDate' ? before : task.startDate;
    const due = field === 'dueDate' ? before : task.dueDate;
    const current = fieldValue(field,task[field],task.descriptionHtml);
    const canUndo = !seen.has(field) && JSON.stringify(current) === JSON.stringify(after) && (!start || !due || start <= due);
    seen.add(field);
    if (field === 'description') {
      const beforeHtml = before?.html;
      const afterHtml = after?.html;
      return {eventId,field,before:beforeHtml ? before.text : before,after:afterHtml ? after.text : after,
        beforeHtml,afterHtml,canUndo,undoOf};
    }
    return {eventId,field,before,after,canUndo,undoOf};
  });
}

export async function editChecklist(s:Store, actorId:string, taskId:string, input:Input) {
  const task = await getTask(s,actorId,taskId,false,'write');
  if (!task.parentId) throw new ApiError(400,'เพิ่มเช็กลิสต์ได้ในงานย่อย');
  const checklist:ChecklistItem[] = task.checklist ?? [];
  const action = choice(input.action,['add','toggle','remove'] as const);
  if (action === 'add') {
    if (checklist.length >= 100) throw new ApiError(400,'เพิ่มเช็กลิสต์ได้สูงสุด 100 รายการ');
    checklist.push({id:randomUUID(),title:stringField(input.title,'ชื่อรายการ',200,true),done:false});
  } else {
    const id = idField(input.itemId);
    const index = checklist.findIndex(item=>item.id===id);
    if (index === -1) throw new ApiError(409,'รายการนี้ถูกลบแล้ว กรุณาโหลดงานอีกครั้ง');
    if (action === 'remove') checklist.splice(index,1);
    else {
      if (typeof input.done !== 'boolean') throw new ApiError(400,'สถานะเช็กลิสต์ไม่ถูกต้อง');
      checklist[index].done = input.done;
    }
  }
  await rows(s,'tasks').updateOne({_id:taskId},{$set:{checklist}},opt(s));
  await updateProjectActivity(s,task.projectId);
  return {checklist};
}

export async function taskDetails(s:Store, actorId:string, taskId:string) {
  const task = await getTask(s,actorId,taskId);
  const rawComments = await rows(s,'comments').find({taskId},opt(s)).sort({seq:1,createdAt:1,_id:1}).toArray();
  const storedFiles = await rows(s,'attachments').find({taskId},opt(s)).sort({seq:1,_id:1}).toArray();
  const taskFiles: (Attachment & {url:string})[] = [];
  const commentFiles = new Map<string, typeof taskFiles>();
  for (const {_id:id,name,size,commentId} of storedFiles) {
    const file = {id,name,size,url:attachmentPath(taskId,id,commentId ?? undefined)};
    if (!commentId) taskFiles.push(file);
    else {
      if (!commentFiles.has(commentId)) commentFiles.set(commentId,[]);
      commentFiles.get(commentId)!.push(file);
    }
  }
  const events = await historyForTask(s,taskId);
  const authorIds = [...new Set([...rawComments,...events].map(row => row.authorId).filter(Boolean))];
  const users = await rows(s,'users').find({_id:{$in:authorIds}},{...opt(s),projection:{id:1,name:1}}).toArray();
  const names = new Map(users.map(user => [user.id,user.name]));
  const comments = rawComments.map(({id,authorId,body,bodyHtml,parentId,createdAt,imageName}) => ({
    id,authorId,authorName:names.get(authorId),body,parentId,createdAt,
    ...(bodyHtml ? {bodyHtml} : {}),
    ...(imageName ? {image:{name:imageName,url:`/api/tasks/${taskId}/comments/${id}/image`}} : {}),
    ...(commentFiles.has(id) ? {attachments:commentFiles.get(id)} : {}),
  }));
  const transitions = await rows(s,'task_transitions').find({_id:{$in:events.map(event => event.id)}},opt(s)).toArray();
  const transitionById = new Map(transitions.map(row => [row.eventId,row]));
  const revisions = await fieldHistory(s,task,events);
  const byEvent = new Map<string,Omit<typeof revisions[number],'eventId'>[]>();
  for (const {eventId,...change} of revisions) {
    if (!byEvent.has(eventId)) byEvent.set(eventId,[]);
    byEvent.get(eventId).push(change);
  }
  let reviewFeedback = null, currentCycle = true;
  const history = events.map(({id,authorId,body,createdAt}) => {
    const authorName = names.get(authorId) ?? 'ระบบ';
    const transition = transitionById.get(id);
    const feedback = transition?.reviewPart ? {part:transition.reviewPart,note:transition.reviewNote,
      stage:transition.fromStatus,authorName,createdAt} : null;
    if (!reviewFeedback && currentCycle && feedback) reviewFeedback = feedback;
    if (transition && terminal.has(transition.fromStatus) && !terminal.has(transition.toStatus)) currentCycle = false;
    return {id,authorName,body,createdAt,reviewFeedback:feedback,changes:byEvent.get(id) ?? []};
  });
  return {comments,history,reviewFeedback,checklist:task.checklist ?? [],attachments:taskFiles,
    taskKey:task.taskKey,description:task.description ?? '',descriptionHtml:task.descriptionHtml ?? null,version:task.version,
    descriptionRevision:taskDescriptionRevision(task),
    ...(task.workAccessRootId && task.parentId ? {workContributions:task.workContributions ?? []} : {})};
}

export async function editWorkContribution(s:Store,actorId:string,id:string,input:Input) {
  const task = await getTask(s,actorId,id,false,'write');
  if (!task.workAccessRootId || !task.parentId) throw noAccess();
  checkVersion(task,input.version);
  const action = choice(input.action,['set','remove'] as const);
  const userId = idField(input.userId);
  const current:WorkContribution[] = task.workContributions ?? [];
  const previous = current.find(item=>item.userId === userId);
  let workContributions = current.filter(item=>item.userId !== userId);
  if (action === 'set') {
    await checkedWorkPeople(s,task,[userId]);
    const responsibility = stringField(input.responsibility,'หน้าที่ของผู้ร่วมงาน',500);
    if (previous?.responsibility === responsibility) return {workContributions:current,version:task.version};
    workContributions = [...workContributions,{userId,responsibility}];
  } else if (!previous) return {workContributions:current,version:task.version};
  const result = await rows(s,'tasks').updateOne({_id:id,version:task.version},{$set:{workContributions},$inc:{version:1}},opt(s));
  if (!result.matchedCount) throw new ApiError(409,'งานมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุดก่อนลองอีกครั้ง');
  await recordEvent(s,id,actorId,'ปรับผู้ร่วมงานและหน้าที่');
  await recordWorkAudit(s,task,actorId,'role',{contributorIds:current.map(row=>row.userId)},
    {contributorIds:workContributions.map(row=>row.userId),contributionEdited:true});
  if (!previous && action === 'set') await recordTaskActivity(s,id,actorId,[userId],{kind:'assigned'});
  await updateProjectActivity(s,task.projectId);
  return {workContributions,version:task.version+1};
}

export async function undoField(s:Store, actorId:string, id:string, {version,historyId,field}:Input) {
  const task = await getTask(s,actorId,id,false,'edit');
  checkVersion(task,version);
  if (typeof field !== 'string' || !reversibleFields.has(field)) throw new ApiError(400,'ยังไม่รองรับการย้อนคืนช่องนี้');
  const history = await fieldHistory(s,task,await historyForTask(s,id));
  const change = history.find(row => row.eventId === historyId && row.field === field);
  if (!change) throw noAccess();
  if (!change.canUndo) throw new ApiError(409,'ไม่สามารถย้อนคืนได้ เนื่องจากค่าปัจจุบันเปลี่ยนแปลงแล้ว');
  const restore = change.beforeHtml ? {descriptionHtml:change.beforeHtml} : {[field]:change.before};
  await editTask(s,actorId,id,{version,...restore},change.eventId);
}
