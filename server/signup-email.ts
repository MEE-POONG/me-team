import { emailPresentation } from './email-presentation.ts';
import type { Store } from './mongo.ts';
import type { MailSender } from './recovery-mail.ts';

export async function sendSignupCodeEmail(store:Store,mail:MailSender,email:string,code:string,lifetimeMinutes:number) {
  const subject = 'รหัสยืนยันอีเมล MeTeam';
  const title = 'ยืนยันอีเมลของคุณ';
  const instruction = 'นำรหัสนี้ไปกรอกในหน้าสมัครสมาชิก';
  const note = `รหัสใช้ได้ ${lifetimeMinutes} นาที นับจากเริ่มสมัคร`;
  const privacy = 'กรุณาเก็บรหัสนี้ไว้เป็นความลับ';
  const unsolicited = 'หากคุณไม่ได้สมัครสมาชิก MeTeam สามารถละเว้นอีเมลฉบับนี้ได้';
  const text = `${title}\n\n${instruction}\n\n${code}\n${note}\n\n${privacy}\n${unsolicited}`;
  const presentation = await emailPresentation(store,{title,instruction,note,code,codeLabel:'รหัสยืนยันอีเมล',
    footer:`${privacy} ${unsolicited}`});
  return mail.send(email,subject,text,presentation);
}
