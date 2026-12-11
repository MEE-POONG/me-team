import { createHash } from 'node:crypto';
import { rows, type Store } from './mongo.ts';
import { requireProjectSlot } from './project-quota.ts';
import { ApiError, idField, noAccess } from './task-validation.ts';

export async function moveProject(store:Store, actorId:string, projectId:string, destination:unknown, confirmation?:unknown) {
  const destinationId = idField(destination);
  const options = {session:store.session};
  const projects = rows(store,'projects');
  const project = await projects.findOne({_id:projectId},options);
  if (!project) throw noAccess();
  const sourceId = project.workspaceId;
  if (sourceId===destinationId) throw new ApiError(400,'เลือกพื้นที่ปลายทางที่ต่างจากพื้นที่เดิม');
  const workspaceIds = [sourceId,destinationId].sort();
  const workspaces = rows(store,'workspaces');
  const members = rows(store,'members');
  const spaces = await workspaces.find({_id:{$in:workspaceIds}},options).toArray();
  const owners = await members.countDocuments({workspaceId:{$in:workspaceIds},userId:actorId,role:'owner'},options);
  if (spaces.length!==2 || owners!==2) throw noAccess();
  if (!spaces.some(space=>space.type==='organization')) throw new ApiError(400,'พื้นที่ต้นทางหรือปลายทางต้องเป็นพื้นที่บริษัท');
  if (confirmation !== undefined) {
    // All task and membership writes serialize through the workspace mutation counter.
    for (const id of workspaceIds) await workspaces.updateOne({_id:id},{$inc:{mutationVersion:1}},options);
  }
  const source = {workspaceId:sourceId,projectId};
  const tasks = rows(store,'tasks');
  const moving = await tasks.find(source,{...options,projection:{_id:1,parentId:1}}).sort({_id:1}).toArray();
  const linked = {taskId:{$in:moving.map(task=>task._id)}};
  const destinationMembers = await members.find({workspaceId:destinationId},{...options,projection:{userId:1}}).toArray();
  const eligibleMembers = new Set(destinationMembers.map(member=>member.userId));
  const projectMembers:string[] = project.memberIds ?? [];
  const managerIds:string[] = project.managerIds ?? [];
  const memberIds = projectMembers.filter(id=>eligibleMembers.has(id));
  const assignments = rows(store,'assignments');
  const removedAssignment = {...linked,userId:{$nin:destinationMembers.map(member=>member.userId)}};
  const removed = await assignments.find(removedAssignment,{...options,projection:{_id:1,userId:1}}).sort({_id:1}).toArray();
  const people = await rows(store,'users').find({_id:{$in:[...new Set(removed.map(row=>row.userId))]}},{...options,projection:{name:1}}).sort({_id:1}).toArray();
  const shares = rows(store,'task_shares');
  const codes = rows(store,'task_invite_codes');
  const projectShares = rows(store,'project_shares');
  const shareIds = await shares.distinct('_id',linked,options);
  const codeIds = await codes.distinct('_id',linked,options);
  const projectShareIds = await projectShares.distinct('_id',{projectId},options);
  const review = createHash('sha256').update(JSON.stringify([
    projectId,sourceId,destinationId,moving.map(task=>task._id),destinationMembers.map(member=>member.userId).sort(),
    projectMembers,managerIds,removed.map(row=>row._id),shareIds.sort(),codeIds.sort(),projectShareIds.sort(),
  ])).digest('hex');
  if (confirmation === undefined) return {
    review, tasks:moving.filter(task=>!task.parentId).length, subtasks:moving.filter(task=>task.parentId).length,
    removedAssignees:people.map(person=>person.name), removedAssignments:removed.length,
    revokedShares:shareIds.length+codeIds.length+projectShareIds.length, revokedProjectManagers:managerIds.length,
  };
  if (confirmation!==review) throw new ApiError(409,'ข้อมูลเปลี่ยนไป กรุณาเปิดหน้าตรวจสอบการย้ายอีกครั้ง');
  const creatorId = project.creatorId ?? actorId;
  await requireProjectSlot(store,creatorId,destinationId,projectId);
  await assignments.deleteMany(removedAssignment,options);
  await shares.deleteMany(linked,options);
  await codes.deleteMany(linked,options);
  await projectShares.deleteMany({projectId},options);
  await tasks.updateMany(source,{$set:{workspaceId:destinationId},$inc:{version:1}},options);
  await projects.updateOne({_id:projectId,workspaceId:sourceId},{$set:{workspaceId:destinationId,memberIds,managerIds:[],creatorId},
    $max:{lastActivityAt:new Date().toISOString()}},options);
  return {ok:true};
}
