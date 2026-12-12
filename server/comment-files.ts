import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { atomic, rows, type Store } from './mongo.ts';
import { currentUser } from './accounts.ts';
import { ApiError, addComment, checkTaskDraftScope, editTask, getTask, recordEvent, validateComment } from './tasks.ts';
import { noAccess } from './task-validation.ts';
import { readCommentForm, readTaskEditForm, readTaskFilesForm } from './request.ts';
import * as resource from './resource.ts';
import { prepareFiles, readAttachment, storeAttachments, type PreparedFile } from './attachments.ts';
import { updateProjectActivity } from './project-activity.ts';
import { commentSubmission, findSubmittedComment } from './comment-submission.ts';
import { cleanupQueuedImages } from './entity-images.ts';
import { submitTaskCreation, taskCreationInput } from './task-creation.ts';

export type ImageService = Pick<typeof resource,'readImage'|'uploadImage'|'deleteImage'> & Partial<Pick<typeof resource,'publicImageGone'>>;

async function actor(store:Store,req:IncomingMessage) {
  const user = await currentUser(store,req);
  if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
  return user;
}

export async function postCommentWithAttachments(store:Store,req:IncomingMessage,taskId:string,service:ImageService) {
  const user = await actor(store,req);
  let task = await getTask(store,user.id,taskId,false,'edit');
  const {image,files,input} = await readCommentForm(req);
  if (files.length && user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแนบไฟล์');
  await validateComment(store,user.id,taskId,input,true);
  const submission = await commentSubmission(input,image,files);
  const existing = await findSubmittedComment(store,taskId,user.id,submission);
  if (existing) return {id:existing};
  const prepared = await prepareFiles(files);
  // The image provider replaces files for a record, so each upload attempt needs its own ID.
  const commentId = randomUUID();
  if (image && input.expectedDraftScope !== undefined) {
    task = await getTask(store,user.id,taskId,false,'edit');
    checkTaskDraftScope(task,input.expectedDraftScope);
  }
  const uploaded = image ? await service.uploadImage(image,commentId,'TaskComment','image',task.workAccessRootId ? 'PRIVATE' : 'PUBLIC') : undefined;
  try {
    const posted = await atomic(store,async tx => {
      if ((await actor(tx,req)).id !== user.id) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
      const result = await addComment(tx,user.id,taskId,input,{id:commentId,imageName:uploaded?.filename,hasFiles:prepared.length > 0,submission});
      if (!result.created) return result;
      if (uploaded?.publicUrl && await rows(tx,'tasks').findOne({_id:taskId,workAccessRootId:{$exists:true}},
        {session:tx.session,projection:{_id:1}})) throw new ApiError(409,'งานเปลี่ยนเป็นสิทธิ์เฉพาะงานแล้ว กรุณาแนบรูปอีกครั้ง');
      await storeAttachments(tx,taskId,commentId,prepared);
      if (uploaded) await rows(tx,'comment_images').insertOne({_id:commentId,taskId,...uploaded},{session:tx.session});
      return result;
    });
    if (!posted.created && uploaded) await cleanupQueuedImages(store,service,[uploaded.resourceId]);
    return {id:posted.id};
  } catch (error) {
    // A lost commit acknowledgement can leave a successfully attached image. Keep it if the outcome is unknown.
    if (error.hasErrorLabel?.('UnknownTransactionCommitResult')) {
      if (await rows(store,'comments').findOne({_id:commentId,taskId},{projection:{_id:1},readConcern:{level:'majority'}})) return {id:commentId};
      throw error;
    }
    if (uploaded) await cleanupQueuedImages(store,service,[uploaded.resourceId]);
    throw error;
  }
}

export async function addTaskAttachments(store:Store,req:IncomingMessage,taskId:string) {
  const user = await actor(store,req);
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแนบไฟล์');
  await getTask(store,user.id,taskId,false,'edit');
  const files = await prepareFiles(await readTaskFilesForm(req));
  await atomic(store,async tx => {
    if ((await actor(tx,req)).id !== user.id) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
    await saveFilesForTask(tx,user.id,taskId,files);
  });
  return { ids: files.map(({file}) => file.id) };
}

export async function saveTaskWithAttachments(store:Store,req:IncomingMessage,taskId?:string) {
  const user = await actor(store,req);
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแนบไฟล์');
  if (taskId) await getTask(store,user.id,taskId,false,'edit');
  const {files,input} = await readTaskEditForm(req);
  const prepared = await prepareFiles(files);
  const creation = taskId ? undefined : await taskCreationInput(input,undefined,files);
  return atomic(store,async tx => {
    if ((await actor(tx,req)).id !== user.id) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
    const result = creation ? await submitTaskCreation(tx,user.id,creation) : {id:taskId,created:false};
    if (taskId) await editTask(tx,user.id,taskId,input);
    if (taskId || result.created) await saveFilesForTask(tx,user.id,result.id,prepared);
    return {id:result.id};
  });
}

async function saveFilesForTask(tx:Store,actorId:string,taskId:string,files:PreparedFile[]) {
  const task = await getTask(tx,actorId,taskId,false,'write');
  await storeAttachments(tx,taskId,null,files);
  await recordEvent(tx,taskId,actorId,`แนบไฟล์ ${files.length} รายการ`);
  await updateProjectActivity(tx,task.projectId);
}

export async function removeTaskAttachment(store:Store,req:IncomingMessage,taskId:string,fileId:string) {
  return atomic(store,async tx => {
    const user = await actor(tx,req);
    const task = await getTask(tx,user.id,taskId,false,'write');
    const options = {session:tx.session};
    const removed = await rows(tx,'attachments').deleteOne({_id:fileId,taskId,commentId:null},options);
    if (!removed.deletedCount) throw noAccess();
    await rows(tx,'attachment_chunks').deleteMany({taskId,fileId},options);
    await recordEvent(tx,taskId,user.id,'นำไฟล์แนบออก');
    await updateProjectActivity(tx,task.projectId);
    return {ok:true};
  });
}

export async function loadFileAttachment(store:Store,req:IncomingMessage,taskId:string,commentId:string | null,fileId:string) {
  const file = await atomic(store,async tx => {
    await getTask(tx,(await actor(tx,req)).id,taskId);
    return readAttachment(tx,taskId,commentId,fileId,req.headers);
  });
  await atomic(store,async tx => getTask(tx,(await actor(tx,req)).id,taskId));
  return file;
}

export async function loadCommentImage(store:Store,req:IncomingMessage,taskId:string,commentId:string,service:ImageService) {
  const metadataForReader = () => atomic(store,async tx => {
    const task = await getTask(tx,(await actor(tx,req)).id,taskId);
    const image = await rows(tx,'comment_images').findOne({_id:commentId,taskId},{session:tx.session});
    if (!image) throw new ApiError(404,'ไม่พบรูปแนบนี้');
    return {metadata:image,shared:task.shared,restricted:Boolean(task.workAccessRootId)};
  });
  let {metadata, shared, restricted} = await metadataForReader();
  if (metadata.publicUrl && !restricted) return {publicUrl: String(metadata.publicUrl)};
  let result:Awaited<ReturnType<ImageService['readImage']>>;
  try {
    result = await service.readImage(metadata.resourceId,restricted ? metadata.publicUrl : undefined);
  } catch (failure) {
    if (!restricted || !metadata.publicUrl) throw failure;
    const latest = (await metadataForReader()).metadata;
    if (latest.publicUrl || latest.resourceId === metadata.resourceId) throw failure;
    metadata = latest;
    result = await service.readImage(metadata.resourceId);
  }
  if (shared || restricted) await atomic(store,async tx => getTask(tx,(await actor(tx,req)).id,taskId));
  if (!metadata.publicUrl && (result.mimeType !== metadata.mimeType || result.bytes.length !== metadata.size)) throw new ApiError(502,'ข้อมูลไฟล์รูปภาพไม่ตรงกับรูปแนบ');
  return result;
}

