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
import { cleanupQueuedImages, queueCleanup } from './entity-images.ts';
import { findSubmittedTaskCreation, submitTaskCreation, taskCreationInput } from './task-creation.ts';

export type ImageService = Pick<typeof resource,'readImage'|'uploadImage'|'deleteImage'> & Partial<Pick<typeof resource,'publicImageGone'>>;

async function actor(store:Store,req:IncomingMessage) {
  const user = await currentUser(store,req);
  if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
  return user;
}

async function saveWithImageUploads<T extends {attached: boolean}>(store: Store, service: ImageService,
  save: (uploadImage: ImageService['uploadImage']) => Promise<T>) {
  const uploaded: string[] = [];
  try {
    const result = await save(async (...args) => {
      const image = await service.uploadImage(...args);
      uploaded.push(image.resourceId);
      return image;
    });
    if (!result.attached) await cleanupQueuedImages(store, service, uploaded);
    return result;
  } catch (error) {
    // The transaction may already have linked these images if its commit acknowledgement was lost.
    if (!error.hasErrorLabel?.('UnknownTransactionCommitResult')) await cleanupQueuedImages(store, service, uploaded);
    throw error;
  }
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
  // The image provider replaces files for a record, so each upload attempt needs its own ID.
  const commentId = randomUUID();
  if (image && input.expectedDraftScope !== undefined) {
    task = await getTask(store,user.id,taskId,false,'edit');
    checkTaskDraftScope(task,input.expectedDraftScope);
  }
  try {
    const {id} = await saveWithImageUploads(store,service,async uploadImage => {
      const prepared = await prepareFiles(files,uploadImage,true);
      const uploaded = image ? await uploadImage(image,commentId,'TaskComment','image',task.workAccessRootId ? 'PRIVATE' : 'PUBLIC') : undefined;
      return atomic(store,async tx => {
        if ((await actor(tx,req)).id !== user.id) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
        const result = await addComment(tx,user.id,taskId,input,{id:commentId,imageName:uploaded?.filename,hasFiles:prepared.length > 0,submission});
        if (!result.created) return {id:result.id,attached:false};
        if (uploaded?.publicUrl && await rows(tx,'tasks').findOne({_id:taskId,workAccessRootId:{$exists:true}},
          {session:tx.session,projection:{_id:1}})) throw new ApiError(409,'งานเปลี่ยนเป็นสิทธิ์เฉพาะงานแล้ว กรุณาแนบรูปอีกครั้ง');
        await storeAttachments(tx,taskId,commentId,prepared);
        if (uploaded) await rows(tx,'comment_images').insertOne({_id:commentId,taskId,...uploaded},{session:tx.session});
        return {id:result.id,attached:true};
      });
    });
    return {id};
  } catch (error) {
    if (error.hasErrorLabel?.('UnknownTransactionCommitResult')) {
      if (await rows(store,'comments').findOne({_id:commentId,taskId},{projection:{_id:1},readConcern:{level:'majority'}})) return {id:commentId};
    }
    throw error;
  }
}

export async function addTaskAttachments(store:Store,req:IncomingMessage,taskId:string,service:ImageService) {
  const user = await actor(store,req);
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแนบไฟล์');
  await getTask(store,user.id,taskId,false,'edit');
  const files = await readTaskFilesForm(req);
  const {ids} = await saveWithImageUploads(store,service,async uploadImage => {
    const prepared = await prepareFiles(files,uploadImage);
    await atomic(store,async tx => {
      if ((await actor(tx,req)).id !== user.id) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
      await saveFilesForTask(tx,user.id,taskId,prepared);
    });
    return {ids:prepared.map(({file}) => file.id),attached:true};
  });
  return {ids};
}

export async function saveTaskWithAttachments(store:Store,req:IncomingMessage,service:ImageService,taskId?:string) {
  const user = await actor(store,req);
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแนบไฟล์');
  if (taskId) await getTask(store,user.id,taskId,false,'edit');
  const {files,input} = await readTaskEditForm(req);
  const creation = taskId ? undefined : await taskCreationInput(input,undefined,files);
  if (creation?.receipt) {
    const id = await findSubmittedTaskCreation(store,user.id,creation);
    if (id) return {id};
  }
  const {id} = await saveWithImageUploads(store,service,async uploadImage => {
    const prepared = await prepareFiles(files,uploadImage);
    return atomic(store,async tx => {
      if ((await actor(tx,req)).id !== user.id) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
      const result = creation ? await submitTaskCreation(tx,user.id,creation) : {id:taskId,created:false};
      if (taskId) await editTask(tx,user.id,taskId,input);
      const attached = Boolean(taskId || result.created);
      if (attached) await saveFilesForTask(tx,user.id,result.id,prepared);
      return {id:result.id,attached};
    });
  });
  return {id};
}

async function saveFilesForTask(tx:Store,actorId:string,taskId:string,files:PreparedFile[]) {
  const task = await getTask(tx,actorId,taskId,false,'write');
  await storeAttachments(tx,taskId,null,files);
  await recordEvent(tx,taskId,actorId,`แนบไฟล์ ${files.length} รายการ`);
  await updateProjectActivity(tx,task.projectId);
}

export async function removeTaskMedia(store:Store,req:IncomingMessage,taskId:string,commentId:string | null,fileId:string | null,service:ImageService) {
  const resourceId = await atomic(store,async tx => {
    const user = await actor(tx,req);
    const task = await getTask(tx,user.id,taskId,false,'write');
    const options = {session:tx.session};
    const comment = commentId ? await rows(tx,'comments').findOne({_id:commentId,taskId},options) : null;
    if (commentId && !comment) throw noAccess();
    if (comment && comment.authorId !== user.id) throw new ApiError(403,'ลบได้เฉพาะรูปหรือไฟล์ในความคิดเห็นของคุณ');

    let removedResourceId: string | undefined;
    if (fileId) {
      const removed = await rows(tx,'attachments').findOneAndDelete({_id:fileId,taskId,commentId},options);
      if (!removed) throw noAccess();
      removedResourceId = removed.resourceId;
      if (!removedResourceId) await rows(tx,'attachment_chunks').deleteMany({taskId,fileId},options);
    } else {
      if (!comment?.imageName) throw noAccess();
      const removed = await rows(tx,'comment_images').findOneAndDelete({_id:commentId,taskId},options);
      await rows(tx,'comments').updateOne({_id:commentId,taskId},{$unset:{imageName:''}},options);
      removedResourceId = removed?.resourceId;
    }

    if (removedResourceId) await queueCleanup(tx,removedResourceId);
    const message = !commentId ? 'นำไฟล์แนบออก' : fileId ? 'นำไฟล์แนบออกจากความคิดเห็น' : 'นำรูปออกจากความคิดเห็น';
    await recordEvent(tx,taskId,user.id,message);
    await updateProjectActivity(tx,task.projectId);
    return removedResourceId;
  });
  if (resourceId) await cleanupQueuedImages(store,service,[resourceId]);
  return {ok:true};
}

export async function loadFileAttachment(store:Store,req:IncomingMessage,taskId:string,commentId:string | null,fileId:string,service:ImageService,thumbnail=false) {
  return readAttachment(store,async tx => {
    await getTask(tx,(await actor(tx,req)).id,taskId);
    return taskId;
  },commentId,fileId,req.headers,service,thumbnail);
}

export async function loadCommentImage(store:Store,req:IncomingMessage,taskId:string,commentId:string,service:ImageService) {
  const metadataForReader = () => atomic(store,async tx => {
    const task = await getTask(tx,(await actor(tx,req)).id,taskId);
    const image = await rows(tx,'comment_images').findOne({_id:commentId,taskId},{session:tx.session});
    if (!image) throw new ApiError(404,'ไม่พบรูปแนบนี้');
    return {metadata:image,restricted:Boolean(task.workAccessRootId)};
  });
  let {metadata, restricted} = await metadataForReader();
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
  if ((await metadataForReader()).metadata.resourceId !== metadata.resourceId) throw noAccess();
  if (!metadata.publicUrl && (result.mimeType !== metadata.mimeType || result.bytes.length !== metadata.size)) throw new ApiError(502,'ข้อมูลไฟล์รูปภาพไม่ตรงกับรูปแนบ');
  return result;
}

