import { cleanTaskDescription, commentMentionIds } from './task-description.ts';
import { createHash, randomUUID } from 'node:crypto';
import { isDecisionStage, nextStatus, statusLabel, statusOrder, workflowNames } from '../shared/workflow.ts';
import { boardCardPositionChangedCode, boardColumnDeleteReviewChangedCode, boardColumnOrderChangedCode, boardColumnRenameConflictCode, boardMoveMembershipMessage, boardMoveNeedsProjectMembership, boardNoLongerEmptyCode, boardPositionRevisionForMove, canMoveEmptyTaskBoard, isTaskBoardStatus, taskBoardColumn, taskBoardColumnIds, taskBoardColumnTitle, taskBoardDisplayOrder, type BoardColumnDeleteReview, type BoardPlacement, type TaskBoard } from '../shared/task-board.ts';
import type { Plan, Status } from '../shared/workflow.ts';
import { ApiError, choice, stringField, resolvePlan, idField, noAccess, noDelete, checkVersion, checkTaskFieldExpectation, taskDescriptionRevision,
  derivedStatus, terminal, validateFields, validateRange, fieldLabels, reversibleFields, fieldValue } from './task-validation.ts';
import { atomic, rows, nextSeq as seq } from './mongo.ts';
import type { Store } from './mongo.ts';
import type { UploadedImage } from './resource.ts';
import { taskShareAccess } from './task-shares.ts';
import { projectShareAccess } from './project-share-access.ts';
import { canReadPublishedProjectWork, canWorkInProject, projectManagementAccess } from './project-permissions.ts';
import { checkProjectFolder, setTaskFolder } from './task-folders.ts';
import { readProjectCreationQuota, requireJoinedProjectSlot, requireProjectSlot } from './project-quota.ts';
import { invalidateProjectBoards, updateProjectActivity } from './project-activity.ts';
import { allocateTaskKeys } from './task-keys.ts';
import { requireProjectPredecessors } from './project-sequence.ts';
import { canReadWork, readWorkRoles, restrictChecklistHistory, workPolicies, type WorkAccessFields, type WorkPolicy, type WorkVisibleTask } from './work-visibility.ts';
import { recordProjectAudit, recordWorkAudit, restrictWorkAudit } from './project-audit.ts';
import type { AuditValues } from '../shared/project-audit.ts';
import { workContributionChangedCode, workContributionRevision, type WorkContribution, type WorkContributionChange } from '../shared/work-access.ts';
import { recordAccessNotification, recordTaskActivity } from './notifications.ts';
import { attachmentPath, commentImagePath, type Attachment } from '../shared/attachments.ts';
import { canCreateWorkspaceProject, projectCreationDenied } from '../shared/workspace-permissions.ts';
import { collaborationTaskGrant, hasCollaborationProjectGrant, taskCollaborationPermissions } from './collaboration-access.ts';
import { checkProjectRoleExpectation, closeCollaborationGrants, queueCollaborationForMember, readProjectCollaborationClosure, withdrawProjectGrants, type CollaborationInvitation } from './collaboration-invitations.ts';
import { projectRoleChangedCode, type ProjectWithdrawalReview } from '../shared/collaboration.ts';
import { checkedProjectDetailChanges, checkProjectWorkspace, projectDetails, projectSettingsChanged } from './project-details.ts';
import { projectDeleteReviewChangedCode, type ProjectDeleteReview } from '../shared/project-details.ts';
import { checklistChangedCode, checklistDescriptionLimit, checklistTitleLimit, checklistToggleForbiddenCode, unfinishedSubtasksMessage, type ChecklistHistoryChange, type ChecklistItem } from '../shared/task-checklist.ts';
import { taskDeleteReviewChangedCode, type TaskDeleteReview } from '../shared/task-deletion.ts';
import { taskProjectMoveScopeChangedCode, taskProjectMoveSourceChangedCode, type TaskProjectMoveExpectation, type TaskProjectMoveReview } from '../shared/task-project-move.ts';
import { commentSubmission, findSubmittedComment, hasSubmittedComment, requireCommentRequestId, type CommentSubmission } from './comment-submission.ts';
import type { QuickTaskCreation, TaskCreationReceipt } from './task-creation.ts';
import { creationRequestHash, orderedCreationFields, readCreationRequest } from './creation-request.ts';
import { projectOperationReceipt, replayProjectOperation, saveProjectOperation } from './project-operation-receipts.ts';

export { ApiError, choice, stringField } from './task-validation.ts';
export { statusLabel as statusNames } from '../shared/workflow.ts';

type Input = Record<string, unknown>;
type Review = {stage:string, part:string, note:string};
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
  if (!canCreateWorkspaceProject(role,workspace.type)) throw new ApiError(403,projectCreationDenied);
  return {...workspace,role};
}

export async function projectCreationQuota(s:Store, actorId:string, workspaceId:string) {
  const workspace = await projectCreationWorkspace(s,actorId,workspaceId);
  return readProjectCreationQuota(s,actorId,workspace);
}

export async function createProject(s:Store, actorId:string, input:Input) {
  const {requestId,fields} = readCreationRequest(input,'โปรเจกต์');
  const receipt = requestId ? {_id:composite(actorId,requestId),requestHash:creationRequestHash(orderedCreationFields(fields))} : undefined;
  return atomic(s,async tx => {
    const workspaceId = idField(fields.workspaceId);
    const workspace = await projectCreationWorkspace(tx,actorId,workspaceId,true);
    const receipts = rows(tx,'project_creation_receipts');
    if (receipt) {
      const existing = await receipts.findOne({_id:receipt._id},opt(tx));
      if (existing) {
        if (existing.requestHash !== receipt.requestHash) throw new ApiError(409,'รหัสคำขอนี้ถูกใช้กับการสร้างโปรเจกต์อื่นแล้ว');
        const project = await rows(tx,'projects').findOne({_id:existing.projectId,workspaceId},
          {...opt(tx),projection:{_id:1}});
        if (!project) throw noAccess();
        return existing.projectId as string;
      }
    }
    const color = fields.color === undefined ? 'green' : projectColor(fields.color);
    const plan = resolvePlan(fields);
    const {name,description,repositoryUrls} = projectDetails({...fields,name:fields.name ?? ''});
    const selected = await checkedAssignees(tx,workspaceId,fields.assigneeIds === undefined ? [] : fields.assigneeIds);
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
    if (receipt) await receipts.insertOne({...receipt,workspaceId,projectId:id},opt(tx));
    return id;
  });
}

export async function editProject(s:Store, actorId:string, id:string, input:Input) {
  const project = await rows(s,'projects').findOne({_id:id},opt(s));
  if (!project) throw noAccess();
  const role = await workspaceRole(s,actorId,project.workspaceId,true);
  if (!projectManagementAccess(project,actorId,role).canManage) throw new ApiError(403,'คุณไม่มีสิทธิ์ตั้งค่าโปรเจกต์นี้');
  checkProjectWorkspace(project.workspaceId,input.expectedWorkspaceId);
  const current = {name:project.name,description:project.description ?? '',repositoryUrls:project.repositoryUrls ?? []};
  const requestedDetails = projectDetails(input);
  const details = checkedProjectDetailChanges(current,requestedDetails,input.expectedDetails);
  const expected = input.expectedDetails as Record<string,unknown> | undefined;
  const before:AuditValues = {...details.before};
  const after:AuditValues = {...details.after};
  const changes:Input = {...details.after};
  if (input.color !== undefined) {
    const color = projectColor(input.color);
    const previous = project.color ?? null;
    const expectedColor = expected?.color;
    const changed = expectedColor === undefined ? color !== previous : color.toLowerCase() !== previous?.toLowerCase();
    if (expectedColor !== undefined) {
      const baseline = expectedColor === null ? null : projectColor(expectedColor);
      if (changed && baseline?.toLowerCase() !== previous?.toLowerCase()) throw projectSettingsChanged();
    }
    if (changed) {
      changes.color = after.color = color;
      before.color = previous;
    }
  }
  if (input.workflow !== undefined || input.requiresTest !== undefined) {
    const previous:Plan = {workflow:project.workflow ?? basePlan.workflow,requiresTest:Boolean(project.requiresTest)};
    const hasExpectedPlan = expected?.workflow !== undefined || expected?.requiresTest !== undefined;
    if (hasExpectedPlan && (expected?.workflow === undefined || typeof expected.requiresTest !== 'boolean')) {
      throw new ApiError(400,'กรุณาระบุกระบวนการและขั้นทดสอบเดิมที่แสดงในโปรเจกต์');
    }
    const baseline = hasExpectedPlan ? resolvePlan({workflow:expected.workflow,requiresTest:expected.requiresTest}) : previous;
    const plan = resolvePlan(input,baseline);
    const workflowChanged = plan.workflow !== previous.workflow;
    const testingChanged = plan.requiresTest !== previous.requiresTest;
    if (hasExpectedPlan && (workflowChanged || testingChanged) &&
      (baseline.workflow !== previous.workflow || baseline.requiresTest !== previous.requiresTest)) throw projectSettingsChanged();
    if (workflowChanged) {
      changes.workflow = after.workflow = plan.workflow;
      before.workflow = project.workflow ?? null;
    }
    if (testingChanged) {
      changes.requiresTest = Number(plan.requiresTest);
      after.requiresTest = plan.requiresTest;
      before.requiresTest = previous.requiresTest;
    }
  }
  if (!Object.keys(changes).length) return;
  const change = await rows(s,'projects').updateOne({_id:id},{$set:changes},opt(s));
  if (change.modifiedCount) {
    await recordProjectAudit(s,{projectId:id,workspaceId:project.workspaceId,actorId,entity:'project',entityId:id,
      action:'update',title:requestedDetails.name ?? project.name,before,after});
    await updateProjectActivity(s,id);
  }
}

async function withdrawalScope(s:Store, actorId:string, project:ProjectAssigneeMembership) {
  const role = await memberRole(s,actorId,project.workspaceId);
  const keepsMembership = Boolean(role && project.memberIds?.includes(actorId));
  const isCreator = keepsMembership && project.creatorId === actorId;
  const creator = isCreator && !project.creatorResponsibilityWithdrawn;
  if (!creator && role === 'owner' && !await teamWorkspace(s,project.workspaceId)) return null;
  const responsible = Boolean(role && project.assigneeIds?.includes(actorId));
  const grants = await rows(s,'collaboration_invitations').find<Pick<CollaborationInvitation,'_id'|'audit'>>({
    scopeType:'project',scopeId:project._id,projectId:project._id,workspaceId:project.workspaceId,parentId:null,
    recipientId:actorId,status:'accepted',role:'responsible',...(!role && {requiresMembership:false}),
  },{...opt(s),projection:{_id:1,audit:1}}).sort({_id:1}).toArray();
  if (!creator && !responsible && !grants.length) return null;
  const memberChange = keepsMembership && await rows(s,'project_audit').findOne({
    projectId:project._id,workspaceId:project.workspaceId,entity:'membership',entityId:actorId,action:'role',
  },{...opt(s),sort:{seq:-1,_id:-1},projection:{_id:1}});
  const review = createHash('sha256').update(JSON.stringify([
    project._id,project.workspaceId,actorId,creator,responsible,keepsMembership,memberChange ? memberChange._id : null,
    grants.map(grant=>[grant._id,grant.audit?.filter(entry=>entry.action === 'change-role').length ?? 0]),
  ])).digest('hex');
  return {creator,keepsMembership,review,grantIds:grants.map(grant=>grant._id)};
}

export async function reviewProjectWithdrawal(s:Store,actorId:string,projectId:string):Promise<ProjectWithdrawalReview> {
  const project = await rows(s,'projects').findOne<ProjectAssigneeMembership>({_id:projectId},opt(s));
  const scope = project && await withdrawalScope(s,actorId,project);
  if (!scope) throw noAccess();
  return {review:scope.review,keepsMembership:scope.keepsMembership};
}

export async function editProjectAssignees(s:Store, actorId:string, projectId:string, input:Input) {
  const projects = s.db.collection<ProjectAssigneeMembership & {name:string}>('projects');
  const review = input.action === 'withdraw' && typeof input.review === 'string' && /^[a-f0-9]{64}$/.test(input.review) ? input.review : undefined;
  if (input.action === 'withdraw' && input.review !== undefined && !review) throw new ApiError(400,'ข้อมูลยืนยันการถอนตัวไม่ถูกต้อง');
  if (review && await rows(s,'project_audit').findOne({projectId,entityId:actorId,actorId,withdrawalReview:review},
    {...opt(s),projection:{_id:1}})) return {ok:true,replayed:true};
  const project = await projects.findOne({_id:projectId},opt(s));
  if (!project) throw noAccess();
  if (input.action === 'withdraw') {
    await rows(s,'workspaces').updateOne({_id:project.workspaceId},{$inc:{mutationVersion:1}},opt(s));
    const scope = await withdrawalScope(s,actorId,project);
    if (!scope) {
      if (!review && project.creatorResponsibilityWithdrawn && project.creatorId === actorId &&
          project.memberIds?.includes(actorId) && await memberRole(s,actorId,project.workspaceId)) return {ok:true};
      throw noAccess();
    }
    if (review && review !== scope.review) {
      throw new ApiError(409,'ผู้รับผิดชอบโปรเจกต์เปลี่ยนแล้ว กรุณาดูรายชื่อล่าสุดก่อนยืนยันอีกครั้ง',projectRoleChangedCode);
    }
    await withdrawProjectGrants(s,scope.grantIds,actorId);
    await projects.updateOne({_id:projectId},{$pull:{assigneeIds:actorId},...(scope.creator ? {$set:{creatorResponsibilityWithdrawn:true}} : {})},opt(s));
    await recordProjectAudit(s,{projectId,workspaceId:project.workspaceId,actorId,entity:'membership',entityId:actorId,
      action:'role',title:project.name,before:{projectResponsibility:true},after:{projectResponsibility:false},
      ...(review && {withdrawalReview:review})});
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
  const previousAssignees = [...(project.assigneeIds ?? [])].sort();
  const memberIds = await projectMembersWithAssignees(s,project,assigneeIds);
  const change = await projects.updateOne({_id:projectId},{$set:{assigneeIds,memberIds}},opt(s));
  if (change.modifiedCount) {
    if (JSON.stringify(previousAssignees) !== JSON.stringify(assigneeIds)) {
      await recordProjectAudit(s,{projectId,workspaceId:project.workspaceId,actorId,entity:'membership',entityId:projectId,
        action:'role',title:project.name,before:{assigneeIds:previousAssignees},after:{assigneeIds}});
    }
    await updateProjectActivity(s,projectId);
  }
  return {ok:true};
}

type ProjectDeletionTask = {_id:string; deletedBatch?:string | null};

async function projectForDeletion(s:Store, actorId:string, projectId:string, forWrite:boolean) {
  const project = await rows(s,'projects').findOne({_id:projectId},opt(s));
  if (!project) throw noAccess();
  if (await workspaceRole(s,actorId,project.workspaceId,forWrite) !== 'owner') {
    throw new ApiError(403,'เฉพาะเจ้าของพื้นที่เท่านั้นที่ลบโปรเจกต์ได้');
  }
  return project;
}

function projectDeletionTasks(s:Store, workspaceId:string, projectId:string) {
  return rows(s,'tasks').find<ProjectDeletionTask>({workspaceId,projectId},
    {...opt(s),projection:{_id:1,deletedBatch:1}}).sort({_id:1}).toArray();
}

async function projectDeleteReview(s:Store,project:Awaited<ReturnType<typeof projectForDeletion>>,
  affected:ProjectDeletionTask[],actorId:string):Promise<ProjectDeleteReview> {
  const now = Date.now();
  const trash = affected.filter(task=>Boolean(task.deletedBatch)).length;
  const collaboration = await readProjectCollaborationClosure(s,project.workspaceId,project._id,now);
  const shares = await rows(s,'project_shares').find({projectId:project._id,workspaceId:project.workspaceId},{...opt(s),projection:{
    userId:1,email:1,targetUserId:1,createdBy:1,expiresAt:1,inApp:1,tokenDigest:1,
  }}).sort({_id:1}).toArray();
  const viewGrants = shares.filter(share=>Boolean(share.userId));
  const viewInvitations = shares.filter(share=>!share.userId && share.expiresAt > now && (share.tokenDigest || share.inApp && share.targetUserId));
  const publication = project.publication;
  const access = {...collaboration.counts,pendingViewInvitations:viewInvitations.length,
    activeViewGrants:viewGrants.length,publicRead:publication?.status === 'published'};
  const review = createHash('sha256').update(JSON.stringify([
    actorId,project._id,project.workspaceId,project.name,project.boardRevision ?? null,
    affected.map(task=>[task._id,task.deletedBatch ?? null]),
    collaboration.signature,
    viewGrants.map(share=>[share._id,share.userId]),
    viewInvitations.map(share=>[share._id,share.email,share.targetUserId,share.createdBy,share.expiresAt,share.inApp,share.tokenDigest]),
    access.publicRead ? [publication.key,publication.revision] : null,
  ])).digest('hex');
  return {name:project.name,active:affected.length-trash,trash,access,review};
}

export async function reviewProjectDeletion(s:Store, actorId:string, id:string,expectedWorkspaceId?:unknown):Promise<ProjectDeleteReview> {
  const project = await projectForDeletion(s,actorId,idField(id),false);
  checkProjectWorkspace(project.workspaceId,expectedWorkspaceId);
  return projectDeleteReview(s,project,await projectDeletionTasks(s,project.workspaceId,project._id),actorId);
}

export async function deleteProject(s:Store, actorId:string, id:string, confirmation?:unknown,expectedWorkspaceId?:unknown,requestId?:unknown):Promise<{
  image?:UploadedImage; replayed?:true;
}> {
  const projectId = idField(id);
  const receipt = projectOperationReceipt('delete',actorId,projectId,requestId,expectedWorkspaceId,confirmation);
  if (await replayProjectOperation(s,receipt)) return {replayed:true};
  const project = await projectForDeletion(s,actorId,projectId,true);
  checkProjectWorkspace(project.workspaceId,expectedWorkspaceId);
  const affected = await projectDeletionTasks(s,project.workspaceId,projectId);
  if (confirmation !== undefined && confirmation !== (await projectDeleteReview(s,project,affected,actorId)).review) {
    throw new ApiError(409,'ข้อมูลโปรเจกต์เปลี่ยนแล้ว กรุณาตรวจผลกระทบล่าสุดก่อนยืนยันอีกครั้ง',projectDeleteReviewChangedCode);
  }
  const projects = rows(s,'projects');
  const removed = await projects.deleteOne({_id:projectId,workspaceId:project.workspaceId},opt(s));
  if (!removed.deletedCount) throw noAccess();
  await recordProjectAudit(s,{projectId,workspaceId:project.workspaceId,actorId,entity:'project',entityId:projectId,
    action:'delete',title:project.name,before:{deleted:false},after:{deleted:true}});
  await rows(s,'project_shares').deleteMany({projectId},opt(s));
  await rows(s,'project_join_codes').deleteMany({projectId},opt(s));
  await rows(s,'project_join_requests').deleteMany({projectId},opt(s));
  await rows(s,'public_project_follows').deleteMany({projectId},opt(s));
  await rows(s,'public_project_template_tasks').deleteMany({projectId},opt(s));
  await rows(s,'project_notifications').deleteMany({projectId},opt(s));
  await rows(s,'publication_receipts').deleteMany({projectId},opt(s));
  const tasks = rows(s,'tasks');
  if (affected.length) {
    const ids = affected.map(task => task._id);
    await removeInvitedTaskAssignees(s,project.workspaceId,ids);
    await tasks.updateMany({_id:{$in:ids}},{$set:{projectId:null},$unset:{projectFolderId:1,teamPlan:1},$inc:{version:1}},opt(s));
    await rows(s,'history').insertMany(
      ids.map(taskId => eventDocument(taskId,actorId,`นำออกจากโปรเจกต์ “${project.name}” ที่ถูกลบ`)),
      opt(s),
    );
  }
  await closeCollaborationGrants(s,{workspaceId:project.workspaceId,projectId},actorId);
  const image = project.image as UploadedImage | undefined;
  if (image?.resourceId) {
    await rows(s,'image_cleanup').updateOne(
      {_id:image.resourceId},
      {$set:{queuedAt:new Date()}},
      {...opt(s),upsert:true},
    );
  }
  await saveProjectOperation(s,receipt);
  return {image};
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
  const team = await teamWorkspace(s,project.workspaceId);
  const {canManage,canManageManagers} = projectManagementAccess(project,actorId,role);
  const leaving = input.action === 'leave';
  if (!leaving && !canManage) throw new ApiError(403,'คุณไม่มีสิทธิ์จัดการสมาชิกโปรเจกต์นี้');
  const action = choice(input.action,['add','remove','appoint-manager','remove-manager','set-role','leave'] as const);
  const userId = leaving ? actorId : idField(input.userId);
  const memberIds:string[] = project.memberIds ?? [];
  const managerIds:string[] = project.managerIds ?? [];
  if (leaving) {
    if (input.userId !== undefined && input.userId !== actorId) throw new ApiError(403,'ถอนตัวได้เฉพาะบัญชีของตนเอง');
    checkProjectWorkspace(project.workspaceId,input.expectedWorkspaceId);
    if (!team && role === 'owner') throw new ApiError(403,'เจ้าของพื้นที่จัดการบทบาทจากรายชื่อสมาชิกโปรเจกต์ได้');
    if (!memberIds.includes(actorId)) return {ok:true};
  }
  const previousRole = managerIds.includes(userId) ? 'manager' : project.assigneeIds?.includes(userId) ? 'responsible' : memberIds.includes(userId) ? 'member' : null;
  const roleOrder = ['member','responsible','manager'];
  const notifyPromotion = async (next:string) => {
    if (roleOrder.indexOf(next) > roleOrder.indexOf(previousRole ?? '')) {
      await recordAccessNotification(s,userId,actorId,{kind:'access-granted',accessProjectId:projectId});
    }
  };
  const trackRole = (next:string | null) => previousRole === next ? undefined : recordProjectAudit(s,{
    projectId,workspaceId:project.workspaceId,actorId,entity:'membership',entityId:userId,action:'role',title:project.name,
    before:{role:previousRole},after:{role:next},
  });
  const appoint = action === 'appoint-manager';
  const isPrivilegedTarget = userId === project.creatorId || managerIds.includes(userId);
  if (!leaving && !canManageManagers && (appoint || action === 'remove-manager' || isPrivilegedTarget)) {
    throw new ApiError(403,'เฉพาะเจ้าของพื้นที่หรือผู้สร้างโปรเจกต์ที่เปลี่ยนสมาชิกที่มีสิทธิ์จัดการได้');
  }
  if (appoint && userId === project.creatorId) throw new ApiError(400,'ผู้สร้างโปรเจกต์มีสิทธิ์จัดการโปรเจกต์อยู่แล้ว');
  const targetRole = leaving ? role : await memberRole(s,userId,project.workspaceId);
  if (!targetRole) {
    if (action === 'set-role' || action === 'remove') checkProjectRoleExpectation(input.expectedRole,null);
    throw new ApiError(400,'เลือกผู้ใช้จากสมาชิกในพื้นที่นี้');
  }
  const managesTeamOwnerParticipation = team && targetRole === 'owner' && role === 'owner';
  if (['set-role','remove','remove-manager'].includes(action) && !managesTeamOwnerParticipation &&
      (targetRole === 'owner' || userId === project.creatorId)) {
    throw new ApiError(403,'เปลี่ยนบทบาทของเจ้าของทีมหรือผู้สร้างโปรเจกต์ไม่ได้');
  }
  if (action === 'set-role') {
    if (!canManageManagers) {
      throw new ApiError(403,'เปลี่ยนบทบาทของสมาชิกคนนี้ไม่ได้');
    }
    checkProjectRoleExpectation(input.expectedRole,previousRole);
    if (!memberIds.includes(userId)) throw new ApiError(403,'เปลี่ยนบทบาทของสมาชิกคนนี้ไม่ได้');
    const nextRole = choice(input.role,['member','responsible','manager'] as const);
    await closeCollaborationGrants(s,{workspaceId:project.workspaceId,scopeType:'project',scopeId:projectId,recipientId:userId,
      roles:['responsible','manager']},actorId);
    const nextManagers = managerIds.filter(id=>id !== userId);
    const nextAssignees = (project.assigneeIds ?? []).filter(id=>id !== userId);
    if (nextRole === 'manager') nextManagers.push(userId);
    if (nextRole === 'responsible') nextAssignees.push(userId);
    await projects.updateOne({_id:projectId},{$set:{managerIds:nextManagers,assigneeIds:nextAssignees}},opt(s));
    await trackRole(nextRole);
    await notifyPromotion(nextRole);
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
    if (team) {
      return {ok:true,...await queueCollaborationForMember(s,actorId,'project',projectId,userId,appoint ? 'manager' : 'member')};
    }
    if (!isMember) await requireJoinedProjectSlot(s,userId,{_id:projectId,creatorId:project.creatorId,workspaceId:project.workspaceId});
    const change = await projects.updateOne({_id:projectId},{$set:{
      memberIds:isMember ? memberIds : [...memberIds,userId],
      ...(appoint ? {managerIds:[...new Set([...managerIds,userId])]} : {}),
    }},opt(s));
    if (change.modifiedCount) {
      await trackRole(appoint ? 'manager' : 'member');
      await notifyPromotion(appoint ? 'manager' : 'member');
      await updateProjectActivity(s,projectId);
    }
    return {ok:true};
  }
  checkProjectRoleExpectation(input.expectedRole,previousRole);
  const wasManager = managerIds.includes(userId);
  await closeCollaborationGrants(s,{workspaceId:project.workspaceId,projectId,recipientId:userId,
    ...(managesTeamOwnerParticipation ? {scopeType:'project' as const,scopeId:projectId} : {})},actorId);
  await rows(s,'project_join_requests').deleteOne({workspaceId:project.workspaceId,projectId,userId},opt(s));
  await projects.updateOne({_id:projectId},{$set:{memberIds:memberIds.filter(id=>id!==userId),
    ...(wasManager ? {managerIds:managerIds.filter(id=>id!==userId)} : {}),
  },$pull:{assigneeIds:userId,teamJoinQuotaExemptUserIds:userId}},opt(s));
  if (managesTeamOwnerParticipation) {
    await trackRole(null);
    if (previousRole) await updateProjectActivity(s,projectId,true);
    return {ok:true};
  }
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
  if (memberCount !== selected.length) throw new ApiError(400,'เลือกผู้รับผิดชอบจากสมาชิกในพื้นที่นี้','task_assignee_ineligible');
  if (project) {
    const projectMembers = new Set(project.memberIds);
    if (selected.some(id => !projectMembers.has(id))) throw new ApiError(400,'เลือกผู้รับผิดชอบจากสมาชิกโปรเจกต์','task_assignee_ineligible');
  }
  return selected;
}

async function checkedWorkPeople(s:Store, task:{workspaceId:string;workPolicy?:WorkPolicy}, ids:unknown) {
  const selected = await checkedAssignees(s,task.workspaceId,ids);
  if (!task.workPolicy || !selected.length) return selected;
  const allowed = await allowedWorkPeople(s,task.workspaceId,task.workPolicy);
  if (selected.some(id=>!allowed.has(id))) throw new ApiError(400,'เลือกเฉพาะสมาชิกของงานนี้','task_assignee_ineligible');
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

async function confirmBoardResponsibility(s:Store, actorId:string, task:{id:string;workspaceId:string;projectId?:string;shared:boolean;workAccessRootId?:string}, confirmed:unknown, assign = true) {
  if (task.shared) return false;
  if (await rows(s,'assignments').findOne({_id:composite(task.id,actorId)},opt(s))) return false;
  const project = await checkedProject(s,task.workspaceId,task.projectId);
  if (boardMoveNeedsProjectMembership(project,actorId,Boolean(task.workAccessRootId))) throw new ApiError(403,boardMoveMembershipMessage);
  if (!assign) return false;
  if (confirmed !== true) throw new ApiError(409,'กรุณายืนยันการรับผิดชอบก่อนย้ายการ์ด');
  return true;
}

type TaskAccess = 'read' | 'edit' | 'write' | 'board' | 'board-parent' | 'child' | 'advisor-details' | 'checklist-toggle';

export async function getTask(s:Store, actorId:string, id:unknown, deleted = false, access:TaskAccess = 'read') {
  const task = await rows(s,'tasks').findOne({_id:idField(id),deletedBatch:deleted ? {$ne:null} : null},opt(s));
  if (!task) throw noAccess();
  const checklistToggle = access === 'checklist-toggle';
  const write = checklistToggle || access === 'write' || access === 'board' || access === 'board-parent' || access === 'child' || access === 'advisor-details';
  const member = await memberRole(s,actorId,task.workspaceId,write);
  const contributes = Boolean(member && (task.workContributions as WorkContribution[] | undefined)?.some(item=>item.userId === actorId));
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
    if (!manages && !checklistToggle && access !== 'read' && access !== 'board' && access !== 'board-parent' && access !== 'child') throw new ApiError(403,'เฉพาะเจ้าของทีมแก้ไขงานหลักนี้ได้');
    return {...task,role:member,shared:false,team,canEdit:manages,canToggleChecklist:manages || contributes,canManageStructure:manages,canApprove:member === 'owner',
      canDelete:manages,canInvite:false,workPolicy:policy.workAccess} as AuthorizedTask;
  }
  const project = team && task.projectId ? await rows(s,'projects').findOne({_id:task.projectId,workspaceId:task.workspaceId},opt(s)) : null;
  const assigned = team && member ? Boolean(await rows(s,'assignments').findOne({taskId:task.id,userId:actorId},opt(s))) : false;
  const collaboration = team && !deleted && (!task.projectId || project) ? await collaborationTaskGrant(s,actorId,scope,Boolean(member)) : null;
  const grant = collaboration?.access;
  const legacy = !member && !deleted
    ? await taskShareAccess(s,actorId,scope,write) ??
      (task.projectId && await projectShareAccess(s,actorId,task.projectId,task.workspaceId) ? 'view' : null)
    : null;
  if (!member && !grant && !legacy) throw noAccess();
  // Project visitors can act on a card explicitly assigned to them via its parent board.
  // Resolving that parent for a move does not grant access to read its details.
  const canUseBoardParent = access === 'board-parent' && member && project?.memberIds?.includes(actorId);
  const createdOwnTask = task.creatorId === actorId && !task.advisorCreated;
  const needsPublication = Boolean(member && project && !canWorkInProject(project,actorId,member) &&
    !assigned && !contributes && !createdOwnTask && !grant && !canUseBoardParent);
  if (needsPublication && (access !== 'read' || deleted || !canReadPublishedProjectWork(project,member,workspace.type))) throw noAccess();
  const unassigned = Boolean(team && member && task.parentId && !assigned &&
    !await rows(s,'assignments').findOne({taskId:task.id},opt(s)) &&
    !await rows(s,'collaboration_invitations').findOne({scopeType:'task',scopeId:task.id,workspaceId:task.workspaceId,
      projectId:task.projectId ?? null,parentId:task.parentId,requiresMembership:false,role:'responsible',status:'accepted'},opt(s)));
  const permissions = taskCollaborationPermissions(scope,actorId,{
    workspaceType:workspace.type,memberRole:member,project,assigned,unassigned,grantRole:grant,responsibleGrant:collaboration?.responsible,
  });
  const canEdit = permissions.canEdit || legacy === 'edit';
  const canManageStructure = permissions.canManageStructure || legacy === 'edit';
  if (access === 'advisor-details') {
    if (!project || !task.advisorCreated || task.creatorId !== actorId ||
        !await hasCollaborationProjectGrant(s,actorId,task.workspaceId,project.id,Boolean(member),['advisor'])) {
      throw new ApiError(403,'ที่ปรึกษาแก้ไขรายละเอียดได้เฉพาะงานที่ตนสร้าง');
    }
  } else if (!canEdit && access !== 'read' && !checklistToggle && !canUseBoardParent) throw new ApiError(403,'คุณมีสิทธิ์ดูงานนี้เท่านั้น');
  if (!member && write && (access === 'advisor-details' || grant === 'edit' && legacy !== 'edit')) {
    await rows(s,'workspaces').updateOne({_id:task.workspaceId,type:'group'},{$inc:{mutationVersion:1}},opt(s));
  }
  return {...task,...permissions,role:member ?? 'guest',shared:!member,canEdit,canToggleChecklist:canEdit || contributes,canManageStructure,team,
    ...(needsPublication ? {publishedViewOnly:true} : {})} as AuthorizedTask;
}

type AuthorizedTask = Record<string,any> & {
  id:string; workspaceId:string; projectId:string | null; parentId:string | null; title:string; boardOnly?:true;
  version:number; description?:string; descriptionHtml?:string | null;
  status:Status; workflow:Plan['workflow']; requiresTest:number; shared:boolean; canEdit:boolean; canToggleChecklist:boolean;
  canManageStructure:boolean; canCreateSubtasks?:boolean; canMoveProjectCards?:boolean; canApprove:boolean; canDelete:boolean; team:boolean;
  publishedViewOnly?:true;
  workAccessRootId?:string; workPolicy?:WorkPolicy;
};

function taskDraftScope(task:AuthorizedTask) {
  return createHash('sha256').update(JSON.stringify([
    task.workspaceId,task.projectId ?? null,task.parentId ?? null,task.workAccessRootId ?? null,task.shared,
  ])).digest('hex');
}

export function checkTaskDraftScope(task:AuthorizedTask,expected:unknown) {
  if (expected === undefined) return;
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) throw new ApiError(400,'ข้อมูลขอบเขตฉบับร่างไม่ถูกต้อง');
  if (expected !== taskDraftScope(task)) {
    throw new ApiError(409,'ขอบเขตงานเปลี่ยนแล้ว กรุณาเปิดงานล่าสุดก่อนบันทึกฉบับร่าง','task_draft_scope_changed');
  }
}

function quickCreateScopeChanged() {
  return new ApiError(409,'ตำแหน่งสร้างงานเปลี่ยนแล้ว กรุณาเลือกตำแหน่งล่าสุดก่อนสร้าง','task_quick_create_scope_changed');
}

function checkQuickCreateScope(quick:QuickTaskCreation,parent:AuthorizedTask|null) {
  if (!parent) {
    if (quick.boardColumn !== null) throw quickCreateScopeChanged();
    return;
  }
  if (parent.shared) {
    if (quick.workspaceId !== '' || quick.projectId !== null || quick.parentScope !== taskDraftScope(parent)) throw quickCreateScopeChanged();
  } else if (quick.workspaceId !== parent.workspaceId || quick.projectId !== (parent.projectId ?? null) ||
    (quick.parentScope !== undefined && quick.parentScope !== taskDraftScope(parent))) throw quickCreateScopeChanged();
  const lane = quick.boardColumn;
  if (lane === null || !taskBoardColumnIds(parent.board ?? {}).includes(lane)) throw quickCreateScopeChanged();
}

async function checkedQuickCreateTarget<T>(read:Promise<T>,quick:QuickTaskCreation|undefined) {
  try { return await read; }
  catch (error) {
    if (quick && error instanceof ApiError && error.status === 404) throw quickCreateScopeChanged();
    throw error;
  }
}

function requireTaskStructure(task: { canManageStructure: boolean }) {
  if (!task.canManageStructure) throw new ApiError(403,'คุณไม่มีสิทธิ์จัดการโครงสร้างของงานนี้');
}

function requireRootTaskProjectMove(task:AuthorizedTask,expectedWorkspaceId:unknown) {
  if (task.shared || task.parentId) throw noAccess();
  requireTaskStructure(task);
  if (expectedWorkspaceId !== undefined && idField(expectedWorkspaceId) !== task.workspaceId) {
    throw new ApiError(409,'พื้นที่ของงานเปลี่ยนแล้ว กรุณาตรวจสอบก่อนย้ายอีกครั้ง',taskProjectMoveScopeChangedCode);
  }
}

const teamPlanMoveError = () => new ApiError(409,'แผนในโฟลเดอร์ทีมต้องอยู่ในโปรเจกต์เดิม ใช้คัดลอกแผนเพื่อสร้างสำเนา');

function canMoveTaskToProject(task:AuthorizedTask,actorId:string,project:Parameters<typeof projectManagementAccess>[0]) {
  return !task.team || ['owner','manager'].includes(task.role) || projectManagementAccess(project,actorId,task.role).canManage;
}

function requireTaskMoveDestination(task:AuthorizedTask,actorId:string,project:Awaited<ReturnType<typeof checkedProject>>) {
  if (project && !canMoveTaskToProject(task,actorId,project)) {
    throw new ApiError(403,'คุณไม่มีสิทธิ์ย้ายงานเข้าโปรเจกต์นี้');
  }
}

export async function reviewTaskProjectMove(s:Store,actorId:string,id:string,expectedWorkspaceId?:unknown):Promise<TaskProjectMoveReview> {
  const task = await getTask(s,actorId,id,false,'edit');
  requireRootTaskProjectMove(task,expectedWorkspaceId);
  if (task.teamPlan || task.projectFolderId) throw teamPlanMoveError();
  const projects = await rows(s,'projects').find({workspaceId:task.workspaceId},{...opt(s),projection:{
    name:1,creatorId:1,memberIds:1,managerIds:1,
  }}).sort({seq:1,_id:1}).toArray();
  const projectId = task.projectId ?? null;
  return {
    accountId:actorId,workspaceId:task.workspaceId,title:task.title,projectId,
    projectName:projects.find(project=>project._id === projectId)?.name ?? null,
    destinations:projects.filter(project=>canMoveTaskToProject(task,actorId,project)).map(project=>({id:project._id,name:project.name})),
  };
}

export async function moveRootTaskProject(s:Store,actorId:string,id:string,input:Input) {
  const expectation = input.expectedProjectMove as Partial<TaskProjectMoveExpectation> | null;
  if (Object.keys(input).length !== 2 || !Object.hasOwn(input,'projectId') || !expectation || typeof expectation !== 'object' ||
      Array.isArray(expectation) || Object.keys(expectation).length !== 2 || !Object.hasOwn(expectation,'projectId')) {
    throw new ApiError(400,'กรุณาตรวจสอบตำแหน่งงานและเลือกโปรเจกต์ปลายทาง');
  }
  const projectId = input.projectId === null ? null : idField(input.projectId);
  const expected = {workspaceId:idField(expectation.workspaceId),projectId:expectation.projectId === null ? null : idField(expectation.projectId)};
  return editTask(s,actorId,id,{projectId},null,false,false,expected);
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

type TaskHistoryDetail = {contribution?:WorkContributionChange;checklistChange?:ChecklistHistoryChange;workScope?:WorkVisibleTask};

export async function recordEvent(s:Store, taskId:string, actorId:string | null, body:string, detail?:TaskHistoryDetail) {
  const event = eventDocument(taskId,actorId,body);
  await rows(s,'history').insertOne({...event,...detail},opt(s));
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
    ...opt(s),projection:{_id:0,id:1,parentId:1,status:1,manualStatus:1,boardOnly:1}
  }).toArray();
  const byId = new Map(active.map(task => [task.id,task]));
  const children = new Map<string, typeof active>();
  for (const task of active) {
    if (task.boardOnly) continue;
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
  const fields = ['title','description','descriptionHtml',...(edit ? ['version','expectedField','expectedDraftScope'] : [])];
  if (Object.keys(input).some(key=>!fields.includes(key))) {
    throw new ApiError(403,'ที่ปรึกษาระบุได้เฉพาะชื่องานและรายละเอียด');
  }
}

export async function organizeTaskFolder(s:Store, actorId:string, id:string, input:Input) {
  const task = await getTask(s,actorId,id);
  if (Object.hasOwn(input,'folderId') && input.folderId !== null && (task.teamPlan || task.projectFolderId || input.projectFolderId)) {
    throw teamPlanMoveError();
  }
  await rows(s,'workspaces').updateOne({_id:task.workspaceId},{$inc:{mutationVersion:1}},opt(s));
  const result:{folderId?:string | null; projectFolderId?:string | null} = {};
  if (Object.hasOwn(input,'projectFolderId')) {
    if (!task.team || !task.projectId || task.projectId !== input.projectId || task.workAccessRootId && !task.canEdit) throw noAccess();
    const project = await checkedProject(s,task.workspaceId,task.projectId);
    if (!canWorkInProject(project,actorId,task.role)) throw noAccess();
    const projectFolderId = checkProjectFolder(project,input.projectFolderId);
    if ((task.projectFolderId ?? null) !== projectFolderId) {
      await rows(s,'tasks').updateOne({_id:id},projectFolderId
        ? {$set:{projectFolderId,teamPlan:true}} : {$set:{teamPlan:true},$unset:{projectFolderId:1}},opt(s));
      await invalidateProjectBoards(s,[task.projectId]);
    }
    result.projectFolderId = projectFolderId;
  }
  if (!Object.hasOwn(input,'projectFolderId') || Object.hasOwn(input,'folderId')) {
    result.folderId = await setTaskFolder(s,actorId,id,input.folderId);
  }
  return result;
}

export async function createTask(s:Store, actorId:string, input:Input,
  options:{demoSeed?:boolean; advisorProjectId?:string; creation?:TaskCreationReceipt; quick?:QuickTaskCreation} = {},
) {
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
  const quick = options.quick;
  const parentId = quick ? quick.parentId : input.parentId;
  const parent = parentId ? await checkedQuickCreateTarget(getTask(s,actorId,parentId,false,'child'),quick) : null;
  // Parent type determines the only legal child. Older clients may omit the hint.
  const boardOnly = Boolean(parent && !parent.boardOnly);
  if (input.boardOnly !== undefined && input.boardOnly !== boardOnly) {
    throw new ApiError(400,boardOnly ? 'สร้างงานย่อยได้จากการ์ดเท่านั้น' : 'สร้างการ์ดได้จากงานหรืองานย่อยเท่านั้น');
  }
  if (parent?.boardOnly && (quick || input.boardColumn != null)) {
    throw new ApiError(400,'การ์ดไม่มีบอร์ดซ้อน');
  }
  if (quick) checkQuickCreateScope(quick,parent);
  if (parent && !parent.workAccessRootId && !parent.canCreateSubtasks) requireTaskStructure(parent);
  if (parent?.shared) checkGuestFields(input);
  const workspaceId = parent?.shared ? parent.workspaceId : idField(input.workspaceId ?? parent?.workspaceId);
  const role = advisor ? undefined : parent?.role ?? await workspaceRole(s,actorId,workspaceId,true);
  if (parent && workspaceId !== parent.workspaceId) throw noAccess();
  const targetProject = quick ? (parent?.shared ? parent.projectId : quick.projectId) : input.projectId || parent?.projectId;
  const project = await checkedQuickCreateTarget(checkedProject(s,workspaceId,targetProject),quick);
  const projectId = project?.id ?? null;
  if (parent && projectId !== (quick ? parent.projectId ?? null : parent.projectId)) throw new ApiError(400,'งานย่อยต้องอยู่ในโปรเจกต์เดียวกับงานแม่');
  const consentRequired = !advisor && !options.demoSeed && !parent?.shared && !parent?.workAccessRootId && await teamWorkspace(s,workspaceId);
  if (!parent && project && consentRequired && !canWorkInProject(project,actorId,role)) {
    throw new ApiError(403,'คุณไม่มีสิทธิ์สร้างงานในโปรเจกต์นี้');
  }
  let projectFolderId:string | null = null;
  if (input.projectFolderId != null) {
    if (!consentRequired || !project || !canWorkInProject(project,actorId,role)) throw noAccess();
    projectFolderId = checkProjectFolder(project,input.projectFolderId);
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
  const boardColumn = quick ? (quick.boardColumn === 'todo' ? null : quick.boardColumn) ?? undefined : input.boardColumn;
  if (!quick && boardColumn !== undefined && !parent?.board?.columns?.some(column => column.id === boardColumn)) {
    throw new ApiError(400,'ไม่พบคอลัมน์ของงานแม่');
  }
  const id = randomUUID();
  if (parent && (quick?.boardColumn === 'doing' || quick?.boardColumn === 'done')) {
    await requireProjectPredecessors(s,{id,parentId:parent.id,projectId,workspaceId,status:fields.status,shared:parent.shared,actorId},quick.boardColumn);
    fields.status = quick.boardColumn;
  }
  const [taskKey] = await allocateTaskKeys(s,project && {id:project.id,name:project.name},1);
  await rows(s,'tasks').insertOne({_id:id,id,taskKey,seq:seq(),workspaceId,projectId,parentId:parent?.id ?? null,creatorId:actorId,...fields,
    ...options.creation,
    ...(projectFolderId ? {projectFolderId,teamPlan:true} : {}),
    ...(boardOnly ? {boardOnly:true} : {}),
    manualStatus:fields.status,workflow:plan.workflow,requiresTest:Number(plan.requiresTest),version:1,
    deletedBatch:null,deletedRoot:null,deletedAt:null,expiresAt:null,
    ...(parent?.workAccessRootId ? {workAccessRootId:parent.workAccessRootId} : {}),
    ...(advisor ? {advisorCreated:true} : {}),
    ...(boardColumn === undefined ? {} : {boardPlacement:{column:boardColumn}})},opt(s));
  await setAssignees(s,id,ids);
  for (const userId of consentRequired ? selected.filter(userId=>userId !== actorId) : []) {
    await queueCollaborationForMember(s,actorId,'task',id,userId,'responsible');
  }
  await recordEvent(s,id,actorId,boardOnly ? 'สร้างการ์ดบนบอร์ด' : parent ? 'สร้างงานย่อย' : 'สร้างงาน');
  if (parent?.boardOnly) await recordEvent(s,parent.id,actorId,'เพิ่มงานย่อยในเช็กลิสต์');
  if (!options.demoSeed) await recordWorkAudit(s,{id,projectId,workspaceId,parentId:parent?.id,title:fields.title,workAccessRootId:parent?.workAccessRootId},actorId,'create',{},
    {title:fields.title,status:fields.status,assigneeIds:ids});
  await recordTaskActivity(s,id,actorId,ids,{kind:'assigned'});
  if (input.folderId !== undefined && input.folderId !== null) await checkedQuickCreateTarget(setTaskFolder(s,actorId,id,input.folderId),quick);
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
  if (task.parentId && await rows(s,'tasks').findOne({parentId:task.id,deletedBatch:null,boardOnly:{$ne:true}},opt(s))) {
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

async function requireCompletedSubtasks(s:Store, taskIds:string[], target:unknown) {
  if (target !== 'done' || !taskIds.length) return;
  const cards = await rows(s,'tasks').distinct('_id',{parentId:{$in:taskIds},deletedBatch:null,boardOnly:true},opt(s));
  if (await rows(s,'tasks').findOne({
    parentId:{$in:[...taskIds,...cards]},deletedBatch:null,boardOnly:{$ne:true},status:{$ne:'done'},
  },{...opt(s),projection:{_id:1}})) {
    throw new ApiError(409,unfinishedSubtasksMessage,'unfinished_subtasks');
  }
}

export async function editTask(s:Store, actorId:string, id:string, input:Input, undoOf:string | null = null, boardMove:false | 'main' | 'empty' = false,
  advisorDetails = false, projectMove?:TaskProjectMoveExpectation) {
  if (advisorDetails) requireAdvisorFields(input,true);
  const task = await getTask(s,actorId,id,false,advisorDetails ? 'advisor-details' : boardMove ? 'board' : 'write');
  checkTaskDraftScope(task,input.expectedDraftScope);
  if (projectMove) {
    requireRootTaskProjectMove(task,projectMove.workspaceId);
    const current = task.projectId ?? null;
    if (current === input.projectId) {
      requireTaskMoveDestination(task,actorId,await checkedProject(s,task.workspaceId,input.projectId));
      return;
    }
    if (current !== projectMove.projectId) {
      throw new ApiError(409,'โปรเจกต์ของงานเปลี่ยนแล้ว กรุณาตรวจสอบก่อนย้ายอีกครั้ง',taskProjectMoveSourceChangedCode);
    }
  } else if (input.expectedField === undefined) checkVersion(task,input.version);
  if (boardMove === 'main' && (task.boardOnly || task.shared)) throw noAccess();
  if (boardMove && !task.canMoveProjectCards) requireTaskStructure(task);
  if (boardMove) requireTeamStatusAuthority(task,input.status);
  if (boardMove === 'empty') {
    if (task.boardOnly || !isTaskBoardStatus(input.status) || !canMoveEmptyTaskBoard({...task,requiresTest:Boolean(task.requiresTest)},input.status)) {
      throw new ApiError(409,'ยังย้ายการ์ดพิเศษไปสถานะนี้ไม่ได้');
    }
    if (await rows(s,'tasks').findOne({parentId:id,deletedBatch:null},{...opt(s),projection:{_id:1}})) {
      throw new ApiError(409,'บอร์ดนี้มีการ์ดงานแล้ว กรุณาโหลดบอร์ดล่าสุด',boardNoLongerEmptyCode);
    }
  }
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
  if (fields.status !== task.status) await requireCompletedSubtasks(s,[id],fields.status);
  const plan = await planChange(s,actorId,task,input);
  const useWorkflow = !boardMove || boardMove === 'empty' && isDecisionStage(task.status);
  const decision = useWorkflow ? await transitionDecision(s,task,plan ?? resolvePlan({},task),fields.status,input) : null;
  let movedDescendants:string[] = [];
  if (!task.shared && 'projectId' in input) {
    const project = await checkedProject(s,task.workspaceId,input.projectId);
    fields.projectId = project?.id ?? null;
    if (task.parentId && task.projectId !== fields.projectId) throw new ApiError(400,'โปรเจกต์ของงานย่อยอิงตามงานแม่');
    if ((task.projectId ?? null) !== fields.projectId) {
      requireTaskStructure(task);
      if (task.teamPlan || task.projectFolderId) throw teamPlanMoveError();
      movedDescendants = await descendantIds(s,task.workspaceId,id);
      if (movedDescendants.length && await rows(s,'tasks').findOne({
        _id:{$in:movedDescendants},workspaceId:task.workspaceId,$or:[{teamPlan:true},{projectFolderId:{$type:'string'}}],
      },{...opt(s),projection:{_id:1}})) throw teamPlanMoveError();
      requireTaskMoveDestination(task,actorId,project);
      if (fields.status) await requireProjectPredecessors(s,{id:task.id,projectId:fields.projectId,
        workspaceId:task.workspaceId,parentId:task.parentId,status:task.status,shared:task.shared,actorId},fields.status);
    }
  }
  const formattingChanged = descriptionHtml !== undefined && descriptionHtml !== (task.descriptionHtml ?? null);
  const changes = Object.entries(fields).filter(([key,value]) => task[key] !== value || (key === 'description' && formattingChanged));
  const assignOnMove = (boardMove || input.boardMove === true) && fields.status && (fields.status !== task.status || boardMove === 'empty')
    && !task.canMoveProjectCards
    && task.canManageStructure
    && await confirmBoardResponsibility(s,actorId,task,input.confirmResponsibility,fields.status !== task.status);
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
      updates.emptyBoardStatus = isTaskBoardStatus(value) ? value : 'todo';
      labels.push(`สถานะจาก “${statusLabel[task.status]}” เป็น “${statusLabel[value]}”`);
    } else {
      if (key === 'projectId') {
        const project = await checkedProject(s,task.workspaceId,value);
        const descendants = movedDescendants;
        const scopeIds = [id,...descendants];
        await removeInvitedTaskAssignees(s,task.workspaceId,scopeIds);
        await closeCollaborationGrants(s,{workspaceId:task.workspaceId,scopeType:'task',scopeIds},actorId);
        if (project) {
          const conflicting = await rows(s,'assignments').findOne({taskId:{$in:descendants},userId:{$nin:project.memberIds ?? []}},opt(s));
          if (conflicting) throw new ApiError(400,'เพิ่มผู้รับผิดชอบของงานย่อยเป็นสมาชิกโปรเจกต์ปลายทางก่อนย้าย');
        }
        updates.projectFolderId = null;
        await propagate(s,task,actorId,{projectId:value,projectFolderId:null},'ย้ายโปรเจกต์ตามงานแม่');
      }
      labels.push(fieldLabels[key]);
    }
  }
  if (boardMove === 'empty' && isTaskBoardStatus(fields.status) && fields.status === task.status) {
    updates.emptyBoardStatus = fields.status;
    labels.push(`ย้ายการ์ดพิเศษไป “${statusLabel[fields.status]}”`);
  }
  if (!labels.length) return;
  const resetsBoardPosition = fields.status && fields.status !== task.status;
  const mutation = Object.keys(updates).length ? {
    $set:resetsBoardPosition && task.parentId ? {...updates,boardPositionRevision:randomUUID()} : updates,
    $inc:{version:1},...(resetsBoardPosition ? {$unset:{boardPlacement:''}} : {}),
  } : {$inc:{version:1}};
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

// A card's subtask row is keyed by the child's id and backed by parentId. Detaching
// only changes the edge. Descendants, comments, files and status keep their ids.
async function unlinkSubtask(s:Store, actorId:string, task:AuthorizedTask, source:AuthorizedTask) {
  const {id,workspaceId,projectId,workAccessRootId} = task;
  if (source.workspaceId !== workspaceId || source.projectId !== projectId ||
      (source.workAccessRootId ?? null) !== (workAccessRootId ?? null)) throw noAccess();
  if (workAccessRootId) {
    if (task.role !== 'owner' || !task.workPolicy) throw new ApiError(403,'เฉพาะเจ้าของทีมแยกงานที่จำกัดสิทธิ์ได้');
  } else if (task.team && projectId && !canWorkInProject(await checkedProject(s,workspaceId,projectId),actorId,task.role)) {
    throw new ApiError(403,'คุณไม่มีสิทธิ์สร้างงานในโปรเจกต์นี้');
  }
  const tasks = rows(s,'tasks');
  const changed = await tasks.updateOne({_id:id,parentId:source.id,version:task.version,deletedBatch:null},{
    $set:{parentId:null,boardPositionRevision:randomUUID(),...(workAccessRootId ? {
      workAccessRootId:id,workAccess:{memberIds:task.workPolicy.memberIds,revision:randomUUID()},
    } : {})},
    $unset:{boardPlacement:''},$inc:{version:1},
  },opt(s));
  if (!changed.matchedCount) throw new ApiError(409,'การเชื่อมโยงเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  if (workAccessRootId) {
    const descendants = await descendantIds(s,workspaceId,id);
    await tasks.updateMany({_id:{$in:descendants},workspaceId},{$set:{workAccessRootId:id},$inc:{version:1}},opt(s));
  }
  await closeCollaborationGrants(s,{workspaceId,scopeType:'task',scopeId:id},actorId);
  await recordEvent(s,source.id,actorId,'ตัดการเชื่อมโยงงานย่อย');
  await recordEvent(s,id,actorId,'ตัดการเชื่อมโยงและเปลี่ยนเป็นงานอิสระ');
  await recordWorkAudit(s,task,actorId,'move',{parent:source.title},{parent:null});
  await recalculateAncestors(s,workspaceId,source.id,true);
  await updateProjectActivity(s,projectId,true);
  return {ok:true};
}

export async function moveTaskCard(s:Store, actorId:string, id:string, input:Input) {
  const entry = await getTask(s,actorId,id,false,'write');
  checkTaskDraftScope(entry,input.expectedDraftScope);
  checkVersion(entry,input.version);
  requireTaskStructure(entry);
  const attaching = Object.hasOwn(input,'expectedParentId');
  const sourceId = entry.parentId ?? null;
  const projectId = entry.projectId ?? null;
  if (entry.shared || !attaching && (!projectId || !sourceId)) throw noAccess();
  if (input.boardOnly !== undefined) throw new ApiError(400,'เปลี่ยนประเภทการ์ดไม่ได้');
  if (attaching && (input.expectedParentId === null ? null : idField(input.expectedParentId)) !== sourceId) {
    throw new ApiError(409,'การเชื่อมโยงเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  }
  const source = sourceId ? await getTask(s,actorId,sourceId,false,'write') : null;
  if (source) requireTaskStructure(source);
  if (input.parentId === null) {
    if (!attaching || !source || entry.boardOnly || source.shared) {
      throw new ApiError(400,'ตัดการเชื่อมโยงได้เฉพาะงานย่อย');
    }
    return unlinkSubtask(s,actorId,entry,source);
  }
  const destination = await getTask(s,actorId,idField(input.parentId),false,'write');
  requireTaskStructure(destination);
  if (destination.shared || destination.workspaceId !== entry.workspaceId || (destination.projectId ?? null) !== projectId ||
      Boolean(destination.boardOnly) === Boolean(entry.boardOnly) || !entry.boardOnly && !attaching) {
    throw new ApiError(400,entry.boardOnly ? 'เลือกงานหรืองานย่อยในโปรเจกต์เดียวกัน' : 'เชื่อมงานย่อยกับการ์ดในโปรเจกต์เดียวกันเท่านั้น','task_parent_incompatible');
  }
  if (source?.id === destination.id) return {ok:true};
  if (destination.workflow !== entry.workflow || Boolean(destination.requiresTest) !== Boolean(entry.requiresTest)) {
    throw new ApiError(409,'กระบวนการของรายการต้องตรงกับปลายทาง');
  }
  const collection = rows(s,'tasks');
  let targetStatus:Status = entry.status;
  const descendants = await descendantIds(s,entry.workspaceId,id);
  if (id === destination.id || descendants.includes(destination.id)) {
    throw new ApiError(400,'ย้ายรายการไว้ใต้ตัวเองไม่ได้','task_parent_cycle');
  }
  if (attaching) {
    if ((entry.workAccessRootId ?? null) !== (destination.workAccessRootId ?? null)) {
      throw new ApiError(409,'เชื่อมได้เฉพาะรายการที่อยู่ในขอบเขตสิทธิ์เดียวกัน');
    }
    if (!source) {
      if (entry.dependencyIds?.length || await collection.findOne({
        workspaceId:entry.workspaceId,projectId,parentId:null,dependencyIds:id,
      },{...opt(s),projection:{_id:1}})) {
        throw new ApiError(409,'งานนี้อยู่ในลำดับงานหลัก กรุณาปรับลำดับงานก่อนเชื่อมเป็นงานย่อย');
      }
      const started = descendants.length && await collection.findOne({
        _id:{$in:descendants},deletedBatch:null,status:{$nin:['todo','cancelled','closed']},
      },{...opt(s),projection:{status:1}});
      if (started) targetStatus = started.status;
    }
  }
  await requireProjectPredecessors(s,{id:entry.id,workspaceId:entry.workspaceId,projectId,parentId:destination.id,status:'todo',actorId},targetStatus);
  const moved = await collection.updateOne({_id:id,parentId:sourceId,version:entry.version},
    {$set:{parentId:destination.id,boardPositionRevision:randomUUID()},$unset:{boardPlacement:''},$inc:{version:1}},opt(s));
  if (!moved.matchedCount) throw new ApiError(409,'ตำแหน่งการ์ดเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  if (source?.workAccessRootId || destination.workAccessRootId) {
    const ids = [id,...descendants];
    const scope = {_id:{$in:ids},workspaceId:entry.workspaceId};
    await restrictWorkAudit(s,ids,source?.workAccessRootId ?? destination.workAccessRootId);
    await closeCollaborationGrants(s,{workspaceId:entry.workspaceId,scopeType:'task',scopeIds:ids},actorId);
    if (destination.workAccessRootId) {
      const allowed = [...await allowedWorkPeople(s,entry.workspaceId,destination.workPolicy)];
      await s.db.collection<WorkAccessFields>('tasks').updateMany(scope,{$set:{workAccessRootId:destination.workAccessRootId},
        $pull:{workContributions:{userId:{$nin:allowed}}},$inc:{version:1}},opt(s));
      await rows(s,'assignments').deleteMany({taskId:{$in:ids},userId:{$nin:allowed}},opt(s));
      await rows(s,'task_shares').deleteMany({taskId:{$in:ids}},opt(s));
      await rows(s,'task_invite_codes').deleteMany({taskId:{$in:ids}},opt(s));
      await restrictChecklistHistory(s,ids,entry.workspaceId,destination.workAccessRootId);
    } else {
      await collection.updateMany(scope,{$unset:{workAccessRootId:'',workContributions:''},$inc:{version:1}},opt(s));
    }
    await recordEvent(s,id,actorId,'ย้ายการ์ดไปยังงานหลักอื่น');
    await recordWorkAudit(s,{...entry,workAccessRootId:destination.workAccessRootId ?? source?.workAccessRootId},actorId,'move',{},{});
  } else {
    await closeCollaborationGrants(s,{workspaceId:entry.workspaceId,scopeType:'task',scopeId:id},actorId);
    await recordEvent(s,id,actorId,source ? `ย้ายรายการจาก “${source.title}” ไป “${destination.title}”`
      : `เชื่อมงานเป็นงานย่อยของการ์ด “${destination.title}”`);
    await recordWorkAudit(s,entry,actorId,'move',{parent:source?.title ?? null},{parent:destination.title});
  }
  if (!entry.boardOnly) await recordEvent(s,destination.id,actorId,'เชื่อมงานย่อยในเช็กลิสต์');
  if (source) await recalculateAncestors(s,entry.workspaceId,source.id,true);
  await recalculateAncestors(s,entry.workspaceId,source ? destination.id : id,true);
  await updateProjectActivity(s,entry.projectId,true);
  return {ok:true};
}

function activeBoardCards(s:Store,parentId:string) {
  return rows(s,'tasks').find<{id:string;title:string;creatorId:string;status:Status;boardPlacement?:BoardPlacement;boardPositionRevision?:string;
    workAccessRootId?:string;workContributions?:WorkContribution[]}>(
    {parentId,deletedBatch:null},opt(s)).sort({seq:1,_id:1}).toArray();
}

function boardColumnDeletionTargets(board:TaskBoard,columnId:unknown) {
  const visible = taskBoardColumnIds(board);
  if (typeof columnId !== 'string' || !visible.includes(columnId)) throw new ApiError(404,'ไม่พบคอลัมน์');
  if (visible.length <= 1) throw new ApiError(400,'บอร์ดต้องมีอย่างน้อยหนึ่งคอลัมน์');
  return visible.filter(id=>id !== columnId).map(id=>({id,title:taskBoardColumnTitle(board,id)}));
}

function changedBoardColumnReview() {
  return new ApiError(409,'คอลัมน์หรือรายการการ์ดมีการเปลี่ยนแปลง กรุณาตรวจผลกระทบล่าสุดก่อนยืนยันอีกครั้ง',boardColumnDeleteReviewChangedCode);
}

function boardColumnDeletionReview(parent:AuthorizedTask,board:TaskBoard,columnId:string,destinations:BoardColumnDeleteReview['destinations'],ids:string[]):BoardColumnDeleteReview {
  const title = taskBoardColumnTitle(board,columnId);
  const review = createHash('sha256').update(JSON.stringify([
    parent.id,parent.workspaceId,columnId,title,destinations,ids.sort(),
  ])).digest('hex');
  return {title,cardCount:ids.length,destinations,review};
}

async function boardForReview(s:Store,actorId:string,parentId:string) {
  const parent = await getTask(s,actorId,parentId,false,'edit');
  if (parent.boardOnly) throw new ApiError(400,'การ์ดไม่มีบอร์ดซ้อน');
  requireTaskStructure(parent);
  const board:TaskBoard = parent.board ?? {};
  return {parent,board};
}

export async function readBoardColumnTitle(s:Store,actorId:string,parentId:string,columnId:string) {
  const {board} = await boardForReview(s,actorId,parentId);
  if (!taskBoardColumnIds(board).includes(columnId)) throw new ApiError(404,'ไม่พบคอลัมน์นี้บนบอร์ดแล้ว');
  return {title:taskBoardColumnTitle(board,columnId)};
}

export async function reviewBoardColumnDeletion(s:Store,actorId:string,parentId:string,columnId:string) {
  const {parent,board} = await boardForReview(s,actorId,parentId);
  const destinations = boardColumnDeletionTargets(board,columnId);
  const visible = taskBoardColumnIds(board);
  const cards = await activeBoardCards(s,parent.id);
  const ids = cards.filter(card=>taskBoardColumn(card,visible)===columnId).map(card=>card.id);
  return boardColumnDeletionReview(parent,board,columnId,destinations,ids);
}

export async function editTaskBoard(s:Store, actorId:string, parentId:string, input:Input) {
  const trackedMove = input.action === 'place' || input.action === 'move';
  const parent = await getTask(s,actorId,parentId,false,trackedMove ? 'board-parent' : 'board');
  if (parent.boardOnly) throw new ApiError(400,'การ์ดไม่มีบอร์ดซ้อน');
  const board:TaskBoard = parent.board ?? {};
  const columns = board.columns ?? [];
  const collection = rows(s,'tasks');
  const columnId = input.columnId;
  const statusColumn = statusOrder.find(status => status === columnId);
  const customColumn = columns.find(column => column.id === columnId);
  const visible = taskBoardColumnIds(board);
  if (input.action === 'reorder') {
    requireTaskStructure(parent);
    const order = taskBoardDisplayOrder(board,visible);
    const { targetColumnId, expectedOrder } = input;
    if (!Array.isArray(expectedOrder) || typeof columnId !== 'string' || typeof targetColumnId !== 'string') {
      throw new ApiError(400,'ตำแหน่งคอลัมน์ไม่ถูกต้อง');
    }
    if (expectedOrder.length !== order.length || order.some((id,index) => id !== expectedOrder[index])) {
      throw new ApiError(409,'ลำดับคอลัมน์เปลี่ยนแล้ว กรุณาจัดลำดับอีกครั้ง',boardColumnOrderChangedCode);
    }
    const from = order.indexOf(columnId), to = order.indexOf(targetColumnId);
    if (from < 0 || to < 0) throw new ApiError(400,'ตำแหน่งคอลัมน์ไม่ถูกต้อง');
    if (from === to) return;
    order.splice(from,1);
    order.splice(to,0,columnId);
    await collection.updateOne({_id:parent.id},{$set:{'board.columnOrder':order}},opt(s));
    await updateProjectActivity(s,parent.projectId);
    return;
  }
  const activeCards = () => activeBoardCards(s,parent.id);
  const inColumn = (cards:Awaited<ReturnType<typeof activeCards>>,id:string) => cards
    .filter(card=>taskBoardColumn(card,visible)===id)
    .sort((a,b)=>(a.boardPlacement?.rank ?? Infinity)-(b.boardPlacement?.rank ?? Infinity));
  const positionRevision = trackedMove && typeof input.moveId === 'string'
    ? boardPositionRevisionForMove(actorId,input.moveId) : randomUUID();
  const saveOrder = async (cards:Awaited<ReturnType<typeof activeCards>>,column:string,movedIds:ReadonlySet<string>) => {
    // Renumbering neighbors must not invalidate a pending drop of a different card.
    await collection.bulkWrite(cards.map((card,rank)=>({updateOne:{filter:{_id:card.id},
      update:{$set:{boardPlacement:{column,rank},...(movedIds.has(card.id) && {boardPositionRevision:positionRevision})}}}})),opt(s));
  };
  const requireCardMove = async (id:string, crossColumn:boolean) => {
    if (!parent.workAccessRootId && (!parent.team || !parent.projectId || parent.shared && !parent.canMoveProjectCards)) {
      requireTaskStructure(parent);
      return false;
    }
    const task = await getTask(s,actorId,id,false,'board');
    if (!crossColumn || !task.canMoveProjectCards) requireTaskStructure(task);
    if (crossColumn && statusColumn) requireTeamStatusAuthority(task,statusColumn);
    return Boolean(task.canMoveProjectCards);
  };
  if (input.action === 'delete') {
    requireTaskStructure(parent);
    if (typeof columnId !== 'string') throw new ApiError(404,'ไม่พบคอลัมน์');
    if (input.review !== undefined && (!visible.includes(columnId) || visible.length <= 1)) throw changedBoardColumnReview();
    const destinations = boardColumnDeletionTargets(board,columnId);
    const cards = await activeCards();
    const source = inColumn(cards,columnId);
    if (input.review !== undefined && input.review !== boardColumnDeletionReview(parent,board,columnId,destinations,source.map(card=>card.id)).review) {
      throw changedBoardColumnReview();
    }
    const destination = destinations.find(column=>column.id===input.destinationId)?.id;
    if (source.length && !destination) throw new ApiError(400,'กรุณาเลือกคอลัมน์ปลายทางสำหรับการ์ด');
    await requireCompletedSubtasks(s,source.map(card=>card.id),destination);
    if (statusColumn) board.hiddenStatuses = [...(board.hiddenStatuses ?? []),statusColumn];
    else board.columns = columns.filter(column=>column.id!==columnId);
    if (board.columnOrder) board.columnOrder = board.columnOrder.filter(id => id !== columnId);
    await collection.updateOne({_id:parent.id},{$set:{board}},opt(s));
    if (source.length && destination) await saveOrder([...inColumn(cards,destination),...source],destination,new Set(source.map(card=>card.id)));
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
    } else {
      if (typeof columnId !== 'string' || !visible.includes(columnId)) {
        if (input.expectedTitle !== undefined) throw new ApiError(409,'คอลัมน์นี้ไม่อยู่บนบอร์ดแล้ว',boardColumnRenameConflictCode);
        throw new ApiError(404,'ไม่พบคอลัมน์');
      }
      const current = taskBoardColumnTitle(board,columnId);
      if (title === current) return;
      if (input.expectedTitle !== undefined && input.expectedTitle !== current) {
        throw new ApiError(409,'ชื่อคอลัมน์เปลี่ยนแล้ว กรุณาดูชื่อล่าสุดก่อนบันทึกอีกครั้ง',boardColumnRenameConflictCode);
      }
      if (statusColumn) board.names = {...board.names,[statusColumn]:title};
      else board.columns = columns.map(column => column.id === columnId ? {...column,title} : column);
    }
    await collection.updateOne({_id:parent.id},{$set:{board}},opt(s));
    await updateProjectActivity(s,parent.projectId);
    return;
  }
  const moveCardStatusAndHistory = async (task:Awaited<ReturnType<typeof activeCards>>[number], targetColumn:string, assignOnMove:boolean) => {
    await requireProjectPredecessors(s,{id:task.id,parentId:parent.id,projectId:parent.projectId,
      workspaceId:parent.workspaceId,status:task.status,shared:parent.shared,actorId},statusColumn);
    const hasChildren = statusColumn && await collection.findOne({parentId:task.id,deletedBatch:null,boardOnly:{$ne:true}},opt(s));
    // Placement drives this board. A standard lane also updates a leaf task's status in the rest of MeTeam.
    const statusChanged = Boolean(statusColumn && statusColumn !== task.status && !hasChildren);
    await collection.updateOne({_id:task.id},{
      ...(statusChanged ? {$set:{status:statusColumn,manualStatus:statusColumn,emptyBoardStatus:'todo'}} : {}),$inc:{version:1}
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
      const projectResponsible = await requireCardMove(card.id,true);
      const assign = !projectResponsible && await confirmBoardResponsibility(s,actorId,{
        id:card.id,workspaceId:parent.workspaceId,projectId:parent.projectId,shared:parent.shared,workAccessRootId:card.workAccessRootId,
      },input.confirmResponsibility);
      assignMap.set(card.id, assign);
    }
    await requireCompletedSubtasks(s,selected.map(card=>card.id),statusColumn);
    const destinationLane = [...inColumn(siblings,columnId).filter(card => !requestedSet.has(card.id)), ...selected];
    await collection.updateOne({_id:parent.id},{$inc:{boardRevision:1}},opt(s));
    await saveOrder(destinationLane,columnId,requestedSet);
    if (remaining.length) await saveOrder(remaining,sourceColumnId,requestedSet);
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
  const projectResponsible = await requireCardMove(taskId,fromColumn !== columnId);
  if ((input.sourceColumnId !== undefined && input.sourceColumnId !== fromColumn) ||
      (input.expectedPosition !== undefined && input.expectedPosition !== (task.boardPositionRevision ?? null))) {
    throw new ApiError(409,'ตำแหน่งการ์ดเปลี่ยนแล้ว กรุณาดูบอร์ดล่าสุดก่อนย้ายอีกครั้ง',boardCardPositionChangedCode);
  }
  if (fromColumn !== columnId) await requireCompletedSubtasks(s,[taskId],statusColumn);
  const assignOnMove = fromColumn!==columnId && !projectResponsible && await confirmBoardResponsibility(s,actorId,{
    id:taskId,workspaceId:parent.workspaceId,projectId:parent.projectId,shared:parent.shared,workAccessRootId:task.workAccessRootId,
  },input.confirmResponsibility);
  const lane = inColumn(siblings,columnId).filter(item=>item.id!==taskId);
  const target = lane.findIndex(item => item.id === input.anchorId);
  if (input.anchorId != null && target < 0) {
    throw new ApiError(409,'ตำแหน่งปลายทางเปลี่ยนแล้ว กรุณาดูบอร์ดล่าสุดก่อนย้ายอีกครั้ง',boardCardPositionChangedCode);
  }
  lane.splice(target < 0 ? lane.length : target + Number(input.after === true),0,task);
  await collection.updateOne({_id:parent.id},{$inc:{boardRevision:1}},opt(s));
  await saveOrder(lane,columnId,new Set([taskId]));
  if (fromColumn === columnId) return updateProjectActivity(s,parent.projectId);

  const statusChanged = await moveCardStatusAndHistory(task, columnId, assignOnMove);
  if (statusChanged && statusColumn) await recalculateAncestors(s,parent.workspaceId,parent.id);
  await updateProjectActivity(s,parent.projectId,statusChanged);
}

async function recordBatch(s:Store, batch:string, actorId:string, body:string) {
  const tasks = await rows(s,'tasks').find({deletedBatch:batch},{...opt(s),projection:{id:1}}).toArray();
  if (tasks.length) await rows(s,'history').insertMany(tasks.map(task => eventDocument(task.id,actorId,body)),opt(s));
}

type TaskDeletionTarget = {_id:string; parentId:string | null; version:number};

async function taskDeletionTargets(s:Store, task:AuthorizedTask) {
  const ids = [task.id,...await descendantIds(s,task.workspaceId,task.id)];
  return rows(s,'tasks').find<TaskDeletionTarget>({_id:{$in:ids},deletedBatch:null},
    {...opt(s),projection:{_id:1,parentId:1,version:1}}).sort({_id:1}).toArray();
}

function taskDeleteReview(task:AuthorizedTask, targets:TaskDeletionTarget[]):TaskDeleteReview {
  const review = createHash('sha256').update(JSON.stringify([
    task.id,task.workspaceId,task.projectId,task.title,targets.map(target=>[target._id,target.parentId,target.version]),
  ])).digest('hex');
  return {title:task.title,descendants:targets.length-1,version:task.version,review};
}

export async function reviewTaskDeletion(s:Store, actorId:string, id:string):Promise<TaskDeleteReview> {
  const task = await getTask(s,actorId,id,false,'edit');
  if (!task.canDelete) throw noDelete();
  return taskDeleteReview(task,await taskDeletionTargets(s,task));
}

export async function deleteTask(s:Store, actorId:string, id:string, version:unknown, confirmation?:unknown) {
  const task = await getTask(s,actorId,id,false,'write');
  if (!task.canDelete) throw noDelete();
  const targets = await taskDeletionTargets(s,task);
  if (confirmation !== undefined && confirmation !== taskDeleteReview(task,targets).review) {
    throw new ApiError(409,'งานหรืองานย่อยมีการเปลี่ยนแปลง กรุณาตรวจผลกระทบล่าสุดก่อนยืนยันอีกครั้ง',taskDeleteReviewChangedCode);
  }
  checkVersion(task,version);
  const batch = randomUUID();
  const now = Date.now();
  const ids = targets.map(target=>target._id);
  await rows(s,'tasks').updateMany({_id:{$in:ids},deletedBatch:null},{$set:{deletedBatch:batch,deletedRoot:id,
    deletedAt:new Date(now).toISOString(),expiresAt:new Date(now+30*86400000).toISOString(),boardPositionRevision:randomUUID()},$inc:{version:1}},opt(s));
  await closeCollaborationGrants(s,{workspaceId:task.workspaceId,scopeType:'task',scopeIds:ids,pendingOnly:true},actorId);
  await recordBatch(s,batch,actorId,'ย้ายงานเข้าถังขยะ');
  await recordWorkAudit(s,task,actorId,'delete',{deleted:false},{deleted:true,affectedCount:ids.length});
  await recalculateAncestors(s,task.workspaceId,task.parentId,true);
  await updateProjectActivity(s,task.projectId,true);
}

export async function restoreTask(s:Store, actorId:string, id:string, version:unknown) {
  const task = await getTask(s,actorId,id,true,'write');
  if (!task.canDelete) throw noDelete();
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
  checkTaskDraftScope(task,input.expectedDraftScope);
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
  {id = randomUUID(), imageName, hasFiles = false, submission}:
    {id?:string;imageName?:string;hasFiles?:boolean;submission?:CommentSubmission} = {},
) {
  const {body,bodyHtml,parentId,parentAuthorId,projectId,creatorId,workContributions,mentionIds} = await validateComment(s,actorId,taskId,input,Boolean(imageName || hasFiles),true);
  submission ??= await commentSubmission(input);
  const existing = await findSubmittedComment(s,taskId,actorId,submission);
  if (existing) return {id:existing,created:false};
  await rows(s,'comments').insertOne({_id:id,id,taskId,authorId:actorId,body,parentId,createdAt:new Date().toISOString(),
    ...submission,...(bodyHtml ? {bodyHtml} : {}),imageName:imageName ?? null,seq:seq()},opt(s));
  const recipients = await taskParticipants(s,taskId,creatorId,workContributions);
  const mentioned = new Set(mentionIds);
  await recordTaskActivity(s,taskId,actorId,recipients.filter(userId => userId !== parentAuthorId && !mentioned.has(userId)),{kind:'comment',commentId:id});
  if (parentAuthorId && !mentioned.has(parentAuthorId)) await recordTaskActivity(s,taskId,actorId,[parentAuthorId],{kind:'reply',commentId:id});
  await recordTaskActivity(s,taskId,actorId,mentionIds,{kind:'mention',commentId:id});
  await updateProjectActivity(s,projectId);
  return {id,created:true};
}

export async function readCommentSubmission(s:Store,actorId:string,taskId:string,request:unknown) {
  const requestId = requireCommentRequestId(request);
  await getTask(s,actorId,taskId,false,'edit');
  return {saved:await hasSubmittedComment(s,taskId,actorId,requestId)};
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

function requireChecklistRequestId(value:unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) {
    throw new ApiError(400,'รหัสคำขอเพิ่มเช็กลิสต์ไม่ถูกต้อง');
  }
  return value;
}

async function visibleChecklist(s:Store,actorId:string,task:AuthorizedTask,items:ChecklistItem[]):Promise<ChecklistItem[]> {
  // Derive one link per active child, so retries, edits, trash/restore and
  // reparenting cannot leave a second checklist entry or a stale status.
  const ids = items.flatMap(item=>item.linkedTaskId ? [item.linkedTaskId] : []);
  if (!task.boardOnly && ids.length === 0) return items;
  const children = await rows(s,'tasks').find({
    ...(!task.boardOnly ? {_id:{$in:ids}} : {}),
    parentId:task.id,workspaceId:task.workspaceId,projectId:task.projectId,deletedBatch:null,boardOnly:{$ne:true},
    workAccessRootId:task.workAccessRootId ?? null,
  },{...opt(s),projection:{_id:1,title:1,status:1}}).sort({seq:1,_id:1}).toArray();
  const visible = new Set(children.map(child=>child._id));
  if (task.shared) {
    for (const id of visible) {
      try { await getTask(s,actorId,id); }
      catch (error) {
        if (!(error instanceof ApiError) || ![403,404].includes(error.status)) throw error;
        visible.delete(id);
      }
    }
  }
  const manual = items.map(({linkedTaskId,...item})=>linkedTaskId && visible.has(linkedTaskId) ? {...item,linkedTaskId} : item);
  if (!task.boardOnly) return manual;
  const annotated = new Set(ids);
  const links = children.filter(child=>visible.has(child._id) && !annotated.has(child._id))
    .map(child=>({id:child._id,title:child.title,done:child.status === 'done',linkedTaskId:child._id}));
  return [...manual,...links];
}

export async function readChecklistSubmission(s:Store,actorId:string,taskId:string,request:unknown,expectedDraftScope?:unknown) {
  const requestId = requireChecklistRequestId(request);
  const task = await getTask(s,actorId,taskId,false,'edit');
  checkTaskDraftScope(task,expectedDraftScope);
  const receipt = await rows(s,'checklist_add_receipts').findOne<{itemId?:string}>(
    {_id:composite(actorId,taskId,requestId)},{...opt(s),projection:{itemId:1}},
  );
  if (!receipt) return {accountId:actorId,saved:false};
  if (!receipt.itemId) return {accountId:actorId,saved:true};
  const checklist:ChecklistItem[] = task.checklist ?? [];
  return {accountId:actorId,saved:true,present:checklist.some(item=>item.id===receipt.itemId)};
}

export async function editChecklist(s:Store, actorId:string, taskId:string, input:Input) {
  const action = choice(input.action,['add','toggle','remove'] as const);
  const task = await getTask(s,actorId,taskId,false,action === 'toggle' ? 'checklist-toggle' : 'write');
  if (action === 'toggle' && !task.canToggleChecklist) {
    throw new ApiError(403,'คุณไม่มีสิทธิ์เปลี่ยนสถานะเช็กลิสต์ของงานนี้',checklistToggleForbiddenCode);
  }
  checkTaskDraftScope(task,input.expectedDraftScope);
  const checklist:ChecklistItem[] = task.checklist ?? [];
  const result = async ()=>({checklist:await visibleChecklist(s,actorId,task,checklist)});
  let receipt: { _id: string; taskId: string; requestHash: string; expiresAt: Date } | undefined;
  let checklistChange:ChecklistHistoryChange;
  if (action === 'add') {
    const title = stringField(input.title,'ชื่อรายการ',checklistTitleLimit,true);
    const description = input.description === undefined ? '' : stringField(input.description,'รายละเอียดเช็กลิสต์',checklistDescriptionLimit);
    const linkedTaskId = input.linkedTaskId === undefined ? undefined : idField(input.linkedTaskId);
    if (input.requestId !== undefined) {
      const requestId = requireChecklistRequestId(input.requestId);
      const _id = composite(actorId,taskId,requestId);
      const requestHash = createHash('sha256').update(JSON.stringify([title,description,linkedTaskId ?? null])).digest('hex');
      const existing = await rows(s,'checklist_add_receipts').findOne({_id},opt(s));
      if (existing) {
        const matches = existing.requestHash ? existing.requestHash === requestHash : !description && !linkedTaskId
          && existing.titleHash === createHash('sha256').update(title).digest('hex');
        if (!matches) throw new ApiError(409,'รหัสคำขอนี้ถูกใช้กับรายการเช็กลิสต์อื่นแล้ว');
        return result();
      }
      receipt = {_id,taskId,requestHash,expiresAt:new Date(Date.now() + 24 * 60 * 60 * 1000)};
    }
    if (!task.boardOnly) throw new ApiError(400,'เพิ่มเช็กลิสต์ได้จากการ์ดเท่านั้น');
    if (linkedTaskId) throw new ApiError(409,'เมื่อสร้างงานย่อย ระบบจะเพิ่มรายการเชื่อมให้โดยอัตโนมัติ');
    if (checklist.length >= 100) throw new ApiError(400,'เพิ่มเช็กลิสต์ได้สูงสุด 100 รายการ');
    const id = randomUUID();
    const item:ChecklistItem = {id,title,done:false,...(description ? {description} : {})};
    checklist.push(item);
    checklistChange = {itemId:id,title,before:null,after:false};
  } else {
    const id = idField(input.itemId);
    const index = checklist.findIndex(item=>item.id===id);
    if (index === -1) throw new ApiError(409,'รายการถูกลบแล้ว หรือเป็นรายการเชื่อมที่ต้องแก้ผ่านงานย่อย',checklistChangedCode);
    const item = checklist[index];
    if (action === 'remove') {
      if (input.expectedDone !== undefined && typeof input.expectedDone !== 'boolean') {
        throw new ApiError(400,'สถานะเช็กลิสต์ไม่ถูกต้อง');
      }
      if (input.expectedDone !== undefined && input.expectedDone !== item.done) {
        throw new ApiError(409,'สถานะรายการเปลี่ยนไปแล้ว กรุณาตรวจรายการก่อนลบอีกครั้ง',checklistChangedCode);
      }
      checklistChange = {itemId:id,title:item.title,before:item.done,after:null};
      checklist.splice(index,1);
    } else {
      if (typeof input.done !== 'boolean') throw new ApiError(400,'สถานะเช็กลิสต์ไม่ถูกต้อง');
      if (!task.canEdit && item.linkedTaskId && (await visibleChecklist(s,actorId,task,[item]))[0].linkedTaskId) {
        throw new ApiError(409,'รายการนี้อัปเดตตามสถานะงานย่อย',checklistChangedCode);
      }
      if (item.done === input.done) return result();
      checklistChange = {itemId:id,title:item.title,before:item.done,after:input.done};
      item.done = input.done;
    }
  }
  const written = await rows(s,'tasks').updateOne({_id:taskId},{$set:{checklist}},opt(s));
  if (!written.matchedCount) throw noAccess();
  if (receipt) await rows(s,'checklist_add_receipts').insertOne({...receipt,itemId:checklistChange.itemId},opt(s));
  const messages = {add:'เพิ่มรายการเช็กลิสต์',toggle:'เปลี่ยนสถานะเช็กลิสต์',remove:'ลบรายการเช็กลิสต์'};
  const workScope = task.workAccessRootId ? {workspaceId:task.workspaceId,workAccessRootId:task.workAccessRootId} : undefined;
  await recordEvent(s,taskId,actorId,messages[action],{checklistChange,...(workScope ? {workScope} : {})});
  await recordWorkAudit(s,task,actorId,'checklist',{checklistDone:checklistChange.before},{checklistDone:checklistChange.after},{checklistChange});
  await updateProjectActivity(s,task.projectId);
  return result();
}

export async function taskDetails(s:Store, actorId:string, taskId:string, includeDraftContext = false) {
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
  const allEvents = await historyForTask(s,taskId);
  const {visible} = await readWorkRoles(s,actorId,allEvents.flatMap(event=>event.workScope ? [event.workScope] : []));
  const events = allEvents.filter(event=>!event.workScope || visible(event.workScope));
  const authorIds = [...new Set([...rawComments.map(row=>row.authorId),
    ...events.flatMap(row=>[row.authorId,row.contribution?.userId])].filter(Boolean))];
  const users = await rows(s,'users').find({_id:{$in:authorIds}},{...opt(s),projection:{id:1,name:1}}).toArray();
  const names = new Map(users.map(user => [user.id,user.name]));
  const comments = rawComments.map(({id,authorId,body,bodyHtml,parentId,createdAt,imageName}) => ({
    id,authorId,authorName:names.get(authorId),body,parentId,createdAt,
    ...(bodyHtml ? {bodyHtml} : {}),
    ...(imageName ? {image:{name:imageName,url:commentImagePath(taskId,id)}} : {}),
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
  const history = events.map(({id,authorId,body,createdAt,contribution,checklistChange}) => {
    const authorName = names.get(authorId) ?? 'ระบบ';
    const transition = transitionById.get(id);
    const feedback = transition?.reviewPart ? {part:transition.reviewPart,note:transition.reviewNote,
      stage:transition.fromStatus,authorName,createdAt} : null;
    if (!reviewFeedback && currentCycle && feedback) reviewFeedback = feedback;
    if (transition && terminal.has(transition.fromStatus) && !terminal.has(transition.toStatus)) currentCycle = false;
    return {id,authorName,body,createdAt,reviewFeedback:feedback,changes:byEvent.get(id) ?? [],
      ...(contribution ? {contribution:{...contribution,personName:names.get(contribution.userId) ?? 'ผู้ร่วมงานเดิม'}} : {}),
      ...(checklistChange ? {checklistChange} : {})};
  });
  const draftScope = includeDraftContext && taskDraftScope(task);
  return {comments,history,reviewFeedback,checklist:await visibleChecklist(s,actorId,task,task.checklist ?? []),
    canToggleChecklist:task.canToggleChecklist,attachments:taskFiles,
    taskKey:task.taskKey,storyPoints:task.storyPoints,description:task.description ?? '',descriptionHtml:task.descriptionHtml ?? null,version:task.version,
    descriptionRevision:taskDescriptionRevision(task),
    ...(draftScope ? {accountId:actorId,draftScope} : {}),
    ...(!task.shared ? {workContributions:task.workContributions ?? []} : {})};
}

export async function editWorkContribution(s:Store,actorId:string,id:string,input:Input) {
  const task = await getTask(s,actorId,id,false,'write');
  if (task.shared) throw noAccess();
  const expected = input.expectedContribution;
  if (expected === undefined) checkVersion(task,input.version);
  else if (expected !== null && (typeof expected !== 'string' || expected.length > 512)) {
    throw new ApiError(400,'กรุณาระบุหน้าที่เดิมของผู้ร่วมงาน');
  }
  const action = choice(input.action,['set','remove'] as const);
  const userId = idField(input.userId);
  const current:WorkContribution[] = task.workContributions ?? [];
  const previous = current.find(item=>item.userId === userId);
  const responsibility = action === 'set' ? stringField(input.responsibility,'หน้าที่ของผู้ร่วมงาน',500) : undefined;
  if (expected !== undefined && expected !== workContributionRevision(previous) && previous?.responsibility !== responsibility) {
    throw new ApiError(409,'ผู้ร่วมงานหรือหน้าที่เปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุดก่อนบันทึก',workContributionChangedCode);
  }
  if (responsibility !== undefined) await checkedWorkPeople(s,task,[userId]);
  if (previous?.responsibility === responsibility) return {workContributions:current,version:task.version};
  const workContributions = current.filter(item=>item.userId !== userId);
  if (responsibility !== undefined) workContributions.push({userId,responsibility,revision:randomUUID()});
  const result = await rows(s,'tasks').updateOne({_id:id,version:task.version},{$set:{workContributions},$inc:{version:1}},opt(s));
  if (!result.matchedCount) throw new ApiError(409,'งานมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุดก่อนลองอีกครั้ง');
  const contribution:WorkContributionChange = {userId,before:previous?.responsibility ?? null,after:responsibility ?? null};
  await recordEvent(s,id,actorId,'อัปเดตบันทึกหน้าที่',{
    contribution,...(task.workAccessRootId ? {workScope:{workspaceId:task.workspaceId,workAccessRootId:task.workAccessRootId}} : {}),
  });
  await recordWorkAudit(s,task,actorId,'role',{contributorIds:current.map(row=>row.userId)},
    {contributorIds:workContributions.map(row=>row.userId),contributionEdited:true},{contribution});
  if (!previous && action === 'set') await recordTaskActivity(s,id,actorId,[userId],{kind:'duty'});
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
