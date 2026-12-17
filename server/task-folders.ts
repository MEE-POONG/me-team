import { randomUUID } from 'node:crypto';
import { nextSeq, rows, type Store } from './mongo.ts';
import { invalidateProjectBoards } from './project-activity.ts';
import { canWorkInProject } from './project-permissions.ts';
import { ApiError, idField, noAccess, stringField } from './task-validation.ts';
import { canReadWork, workPolicies, type WorkVisibleTask } from './work-visibility.ts';

export async function createTaskFolder(store:Store, userId:string, name:unknown) {
  const folder = {id:randomUUID(),name:stringField(name,'ชื่อโฟลเดอร์',80,true)};
  await rows(store,'task_folders').insertOne({_id:folder.id,...folder,userId,seq:nextSeq()},{session:store.session});
  return folder;
}

export async function renameTaskFolder(store:Store, userId:string, id:string, name:unknown) {
  const result = await rows(store,'task_folders').updateOne({_id:id,userId},{
    $set:{name:stringField(name,'ชื่อโฟลเดอร์',80,true)},
  },{session:store.session});
  if (!result.matchedCount) throw noAccess();
}

export async function deleteTaskFolder(store:Store, userId:string, id:string) {
  const options = {session:store.session};
  const result = await rows(store,'task_folders').deleteOne({_id:id,userId},options);
  if (!result.deletedCount) throw noAccess();
  await rows(store,'task_folder_links').deleteMany({userId,folderId:id},options);
}

export async function setTaskFolder(store:Store, userId:string, taskId:string, destination:unknown) {
  const options = {session:store.session};
  const links = rows(store,'task_folder_links');
  const key = {userId,taskId};
  if (destination === null) {
    await links.deleteOne(key,options);
    return null;
  }
  const folderId = idField(destination);
  // Serialize linking with folder deletion so a concurrent move cannot leave an orphan link.
  const folder = await rows(store,'task_folders').updateOne({_id:folderId,userId},{$inc:{linkRevision:1}},options);
  if (!folder.matchedCount) throw noAccess();
  await links.updateOne(key,{$set:{folderId}},{...options,upsert:true});
  return folderId;
}

type ProjectFolder = {id:string; name:string};
type ProjectWithFolders = Parameters<typeof canWorkInProject>[0] & {
  _id:string; workspaceId:string; taskFolders?:ProjectFolder[];
};

export function checkProjectFolder(project:{taskFolders?:ProjectFolder[]} | null, destination:unknown) {
  if (destination === null) return null;
  const folderId = idField(destination);
  if (!project?.taskFolders?.some(folder=>folder.id === folderId)) throw noAccess();
  return folderId;
}

// The source folder can hold cards from several projects. Move only the reviewed links.
async function movePersonalLinks(store:Store, userId:string, role:string, project:ProjectWithFolders,
  destination:string, source:unknown) {
  if (!source || typeof source !== 'object' || !('folderId' in source) || !('taskIds' in source) || !Array.isArray(source.taskIds)) {
    throw new ApiError(400,'กรุณาตรวจสอบโฟลเดอร์และงานที่เลือก');
  }
  const folderId = idField(source.folderId);
  const taskIds = source.taskIds.map(idField);
  if (new Set(taskIds).size !== taskIds.length) throw new ApiError(400,'มีงานซ้ำในรายการที่เลือก');
  const options = {session:store.session};
  const folders = rows(store,'task_folders');
  const sourceFolder = {_id:folderId,userId};
  const personal = await folders.updateOne(sourceFolder,{$inc:{linkRevision:1}},options);
  if (!personal.matchedCount) throw noAccess();
  const links = rows(store,'task_folder_links');
  const linkedFolder = {userId,folderId};
  const selectedLinks = {...linkedFolder,taskId:{$in:taskIds}};
  if (!taskIds.length) {
    if (await links.findOne(linkedFolder,options)) throw new ApiError(409,'เลือกงานจากโปรเจกต์นี้อย่างน้อยหนึ่งงานก่อนย้าย');
    await folders.deleteOne(sourceFolder,options);
    return;
  }
  const changed = () => new ApiError(409,'รายการงานเปลี่ยนแล้ว กรุณาเปิดหน้าต่างอีกครั้งและตรวจงานก่อนย้าย');
  if (await links.countDocuments(selectedLinks,options) !== taskIds.length) throw changed();
  const scope = {_id:{$in:taskIds},workspaceId:project.workspaceId,projectId:project._id,deletedBatch:null,
    boardOnly:{$ne:true},projectFolderId:null};
  const tasks = rows(store,'tasks');
  const selected = await tasks.find<WorkVisibleTask & {parentId?:string}>(scope,{
    ...options,projection:{workspaceId:1,parentId:1,workAccessRootId:1},
  }).toArray();
  if (selected.length !== taskIds.length) throw changed();
  const policies = await workPolicies(store,selected);
  for (const task of selected) {
    if (task.workAccessRootId && (!policies.has(task.workAccessRootId) || !canReadWork(task,userId,role,policies)
      || role !== 'owner' && !task.parentId)) throw noAccess();
  }
  const result = await tasks.updateMany(scope,{$set:{projectFolderId:destination,teamPlan:true}},options);
  if (result.matchedCount !== taskIds.length) throw changed();
  const removed = await links.deleteMany(selectedLinks,options);
  if (removed.deletedCount !== taskIds.length) throw changed();
  if (!await links.findOne(linkedFolder,options)) await folders.deleteOne(sourceFolder,options);
  await invalidateProjectBoards(store,[project._id]);
}

export async function changeProjectFolder(store:Store, userId:string, projectId:string, folderId:string | undefined,
  method:'POST' | 'PATCH' | 'DELETE', name:unknown, moveFrom?:unknown) {
  const options = {session:store.session};
  const projects = store.db.collection<ProjectWithFolders>('projects');
  const project = await projects.findOne({_id:projectId},options);
  if (!project) throw noAccess();
  const member = await rows(store,'members').findOne({workspaceId:project.workspaceId,userId},options);
  if (!canWorkInProject(project,userId,member?.role)) throw noAccess();
  const workspace = await rows(store,'workspaces').updateOne({_id:project.workspaceId,type:'group'},{$inc:{mutationVersion:1}},options);
  if (!workspace.matchedCount) throw noAccess();
  const scope = {_id:projectId,workspaceId:project.workspaceId};
  if (method === 'POST') {
    const folder = {id:randomUUID(),name:stringField(name,'ชื่อโฟลเดอร์',80,true)};
    if (moveFrom !== undefined) await movePersonalLinks(store,userId,member.role,project,folder.id,moveFrom);
    await projects.updateOne(scope,{$push:{taskFolders:folder}},options);
    return folder;
  }
  checkProjectFolder(project,folderId);
  if (method === 'PATCH') {
    await projects.updateOne({...scope,'taskFolders.id':folderId},{$set:{'taskFolders.$.name':stringField(name,'ชื่อโฟลเดอร์',80,true)}},options);
  } else {
    await projects.updateOne(scope,{$pull:{taskFolders:{id:folderId}}},options);
    await rows(store,'tasks').updateMany({workspaceId:project.workspaceId,projectId,projectFolderId:folderId},
      {$set:{teamPlan:true},$unset:{projectFolderId:1}},options);
    await invalidateProjectBoards(store,[projectId]);
  }
  return {ok:true};
}
