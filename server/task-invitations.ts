import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { workspacePath } from '../shared/routes.ts';
import { currentUser, digest, emailAddress } from './accounts.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { appMail } from './recovery-mail.ts';
import { ApiError, choice, noAccess } from './task-validation.ts';
import { shareWorkspaceTypes } from './task-shares.ts';

type Actor = {id:string; email:string; demo:boolean};
export type TaskShareMail = {base:URL; send:(email:string, link:string)=>Promise<void>};
const inviteLifetime = 7 * 86400000;
const invalidInvite = () => new ApiError(400,'ลิงก์เชิญใช้ไม่ได้หรือหมดอายุแล้ว');

export function taskShareMail():TaskShareMail | null {
  const mail = appMail();
  if (!mail) return null;
  return {base:mail.base,send:(email,link) => mail.send(email,'คำเชิญเข้าถึงงานใน MeTeam',
    `คุณได้รับคำเชิญให้เข้าถึงงานใน MeTeam เปิดลิงก์ภายใน 7 วัน แล้วเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ\n\n${link}`)};
}

async function shareableTask(store:Store, taskId:string) {
  const options = {session:store.session};
  const task = await rows(store,'tasks').findOne({_id:taskId,projectId:{$ne:null},deletedBatch:null},options);
  if (!task) return null;
  const workspace = await rows(store,'workspaces').findOne({_id:task.workspaceId,type:{$in:shareWorkspaceTypes}},options);
  return workspace ? task : null;
}

async function lockWorkspace(store:Store, workspaceId:string) {
  await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},{session:store.session});
}

async function requireShareManager(store:Store, actor:Actor, taskId:string, write = false) {
  if (actor.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแชร์งาน');
  const task = await shareableTask(store,taskId);
  if (!task) throw noAccess();
  const member = await rows(store,'members').findOne({workspaceId:task.workspaceId,userId:actor.id},{session:store.session});
  if (!member) throw noAccess();
  if (!['owner','manager'].includes(member.role)) throw new ApiError(403,'เฉพาะเจ้าของพื้นที่หรือผู้จัดการเท่านั้นที่แชร์งานได้');
  if (write) await lockWorkspace(store,task.workspaceId);
  return task;
}

export async function listTaskShares(store:Store, actor:Actor, taskId:string) {
  await requireShareManager(store,actor,taskId);
  const entries = await rows(store,'task_shares').find({taskId},{session:store.session,
    projection:{email:1,role:1,userId:1,expiresAt:1},sort:{email:1}}).toArray();
  return {shares:entries.map(entry => ({
    id:entry._id,email:entry.email,role:entry.role,status:entry.userId ? 'accepted' : 'pending',
    ...(entry.expiresAt ? {expiresAt:new Date(entry.expiresAt).toISOString()} : {}),
  }))};
}

export async function inviteToTask(store:Store, req:IncomingMessage, taskId:string, input:{email?:unknown; role?:unknown; delivery?:unknown}, getMail:()=>TaskShareMail | null) {
  const token = randomBytes(32).toString('hex');
  const tokenDigest = digest(token);
  const {email,mail} = await atomic(store,async tx => {
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    const task = await requireShareManager(tx,actor,taskId,true);
    const email = emailAddress(input.email);
    if (!email) throw new ApiError(400,'รูปแบบอีเมลไม่ถูกต้อง');
    if (email === emailAddress(actor.email)) throw new ApiError(400,'บัญชีของคุณมีสิทธิ์เข้าถึงงานนี้แล้ว');
    const role = choice(input.role,['view','edit'] as const);
    const delivery = choice(input.delivery ?? 'link',['link','email'] as const);
    const mail = delivery === 'email' ? getMail() : null;
    if (delivery === 'email' && !mail) throw new ApiError(503,'ระบบส่งอีเมลยังไม่พร้อมใช้งาน คุณสามารถสร้างลิงก์เชิญให้ผู้ที่มีบัญชี MeTeam แล้ว');
    const shares = rows(tx,'task_shares');
    const options = {session:tx.session};
    const recipient = delivery === 'link' ? await rows(tx,'users').findOne({email,demo:{$nin:[1,true]}},
      {...options,projection:{id:1},collation:{locale:'en',strength:2}}) : null;
    if (delivery === 'link' && !recipient) throw new ApiError(400,'การคัดลอกลิงก์เชิญต้องใช้อีเมลของผู้ที่มีบัญชี MeTeam แล้ว');
    if (recipient && await rows(tx,'members').findOne({workspaceId:task.workspaceId,userId:recipient.id},options)) {
      throw new ApiError(400,'บัญชีนี้มีสิทธิ์เข้าถึงงานผ่านพื้นที่ทำงานอยู่แล้ว');
    }
    const existing = await shares.findOne({taskId,email},options);
    if (existing?.userId) throw new ApiError(409,'อีเมลนี้มีสิทธิ์เข้าถึงแล้ว คุณเปลี่ยนสิทธิ์ได้จากรายชื่อผู้รับเชิญ');
    const now = Date.now();
    if (existing?.expiresAt > now) throw new ApiError(409,'อีเมลนี้มีคำเชิญที่ยังใช้ได้');
    const id = existing?._id ?? randomUUID();
    const invitation = {_id:id,taskId,workspaceId:task.workspaceId,email,role,tokenDigest,expiresAt:now+inviteLifetime,
      ...(recipient ? {targetUserId:recipient.id} : {})};
    await shares.replaceOne({_id:id},invitation,{...options,upsert:true});
    return {email,mail};
  });

  const fragment = 'task-invite='+token;
  if (!mail) return {ok:true,link:`${workspacePath}#${fragment}`};
  const link = new URL(workspacePath,mail.base);
  link.hash = fragment;
  try {
    await mail.send(email,link.href);
  } catch {
    await rows(store,'task_shares').deleteOne({tokenDigest}).catch(() => console.error('MeTeam task invitation cleanup failed'));
    throw new ApiError(502,'ส่งคำเชิญทางอีเมลไม่สำเร็จ กรุณาลองอีกครั้ง');
  }
  return {ok:true};
}

export async function updateTaskShare(store:Store, actor:Actor, taskId:string, shareId:string, input:{role?:unknown}) {
  await requireShareManager(store,actor,taskId,true);
  const role = choice(input.role,['view','edit'] as const);
  const {matchedCount} = await rows(store,'task_shares').updateOne({_id:shareId,taskId},{$set:{role}},{session:store.session});
  if (!matchedCount) throw noAccess();
  return {ok:true};
}

export async function revokeTaskShare(store:Store, actor:Actor, taskId:string, shareId:string) {
  await requireShareManager(store,actor,taskId,true);
  const {deletedCount} = await rows(store,'task_shares').deleteOne({_id:shareId,taskId},{session:store.session});
  if (!deletedCount) throw noAccess();
  return {ok:true};
}

export async function acceptTaskInvite(store:Store, actor:Actor, token:unknown) {
  if (actor.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ');
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw invalidInvite();
  const shares = rows(store,'task_shares');
  const options = {session:store.session};
  const invite = await shares.findOne({tokenDigest:digest(token),expiresAt:{$gt:Date.now()}},options);
  if (!invite) throw invalidInvite();
  if (invite.email !== emailAddress(actor.email) || (invite.targetUserId && invite.targetUserId !== actor.id)) {
    throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ');
  }
  const task = await shareableTask(store,invite.taskId);
  if (!task || task.workspaceId !== invite.workspaceId) throw invalidInvite();
  await lockWorkspace(store,task.workspaceId);
  const member = await rows(store,'members').findOne({workspaceId:task.workspaceId,userId:actor.id},options);
  if (!member) await shares.updateOne({_id:invite._id},{$set:{userId:actor.id},$unset:{tokenDigest:'',expiresAt:'',targetUserId:''}},options);
  else await shares.deleteOne({_id:invite._id},options);
  return {taskId:task.id};
}
