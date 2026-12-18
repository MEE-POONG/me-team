import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentUser, digest, sessionToken } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { atomic, readSnapshot, rows, type Store } from './mongo.ts';
import { readImageForm } from './request.ts';
import { redirectImage } from './image-resource.ts';
import type { UploadedImage } from './resource.ts';
import { ApiError, getTask, recordEvent } from './tasks.ts';
import { idField } from './task-validation.ts';
import { taskInviteRecipientImage } from './task-invitations.ts';
import { readTeamInviteRecipientImage, teamInviteRecipientImagePath } from './team-invitation-search.ts';
import { projectShareAccess } from './project-share-access.ts';
import { hasCollaborationProjectGrant } from './collaboration-access.ts';
import { updateProjectActivity } from './project-activity.ts';
import { checkProjectWorkspace } from './project-details.ts';
import { canCreateWorkspaceProject } from '../shared/workspace-permissions.ts';
import { pendingProjectInvitationImagePath } from '../shared/collaboration.ts';
import { readPendingProjectInvitationImage } from './collaboration-invitations.ts';
import { projectAudience } from './project-permissions.ts';

const models = {users:'User', workspaces:'Workspace', projects:'Project', tasks:'Task'} as const;
type Kind = keyof typeof models;
type Target = {kind:Kind; id:string};
type ImageMethod = 'GET' | 'PUT' | 'DELETE';
type ImageState = {image?:UploadedImage; imageRevision?:string; shared?:boolean; workspaceId?:string; projectId?:string | null; restricted?:boolean};
type ImageExpectation = {photo:string|null;workspaceId:string|null};

const missing = () => new ApiError(404,'ไม่พบรายการนี้ในพื้นที่ที่เข้าถึงได้');
const imageChanged = (kind:Kind,conditionalPhotoEdit:boolean) => new ApiError(
  409,'รูปภาพมีการเปลี่ยนแปลง กรุณาโหลดข้อมูลล่าสุดแล้วลองอีกครั้ง',
  conditionalPhotoEdit ? kind === 'projects' ? 'project_cover_changed' : 'profile_photo_changed' : undefined,
);

function checkImageExpectation(kind:Kind,state:ImageState,expected:ImageExpectation) {
  if (kind === 'projects') checkProjectWorkspace(state.workspaceId,expected.workspaceId ?? undefined);
  if (expected.photo !== null && expected.photo !== (state.image ? state.imageRevision ?? 'original' : 'none')) {
    throw imageChanged(kind,true);
  }
}

async function imageState(store:Store, target:Target, userId:string, method:ImageMethod, lock = false):Promise<ImageState> {
  const {kind,id} = target;
  const edit = method !== 'GET';
  if (kind === 'tasks') {
    const task = await getTask(store,userId,id,false,lock ? 'write' : edit ? 'edit' : 'read');
    return {image:task.image,imageRevision:task.imageRevision,shared:task.shared,projectId:task.projectId,restricted:Boolean(task.workAccessRootId)};
  }
  const options = {session:store.session};
  if (kind === 'users' && id !== userId) {
    if (edit) throw new ApiError(403,'เปลี่ยนรูปโปรไฟล์ได้เฉพาะบัญชีของคุณ');
    const memberships = rows(store,'members');
    const shared = await memberships.find({userId},{...options,projection:{_id:0,workspaceId:1}}).toArray();
    if (!await memberships.findOne({userId:id,workspaceId:{$in:shared.map(row => row.workspaceId)}},options)) throw missing();
  }
  const document = await rows(store,kind).findOne({_id:id}, {
    ...options, projection:{image:1,imageRevision:1,workspaceId:1,creatorId:1,
      ...(kind === 'projects' && !edit && {memberIds:1,managerIds:1,assigneeIds:1,discovery:1})},
  });
  if (!document) throw missing();
  if (kind !== 'users') {
    const workspaceId = kind === 'workspaces' ? id : document.workspaceId;
    const member = await rows(store,'members').findOne({workspaceId,userId},options);
    if (!member && !edit && kind === 'projects' && (await projectShareAccess(store,userId,id,workspaceId) ||
      await hasCollaborationProjectGrant(store,userId,workspaceId,id,false))) {
      return {image:document.image,shared:true};
    }
    if (!member) throw missing();
    if (!edit && kind === 'projects' && document.discovery) {
      const workspace = await rows(store,'workspaces').findOne({_id:workspaceId}, {...options,projection:{type:1}});
      const audience = projectAudience(document,userId,member.role,workspace?.type);
      if (audience === 'hidden' && !await hasCollaborationProjectGrant(store,userId,workspaceId,id,true)) throw missing();
    }
    if (edit && member.role !== 'owner') {
      const addingFirstCover = kind === 'projects' && method === 'PUT' && document.creatorId === userId &&
        !document.image && !document.imageRevision;
      const workspace = addingFirstCover ? await rows(store,'workspaces').findOne({_id:workspaceId},{...options,projection:{type:1}}) : null;
      if (!canCreateWorkspaceProject(member.role,workspace?.type)) throw new ApiError(403,'เฉพาะเจ้าของพื้นที่เท่านั้นที่เปลี่ยนรูปนี้ได้');
    }
    if (lock && kind === 'projects') await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},options);
  }
  return {image:document.image,imageRevision:document.imageRevision,...(kind === 'projects' ? {workspaceId:document.workspaceId} : {})};
}

export async function queueCleanup(store:Store, resourceId:string) {
  await rows(store,'image_cleanup').updateOne({_id:resourceId},{$set:{queuedAt:new Date()}},{
    upsert:true,session:store.session,
  });
}

async function cleanup(store:Store, service:ImageService, resourceId:string) {
  try {
    await service.deleteImage(resourceId);
    await rows(store,'image_cleanup').deleteOne({_id:resourceId});
  } catch {
    // Keep the ID for retry on subsequent image changes, including failed uploads that never linked.
    try { await queueCleanup(store,resourceId); }
    catch { console.error('Me Resource cleanup required for file',resourceId); }
  }
}

export async function cleanupAfterCommit(store:Store, service:ImageService, previous?:UploadedImage) {
  if (previous) await cleanup(store,service,previous.resourceId);
  try {
    const pending = await rows(store,'image_cleanup').findOne(
      previous ? {_id:{$ne:previous.resourceId}} : {}, {sort:{queuedAt:1}},
    );
    if (pending) await cleanup(store,service,pending._id);
  } catch {
    // The replacement committed and cleanup jobs remain durable.
  }
}

export async function cleanupQueuedImages(store: Store, service: ImageService, resourceIds: string[]) {
  for (const id of resourceIds) await cleanup(store, service, id);
}

async function persistChange(store:Store, req:IncomingMessage, target:Target, userId:string, before:ImageState, replacement:UploadedImage | null, revision:string, expected:ImageExpectation) {
  const {kind,id} = target;
  const token = sessionToken(req);
  await atomic(store,async tx => {
    const options = {session:tx.session};
    const session = await rows(tx,'sessions').updateOne(
      {_id:digest(token),userId,expiresAt:{$gt:Date.now()}},{$set:{lastImageChange:revision}},options,
    );
    if (!session.matchedCount) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
    const current = await imageState(tx,target,userId,replacement ? 'PUT' : 'DELETE',true);
    checkImageExpectation(kind,current,expected);
    if (current.restricted && replacement?.publicUrl) throw new ApiError(409,'งานเปลี่ยนเป็นสิทธิ์เฉพาะงานแล้ว กรุณาแนบรูปอีกครั้ง');
    if (before.imageRevision !== current.imageRevision || before.image?.resourceId !== current.image?.resourceId) {
      throw imageChanged(kind,expected.photo !== null);
    }
    const change = replacement ? {$set:{image:replacement,imageRevision:revision}} :
      {$unset:{image:''},$set:{imageRevision:revision}};
    await rows(tx,kind).updateOne({_id:id},{...change,...(kind === 'tasks' ? {$inc:{version:1}} : {})},options);
    if (kind === 'tasks') await recordEvent(tx,id,userId,replacement ? 'เปลี่ยนรูปปกงาน' : 'นำรูปปกงานออก');
    await updateProjectActivity(tx,kind === 'projects' ? id : current.projectId);
    if (before.image) await queueCleanup(tx,before.image.resourceId);
  });
}

export async function sendImage(res:ServerResponse, service:ImageService, image?:UploadedImage, authorize?:()=>Promise<void>, restricted = false) {
  if (!image) throw new ApiError(404,'ยังไม่มีรูปภาพ');
  if (image.publicUrl && !restricted) {
    await authorize?.();
    return redirectImage(res,image.publicUrl);
  }
  const {bytes,mimeType} = await service.readImage(image.resourceId,restricted ? image.publicUrl : undefined);
  await authorize?.();
  if (!image.publicUrl && (mimeType !== image.mimeType || bytes.length !== image.size)) throw new ApiError(502,'ข้อมูลไฟล์รูปภาพไม่ตรงกับข้อมูลที่บันทึกไว้');
  res.writeHead(200,{'Content-Type':mimeType,'Content-Length':bytes.length,'Cache-Control':'private, no-store'});
  res.end(bytes);
}

export async function handleEntityImage(store:Store,req:IncomingMessage,res:ServerResponse,path:string,service:ImageService):Promise<boolean> {
  const pending = req.method === 'GET' && pendingProjectInvitationImagePath.exec(path);
  if (pending) {
    const [,projectId,invitationId] = pending;
    const getImage = (accountId?:string) => readSnapshot(store,async tx => {
      const user = await currentUser(tx,req);
      if (!user || accountId && user.id !== accountId) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
      if (user.demo) throw missing();
      return {accountId:user.id,image:await readPendingProjectInvitationImage(tx,user.id,projectId,invitationId)};
    });
    const {accountId,image} = await getImage();
    await sendImage(res,service,image,async () => {
      const latest = (await getImage(accountId)).image;
      if (!latest || latest.resourceId !== image?.resourceId || latest.publicUrl !== image.publicUrl) throw missing();
    },true);
    return true;
  }
  const teamRecipient = req.method === 'GET' && teamInviteRecipientImagePath.exec(path);
  if (teamRecipient) {
    const [,workspaceId,personId] = teamRecipient;
    const params = new URL(req.url,'http://localhost').searchParams;
    const query = params.get('q');
    const projectId = params.has('projectId') ? idField(params.get('projectId')) : undefined;
    const getImage = (accountId?:string) => readSnapshot(store,async tx => {
      const user = await currentUser(tx,req);
      if (!user || accountId && user.id !== accountId) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
      return {accountId:user.id,image:await readTeamInviteRecipientImage(tx,user,workspaceId,personId,query,projectId)};
    });
    const {accountId,image} = await getImage();
    await sendImage(res,service,image,async () => {
      const latest = (await getImage(accountId)).image;
      if (!latest || latest.resourceId !== image?.resourceId || latest.publicUrl !== image.publicUrl) throw missing();
    },true);
    return true;
  }
  const recipient = /^\/api\/tasks\/([\w-]+)\/invite-recipients\/([\w-]+)\/image$/.exec(path);
  if (req.method === 'GET' && recipient) {
    const image = await atomic(store,async tx => {
      const user = await currentUser(tx,req);
      if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
      return taskInviteRecipientImage(tx,user,recipient[1],recipient[2]);
    });
    await sendImage(res,service,image);
    return true;
  }
  const match = /^\/api\/(users|workspaces|projects|tasks)\/([\w-]+)\/image$/.exec(path);
  if (!match) return false;
  const method = req.method;
  if (method !== 'GET' && method !== 'PUT' && method !== 'DELETE') throw new ApiError(405,'รูปภาพรองรับ GET, PUT และ DELETE');
  const target:Target = {kind:match[1] as Kind,id:match[2]};
  const {userId,before} = await atomic(store,async tx => {
    const user = await currentUser(tx,req);
    if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    return {userId:user.id,before:await imageState(tx,target,user.id,method)};
  });
  if (method === 'GET') {
    const checkAccess = () => atomic(store,async tx => {
      const user = await currentUser(tx,req);
      if (!user || user.id !== userId) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
      return imageState(tx,target,user.id,'GET');
    });
    const authorize = before.shared || before.restricted ? async ()=>{await checkAccess();} : undefined;
    try {
      await sendImage(res,service,before.image,authorize,before.restricted);
    } catch (failure) {
      if (res.headersSent || !before.restricted || !before.image?.publicUrl) throw failure;
      const latest = await checkAccess();
      if (latest.image?.publicUrl || latest.image?.resourceId === before.image.resourceId) throw failure;
      await sendImage(res,service,latest.image,authorize,latest.restricted);
    }
    return true;
  }
  const query = new URL(req.url,'http://localhost').searchParams;
  const expected = {
    photo:target.kind === 'users' || target.kind === 'projects' ? query.get('expectedPhoto') : null,
    workspaceId:target.kind === 'projects' ? query.get('expectedWorkspaceId') : null,
  };
  checkImageExpectation(target.kind,before,expected);
  if (method === 'PUT' || before.image) {
    const revision = randomUUID();
    let replacement:UploadedImage | null = null;
    if (method === 'PUT') {
      const {image} = await readImageForm(req);
      if (target.kind === 'projects' && (expected.photo !== null || expected.workspaceId !== null)) {
        await atomic(store,async tx => {
          const user = await currentUser(tx,req);
          if (!user || user.id !== userId) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
          checkImageExpectation(target.kind,await imageState(tx,target,user.id,method),expected);
        });
      }
      replacement = await service.uploadImage(image,revision,models[target.kind],'image',before.restricted ? 'PRIVATE' : 'PUBLIC');
    }
    try {
      await persistChange(store,req,target,userId,before,replacement,revision,expected);
    } catch (error) {
      if (error.hasErrorLabel?.('UnknownTransactionCommitResult')) {
        // An indeterminate commit may still own the upload. Only acknowledge our own revision.
        const committed = await rows(store,target.kind).findOne({_id:target.id,imageRevision:revision},{
          projection:{_id:1},readConcern:{level:'majority'},
        });
        if (!committed) throw error;
      } else {
        if (replacement) await cleanup(store,service,replacement.resourceId);
        throw error;
      }
    }
  }
  await cleanupAfterCommit(store,service,before.image);
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(method === 'PUT' ? {url:path} : {ok:true}));
  return true;
}
