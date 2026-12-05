import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  accountConflict, createAccount, digest, emailAddress, hashPassword, requireUsername, startSession, verifyPassword,
} from './accounts.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { issueRecoveryCodes } from './recovery.ts';
import { ApiError } from './task-validation.ts';

export type GoogleIdentity = {googleSubject:string;email:string;name:string};
type GoogleAccount = {id:string;email:string;username?:string;passwordHash?:string;googleSubject?:string};
type GoogleSetup = {_id:string; identity:GoogleIdentity; accountId?:string; expiresAt:Date};
const setupSeconds = 600;
const accountFields = {id:1,email:1,username:1,passwordHash:1,googleSubject:1};
const setups = (store:Store) => store.db.collection<GoogleSetup>('google_account_setups');
const setupExpired = () => new ApiError(410,'การยืนยันด้วย Google หมดอายุแล้ว กรุณาเข้าสู่ระบบด้วย Google อีกครั้ง');
export const existingGoogleAccount = () => new ApiError(409,'บัญชี MeTeam นี้มีวิธีเข้าสู่ระบบเดิม กรุณาเข้าสู่ระบบด้วยวิธีนั้น');

function setupCookieName(secure:boolean) {
  return secure ? '__Host-meteam_google_setup' : 'meteam_google_setup';
}

function setSetupCookie(res:ServerResponse,secure:boolean,token:string,maxAge:number) {
  res.appendHeader('Set-Cookie',`${setupCookieName(secure)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

async function activeSetup(store:Store,req:IncomingMessage,secure:boolean) {
  const name = setupCookieName(secure);
  const token = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{64})(?:;|$)`))?.[1];
  if (!token) throw setupExpired();
  const setup = await setups(store).findOne({_id:digest(token),expiresAt:{$gt:new Date()}},{session:store.session});
  if (!setup) throw setupExpired();
  return setup;
}

function checkSetupAccount(identity:GoogleIdentity,account:GoogleAccount) {
  if (emailAddress(account.email) !== identity.email ||
      (account.googleSubject && account.googleSubject !== identity.googleSubject) ||
      (!account.googleSubject && !account.passwordHash)) throw existingGoogleAccount();
}

async function setupAccount(store:Store,setup:GoogleSetup) {
  if (!setup.accountId) return null;
  const account = await rows(store,'users').findOne<GoogleAccount>(
    {_id:setup.accountId,demo:0},{session:store.session,projection:accountFields},
  );
  if (!account) throw setupExpired();
  checkSetupAccount(setup.identity,account);
  return account;
}

export async function signInWithGoogle(store:Store,req:IncomingMessage,res:ServerResponse,secure:boolean,identity:GoogleIdentity) {
  const token = await atomic(store,async tx => {
    const users = rows(tx,'users');
    const options = {session:tx.session,projection:accountFields};
    const linked = await users.findOne<GoogleAccount>({googleSubject:identity.googleSubject,demo:0},options);
    if (linked) checkSetupAccount(identity,linked);
    if (linked?.username && linked.passwordHash) {
      await startSession(tx,req,res,linked.id,secure);
      return null;
    }

    const account = linked ?? await users.findOne<GoogleAccount>(
      {email:identity.email,demo:0},{...options,collation:{locale:'en',strength:2}},
    );
    if (account) checkSetupAccount(identity,account);
    const token = randomBytes(32).toString('hex');
    await setups(tx).insertOne({
      _id:digest(token),identity,accountId:account?.id,expiresAt:new Date(Date.now()+setupSeconds*1000),
    },{session:tx.session});
    return token;
  });
  if (!token) return 'google-success';
  setSetupCookie(res,secure,token,setupSeconds);
  return 'google-setup';
}

export async function googleSetupDetails(store:Store,req:IncomingMessage,secure:boolean) {
  const setup = await activeSetup(store,req,secure);
  const account = await setupAccount(store,setup);
  return {email:setup.identity.email,username:account?.username ?? '',usesExistingPassword:Boolean(account?.passwordHash)};
}

export async function completeGoogleSetup(store:Store,req:IncomingMessage,res:ServerResponse,secure:boolean,
  input:{username?:unknown;password?:unknown;currentPassword?:unknown}) {
  const result = await atomic(store,async tx => {
    const setup = await activeSetup(tx,req,secure);
    const account = await setupAccount(tx,setup);
    const username = account?.username ?? requireUsername(input.username);
    let passwordHash:string | undefined;
    if (account?.passwordHash) {
      if (typeof input.currentPassword !== 'string' || input.currentPassword.length > 256) {
        throw new ApiError(400,'กรุณากรอกรหัสผ่าน MeTeam เดิมเพื่อเชื่อมบัญชี');
      }
      try {
        await verifyPassword(input.currentPassword,account.passwordHash);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        throw new ApiError(401,'รหัสผ่าน MeTeam เดิมไม่ถูกต้อง กรุณาลองอีกครั้งหรือขอตั้งรหัสผ่านใหม่');
      }
    } else {
      passwordHash = await hashPassword(input.password);
    }

    const options = {session:tx.session};
    const used = await setups(tx).deleteOne({_id:setup._id,expiresAt:{$gt:new Date()}},options);
    if (!used.deletedCount) throw setupExpired();
    const verifiedAt = Date.now();
    let id = account?.id;
    if (account) {
      try {
        await rows(tx,'users').updateOne({_id:account.id},{$set:{
          username,googleSubject:setup.identity.googleSubject,emailVerifiedAt:verifiedAt,
          ...(passwordHash ? {passwordHash} : {}),
        }},options);
      } catch (error) {
        throw accountConflict(error);
      }
    } else {
      id = await createAccount(tx,{...setup.identity,username,passwordHash,emailVerifiedAt:verifiedAt});
    }
    const recoveryCodes = passwordHash ? await issueRecoveryCodes(tx,id) : undefined;
    await startSession(tx,req,res,id,secure);
    return {id,...(recoveryCodes ? {recoveryCodes} : {})};
  });
  setSetupCookie(res,secure,'',0);
  return result;
}
