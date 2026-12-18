import nodemailer, { type SendMailOptions } from 'nodemailer';
import { resetCodeLifetimeMinutes } from '../shared/password-recovery.ts';
import { emailPresentation } from './email-presentation.ts';
import type { Store } from './mongo.ts';
import { ApiError } from './task-validation.ts';

type MailPresentation = {html:string;attachments?:SendMailOptions['attachments']};
export type MailSender = { send:(email:string,subject:string,text:string,presentation?:MailPresentation)=>Promise<void> };
type MailEnvironment = Record<string,string | undefined>;

const smtpKeys = ['SMTP_URL','SMTP_HOST','SMTP_PORT','SMTP_SECURE','SMTP_USER','SMTP_PASS','SMTP_FROM','SMTP_FROM_NAME'];
const mailbox = /^[^\s@,;<>\x00-\x1f\x7f]+@[^\s@,;<>\x00-\x1f\x7f]+\.[^\s@,;<>\x00-\x1f\x7f]+$/;

function smtpOptions(env:MailEnvironment) {
  const address = env.SMTP_URL?.trim();
  if (address) {
    const url = URL.parse(address);
    if (!url?.hostname || !['smtp:','smtps:'].includes(url.protocol)) return null;
    try {
      const secure = url.protocol === 'smtps:';
      const user = decodeURIComponent(url.username);
      const pass = decodeURIComponent(url.password);
      return {host:url.hostname,port:Number(url.port || (secure ? 465 : 587)),secure,user,pass};
    } catch {
      return null;
    }
  }
  const host = env.SMTP_HOST?.trim();
  const secureSetting = env.SMTP_SECURE?.trim().toLowerCase();
  const configuredPort = env.SMTP_PORT?.trim();
  if (!host || /[\s/]/.test(host) || (secureSetting && !['true','false','1','0'].includes(secureSetting))) return null;
  const secure = secureSetting ? ['true','1'].includes(secureSetting) : configuredPort === '465';
  const port = Number(configuredPort || (secure ? 465 : 587));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {host,port,secure,user:env.SMTP_USER?.trim() ?? '',pass:env.SMTP_PASS ?? ''};
}

function smtpMail(env:MailEnvironment):MailSender | null {
  const smtp = smtpOptions(env);
  if (!smtp || Boolean(smtp.user) !== Boolean(smtp.pass)) return null;
  const sender = env.SMTP_FROM?.trim() || (mailbox.test(smtp.user) ? smtp.user : '');
  if (!sender) return null;
  const name = env.SMTP_FROM_NAME?.trim();
  const from = name && mailbox.test(sender) ? {name,address:sender} : sender;
  return {async send(email,subject,text,presentation) {
    const transport = nodemailer.createTransport({
      host:smtp.host,port:smtp.port,secure:smtp.secure,requireTLS:!smtp.secure,
      auth:smtp.user ? {user:smtp.user,pass:smtp.pass} : undefined,
      connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,disableFileAccess:true,disableUrlAccess:true
    });
    await transport.sendMail({from,to:{name:'',address:email},subject,text,...presentation});
  }};
}

export function verificationMail(env:MailEnvironment = process.env):MailSender | null {
  const mail = smtpMail(env);
  if (!mail && smtpKeys.some(key => env[key]?.trim())) {
    throw new ApiError(503,'ระบบส่งอีเมลยืนยันยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
  }
  return mail;
}

export function appMail(env:MailEnvironment = process.env) {
  const base = URL.parse(env.APP_BASE_URL || env.AUTH_URL || '');
  if (!base) return null;
  const loopback = ['127.0.0.1','localhost','[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) return null;
  if (base.username || base.password || base.hash || base.search) return null;
  const mail = smtpMail(env);
  return mail ? {base,...mail} : null;
}

export function recoveryMail(env:MailEnvironment = process.env):MailSender | null {
  return smtpMail(env);
}

export async function sendPasswordResetCode(store:Store | undefined,mail:MailSender,email:string,reference:string,code:string) {
  const instruction = 'กรอกรหัส 8 หลักในหน้าลืมรหัสผ่านที่แสดงเลขอ้างอิงตรงกัน';
  const note = `รหัสใช้ได้ ${resetCodeLifetimeMinutes} นาทีหลังจากส่งคำขอ`;
  const footer = 'กรุณาเก็บรหัสนี้ไว้เป็นความลับ หากคุณไม่ได้ส่งคำขอนี้ สามารถละเว้นอีเมลฉบับนี้ได้';
  const text = `เลขอ้างอิง ${reference}\nรหัสตั้งรหัสผ่านใหม่ ${code}\n\n${instruction} ${note}\n\n${footer}`;
  return mail.send(email,`รหัสตั้งรหัสผ่าน MeTeam ใหม่ [${reference}]`,text,await emailPresentation(store,{
    title:'ตั้งรหัสผ่าน MeTeam ใหม่',instruction,note,footer,code,reference,codeLabel:'รหัสตั้งรหัสผ่านใหม่',
  }));
}
