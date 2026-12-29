import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { WorkImageAdvance, WorkImagePhase, WorkImageReview } from '../shared/work-access.ts';
import type { ImageService } from './comment-files.ts';
import { cleanupQueuedImages, queueCleanup } from './entity-images.ts';
import { extensions, ImageStorageError, type UploadedImage } from './image-resource.ts';
import { atomic, readSnapshot, rows, type Store } from './mongo.ts';
import { updateProjectActivity } from './project-activity.ts';
import { publicImageGone } from './resource.ts';
import { ApiError } from './task-validation.ts';

type Scope = {_id:string;workspaceId:string;projectId:string | null};
type PublicImage = UploadedImage & {publicUrl:string};
type Source = {kind:'cover'|'comment';id:string;taskId:string;image:PublicImage};
type Retirement = {_id:string;rootId:string;resourceId:string;publicUrl:string;filename?:string;deletedAt?:Date};
type Authorize = (store:Store,lock?:boolean)=>Promise<Scope>;

async function inventory(store:Store,rootId:string,taskIds:string[]) {
  const options = {session:store.session};
  const covers = await rows(store,'tasks').find({_id:{$in:taskIds},'image.publicUrl':{$type:'string'}},
    {...options,projection:{image:1}}).sort({_id:1}).toArray();
  const comments = await rows(store,'comment_images').find({taskId:{$in:taskIds},publicUrl:{$type:'string'}},options).sort({_id:1}).toArray();
  const retirements = await rows(store,'work_image_retirements').find<Retirement>({rootId},options).sort({_id:1}).toArray();
  const images:Source[] = [
    ...covers.map(task=>({kind:'cover' as const,id:task._id,taskId:task._id,image:task.image})),
    ...comments.map(image=>({kind:'comment' as const,id:image._id,taskId:image.taskId,image:image as PublicImage})),
  ];
  const imageReview = createHash('sha256').update(JSON.stringify([
    images.map(source=>[source.kind,source.id,source.image.resourceId,source.image.publicUrl]),retirements.map(job=>job._id),
  ])).digest('hex');
  const review:WorkImageReview = {publicImages:images.length,retiringImages:retirements.length,imageReview};
  return {images,retirements,review};
}

export async function reviewWorkImages(store:Store,rootId:string,taskIds:string[]) {
  return (await inventory(store,rootId,taskIds)).review;
}

async function scopedInventory(store:Store,root:Scope) {
  const taskIds = await rows(store,'tasks').distinct('_id',{workspaceId:root.workspaceId,projectId:root.projectId,workAccessRootId:root._id},
    {session:store.session});
  return inventory(store,root._id,taskIds);
}

function selectedImage(store:Store,source:Source) {
  return rows(store,source.kind === 'cover' ? 'tasks' : 'comment_images');
}

async function replaceImage(store:Store,root:Scope,source:Source,privateImage:UploadedImage) {
  const options = {session:store.session};
  const inScope = {_id:source.taskId,workspaceId:root.workspaceId,projectId:root.projectId,workAccessRootId:root._id};
  const current = source.kind === 'cover'
    ? await selectedImage(store,source).updateOne({...inScope,'image.resourceId':source.image.resourceId,'image.publicUrl':source.image.publicUrl},
      {$set:{image:privateImage,imageRevision:randomUUID()},$inc:{version:1}},options)
    : await rows(store,'tasks').findOne(inScope,options) &&
      await selectedImage(store,source).updateOne({_id:source.id,taskId:source.taskId,resourceId:source.image.resourceId,publicUrl:source.image.publicUrl},
        {$set:privateImage,$unset:{publicUrl:'',imageId:''}},options);
  if (!current?.matchedCount) throw new ApiError(409,'รูปเดิมเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  const {resourceId,publicUrl} = source.image;
  const _id = createHash('sha256').update(JSON.stringify([root._id,resourceId,publicUrl])).digest('hex');
  await rows(store,'work_image_retirements').updateOne({_id},{$setOnInsert:{rootId:root._id,resourceId,publicUrl,filename:source.image.filename}},
    {...options,upsert:true});
  await updateProjectActivity(store,root.projectId);
}

async function copyImage(store:Store,root:Scope,source:Source,service:ImageService,authorize:Authorize) {
  const original = await service.readImage(source.image.resourceId,source.image.publicUrl);
  const accepted = extensions[original.mimeType];
  if (!accepted?.length) throw new ApiError(415,'ไม่รองรับชนิดรูปเดิม กรุณาตรวจสอบรูปที่แนบ');
  const oldName = source.image.filename ?? '';
  const filename = accepted.includes(extname(oldName).toLowerCase()) ? oldName : `image${accepted[0]}`;
  const file = new File([new Uint8Array(original.bytes)],filename,{type:original.mimeType});
  const replacement = await service.uploadImage(file,source.id,source.kind === 'cover' ? 'Task' : 'TaskComment','image','PRIVATE');
  if (replacement.resourceId === source.image.resourceId) throw new ApiError(502,'บริการจัดเก็บคืนตำแหน่งรูปเดิม กรุณาลองใหม่');
  try {
    if (replacement.publicUrl || replacement.mimeType !== original.mimeType || replacement.size !== original.bytes.length) {
      throw new ApiError(502,'ไม่สามารถยืนยันข้อมูลรูปที่เก็บส่วนตัว');
    }
    const verified = await service.readImage(replacement.resourceId);
    if (verified.mimeType !== original.mimeType || !verified.bytes.equals(original.bytes)) {
      throw new ApiError(502,'สำเนารูปส่วนตัวไม่ตรงกับรูปเดิม กรุณาลองใหม่');
    }
    await atomic(store,async tx=>{
      const latest = await authorize(tx,true);
      if (latest.workspaceId !== root.workspaceId || latest.projectId !== root.projectId) {
        throw new ApiError(409,'ตำแหน่งงานเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
      }
      await replaceImage(tx,latest,source,{resourceId:replacement.resourceId,filename:replacement.filename,
        mimeType:replacement.mimeType,size:replacement.size});
    });
  } catch (failure) {
    // A lost transaction response may still have linked the replacement. Keep the file until ownership is known.
    const field = source.kind === 'cover' ? 'image.resourceId' : 'resourceId';
    const attached = await selectedImage(store,source).findOne({_id:source.id,[field]:replacement.resourceId},{projection:{_id:1}});
    if (!attached) {
      await queueCleanup(store,replacement.resourceId);
      await cleanupQueuedImages(store,service,[replacement.resourceId]);
    }
    throw failure;
  }
}

async function retireImage(store:Store,job:Retirement,service:ImageService,authorize:Authorize) {
  await readSnapshot(store,async tx=>{
    await authorize(tx);
    const {resourceId} = job;
    for (const kind of ['tasks','projects','workspaces','users','comment_images']) {
      if (await rows(tx,kind).findOne({[kind === 'comment_images' ? 'resourceId' : 'image.resourceId']:resourceId},
        {session:tx.session,projection:{_id:1}})) throw new ApiError(409,'รูปเดิมยังถูกใช้งานในรายการอื่น จึงยังปิดลิงก์ไม่ได้','WORK_IMAGE_IN_USE');
    }
  });
  const jobs = rows(store,'work_image_retirements');
  if (!job.deletedAt) {
    await service.deleteImage(job.resourceId);
    await jobs.updateOne({_id:job._id},{$set:{deletedAt:new Date()}});
  }
  if (!await (service.publicImageGone ?? publicImageGone)(job.publicUrl)) {
    throw new ApiError(502,'ย้ายรูปไว้ส่วนตัวแล้ว แต่ลิงก์เดิมยังเปิดได้ กรุณาลองตรวจอีกครั้ง');
  }
  await jobs.deleteOne({_id:job._id});
}

function nextImageStep({images,retirements}: Awaited<ReturnType<typeof inventory>>, after: string, phase?: WorkImagePhase) {
  // Copies are ordered before retirements, including jobs created during this pass.
  const sourceKey = (source: Source) => `${source.kind === 'cover' ? '0' : '1'}:${source.id}`;
  const source = phase !== 'retire' && images.find(image=>sourceKey(image) > after);
  if (source) return {key:sourceKey(source), source, retirement:undefined};
  const retirement = phase !== 'copy' && retirements.find(job=>`2:${job._id}` > after);
  if (retirement) return {key:`2:${retirement._id}`, source:undefined, retirement};
}

function imageStepFailure(error: unknown, step: NonNullable<ReturnType<typeof nextImageStep>>) {
  if (!(error instanceof ImageStorageError && [400,404,413,415,422,502].includes(error.status)
    || error instanceof ApiError && ([415,502].includes(error.status) || error.code === 'WORK_IMAGE_IN_USE'))) throw error;
  const label = step.source ? (step.source.kind === 'cover' ? 'รูปปก' : 'รูปความคิดเห็น') : 'ลิงก์เดิม';
  const filename = step.source?.image.filename ?? step.retirement?.filename;
  return {label:filename ? `${label} · ${filename}` : label, message:error.message};
}

export async function advanceWorkImages(store:Store,service:ImageService,authorize:Authorize,revision:unknown,after?:unknown,phase?:unknown):Promise<WorkImageAdvance> {
  if (after !== undefined && (typeof after !== 'string' || (after !== '' && !/^[012]:[\w-]{1,160}$/.test(after)))) {
    throw new ApiError(400,'ตำแหน่งที่ย้ายรูปไม่ถูกต้อง กรุณาเริ่มใหม่');
  }
  const imagePhase = phase === 'copy' || phase === 'retire' ? phase : undefined;
  if (phase !== undefined && !imagePhase) throw new ApiError(400,'ขั้นตอนจัดการรูปไม่ถูกต้อง');
  const readInventory = () => readSnapshot(store,async tx=>{
    const root = await authorize(tx);
    return {root,...await scopedInventory(tx,root)};
  });
  const snapshot = await readInventory();
  if (snapshot.review.imageReview !== revision) throw new ApiError(409,'รายการรูปเดิมเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  if (imagePhase === 'retire' && snapshot.images.length) throw new ApiError(409,'ยังตรวจสำเนารูปส่วนตัวไม่ครบ กรุณาย้ายรูปที่เหลือก่อนปิดลิงก์เดิม');
  const step = nextImageStep(snapshot, typeof after === 'string' ? after : '', imagePhase);
  if (!step) return typeof after === 'string' ? {...snapshot.review,after,hasMore:false} : snapshot.review;
  let failure: WorkImageAdvance['failure'];
  try {
    if (step.source) await copyImage(store,snapshot.root,step.source,service,authorize);
    else await retireImage(store,step.retirement,service,authorize);
  } catch (error) {
    if (after === undefined) throw error;
    failure = imageStepFailure(error,step);
  }
  const latest = await readInventory();
  return after === undefined ? latest.review : {...latest.review,after:step.key,hasMore:Boolean(nextImageStep(latest,step.key,imagePhase)),...(failure && {failure})};
}
