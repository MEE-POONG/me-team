import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { WorkAccessReview } from '../shared/work-access.ts';
import { currentUser } from './accounts.ts';
import type { ImageService } from './comment-files.ts';
import { imageUrlFor } from './image-url.ts';
import { rows, type Store } from './mongo.ts';
import { recordProjectAudit, restrictWorkAudit } from './project-audit.ts';
import { updateProjectActivity } from './project-activity.ts';
import { closeCollaborationGrants } from './collaboration-invitations.ts';
import { ApiError, idField, noAccess } from './task-validation.ts';
import { restrictChecklistHistory, type WorkAccessFields, type WorkPolicy } from './work-visibility.ts';
import { advanceWorkImages, reviewWorkImages } from './work-images.ts';

type Root = {_id:string;workspaceId:string;projectId:string | null;title:string;workAccess?:WorkPolicy};
const options = (store:Store) => ({session:store.session});
const reviewRevision = (fields:unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

async function ownerRoot(store:Store, actor:{id:string;demo:boolean}, id:string, lock = false) {
  if (actor.demo) throw noAccess();
  const root = await rows(store,'tasks').findOne<Root>({_id:id,parentId:null,deletedBatch:null},options(store));
  if (!root) throw noAccess();
  const team = await rows(store,'workspaces').findOne({_id:root.workspaceId},options(store));
  const member = team && await rows(store,'members').findOne({workspaceId:root.workspaceId,userId:actor.id},options(store));
  if (!member || (!root.workAccess && (team.type !== 'group' || !root.projectId))) throw noAccess();
  if (member.role !== 'owner') throw new ApiError(403,'เฉพาะเจ้าของทีมเท่านั้นที่จัดการสมาชิกงานได้');
  if (lock) await rows(store,'workspaces').updateOne({_id:root.workspaceId},{$inc:{mutationVersion:1}},options(store));
  return root;
}

export async function workTreeIds(store:Store,workspaceId:string,projectId:string | null,id:string) {
  const tasks = await rows(store,'tasks').find({workspaceId,projectId},{...options(store),projection:{_id:1,parentId:1}}).toArray();
  const children = new Map<string,string[]>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    if (!children.has(task.parentId)) children.set(task.parentId,[]);
    children.get(task.parentId).push(task._id);
  }
  const ids = new Set([id]);
  for (const parent of ids) for (const child of children.get(parent) ?? []) ids.add(child);
  return [...ids];
}

async function reviewWork(store:Store, root:Root) {
  const ids = await workTreeIds(store,root.workspaceId,root.projectId,root._id);
  const roster = await rows(store,'members').find({workspaceId:root.workspaceId},
    {...options(store),projection:{_id:0,userId:1,role:1}}).toArray();
  const owners = roster.filter(row=>row.role === 'owner').map(row=>row.userId).sort();
  const members = new Set<string>(roster.filter(row=>row.role !== 'owner').map(row=>row.userId));
  const rosterRevision = [owners,[...members].sort()];
  const people = (await rows(store,'users').find({_id:{$in:[...owners,...members]}},{
    ...options(store),projection:{_id:0,id:1,name:1,imageUrl:imageUrlFor('users'),'profileDisplay.showPhoto':1},
  }).sort({seq:1,_id:1}).toArray()).map(({id,name,imageUrl,profileDisplay})=>({
    id,name,...(imageUrl && profileDisplay?.showPhoto !== false ? {imageUrl} : {}),
  }));
  const existingAssigneeIds = (await rows(store,'assignments').distinct('userId',{taskId:{$in:ids}},options(store))).sort();
  const directInvites = {workspaceId:root.workspaceId,scopeType:'task',scopeId:{$in:ids}};
  const activeInvites = await rows(store,'collaboration_invitations').find({...directInvites,
    status:{$in:['accepted','pending_review','pending_approval','objected','pending_acceptance']}},
    {...options(store),projection:{recipientId:1}}).toArray();
  const creators = await rows(store,'tasks').distinct('creatorId',{_id:{$in:ids}},options(store));
  const project = root.projectId && await rows(store,'projects').findOne({_id:root.projectId,workspaceId:root.workspaceId},
    {...options(store),projection:{managerIds:1,assigneeIds:1,creatorId:1}});
  const suggestedIds = [...new Set<string>([...creators,...existingAssigneeIds,...activeInvites.map(row=>row.recipientId),
    project?.creatorId,...project?.managerIds ?? [],...project?.assigneeIds ?? []])].filter(id=>members.has(id)).sort();
  const legacyShares = activeInvites.length + await rows(store,'task_shares').countDocuments({taskId:{$in:ids}},options(store)) +
    await rows(store,'task_invite_codes').countDocuments({taskId:{$in:ids}},options(store));
  const images = await reviewWorkImages(store,root._id,ids);
  const revision = root.workAccess
    ? reviewRevision([root.workAccess.revision,rosterRevision])
    : reviewRevision([ids.sort(),rosterRevision,existingAssigneeIds,suggestedIds,legacyShares,images.imageReview]);
  const review:WorkAccessReview = {restricted:Boolean(root.workAccess),revision,people,
    memberIds:(root.workAccess?.memberIds ?? suggestedIds).filter(id=>members.has(id)),ownerIds:owners,suggestedIds,existingAssigneeIds,legacyShares,...images};
  return {review,ids,members,rosterRevision};
}

export async function migrateWorkImages(store:Store,req:IncomingMessage,id:string,body:Record<string,unknown>,service:ImageService) {
  return advanceWorkImages(store,service,async (tx,lock)=>{
    const user = await currentUser(tx,req);
    if (!user) throw new ApiError(401,'กรุณาเข้าสู่ระบบอีกครั้ง');
    const root = await ownerRoot(tx,user,id,lock);
    if (!root.workAccess) throw new ApiError(409,'เปิดใช้สิทธิ์เฉพาะงานก่อนย้ายรูปเดิม');
    return root;
  },body.imageReview,body.after,body.phase);
}

export async function getWorkAccess(store:Store,actor:{id:string;demo:boolean},id:string) {
  return (await reviewWork(store,await ownerRoot(store,actor,id))).review;
}

export async function editWorkAccess(store:Store,actor:{id:string;demo:boolean},id:string,input:Record<string,unknown>) {
  const root = await ownerRoot(store,actor,id,true);
  if (!Array.isArray(input.memberIds)) throw new ApiError(400,'กรุณาเลือกสมาชิกงาน');
  const memberIds = [...new Set(input.memberIds.map(idField))].sort();
  const {review,ids,members,rosterRevision} = await reviewWork(store,root);
  if (input.revision !== review.revision) throw new ApiError(409,'รายชื่อหรือสิทธิ์เปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุด');
  if (memberIds.some(member=>!members.has(member))) throw new ApiError(400,'เลือกสมาชิกจากพื้นที่ของงานนี้');
  await restrictWorkAudit(store,ids,id);
  if (root.workAccess && memberIds.length === review.memberIds.length && memberIds.every(id=>review.memberIds.includes(id))) return review;
  const policy:WorkPolicy = {memberIds,revision:randomUUID()};
  const allowed = [...review.ownerIds,...memberIds];
  const tasks = store.db.collection<WorkAccessFields>('tasks');
  const scope = {_id:{$in:ids},workspaceId:root.workspaceId};
  await tasks.updateOne({_id:id},{$set:{workAccess:policy}},options(store));
  await tasks.updateMany(scope,{$set:{workAccessRootId:id},$inc:{version:1},
    $pull:{workContributions:{userId:{$nin:allowed}}}},options(store));
  await rows(store,'assignments').deleteMany({taskId:{$in:ids},userId:{$nin:allowed}},options(store));
  if (!root.workAccess) {
    await rows(store,'task_shares').deleteMany({taskId:{$in:ids}},options(store));
    await rows(store,'task_invite_codes').deleteMany({taskId:{$in:ids}},options(store));
    await closeCollaborationGrants(store,{workspaceId:root.workspaceId,scopeType:'task',scopeIds:ids},actor.id);
    await restrictChecklistHistory(store,ids,root.workspaceId,id);
  }
  await recordProjectAudit(store,{projectId:root.projectId,workspaceId:root.workspaceId,workRootId:id,actorId:actor.id,
    entity:'membership',entityId:id,action:'role',title:root.title,before:{restricted:review.restricted,workMemberIds:review.memberIds},
    after:{restricted:true,workMemberIds:memberIds}});
  await updateProjectActivity(store,root.projectId);
  return {...review,restricted:true,legacyShares:0,memberIds,revision:reviewRevision([policy.revision,rosterRevision])};
}
