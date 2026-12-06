import { randomUUID } from 'node:crypto';
import { nextSeq, rows, type Store } from './mongo.ts';
import { idField, noAccess, stringField } from './task-validation.ts';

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
