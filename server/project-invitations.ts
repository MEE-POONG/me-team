import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { normalizeUsername } from '../shared/account.ts';
import { workspacePath } from '../shared/routes.ts';
import { currentUser, digest, emailAddress } from './accounts.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { requireJoinedProjectSlot } from './project-quota.ts';
import { shareWorkspaceTypes } from './project-share-access.ts';
import { findInviteRecipients, inviteLifetime, invalidInvite, maskedEmail, type TaskShareMail } from './task-invitations.ts';
import { ApiError, choice, noAccess } from './task-validation.ts';

type Actor = { id:string; email:string; demo:boolean };
type ShareProject = { _id:string; workspaceId:string; name:string; creatorId?:string; memberIds?:string[] };
const managerRoles = ['owner','manager'];

async function shareableProject(store:Store, projectId:string) {
  const options = {session:store.session};
  const project = await rows(store,'projects').findOne<ShareProject>({_id:projectId,demoSeed:{$ne:true}},options);
  if (!project) return null;
  const workspace = await rows(store,'workspaces').findOne({_id:project.workspaceId,type:{$in:shareWorkspaceTypes}},options);
  return workspace ? project : null;
}

async function lockWorkspace(store:Store, workspaceId:string) {
  await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},{session:store.session});
}

async function requireProjectShareManager(store:Store, actor:Actor, projectId:string, write = false) {
  if (actor.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริงเพื่อแชร์โปรเจกต์');
  const project = await shareableProject(store,projectId);
  if (!project) throw noAccess();
  const member = await rows(store,'members').findOne({workspaceId:project.workspaceId,userId:actor.id},{session:store.session});
  if (!member) throw noAccess();
  if (!managerRoles.includes(member.role)) throw new ApiError(403,'เฉพาะเจ้าของพื้นที่หรือผู้จัดการเท่านั้นที่แชร์โปรเจกต์ได้');
  if (write) await lockWorkspace(store,project.workspaceId);
  return project;
}

export async function findProjectInviteRecipients(store:Store, actor:Actor, projectId:string, input:string | null) {
  const project = await requireProjectShareManager(store,actor,projectId);
  return findInviteRecipients(store,actor.id,project.workspaceId,input,'project_shares',{projectId});
}

export async function listProjectShares(store:Store, actor:Actor, projectId:string) {
  const project = await requireProjectShareManager(store,actor,projectId);
  const shares = await rows(store,'project_shares').find({projectId,workspaceId:project.workspaceId},{
    session:store.session,projection:{email:1,recipientLabel:1,userId:1,expiresAt:1},sort:{email:1},
  }).toArray();
  return {shares:shares.map(share=>({
    id:share._id,email:share.recipientLabel ? maskedEmail(share.email) : share.email,
    recipientLabel:share.recipientLabel,role:'view',status:share.userId ? 'accepted' : 'pending',
    ...(share.expiresAt ? {expiresAt:new Date(share.expiresAt).toISOString()} : {}),
  }))};
}

export async function inviteToProject(store:Store, req:IncomingMessage, projectId:string,
  input:{email?:unknown;identifier?:unknown;recipientId?:unknown;delivery?:unknown}, getMail:()=>TaskShareMail | null) {
  const delivery = choice(input.delivery ?? 'link',['link','email','account'] as const);
  const identifier = input.identifier ?? input.email;
  const recipientId = delivery === 'account' && typeof input.recipientId === 'string' && input.recipientId.length <= 100
    ? input.recipientId : null;
  const requestedEmail = emailAddress(identifier);
  const username = delivery === 'account' && typeof identifier === 'string'
    ? normalizeUsername(identifier.trim().replace(/^@/,'')) : null;
  const token = randomBytes(32).toString('hex');
  const tokenDigest = digest(token);
  const {email,mail} = await atomic(store,async tx=>{
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    const project = await requireProjectShareManager(tx,actor,projectId,true);
    if (!recipientId && !requestedEmail && !username) throw new ApiError(400,delivery === 'account'
      ? 'กรุณาระบุอีเมลหรือชื่อผู้ใช้ที่ถูกต้อง' : 'รูปแบบอีเมลไม่ถูกต้อง');
    const mail = delivery === 'email' ? getMail() : null;
    if (delivery === 'email' && !mail) throw new ApiError(503,'ระบบส่งอีเมลยังไม่พร้อมใช้งาน คุณสามารถสร้างลิงก์เชิญให้ผู้ที่มีบัญชี MeTeam แล้ว');
    const options = {session:tx.session};
    const recipient = delivery !== 'email' ? await rows(tx,'users').findOne({
      ...(recipientId ? {id:recipientId} : requestedEmail ? {email:requestedEmail} : {username}),demo:{$nin:[1,true]},
    },{...options,projection:{email:1,name:1,username:1},...(requestedEmail && !recipientId ? {collation:{locale:'en',strength:2}} : {})}) : null;
    if (delivery === 'link' && !recipient) throw new ApiError(400,'การคัดลอกลิงก์เชิญต้องใช้อีเมลของผู้ที่มีบัญชี MeTeam แล้ว');
    if (delivery === 'account' && !recipient) throw new ApiError(404,'ไม่พบบัญชี MeTeam ที่ระบุ');
    const email = emailAddress(recipient?.email) ?? requestedEmail;
    if (!email) throw new ApiError(400,'บัญชีที่ระบุไม่มีอีเมล');
    if (email === emailAddress(actor.email) || (recipient && await rows(tx,'members').findOne({
      workspaceId:project.workspaceId,userId:recipient._id,
    },options))) throw new ApiError(400,'บัญชีนี้มีสิทธิ์เข้าถึงโปรเจกต์ผ่านพื้นที่ทำงานอยู่แล้ว');
    const shares = rows(tx,'project_shares');
    if (recipient && await shares.findOne({projectId,userId:recipient._id},options)) {
      throw new ApiError(409,'บัญชีนี้มีสิทธิ์เข้าถึงโปรเจกต์แล้ว');
    }
    const existing = await shares.findOne({projectId,email},options);
    if (existing?.userId) throw new ApiError(409,'อีเมลนี้มีสิทธิ์เข้าถึงโปรเจกต์แล้ว');
    const now = Date.now();
    if (existing?.expiresAt > now) throw new ApiError(409,'อีเมลนี้มีคำเชิญที่ยังใช้ได้');
    const id = existing?._id ?? randomUUID();
    await shares.replaceOne({_id:id},{
      projectId,workspaceId:project.workspaceId,email,createdBy:actor.id,expiresAt:now+inviteLifetime,
      ...(delivery === 'account' ? {inApp:true} : {tokenDigest}),
      ...(recipient ? {targetUserId:recipient._id} : {}),
      ...(recipientId && recipient ? {recipientLabel:recipient.name || recipient.username || maskedEmail(email)} : {}),
    },{...options,upsert:true});
    return {email,mail};
  });
  if (delivery === 'account') return {ok:true};
  const fragment = 'project-invite='+token;
  if (!mail) return {ok:true,link:`${workspacePath}#${fragment}`};
  const link = new URL(workspacePath,mail.base);
  link.hash = fragment;
  try { await mail.send(email,link.href,'project'); }
  catch {
    await rows(store,'project_shares').deleteOne({tokenDigest}).catch(()=>console.error('MeTeam project invitation cleanup failed'));
    throw new ApiError(502,'ส่งคำเชิญทางอีเมลไม่สำเร็จ กรุณาลองอีกครั้ง');
  }
  return {ok:true};
}

export async function revokeProjectShare(store:Store, actor:Actor, projectId:string, shareId:string) {
  const project = await requireProjectShareManager(store,actor,projectId,true);
  const result = await rows(store,'project_shares').deleteOne({_id:shareId,projectId,workspaceId:project.workspaceId},{session:store.session});
  if (!result.deletedCount) throw noAccess();
  return {ok:true};
}

export async function listAccountProjectInvites(store:Store, userId:string) {
  const options = {session:store.session};
  const invites = await rows(store,'project_shares').find({
    targetUserId:userId,inApp:true,expiresAt:{$gt:Date.now()},userId:{$exists:false},
  },{...options,projection:{projectId:1,workspaceId:1},sort:{expiresAt:1}}).toArray();
  if (!invites.length) return [];
  const workspaces = await rows(store,'workspaces').find({_id:{$in:invites.map(invite=>invite.workspaceId)},
    type:{$in:shareWorkspaceTypes}},{...options,projection:{_id:1}}).toArray();
  const projects = await rows(store,'projects').find<ShareProject>({
    _id:{$in:invites.map(invite=>invite.projectId)},workspaceId:{$in:workspaces.map(workspace=>workspace._id)},
  },{...options,projection:{name:1,workspaceId:1}}).toArray();
  const byId = new Map(projects.map(project=>[project._id,project]));
  return invites.flatMap(invite=>{
    const project = byId.get(invite.projectId);
    return project?.workspaceId === invite.workspaceId ? [{id:invite._id,title:project.name,role:'view'}] : [];
  });
}

export async function acceptProjectInvite(store:Store, actor:Actor, token:unknown, inviteId:unknown) {
  if (actor.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ');
  let invitation;
  if (typeof inviteId === 'string' && /^[a-f0-9-]{36}$/.test(inviteId)) {
    invitation = {_id:inviteId,targetUserId:actor.id,inApp:true};
  } else if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)) {
    invitation = {tokenDigest:digest(token)};
  } else throw invalidInvite();
  const shares = rows(store,'project_shares');
  const options = {session:store.session};
  const invite = await shares.findOne({...invitation,expiresAt:{$gt:Date.now()}},options);
  if (!invite) throw invalidInvite();
  if (invite.email !== emailAddress(actor.email) || (invite.targetUserId && invite.targetUserId !== actor.id)) {
    throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญ');
  }
  const project = await shareableProject(store,invite.projectId);
  if (!project || project.workspaceId !== invite.workspaceId) throw invalidInvite();
  await lockWorkspace(store,project.workspaceId);
  const members = rows(store,'members');
  if (!await members.findOne({workspaceId:project.workspaceId,userId:invite.createdBy,role:{$in:managerRoles}},options)) throw invalidInvite();
  if (await members.findOne({workspaceId:project.workspaceId,userId:actor.id},options) ||
      await shares.findOne({projectId:project._id,userId:actor.id},options)) {
    await shares.deleteOne({_id:invite._id},options);
  } else {
    await requireJoinedProjectSlot(store,actor.id,project);
    await shares.updateOne({_id:invite._id},{$set:{userId:actor.id},$unset:{tokenDigest:'',expiresAt:'',targetUserId:'',inApp:''}},options);
  }
  return {projectId:project._id};
}
