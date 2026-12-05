import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { OAuth2Client } from 'google-auth-library';
import { workspacePath } from '../shared/routes.ts';
import { createAccount, emailAddress, startSession } from './accounts.ts';
import { atomic, rows, type Store } from './mongo.ts';
import { ApiError } from './task-validation.ts';

const startPath = '/api/auth/google';
const callbackPath = `${startPath}/callback`;
const flowSeconds = 600;
const loopbackHosts = ['localhost','127.0.0.1','[::1]'];
const oauth = new OAuth2Client({transporterOptions:{timeout:8000}});

function googleConfig() {
  const clientId = process.env.AUTH_GOOGLE_ID?.trim();
  const clientSecret = process.env.AUTH_GOOGLE_SECRET?.trim();
  const secret = process.env.AUTH_SECRET?.trim();
  const base = URL.parse(process.env.APP_BASE_URL?.trim() || process.env.AUTH_URL?.trim() || 'http://localhost:3010');
  if (!clientId || !clientSecret || !secret || !base || base.username || base.password || base.pathname !== '/' || base.search || base.hash) return null;
  const secure = base.protocol === 'https:';
  if (!secure && (base.protocol !== 'http:' || !loopbackHosts.includes(base.hostname))) return null;
  return {clientId,clientSecret,secret,base,secure,redirectUri:new URL(callbackPath,base).href};
}

type GoogleConfig = NonNullable<ReturnType<typeof googleConfig>>;

function matchesHost(req:IncomingMessage,config:GoogleConfig) {
  return req.headers.host?.toLowerCase() === config.base.host.toLowerCase();
}

export function googleAuthOptions(req:IncomingMessage) {
  const config = googleConfig();
  if (!config) return {google:false};
  if (matchesHost(req,config)) return {google:true};
  if (config.secure) return {google:false};

  const host = req.headers.host?.toLowerCase();
  const port = config.base.port ? `:${config.base.port}` : '';
  if (loopbackHosts.some(hostname => host === `${hostname}${port}`)) {
    return {google:true,googleOrigin:config.base.origin};
  }
  return {google:false};
}

function signFlow(secret:string,payload:string) {
  return createHmac('sha256',secret).update(`meteam/google-flow/${payload}`).digest('base64url');
}

function flowCookieName(secure:boolean) {
  return secure ? '__Host-meteam_google_flow' : 'meteam_google_flow';
}

function setFlowCookie(res:ServerResponse,value:string,secure:boolean,maxAge:number) {
  res.appendHeader('Set-Cookie',`${flowCookieName(secure)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

function redirect(res:ServerResponse,location:string) {
  res.writeHead(303,{'Location':location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  res.end();
}

function begin(res:ServerResponse,{clientId,redirectUri,secret,secure}:GoogleConfig) {
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const payload = `${Date.now()+flowSeconds*1000}.${state}.${nonce}.${verifier}`;
  setFlowCookie(res,`${payload}.${signFlow(secret,payload)}`,secure,flowSeconds);
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:'code',scope:'openid email profile',
    state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',prompt:'select_account'}).toString();
  redirect(res,url.href);
}

function readFlow(req:IncomingMessage,state:string | null,{secret,secure}:GoogleConfig) {
  const name = flowCookieName(secure);
  const cookie = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];
  const match = cookie?.match(/^(\d{13})\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/);
  if (!match) return null;
  const [value,expires,expectedState,nonce,verifier,signature] = match;
  if (!state || !/^[\w-]{43}$/.test(state) || Number(expires) <= Date.now() ||
      !timingSafeEqual(Buffer.from(expectedState),Buffer.from(state))) return null;
  const expectedSignature = signFlow(secret,value.slice(0,-44));
  if (!timingSafeEqual(Buffer.from(expectedSignature),Buffer.from(signature))) return null;
  return {nonce,verifier};
}

class GoogleEmailError extends Error {}

async function googleProfile(config:GoogleConfig,code:string,{nonce,verifier}:NonNullable<ReturnType<typeof readFlow>>) {
  const reply = await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    body:new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:config.redirectUri,
      grant_type:'authorization_code',code,code_verifier:verifier})});
  if (!reply.ok) throw new Error('Google token exchange failed');
  const {id_token:token} = await reply.json() as {id_token?:unknown};
  if (typeof token !== 'string') throw new Error('Google ID token is missing');
  const claims = (await oauth.verifyIdToken({idToken:token,audience:config.clientId})).getPayload();
  if (!claims || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 || claims.nonce !== nonce ||
      (claims.azp !== undefined && claims.azp !== config.clientId)) throw new Error('Google ID token is invalid');
  const email = emailAddress(claims.email);
  if (!email || claims.email_verified !== true || (!email.endsWith('@gmail.com') && !claims.hd)) throw new GoogleEmailError();
  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0,100) : '';
  return {googleSubject:claims.sub,email,name:name || email.slice(0,100)};
}

async function startGoogleSession(store:Store,req:IncomingMessage,res:ServerResponse,secure:boolean,
  profile:Awaited<ReturnType<typeof googleProfile>>) {
  const signIn = (canCreate:boolean) => atomic(store,async tx => {
    const account = await rows(tx,'users').findOne({googleSubject:profile.googleSubject,demo:0},
      {session:tx.session,projection:{id:1,email:1}});
    if (account && account.email !== profile.email) throw new GoogleEmailError();
    if (!account && !canCreate) throw new ApiError(409,'มีบัญชีที่ใช้อีเมลนี้อยู่แล้ว');
    const id = account?.id ?? await createAccount(tx,{...profile,emailVerifiedAt:Date.now()});
    await startSession(tx,req,res,id,secure);
  });
  try {
    await signIn(true);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) throw error;
    await signIn(false);
  }
}

function finish(res:ServerResponse,secure:boolean,result:'google-success'|'google-error',reason?:'email'|'existing') {
  setFlowCookie(res,'',secure,0);
  redirect(res,`${workspacePath}?auth=${result}${reason ? `&reason=${reason}` : ''}`);
}

export async function handleGoogleAuth(store:Store,req:IncomingMessage,res:ServerResponse,path:string):Promise<boolean> {
  if (req.method !== 'GET' || (path !== startPath && path !== callbackPath)) return false;
  const config = googleConfig();
  if (!config) throw new ApiError(503,'ยังไม่ได้ตั้งค่าการเข้าสู่ระบบด้วย Google');
  if (!matchesHost(req,config)) throw new ApiError(400,'เปิด MeTeam จาก URL ที่ตั้งค่าไว้สำหรับเข้าสู่ระบบด้วย Google');
  if (path === startPath) {
    begin(res,config);
    return true;
  }

  const params = new URL(req.url,config.base).searchParams;
  const code = params.get('code');
  const flow = readFlow(req,params.get('state'),config);
  if (params.has('error') || !code || code.length > 2048 || !flow) {
    finish(res,config.secure,'google-error');
    return true;
  }

  try {
    const profile = await googleProfile(config,code,flow);
    await startGoogleSession(store,req,res,config.secure,profile);
  } catch (error) {
    const reason = error instanceof GoogleEmailError ? 'email' : error instanceof ApiError && error.status === 409 ? 'existing' : undefined;
    if (!reason) console.error('MeTeam Google sign-in failed');
    res.removeHeader('Set-Cookie');
    finish(res,config.secure,'google-error',reason);
    return true;
  }
  finish(res,config.secure,'google-success');
  return true;
}
