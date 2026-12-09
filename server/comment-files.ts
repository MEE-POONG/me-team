import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { atomic, rows, type Store } from './mongo.ts';
import { currentUser } from './accounts.ts';
import { addComment, getTask, validateComment } from './tasks.ts';
import { ApiError } from './tasks.ts';
import { readCommentForm } from './request.ts';
import * as resource from './resource.ts';

export type ImageService = Pick<typeof resource,'readImage'|'uploadImage'|'deleteImage'>;

async function actor(store:Store,req:IncomingMessage) {
  const user = await currentUser(store,req);
  if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
  return user.id;
}

export async function attachImage(store:Store,req:IncomingMessage,taskId:string,service:ImageService) {
  const actorId = await actor(store,req);
  await getTask(store,actorId,taskId,false,'edit');
  const {image,input} = await readCommentForm(req);
  await validateComment(store,actorId,taskId,input,true);
  const commentId = randomUUID();
  const uploaded = await service.uploadImage(image,commentId);
  try {
    await atomic(store,async tx => {
      if (await actor(tx,req) !== actorId) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
      await addComment(tx,actorId,taskId,input,{commentId,name:uploaded.filename});
      await rows(tx,'comment_images').insertOne({_id:commentId,taskId,...uploaded},{session:tx.session});
    });
  } catch (error) {
    // A lost commit acknowledgement can leave a successfully attached image. Keep it if the outcome is unknown.
    if (error.hasErrorLabel?.('UnknownTransactionCommitResult')) {
      if (await rows(store,'comment_images').findOne({_id:commentId,resourceId:uploaded.resourceId},{readConcern:{level:'majority'}})) return {id:commentId};
      throw error;
    }
    try { await service.deleteImage(uploaded.resourceId); }
    catch { console.error('Me Resource cleanup required for file',uploaded.resourceId); }
    throw error;
  }
  return {id:commentId};
}

export async function loadCommentImage(store:Store,req:IncomingMessage,taskId:string,commentId:string,service:ImageService) {
  const { metadata, shared } = await atomic(store,async tx => {
    const task = await getTask(tx,await actor(tx,req),taskId);
    const image = await rows(tx,'comment_images').findOne({_id:commentId,taskId},{session:tx.session});
    if (!image) throw new ApiError(404,'ไม่พบรูปแนบนี้');
    return {metadata:image,shared:task.shared};
  });
  if (metadata.publicUrl) return {publicUrl: String(metadata.publicUrl)};
  const result = await service.readImage(metadata.resourceId);
  if (shared) await atomic(store,async tx => getTask(tx,await actor(tx,req),taskId));
  if (result.mimeType !== metadata.mimeType || result.bytes.length !== metadata.size) throw new ApiError(502,'ข้อมูลไฟล์รูปภาพไม่ตรงกับรูปแนบ');
  return result;
}

