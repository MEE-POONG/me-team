import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { signupCodeLength } from '../shared/account.ts';
import { atomic, type Store } from './mongo.ts';
import type { MailSender } from './recovery-mail.ts';
import { sendSignupCodeEmail } from './signup-email.ts';
import { ApiError } from './task-validation.ts';

type PendingAccount = {name:string;email:string;username?:string;passwordHash:string};
type Challenge = {
  _id:string;
  account:PendingAccount;
  codeHash:string;
  codeLength?:number;
  attempts:number;
  issuedAt:Date;
  expiresAt:Date;
};

const lifetimeMinutes = 15;
const resendInterval = 60_000;
const maxAttempts = 5;
const collection = (store:Store) => store.db.collection<Challenge>('email_verifications');
const challengeKey = (challengeId:string) => createHash('sha256').update(challengeId).digest('hex');
const codeDigest = (challengeId:string,code:string) => createHmac('sha256',Buffer.from(challengeId,'hex')).update(code).digest('hex');
// Challenges issued before the six-digit form was introduced live for at most 15 minutes.
const legacyCodeLength = 8;
const newCode = (length:number) => String(randomInt(10 ** length)).padStart(length,'0');
const invalid = () => new ApiError(400,'รหัสยืนยันไม่ถูกต้อง หมดอายุ หรือใช้ครบจำนวนครั้งแล้ว');
const cooldown = () => new ApiError(429,'กรุณารออย่างน้อย 1 นาทีก่อนขอรหัสใหม่');

function requireChallengeId(value:unknown):string {
  if (typeof value !== 'string' || !/^[a-f\d]{64}$/.test(value)) throw invalid();
  return value;
}

function pending(challengeId:string,email:string) {
  return {verificationRequired:true as const,challengeId,email};
}

async function reserveDelivery(store:Store,email:string) {
  const deliveries = store.db.collection<{_id:string;expiresAt:Date}>('email_verification_deliveries');
  const _id = createHash('sha256').update(email).digest('hex');
  const now = Date.now();
  try {
    await deliveries.updateOne({_id,expiresAt:{$lte:new Date(now)}},
      {$set:{expiresAt:new Date(now+resendInterval)}},{upsert:true});
  } catch (error) {
    if (error.code === 11000) throw cooldown();
    throw error;
  }
}

async function sendCode(store:Store,mail:MailSender,email:string,code:string) {
  try {
    await sendSignupCodeEmail(store,mail,email,code,lifetimeMinutes);
  } catch {
    console.error('MeTeam verification email delivery failed');
    throw new ApiError(503,'ส่งอีเมลยืนยันไม่ได้ กรุณาลองใหม่อีกครั้ง');
  }
}

export async function beginEmailVerification(store:Store,account:PendingAccount,mail:MailSender) {
  await reserveDelivery(store,account.email);
  const challengeId = randomBytes(32).toString('hex');
  const code = newCode(signupCodeLength);
  const now = Date.now();
  const _id = challengeKey(challengeId);
  const challenges = collection(store);
  await challenges.insertOne({_id,account,codeLength:signupCodeLength,codeHash:codeDigest(challengeId,code),attempts:0,
    issuedAt:new Date(now),expiresAt:new Date(now+lifetimeMinutes*60_000)});
  try {
    await sendCode(store,mail,account.email,code);
  } catch (error) {
    await challenges.deleteOne({_id}).catch(() => console.error('MeTeam email verification cleanup failed'));
    throw error;
  }
  return pending(challengeId,account.email);
}

export async function resendEmailVerification(store:Store,value:unknown,mail:MailSender) {
  const challengeId = requireChallengeId(value);
  const now = Date.now();
  const _id = challengeKey(challengeId);
  const challenges = collection(store);
  const active = {_id,expiresAt:{$gt:new Date(now)},attempts:{$lt:maxAttempts}};
  const previous = await challenges.findOne(active,{projection:{'account.email':1,codeLength:1,codeHash:1,issuedAt:1}});
  if (!previous) throw invalid();
  if (now - previous.issuedAt.getTime() < resendInterval) throw cooldown();
  let code:string;
  let codeHash:string;
  do {
    code = newCode(previous.codeLength ?? legacyCodeLength);
    codeHash = codeDigest(challengeId,code);
  } while (codeHash === previous.codeHash);
  const replacement = {codeHash,issuedAt:new Date(now)};
  const updated = await challenges.updateOne({...active,codeHash:previous.codeHash,issuedAt:previous.issuedAt},{$set:replacement});
  if (!updated.matchedCount) throw cooldown();
  try {
    await reserveDelivery(store,previous.account.email);
    await sendCode(store,mail,previous.account.email,code);
  } catch (error) {
    await challenges.updateOne({_id,...replacement},{$set:{codeHash:previous.codeHash,issuedAt:previous.issuedAt}})
      .catch(() => console.error('MeTeam email verification cleanup failed'));
    throw error;
  }
  return pending(challengeId,previous.account.email);
}

export async function confirmEmailVerification<T>(store:Store,value:unknown,code:unknown,
  create:(tx:Store,account:PendingAccount)=>Promise<T>):Promise<T> {
  const challengeId = requireChallengeId(value);
  if (typeof code !== 'string' || (code.length !== signupCodeLength && code.length !== legacyCodeLength) || /[^0-9]/.test(code)) throw invalid();
  const codeHash = codeDigest(challengeId,code);
  const completion = await atomic(store,async tx => {
    const challenges = collection(tx);
    const active = {_id:challengeKey(challengeId),expiresAt:{$gt:new Date()},attempts:{$lt:maxAttempts},
      codeLength:code.length === legacyCodeLength ? {$exists:false} : signupCodeLength};
    const options = {session:tx.session};
    const verified = await challenges.findOneAndDelete({...active,codeHash},options);
    if (verified) return {result:await create(tx,verified.account)};
    await challenges.updateOne({...active,codeHash:{$ne:codeHash}},{$inc:{attempts:1}},options);
    return null;
  });
  if (!completion) throw invalid();
  return completion.result;
}
