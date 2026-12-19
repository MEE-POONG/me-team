import type { IncomingMessage, ServerResponse } from 'node:http';
import { publicProjectKeyPattern } from '../shared/project-publication.ts';
import { readAttachment, sendFileAttachment } from './attachments.ts';
import type { ImageService } from './comment-files.ts';
import { extensions, MAX_IMAGE_BYTES, type UploadedImage } from './image-resource.ts';
import { readSnapshot, rows, type Store } from './mongo.ts';
import { readPublicProjectAssetScope, readPublicProjectPersonImage } from './project-publication.ts';
import { ApiError, noAccess } from './task-validation.ts';

const assetBase = `/api/public/projects/(${publicProjectKeyPattern})`;
const workBase = `${assetBase}/work/([1-9]\\d*|w[0-9a-f]{24})`;
const projectCover = new RegExp(`^${assetBase}/cover$`);
const portrait = new RegExp(`^${assetBase}/people/([0-9a-f]{24})/image$`);
const workAsset = new RegExp(`^${workBase}(?:/comments/([\\w-]{1,128}))?/(cover|image|files/([\\w-]{1,128}))$`);

export async function handlePublicProjectAsset(store:Store,req:IncomingMessage,res:ServerResponse,path:string,service:ImageService) {
  const project = projectCover.exec(path);
  const work = workAsset.exec(path);
  const person = portrait.exec(path);
  if (!project && !work && !person) return false;
  if (req.method !== 'GET') {
    res.setHeader('Allow','GET');
    throw new ApiError(405,'วิธีเรียกใช้ไฟล์ไม่ถูกต้อง');
  }
  const [,key,workKey,commentId,kind,fileId] = work ?? project ?? [person[0],person[1]];
  res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
  if (work && !fileId && (commentId ? kind !== 'image' : kind !== 'cover')) throw noAccess();

  async function readImageScope(tx:Store):Promise<UploadedImage> {
    if (person) {
      const image = await readPublicProjectPersonImage(tx,key,person[2]);
      if (!image?.resourceId) throw noAccess();
      return image;
    }
    const scope = await readPublicProjectAssetScope(tx,key,workKey);
    if (!scope) throw noAccess();
    if (!commentId) {
      if (!scope.image) throw noAccess();
      return scope.image;
    }
    const comment = await rows(tx,'comments').findOne({_id:commentId,taskId:scope.taskId},{session:tx.session,projection:{_id:1}});
    const image = comment && await rows(tx,'comment_images').findOne({_id:commentId,taskId:scope.taskId},{session:tx.session});
    if (!image) throw noAccess();
    return image as unknown as UploadedImage;
  }

  if (fileId) {
    const file = await readSnapshot(store,async tx=>{
      const scope = await readPublicProjectAssetScope(tx,key,workKey);
      if (!scope?.taskId) throw noAccess();
      if (commentId && !await rows(tx,'comments').findOne({_id:commentId,taskId:scope.taskId},{session:tx.session,projection:{_id:1}})) throw noAccess();
      return readAttachment(tx,scope.taskId,commentId ?? null,fileId,req.headers);
    });
    if (!await readSnapshot(store,tx=>readPublicProjectAssetScope(tx,key,workKey))) throw noAccess();
    sendFileAttachment(res,file);
    return true;
  }
  const image = await readSnapshot(store,readImageScope);
  const {bytes,mimeType} = await service.readImage(image.resourceId,image.publicUrl);
  const current = await readSnapshot(store,readImageScope);
  if (current.resourceId !== image.resourceId) throw noAccess();
  if (!Object.hasOwn(extensions,mimeType) || bytes.length > MAX_IMAGE_BYTES
    || (!image.publicUrl && (mimeType !== image.mimeType || bytes.length !== image.size))) {
    throw new ApiError(502,'ข้อมูลไฟล์รูปภาพไม่ตรงกับข้อมูลที่บันทึกไว้');
  }
  res.writeHead(200,{'Content-Type':mimeType,'Content-Length':bytes.length,'Cache-Control':'private, no-store'});
  res.end(bytes);
  return true;
}
