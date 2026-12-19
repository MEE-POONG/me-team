import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import type { IncomingMessage, ServerResponse } from 'node:http';
import { rows, nextSeq, type Store } from './mongo.ts';
import { ApiError, createWorkspace, stringField } from './tasks.ts';
import { imageUrlFor } from './image-url.ts';
import { normalizeUsername, usernameHint } from '../shared/account.ts';
import { expectedAccountConflictCode, expectedAccountHeader } from '../shared/request-account.ts';
import { legacyProfileDetailIdPattern, mergeProfileDetailChanges, profileDetailConflictCode, profileDetailIdPattern, profileDetailLimit, profileDetailLimitCode,
  profileDetailRowsOf, profileDetailValue, profileDisplayFields, profileEditFields, profileEditValues, profileEditConflictCode,
  sameProfileValue, type ProfileDetail, type ProfileDetailChange, type ProfileDetailRow, type ProfileDisplay,
  type ProfileEditValues, type ProfileSnapshot } from '../shared/profile.ts';
import { defaultTheme, normalizeThemeAccent, normalizeThemeCustomization, themeChoice, type Theme } from '../shared/theme.ts';
import { revokeAccountMcpConnections } from './mcp-project-tokens.ts';
import { closeCollaborationGrants } from './collaboration-invitations.ts';
import { invalidateProjectBoards } from './project-activity.ts';
import { recordProjectAudit } from './project-audit.ts';
import type { WorkAccessFields } from './work-visibility.ts';

const deriveKey = promisify(scrypt) as (password:string, salt:string, size:number) => Promise<Buffer>;
export const digest = (value:string) => createHash('sha256').update(value).digest('hex');
export const sessionDays = 14;
const invalidLogin = () => new ApiError(401, 'ชื่อผู้ใช้ อีเมล หรือรหัสผ่านไม่ถูกต้อง');
const emailInUse = () => new ApiError(409,'อีเมลนี้มีบัญชี MeTeam อยู่แล้ว กรุณาเข้าสู่ระบบ');
const usernameInUse = () => new ApiError(409,'ชื่อผู้ใช้นี้ถูกใช้แล้ว กรุณาเลือกชื่ออื่น');

export function sessionToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)meteam_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

export function setCookie(req,res,token:string,seconds:number,forceSecure = false) {
  const secure = forceSecure || req.socket.encrypted || process.env.COOKIE_SECURE === '1';
  res.setHeader('Set-Cookie', `meteam_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`);
}

export function emailAddress(value:unknown):string | null {
  if (typeof value !== 'string' || value.length > 254) return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@,;<>\x00-\x1f\x7f]+@[^\s@,;<>\x00-\x1f\x7f]+\.[^\s@,;<>\x00-\x1f\x7f]+$/.test(email) ? email : null;
}

export function maskedEmail(email:string) {
  const [local,domain] = email.split('@');
  return `${local[0]}•••@${domain?.[0] ?? ''}•••`;
}

export function requireUsername(value:unknown) {
  const username = normalizeUsername(value);
  if (!username) throw new ApiError(400, `ชื่อผู้ใช้ไม่ถูกต้อง ${usernameHint}`);
  return username;
}

export function accountConflict(error:{code?:number;keyPattern?:Record<string,unknown>}) {
  if (error.code !== 11000) return error;
  if (error.keyPattern?.username) return usernameInUse();
  if (error.keyPattern?.googleSubject) return new ApiError(409,'บัญชี Google นี้เชื่อมกับบัญชี MeTeam อื่นแล้ว');
  return emailInUse();
}

export async function checkRegistrationAvailability(store:Store,{email,username}:{email:string;username?:string}) {
  const users = rows(store,'users');
  const projection = {_id:1};
  if (await users.findOne({email},{projection,collation:{locale:'en',strength:2}})) throw emailInUse();
  if (username && await users.findOne({username},{projection})) throw usernameInUse();
}

export async function registrationCredentials(input:{name?:unknown,email?:unknown,username?:unknown,password?:unknown}) {
  const name = stringField(input.name, 'ชื่อที่แสดง', 100, true);
  const email = emailAddress(input.email);
  if (!email) throw new ApiError(400, 'รูปแบบอีเมลไม่ถูกต้อง');
  const username = input.username === undefined ? undefined : requireUsername(input.username);
  return {name,email,...(username ? {username} : {}),passwordHash:await hashPassword(input.password)};
}

export async function hashPassword(password:unknown) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) throw new ApiError(400, 'รหัสผ่านต้องมีความยาว 8–256 ตัวอักษร');
  const salt = randomBytes(16).toString('hex');
  return salt + '.' + (await deriveKey(password, salt, 64)).toString('hex');
}

function loginLookup(input:{identifier?:unknown;email?:unknown;username?:unknown;password?:unknown}) {
  const value = input.identifier ?? input.email ?? input.username;
  if (typeof value !== 'string' || value.length > 254 || typeof input.password !== 'string' || input.password.length > 256) throw invalidLogin();
  const identifier = value.trim().toLowerCase();
  if (identifier.includes('@')) return {email:identifier};
  const username = normalizeUsername(identifier);
  if (!username) throw invalidLogin();
  return {username};
}

export async function verifyPassword(password:string, passwordHash:string | undefined) {
  const [salt, expected] = (passwordHash ?? ('0'.repeat(32) + '.' + '0'.repeat(128))).split('.');
  const key = await deriveKey(password, salt, 64);
  if (!expected || expected.length !== 128 || !/^[a-f0-9]+$/i.test(expected) || !timingSafeEqual(key, Buffer.from(expected, 'hex')) || !passwordHash) throw invalidLogin();
}

type Actor = {id:string; demo:boolean};

export async function signOut(store:Store, req:IncomingMessage, res:ServerResponse) {
  const token = sessionToken(req);
  if (token) await rows(store,'sessions').deleteOne({_id:digest(token)}, {session:store.session});
  setCookie(req,res,'',0);
}

export async function startSession(store:Store, req:IncomingMessage, res:ServerResponse, userId:string, secure = false) {
  const token = randomBytes(32).toString('hex');
  const tokenDigest = digest(token);
  const old = sessionToken(req);
  const options = {session:store.session};
  const sessions = rows(store,'sessions');
  if (old) await sessions.deleteOne({_id:digest(old)}, options);
  const now = Date.now();
  await sessions.deleteMany({expiresAt:{$lte:now}}, options);
  await sessions.insertOne({_id:tokenDigest, digest:tokenDigest, userId, expiresAt:now + sessionDays * 86400000}, options);
  setCookie(req,res,token,sessionDays * 86400,secure);
}

export async function currentUser(store:Store, req:IncomingMessage) {
  const token = sessionToken(req);
  if (!token) return null;
  const profile = {
    _id:0, id:1, name:1, email:1, username:1, demo:1, accent:1, mode:1, bio:1, emailVerifiedAt:1, imageUrl:imageUrlFor('users'),
    theme:1, themeRevision:1, themeImageRevision:1, profileDisplay:1, profileDetails:1,
    hasPassword:{$eq:[{$type:'$passwordHash'},'string']},
  };
  const user = await rows(store,'sessions').aggregate([
    {$match:{_id:digest(token),expiresAt:{$gt:Date.now()}}},
    {$lookup:{from:'users',localField:'userId',foreignField:'_id',pipeline:[{$project:profile}],as:'user'}},
    {$unwind:'$user'},
    {$replaceWith:'$user'},
  ],{session:store.session}).next();
  if (!user) return null;
  const expectedAccount = req.headers[expectedAccountHeader];
  if (expectedAccount !== undefined && expectedAccount !== user.id) {
    throw new ApiError(409,'บัญชีที่เปิดอยู่ในแท็บนี้เปลี่ยนแล้ว กรุณาโหลดหน้าล่าสุด',expectedAccountConflictCode);
  }
  const appearance = user.theme;
  const custom = normalizeThemeCustomization(appearance?.custom);
  const theme: Theme = {
    accent: normalizeThemeAccent(appearance?.accent) ?? normalizeThemeAccent(user.accent) ?? defaultTheme.accent,
    mode: themeChoice('mode', user.mode) ?? defaultTheme.mode,
    backdrop: themeChoice('backdrop', appearance?.backdrop) ?? defaultTheme.backdrop,
    font: themeChoice('font', appearance?.font) ?? defaultTheme.font,
    cards: themeChoice('cards', appearance?.cards) ?? defaultTheme.cards,
    fit: themeChoice('fit', appearance?.fit) ?? defaultTheme.fit,
    ...(custom && Object.keys(custom).length ? { custom } : {}),
  };
  const profileDetailRows = profileDetailRowsOf(Array.isArray(user.profileDetails) ? user.profileDetails : []);
  return {id:user.id, name:user.name, email:user.email ?? '', demo:Boolean(user.demo), accent:user.accent, mode:user.mode,
    theme, themeVersion:user.themeRevision ?? null,
    ...(user.themeImageRevision ? {themeImageUrl:'/api/theme/image/' + user.themeImageRevision} : {}),
    emailVerified:Boolean(user.emailVerifiedAt), hasPassword:user.hasPassword,
    ...(user.username ? {username:user.username} : {}),
    ...(user.bio ? {bio:user.bio} : {}), ...(user.imageUrl ? {imageUrl:user.imageUrl} : {}),
    ...(user.profileDisplay ? {profileDisplay:user.profileDisplay} : {}), profileDetailRows,
    ...(profileDetailRows.length ? {profileDetails:profileDetailRows.map(profileDetailValue)} : {})};
}

export async function register(store:Store, input) {
  return createAccount(store,await registrationCredentials(input));
}

type AccountDetails = {name:string;email:string;username?:string;passwordHash?:string;googleSubject?:string;emailVerifiedAt?:number};

export async function createAccount(store:Store, credentials:AccountDetails) {
  const id = randomUUID();
  try {
    await rows(store,'users').insertOne({
      _id:id, id, ...credentials, demo:0, accent:'blue', mode:'light', seq:nextSeq(),
    }, {session:store.session});
  } catch (error) {
    throw accountConflict(error);
  }
  await createWorkspace(store,id,{name:'พื้นที่ส่วนตัว',type:'personal'});
  return id;
}

export async function authenticate(store:Store, input) {
  const lookup = loginLookup(input);
  const user = await rows(store,'users').findOne({...lookup,demo:0}, {
    session:store.session, projection:{id:1,passwordHash:1},
    ...('email' in lookup ? {collation:{locale:'en',strength:2}} : {}),
  });
  await verifyPassword(input.password, user?.passwordHash);
  const confirmed = await rows(store,'users').updateOne({_id:user.id,passwordHash:user.passwordHash},
    {$inc:{loginVersion:1}},{session:store.session});
  if (!confirmed.matchedCount) throw invalidLogin();
  return user.id;
}

function readProfileDetail(input:unknown):ProfileDetail {
  const detail = input as Partial<ProfileDetail> | null;
  if (!detail || typeof detail.visible !== 'boolean') throw new ApiError(400,'รายละเอียดโปรไฟล์ไม่ถูกต้อง');
  return {label:stringField(detail.label,'หัวข้อ',40,true),value:stringField(detail.value,'รายละเอียด',200,true),visible:detail.visible};
}

function readProfileDetailChanges(input:unknown):ProfileDetailChange[] {
  const invalid = () => new ApiError(400,'ข้อมูลการแก้ไขรายละเอียดโปรไฟล์ไม่ถูกต้อง');
  if (!Array.isArray(input) || !input.length || input.length > 2 * profileDetailLimit) throw invalid();
  const ids = new Set<string>();
  return input.map(operation => {
    const {id,expected,next} = (operation ?? {}) as Partial<ProfileDetailChange>;
    if (typeof id !== 'string' || !profileDetailIdPattern.test(id) || ids.has(id)
      || (expected === null && (legacyProfileDetailIdPattern.test(id) || next === null))) throw invalid();
    ids.add(id);
    return {id,expected:expected === null ? null : readProfileDetail(expected),next:next === null ? null : readProfileDetail(next)};
  });
}

function replaceLegacyProfileDetails(current:ProfileDetailRow[], replacement:ProfileDetail[]):ProfileDetailRow[] {
  const unmatched = [...current];
  return replacement.map(detail => {
    const index = unmatched.findIndex(row => sameProfileValue(profileDetailValue(row),detail));
    if (index < 0) return {id:randomUUID(),...detail};
    return unmatched.splice(index,1)[0];
  });
}

export async function editProfile(store:Store,user:Actor & ProfileSnapshot & {profileDetailRows:ProfileDetailRow[]},
  input:{name?:unknown,bio?:unknown,username?:unknown,profileDisplay?:unknown,profileDetails?:unknown,
    profileDetailChanges?:unknown,expectedProfile?:unknown}) {
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  const changes:Partial<ProfileEditValues> = {};
  if (input.name !== undefined) changes.name = stringField(input.name,'ชื่อที่แสดง',100,true);
  if (input.bio !== undefined) changes.bio = stringField(input.bio,'ประวัติย่อ',500);
  if (input.username !== undefined) changes.username = requireUsername(input.username);
  if (input.profileDisplay !== undefined) {
    const display = input.profileDisplay as Partial<ProfileDisplay>;
    const fields = profileDisplayFields.filter(field=>display?.[field] !== undefined);
    if (!fields.length || fields.some(field=>typeof display[field] !== 'boolean')) {
      throw new ApiError(400,'การตั้งค่าการแสดงโปรไฟล์ไม่ถูกต้อง');
    }
    for (const field of fields) changes[field] = display[field];
  }
  const rowChanges = input.profileDetailChanges === undefined ? undefined : readProfileDetailChanges(input.profileDetailChanges);
  if (input.profileDetails !== undefined) {
    if (rowChanges) throw new ApiError(400,'กรุณาใช้วิธีแก้รายละเอียดโปรไฟล์แบบเดียวต่อครั้ง');
    if (!Array.isArray(input.profileDetails) || input.profileDetails.length > profileDetailLimit) {
      throw new ApiError(400,`เพิ่มรายละเอียดโปรไฟล์ได้สูงสุด ${profileDetailLimit} รายการ`);
    }
    changes.profileDetails = input.profileDetails.map(readProfileDetail);
  }
  const fields = profileEditFields.filter(field=>Object.hasOwn(changes,field));
  if (!fields.length && !rowChanges) throw new ApiError(400,'กรุณาระบุข้อมูลโปรไฟล์');
  const current = profileEditValues(user);
  if (input.expectedProfile !== undefined) {
    const expected = input.expectedProfile as Partial<ProfileEditValues> & {accountId?:string;profileDetailChanges?:true};
    if (expected?.accountId !== undefined && expected.accountId !== user.id) {
      throw new ApiError(409,'บัญชีที่เข้าสู่ระบบเปลี่ยนแล้ว กรุณาเปิดหน้าแก้ไขโปรไฟล์ใหม่','profile_account_changed');
    }
    // Old API nodes reject these extra keys instead of silently ignoring the preconditions.
    const markers = Number(rowChanges && expected?.profileDetailChanges === true || false) + Number(expected?.accountId === user.id);
    if (!expected || typeof expected !== 'object' || Object.keys(expected).length !== fields.length + markers || fields.some(field=>!Object.hasOwn(expected,field))) {
      throw new ApiError(400,'ข้อมูลสำหรับตรวจการแก้โปรไฟล์ไม่ถูกต้อง');
    }
    if (fields.some(field=>!sameProfileValue(current[field],expected[field]) && !sameProfileValue(current[field],changes[field]))) {
      throw new ApiError(409,'ข้อมูลโปรไฟล์เปลี่ยนไปแล้ว กรุณาตรวจค่าล่าสุด',profileEditConflictCode);
    }
  }
  const {showPhoto,showBio,profileDetails:replacement,...details} = changes;
  let profileDetails:ProfileDetailRow[] | undefined;
  if (rowChanges) {
    const merged = mergeProfileDetailChanges(user.profileDetailRows,rowChanges);
    if (merged.conflicts.length) {
      throw new ApiError(409,'รายละเอียดโปรไฟล์บางรายการเปลี่ยนไปแล้ว กรุณาตรวจค่าล่าสุด',profileDetailConflictCode);
    }
    if (merged.rows.length > profileDetailLimit) {
      throw new ApiError(409,`เพิ่มรายละเอียดโปรไฟล์ได้สูงสุด ${profileDetailLimit} รายการ กรุณาตรวจรายการล่าสุด`,profileDetailLimitCode);
    }
    profileDetails = merged.rows;
  } else if (replacement) {
    profileDetails = replaceLegacyProfileDetails(user.profileDetailRows,replacement);
  }
  const display = showPhoto === undefined && showBio === undefined ? {} : {
    profileDisplay:{showPhoto:showPhoto ?? current.showPhoto, showBio:showBio ?? current.showBio},
  };
  try {
    await rows(store,'users').updateOne({_id:user.id},{$set:{...details,...display,...(profileDetails && {profileDetails})}},{session:store.session});
  } catch (error) {
    throw accountConflict(error);
  }
  return {ok:true};
}

export async function changePassword(store:Store,user:Actor,input:{currentPassword?:unknown,password?:unknown}) {
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  if (typeof input.currentPassword !== 'string' || input.currentPassword.length > 256) throw invalidLogin();
  const options = {session:store.session};
  const users = rows(store,'users');
  const account = await users.findOne({_id:user.id},{...options,projection:{passwordHash:1}});
  await verifyPassword(input.currentPassword,account?.passwordHash);
  const passwordHash = await hashPassword(input.password);
  await users.updateOne({_id:user.id},{$set:{passwordHash},$unset:{passwordReset:'',recoveryCodes:''}},options);
  await rows(store,'sessions').deleteMany({userId:user.id},options);
  await revokeAccountMcpConnections(store,user.id);
}

async function groupOwner(store:Store, user:Actor, workspaceId:string) {
  const options = {session:store.session};
  const workspace = await rows(store,'workspaces').findOne({_id:workspaceId}, options);
  const member = await rows(store,'members').findOne({_id:JSON.stringify([workspaceId,user.id])}, options);
  if (!workspace || !member) throw new ApiError(404, 'ไม่พบพื้นที่นี้');
  if (user.demo || workspace.type !== 'group' || member.role !== 'owner') {
    throw new ApiError(403, 'เฉพาะเจ้าของกลุ่มที่ใช้บัญชีจริงเท่านั้นที่จัดการสมาชิกได้');
  }
}

export async function invite(store:Store, user:Actor, workspaceId:string) {
  await groupOwner(store,user,workspaceId);
  await rows(store,'workspaces').updateOne({_id:workspaceId},{$inc:{mutationVersion:1}},{session:store.session});
  const token = randomBytes(18).toString('base64url');
  const tokenDigest = digest(token);
  const now = Date.now();
  const expiresAt = now + 86400000;
  const invitations = rows(store,'invitations');
  const options = {session:store.session};
  await invitations.deleteMany({expiresAt:{$lte:now}}, options);
  await invitations.insertOne({_id:tokenDigest, digest:tokenDigest, workspaceId, createdBy:user.id, expiresAt}, options);
  return {token, expiresAt:new Date(expiresAt).toISOString()};
}

export async function joinGroup(store:Store, user:Actor, input:{token?:unknown}) {
  if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  const tokenDigest = digest(stringField(input.token,'รหัสเชิญ',128,true));
  const options = {session:store.session};
  const invalid = () => new ApiError(404, 'รหัสเชิญใช้ไม่ได้หรือหมดอายุแล้ว');
  const invitation = await rows(store,'invitations').findOne({_id:tokenDigest, expiresAt:{$gt:Date.now()}}, options);
  if (!invitation) throw invalid();
  const workspaceId = invitation.workspaceId;
  const workspace = await rows(store,'workspaces').updateOne({_id:workspaceId, type:'group'}, {$inc:{mutationVersion:1}}, options);
  const members = rows(store,'members');
  const issuer = await members.findOne({_id:JSON.stringify([workspaceId,invitation.createdBy]), role:'owner'}, options);
  if (!workspace.matchedCount || !issuer) throw invalid();
  const memberId = JSON.stringify([workspaceId,user.id]);
  if (await members.findOne({_id:memberId}, options)) throw new ApiError(409, 'คุณเป็นสมาชิกของกลุ่มนี้แล้ว');
  await members.insertOne({_id:memberId, workspaceId, userId:user.id, role:'member', seq:nextSeq()}, options);
  return {id:workspaceId};
}

export async function removeMember(store:Store, user:Actor, workspaceId:string, input:{userId?:unknown}) {
  await groupOwner(store,user,workspaceId);
  const userId = stringField(input.userId,'สมาชิก',100,true);
  if (userId === user.id) throw new ApiError(400, 'ไม่สามารถนำเจ้าของกลุ่มออกได้');
  return detachMember(store,workspaceId,userId,user.id);
}

export async function transferTeamOwnership(store:Store,user:Actor,workspaceId:string,input:{userId?:unknown}) {
  await groupOwner(store,user,workspaceId);
  const nextOwner = stringField(input.userId,'สมาชิกที่จะรับสิทธิ์หัวหน้าทีม',100,true);
  if (nextOwner === user.id) throw new ApiError(400,'เลือกสมาชิกทีมคนอื่นเพื่อรับสิทธิ์หัวหน้าทีม');
  const options = {session:store.session};
  const members = rows(store,'members');
  await rows(store,'workspaces').updateOne({_id:workspaceId,type:'group'},{$inc:{mutationVersion:1}},options);
  const promoted = await members.updateOne({workspaceId,userId:nextOwner,role:{$in:['member','manager','owner']}},
    {$set:{role:'owner'}},options);
  if (!promoted.matchedCount) throw new ApiError(409,'สมาชิกที่เลือกออกจากทีมแล้ว กรุณาโหลดรายชื่อล่าสุด');
  const demoted = await members.updateOne({workspaceId,userId:user.id,role:'owner'},{$set:{role:'member'}},options);
  if (!demoted.matchedCount) throw new ApiError(409,'สถานะหัวหน้าทีมเปลี่ยนแล้ว กรุณาโหลดรายชื่อล่าสุด');
  return {ok:true};
}

export async function leaveTeam(store:Store,user:Actor,workspaceId:string) {
  const options = {session:store.session};
  const team = await rows(store,'workspaces').findOne({_id:workspaceId,type:'group'},options);
  const member = await rows(store,'members').findOne({_id:JSON.stringify([workspaceId,user.id])},options);
  if (!team || !member) throw new ApiError(404,'ไม่พบทีม');
  if (user.demo) throw new ApiError(403,'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  if (member.role === 'owner') throw new ApiError(403,'โอนสิทธิ์หัวหน้าทีมก่อนถอนตัวจากทีม');
  return detachMember(store,workspaceId,user.id,user.id);
}

export async function detachMember(store:Store,workspaceId:string,userId:string,actorId:string,excludeCollaborationId?:string) {
  const options = {session:store.session};
  await rows(store,'workspaces').updateOne({_id:workspaceId}, {$inc:{mutationVersion:1}}, options);
  const removed = await rows(store,'members').deleteOne({_id:JSON.stringify([workspaceId,userId]), role:{$in:['member','manager']}}, options);
  if (!removed.deletedCount) throw new ApiError(404,'ไม่พบสมาชิกในกลุ่มนี้');
  await rows(store,'project_join_requests').deleteMany({workspaceId,userId},options);
  await closeCollaborationGrants(store,{workspaceId,recipientId:userId,excludeId:excludeCollaborationId},actorId);
  const projects = store.db.collection<{
    _id:string;name:string;workspaceId:string;memberIds?:string[];managerIds?:string[];assigneeIds?:string[];teamJoinQuotaExemptUserIds?:string[];
  }>('projects');
  const affectedProjects = await projects.find(
    {workspaceId,$or:[{memberIds:userId},{managerIds:userId},{assigneeIds:userId}]},
    {...options,projection:{name:1,memberIds:1,managerIds:1,assigneeIds:1}},
  ).toArray();
  await projects.updateMany({workspaceId,$or:[{memberIds:userId},{managerIds:userId},{assigneeIds:userId},{teamJoinQuotaExemptUserIds:userId}]},
    {$pull:{memberIds:userId,managerIds:userId,assigneeIds:userId,teamJoinQuotaExemptUserIds:userId}},options);
  for (const project of affectedProjects) {
    const previousRole = project.managerIds?.includes(userId) ? 'manager'
      : project.assigneeIds?.includes(userId) ? 'responsible'
      : project.memberIds?.includes(userId) ? 'member' : null;
    if (previousRole) {
      await recordProjectAudit(store,{projectId:project._id,workspaceId,actorId,entity:'membership',entityId:userId,
        action:'role',title:project.name,before:{role:previousRole},after:{role:null}});
    }
  }
  const assignments = rows(store,'assignments');
  const assigned = await assignments.find({userId}, {...options, projection:{taskId:1}}).toArray();
  const tasks = rows(store,'tasks');
  const scopedChanges = await tasks.distinct('projectId',{workspaceId,$or:[{'workAccess.memberIds':userId},{'workContributions.userId':userId}]},options);
  await tasks.updateMany({workspaceId,'workAccess.memberIds':userId},[{$set:{
    'workAccess.memberIds':{$filter:{input:'$workAccess.memberIds',cond:{$ne:['$$this',{$literal:userId}]}}},
    'workAccess.revision':randomUUID(),version:{$add:['$version',1]},
  }}],options);
  await store.db.collection<WorkAccessFields>('tasks').updateMany({workspaceId,'workContributions.userId':userId},
    {$pull:{workContributions:{userId}},$inc:{version:1}},options);
  const affected = await tasks.find({workspaceId, _id:{$in:assigned.map(item => item.taskId)}}, {...options, projection:{_id:1,projectId:1}}).toArray();
  const refreshProjects = new Set<string>([...scopedChanges,...affected.map(task=>task.projectId)].filter(Boolean));
  await invalidateProjectBoards(store,[...refreshProjects]);
  if (affected.length) {
    const ids = affected.map(task => task._id);
    await assignments.deleteMany({taskId:{$in:ids}, userId}, options);
    await tasks.updateMany({_id:{$in:ids}}, {$inc:{version:1}}, options);
    const createdAt = new Date().toISOString();
    await rows(store,'history').insertMany(ids.map(taskId => {
      const id = randomUUID();
      return {_id:id, id, taskId, authorId:actorId, body:'นำผู้รับผิดชอบที่ออกจากกลุ่มออกจากงาน', createdAt, seq:nextSeq()};
    }), options);
  }
  return {ok:true};
}
