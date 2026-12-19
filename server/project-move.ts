import { createHash, randomUUID } from 'node:crypto';
import { canReceiveMovedProject, isPersonalProjectMoveToGroup, supportsProjectMove } from '../shared/workspace-permissions.ts';
import { rows, type Store } from './mongo.ts';
import { requireProjectSlot } from './project-quota.ts';
import { ApiError, idField, noAccess } from './task-validation.ts';
import { closeCollaborationGrants } from './collaboration-invitations.ts';
import { recordProjectAudit } from './project-audit.ts';
import type { WorkAccessFields } from './work-visibility.ts';
import { checkProjectWorkspace } from './project-details.ts';
import { projectOperationReceipt, replayProjectOperation, saveProjectOperation } from './project-operation-receipts.ts';

export async function moveProject(store:Store, actorId:string, projectId:string, destination:unknown, confirmation?:unknown,
  expectedWorkspaceId?:unknown,requestId?:unknown) {
  const destinationId = idField(destination);
  const receipt = projectOperationReceipt('move',actorId,projectId,requestId,expectedWorkspaceId,confirmation,destinationId);
  if (await replayProjectOperation(store,receipt)) return {ok:true,replayed:true};
  const options = {session:store.session};
  const projects = rows(store,'projects');
  const project = await projects.findOne({_id:projectId},options);
  if (!project) throw noAccess();
  const sourceId = project.workspaceId;
  const sameWorkspace = sourceId === destinationId;
  const invalidDestination = () => new ApiError(400,'เลือกพื้นที่ปลายทางที่ต่างจากพื้นที่เดิม');
  if (sameWorkspace && expectedWorkspaceId === undefined) throw invalidDestination();
  const workspaceIds = [...new Set([sourceId,destinationId])].sort();
  const workspaces = rows(store,'workspaces');
  const members = rows(store,'members');
  const spaces = await workspaces.find({_id:{$in:workspaceIds}},options).toArray();
  const sourceSpace = spaces.find(space=>space._id === sourceId);
  const destinationSpace = spaces.find(space=>space._id === destinationId);
  const memberships = await members.find({workspaceId:{$in:workspaceIds},userId:actorId},options).toArray();
  const sourceRole = memberships.find(member=>member.workspaceId === sourceId)?.role;
  const destinationRole = memberships.find(member=>member.workspaceId === destinationId)?.role;
  if (!sourceSpace || !destinationSpace || sourceRole !== 'owner' ||
    !canReceiveMovedProject(sourceSpace.type,destinationSpace.type,destinationRole)) throw noAccess();
  checkProjectWorkspace(sourceId,expectedWorkspaceId);
  if (sameWorkspace) throw invalidDestination();
  if (!supportsProjectMove(sourceSpace.type,destinationSpace.type)) throw new ApiError(400,'ไม่รองรับการย้ายระหว่างพื้นที่สองประเภทนี้');
  const projectName = project.name;
  const sourceName = sourceSpace.name;
  const destinationName = destinationSpace.name;
  if (confirmation !== undefined) {
    // All task and membership writes serialize through the workspace mutation counter.
    for (const id of workspaceIds) await workspaces.updateOne({_id:id},{$inc:{mutationVersion:1}},options);
  }
  const source = {workspaceId:sourceId,projectId};
  const tasks = rows(store,'tasks');
  const moving = await tasks.find(source,{...options,projection:{_id:1,parentId:1,boardOnly:1,deletedBatch:1}}).sort({_id:1}).toArray();
  const linked = {taskId:{$in:moving.map(task=>task._id)}};
  const destinationMembers = await members.find({workspaceId:destinationId},{...options,projection:{userId:1}}).toArray();
  const eligibleMembers = new Set(destinationMembers.map(member=>member.userId));
  const projectMembers:string[] = project.memberIds ?? [];
  const managerIds:string[] = project.managerIds ?? [];
  const projectAssignees:string[] = project.assigneeIds ?? [];
  const openStatuses = ['pending_review','pending_approval','objected','pending_acceptance'];
  const invitations = await rows(store,'collaboration_invitations').find({workspaceId:sourceId,$or:[
    {projectId,status:{$in:[...openStatuses,'accepted']}},
    {sourceProjectId:projectId,status:{$in:openStatuses}},
  ]},options).sort({_id:1}).toArray();
  const accepted = invitations.filter(invite=>invite.status === 'accepted');
  const invitedMembers = new Set(accepted.filter(invite=>invite.applied?.projectMember).map(invite=>invite.recipientId));
  const invitedAssignees = new Set(accepted.filter(invite=>invite.applied?.projectResponsible).map(invite=>invite.recipientId));
  const memberIds = projectMembers.filter(id=>eligibleMembers.has(id) && !invitedMembers.has(id));
  if (isPersonalProjectMoveToGroup(sourceSpace.type,destinationSpace.type) && !memberIds.includes(actorId)) {
    memberIds.push(actorId);
  }
  const retainedMembers = new Set(memberIds);
  const assigneeIds = projectAssignees.filter(id=>retainedMembers.has(id) && !invitedAssignees.has(id));
  const removedProjectAssigneeIds = new Set(projectAssignees.filter(id=>!assigneeIds.includes(id)));
  const assignments = rows(store,'assignments');
  const invitedAssignments = accepted.filter(invite=>invite.applied?.taskAssigned)
    .map(invite=>JSON.stringify([invite.scopeId,invite.recipientId]));
  const removedAssignment = {...linked,$or:[{userId:{$nin:destinationMembers.map(member=>member.userId)}},{_id:{$in:invitedAssignments}}]};
  const removed = await assignments.find(removedAssignment,{...options,projection:{_id:1,userId:1}}).sort({_id:1}).toArray();
  const shares = rows(store,'task_shares');
  const codes = rows(store,'task_invite_codes');
  const projectShares = rows(store,'project_shares');
  const shareIds = await shares.distinct('_id',linked,options);
  const codeIds = await codes.distinct('_id',linked,options);
  const projectShareIds = await projectShares.distinct('_id',{projectId},options);
  const review = createHash('sha256').update(JSON.stringify([
    actorId,projectId,sourceId,destinationId,projectName,sourceName,destinationName,project.boardRevision ?? null,
    moving.map(task=>[task._id,task.parentId ?? null,task.deletedBatch ?? null]),destinationMembers.map(member=>member.userId).sort(),
    projectMembers,managerIds,projectAssignees,removed.map(row=>row._id),shareIds.sort(),codeIds.sort(),projectShareIds.sort(),
    invitations.map(invite=>[invite._id,invite.status,invite.role,invite.applied ?? null]),project.publication?.status ?? null,
    project.publication?.revision ?? null,project.publication?.revisionRequest?.revision ?? null,
  ])).digest('hex');
  if (confirmation === undefined) {
    const removedTaskAssigneeIds = new Set(removed.map(row=>row.userId));
    const people = await rows(store,'users').find({_id:{$in:[...removedTaskAssigneeIds,...removedProjectAssigneeIds]}},
      {...options,projection:{name:1}}).sort({_id:1}).toArray();
    const active = moving.filter(task=>!task.deletedBatch);
    return {
      review,projectName,sourceName,destinationName,tasks:active.filter(task=>!task.parentId).length,
      cards:active.filter(task=>task.boardOnly).length,subtasks:active.filter(task=>task.parentId && !task.boardOnly).length,trash:moving.length-active.length,
      removedAssignees:people.filter(person=>removedTaskAssigneeIds.has(person._id)).map(person=>person.name), removedAssignments:removed.length,
      removedProjectAssignees:people.filter(person=>removedProjectAssigneeIds.has(person._id)).map(person=>person.name),
      revokedShares:shareIds.length+codeIds.length+projectShareIds.length+invitations.length+Number(project.publication?.status === 'published'), revokedProjectManagers:managerIds.length,
    };
  }
  if (confirmation!==review) throw new ApiError(409,'ข้อมูลเปลี่ยนไป กรุณาเปิดหน้าตรวจสอบการย้ายอีกครั้ง','project_move_review_changed');
  const creatorId = project.creatorId ?? actorId;
  await requireProjectSlot(store,creatorId,destinationId,projectId);
  await closeCollaborationGrants(store,{workspaceId:sourceId,projectId},actorId);
  await rows(store,'project_join_codes').deleteMany({workspaceId:sourceId,projectId},options);
  await rows(store,'project_join_requests').deleteMany({workspaceId:sourceId,projectId},options);
  await rows(store,'public_project_follows').updateMany({workspaceId:sourceId,projectId},{$set:{workspaceId:destinationId}},options);
  await rows(store,'public_project_template_tasks').deleteMany({workspaceId:sourceId,projectId},options);
  await assignments.deleteMany(removedAssignment,options);
  await shares.deleteMany(linked,options);
  await codes.deleteMany(linked,options);
  await projectShares.deleteMany({projectId},options);
  await rows(store,'project_notifications').deleteMany({workspaceId:sourceId,projectId},options);
  if (project.publication?.status === 'published' || project.publication?.status === 'pending') {
    await recordProjectAudit(store,{projectId,workspaceId:sourceId,actorId,entity:'sharing',entityId:projectId,action:'publish-revoke',
      title:project.name,before:{publicationStatus:project.publication.status},after:{publicationStatus:'revoked',reason:'ย้ายโปรเจกต์ออกจากพื้นที่เดิม'}});
  }
  await tasks.updateMany({...source,'workAccess.revision':{$exists:true}},[{$set:{
    'workAccess.memberIds':{$filter:{input:'$workAccess.memberIds',cond:{$in:['$$this',{$literal:[...eligibleMembers]}]}}},
    'workAccess.revision':randomUUID(),
  }}],options);
  await store.db.collection<WorkAccessFields>('tasks').updateMany({...source,workAccessRootId:{$exists:true}},
    {$pull:{workContributions:{userId:{$nin:[...eligibleMembers]}}}},options);
  await tasks.updateMany(source,{$set:{workspaceId:destinationId},$inc:{version:1}},options);
  await projects.updateOne({_id:projectId,workspaceId:sourceId},{$set:{workspaceId:destinationId,memberIds,managerIds:[],assigneeIds,creatorId,boardRevision:randomUUID()},
    $unset:{publication:'',donation:'','discovery.teamPublished':'',teamJoinQuotaExemptUserIds:''},$max:{lastActivityAt:new Date().toISOString()}},options);
  await recordProjectAudit(store,{projectId,workspaceId:destinationId,actorId,entity:'project',entityId:projectId,action:'move',
    title:project.name,before:{workspace:sourceName},after:{workspace:destinationName}});
  await saveProjectOperation(store,receipt);
  return {ok:true};
}
