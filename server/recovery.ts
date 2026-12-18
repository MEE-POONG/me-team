import { randomBytes, randomInt } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resetCodeLifetimeMinutes, resetCodeResendMinutes, type PasswordResetRequest } from '../shared/password-recovery.ts';
import { currentUser, digest, emailAddress, hashPassword, setCookie, verifyPassword } from './accounts.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { readJson } from './request.ts';
import { recoveryMail, sendPasswordResetCode, type MailSender } from './recovery-mail.ts';
import { ApiError } from './task-validation.ts';
import { revokeAccountMcpConnections } from './mcp-project-tokens.ts';

const day = 86400000;
const codeLifetime = 365 * day;
const resetLifetime = resetCodeLifetimeMinutes * 60_000;
const resendInterval = resetCodeResendMinutes * 60_000;
const maxResetAttempts = 5;
const emailCollation = {locale:'en',strength:2};
const invalidProof = () => new ApiError(400,'ลิงก์หรือรหัสกู้คืนใช้ไม่ได้หรือหมดอายุแล้ว');
const invalidResetCode = () => new ApiError(400,'รหัสใช้ไม่ได้ กรุณาตรวจเลขอ้างอิงในอีเมล หรือขอรหัสใหม่');

type PasswordAccount = {id:string;passwordHash?:string | null};
type ResetChallenge = {
  reference:string;
  codeHash:string;
  accountKey:string | null;
  attempts:number;
  deliveryPending?:true;
  resendAt:Date;
  expiresAt:Date;
};
const resetRequests = (store:Store) => store.db.collection<{_id:string;challenge:ResetChallenge}>('password_reset_requests');
const accountKey = (account:PasswordAccount) => digest(`${account.id}:${account.passwordHash ?? ''}`);

async function passwordAccount(store:Store,email:string):Promise<PasswordAccount | null> {
  const account = await rows(store,'users').findOne<PasswordAccount & {email:string}>(
    {email,demo:{$nin:[1,true]}},
    {session:store.session,projection:{_id:0,id:1,email:1,passwordHash:1},collation:emailCollation}
  );
  return emailAddress(account?.email) === email ? account : null;
}

function codeHash(code:string) {
  return digest(code.replace(/[-\s]/g,'').toUpperCase());
}

export async function issueRecoveryCodes(store:Store,userId:string):Promise<string[]> {
  const codes = Array.from({length:6},() => randomBytes(10).toString('hex').toUpperCase().match(/.{4}/g).join('-'));
  const {matchedCount} = await rows(store,'users').updateOne({_id:userId,demo:{$nin:[1,true]}},{$set:{
    recoveryCodes:{hashes:codes.map(codeHash),expiresAt:Date.now()+codeLifetime}
  }},{session:store.session});
  if (!matchedCount) throw new ApiError(403,'บัญชีทดลองไม่มีรหัสกู้คืน');
  return codes;
}

export async function rotateRecoveryCodes(store:Store,req:IncomingMessage,password:unknown) {
  return atomic(store,async tx => {
    const actor = await currentUser(tx,req);
    if (!actor) throw new ApiError(401,'กรุณาเข้าสู่ระบบ');
    if (actor.demo) throw new ApiError(403,'บัญชีทดลองไม่มีรหัสกู้คืน');
    if (typeof password !== 'string' || !password || password.length > 256) throw new ApiError(400,'กรุณาระบุรหัสผ่านปัจจุบัน');
    const user = await rows(tx,'users').findOne({_id:actor.id},{session:tx.session,projection:{passwordHash:1}});
    await verifyPassword(password,user?.passwordHash);
    const codes = await issueRecoveryCodes(tx,actor.id);
    return {codes,expiresAt:new Date(Date.now()+codeLifetime).toISOString()};
  });
}

export async function requestPasswordReset(store:Store,value:unknown,mail:MailSender | null):Promise<PasswordResetRequest> {
  const email = emailAddress(value);
  if (!email) throw new ApiError(400,'รูปแบบอีเมลไม่ถูกต้อง');
  const account = await passwordAccount(store,email);
  if (!account) return {ok:true,member:false,emailAvailable:false};
  if (!mail) return {ok:true,emailAvailable:false};
  const reference = `${randomBytes(3).toString('hex')}-${randomBytes(3).toString('hex')}`.toUpperCase();
  const code = String(randomInt(100_000_000)).padStart(8,'0');
  const codeHash = await hashPassword(code);
  const now = new Date();
  const requests = resetRequests(store);
  const key = {_id:digest(email)};
  const challenge:ResetChallenge = {reference,codeHash,accountKey:accountKey(account),
    attempts:0,deliveryPending:true,resendAt:new Date(now.getTime()+resendInterval),expiresAt:new Date(now.getTime()+resetLifetime)};
  const previous = (await requests.findOneAndUpdate(key,[{$set:{challenge:{$cond:[
    {$and:[{$gt:['$challenge.resendAt',now]},{$eq:['$challenge.accountKey',challenge.accountKey]}]},
    '$challenge',{$literal:challenge}
  ]}}}],{upsert:true,returnDocument:'before'}))?.challenge;
  const sameAccount = previous?.accountKey === challenge.accountKey;
  if (sameAccount && previous.resendAt > now) {
    if (previous.deliveryPending) throw new ApiError(409,'ระบบกำลังส่งรหัสไปยังอีเมลนี้ กรุณารอสักครู่แล้วลองอีกครั้ง');
    return {ok:true,emailAvailable:true,reference:previous.reference};
  }

  const active = {...key,'challenge.reference':reference};
  try {
    await sendPasswordResetCode(store,mail,email,reference,code);
  } catch {
    console.error('MeTeam password recovery email delivery failed');
    if (sameAccount && !previous.deliveryPending && previous.expiresAt > new Date()) {
      await requests.updateOne(active,{$set:{challenge:previous}});
    } else {
      await requests.deleteOne(active);
    }
    throw new ApiError(502,'ส่งอีเมลตั้งรหัสผ่านใหม่ไม่สำเร็จ กรุณาลองอีกครั้งหรือใช้รหัสกู้คืน');
  }
  const {matchedCount} = await requests.updateOne(active,{$unset:{'challenge.deliveryPending':''}});
  if (!matchedCount) throw new ApiError(409,'คำขอตั้งรหัสผ่านนี้สิ้นสุดแล้ว กรุณาใช้คำขอล่าสุดหรือขอรหัสใหม่');
  return {ok:true,emailAvailable:true,reference};
}

type ResetInput = {email?:unknown,code?:unknown,reference?:unknown,token?:unknown,password?:unknown};

async function applyPasswordReset(store:Store,userId:string,filter:Record<string,unknown>,accountsCollation:typeof emailCollation | undefined,
  passwordHash:string) {
  const options = {session:store.session,collation:accountsCollation};
  const changed = await rows(store,'users').updateOne(filter,{
    $set:{passwordHash},$unset:{passwordReset:'',recoveryCodes:''}
  },options);
  if (!changed.modifiedCount) throw invalidProof();
  await rows(store,'sessions').deleteMany({userId},{session:store.session});
  await revokeAccountMcpConnections(store,userId);
  return {ok:true};
}

async function resetWithEmailCode(store:Store,input:ResetInput,email:string | null) {
  const {reference,code} = input;
  if (!email || typeof reference !== 'string' || !/^[A-F\d]{6}-[A-F\d]{6}$/.test(reference) ||
      typeof code !== 'string' || !/^\d{8}$/.test(code)) throw invalidResetCode();
  const result = await atomic(store,async tx => {
    const requests = resetRequests(tx);
    const options = {session:tx.session};
    const active = {_id:digest(email),'challenge.reference':reference,'challenge.attempts':{$lt:maxResetAttempts},
      'challenge.expiresAt':{$gt:new Date()}};
    const request = await requests.findOne(active,options);
    if (!request) return null;
    try {
      await verifyPassword(code,request.challenge.codeHash);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      await requests.updateOne(active,{$inc:{'challenge.attempts':1}},options);
      return null;
    }
    const account = await passwordAccount(tx,email);
    if (!account || accountKey(account) !== request.challenge.accountKey) return null;
    const passwordHash = await hashPassword(input.password);
    const used = await requests.deleteOne({...active,'challenge.expiresAt':{$gt:new Date()}},options);
    if (!used.deletedCount) return null;
    return applyPasswordReset(tx,account.id,{_id:account.id,passwordHash:account.passwordHash ?? null},undefined,passwordHash);
  });
  if (!result) throw invalidResetCode();
  return result;
}

export async function resetPassword(store:Store,input:ResetInput) {
  const email = emailAddress(input.email);
  if (input.reference !== undefined) return resetWithEmailCode(store,input,email);
  let proof:Record<string,unknown>;
  let expiry:string;
  if (typeof input.token === 'string' && /^[a-f\d]{64}$/.test(input.token)) {
    proof = {'passwordReset.hash':digest(input.token)};
    expiry = 'passwordReset.expiresAt';
  } else if (input.token === undefined && email && typeof input.code === 'string' && input.code.length <= 64 &&
      /^[\dA-F]{20}$/.test(input.code.replace(/[-\s]/g,'').toUpperCase())) {
    proof = {email,'recoveryCodes.hashes':codeHash(input.code)};
    expiry = 'recoveryCodes.expiresAt';
  } else throw invalidProof();
  return atomic(store,async tx => {
    const collation = input.token ? undefined : emailCollation;
    const options = {session:tx.session,collation};
    const users = rows(tx,'users');
    const user = await users.findOne({...proof,[expiry]:{$gt:Date.now()},demo:{$nin:[1,true]}},{...options,projection:{id:1,email:1,'passwordReset.email':1}});
    if (!user || (input.token && user.passwordReset?.email !== emailAddress(user.email))) throw invalidProof();
    const passwordHash = await hashPassword(input.password);
    return applyPasswordReset(tx,user.id,{_id:user._id,...proof,[expiry]:{$gt:Date.now()}},collation,passwordHash);
  });
}

const routes = ['/api/password/forgot','/api/password/reset','/api/profile/recovery-codes'];
export async function handleRecovery(store:Store,req:IncomingMessage,res:ServerResponse,path:string):Promise<boolean> {
  if (req.method !== 'POST' || !routes.includes(path)) return false;
  const body = await readJson(req);
  let response:unknown;
  if (path === '/api/password/forgot') response = await requestPasswordReset(store,body.email,recoveryMail());
  else if (path === '/api/profile/recovery-codes') response = await rotateRecoveryCodes(store,req,body.password);
  else {
    response = await resetPassword(store,body);
    setCookie(req,res,'',0);
  }
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(response));
  return true;
}
