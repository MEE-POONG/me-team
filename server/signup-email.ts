import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { brandingImageDefaults } from '../shared/branding.ts';
import { deliveryUrl, MAX_IMAGE_BYTES } from './image-resource.ts';
import { rows, type Store } from './mongo.ts';
import type { MailSender } from './recovery-mail.ts';

const logoSlot = 'logo';
const defaultLogoUrl = new URL(`../public${brandingImageDefaults[logoSlot]}`,import.meta.url);
const logoCid = 'signup-mark@meteam';

function logoPng(source:Buffer) {
  return sharp(source,{limitInputPixels:80_000_000,density:144})
    .resize(64,64,{fit:'contain',background:'#00000000'}).png().toBuffer();
}

async function signupLogo(store:Store) {
  try {
    const image = await rows(store,'site_branding').findOne({_id:logoSlot},{projection:{publicUrl:1}});
    if (image?.publicUrl) {
      const response = await fetch(deliveryUrl(image.publicUrl),{redirect:'error',signal:AbortSignal.timeout(3000)});
      if (!response.ok) {
        await response.body?.cancel();
      } else if (response.body) {
        const chunks:Uint8Array[] = [];
        let size = 0;
        const reader = response.body.getReader();
        try {
          for (;;) {
            const {done,value} = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_IMAGE_BYTES) throw new Error('Email brand image exceeds the size limit');
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        return await logoPng(Buffer.concat(chunks,size));
      }
    }
  } catch {
    // A missing or unavailable custom image must not interrupt email verification.
  }
  return logoPng(await readFile(defaultLogoUrl));
}

export async function sendSignupCodeEmail(store:Store,mail:MailSender,email:string,code:string,lifetimeMinutes:number) {
  const subject = 'รหัสยืนยันอีเมล MeTeam';
  const instruction = 'นำรหัสนี้ไปกรอกในหน้าสมัครสมาชิก';
  const validity = `รหัสใช้ได้ ${lifetimeMinutes} นาที นับจากเริ่มสมัคร`;
  const privacy = 'กรุณาเก็บรหัสนี้ไว้เป็นความลับ';
  const unsolicited = 'หากคุณไม่ได้สมัครสมาชิก MeTeam สามารถละเว้นอีเมลฉบับนี้ได้';
  const text = `ยืนยันอีเมลของคุณ\n\n${instruction}\n\n${code}\n${validity}\n\n${privacy}\n${unsolicited}`;
  const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5fb;color:#182942;font-family:Tahoma,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f1f5fb">
    <tr><td align="center" style="padding:28px 12px;">
      <!--[if mso]><table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"
        style="width:100%;max-width:520px;border:1px solid #dce4f0;border-radius:16px;text-align:left;">
        <tr><td style="padding:20px 24px;border-bottom:1px solid #e4eaf3;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="middle"><img src="cid:${logoCid}" alt="" width="32" height="32" style="display:block;border:0;"></td>
            <td valign="middle" style="padding-left:10px;color:#14294b;font:700 23px/32px Arial,sans-serif;">MeTeam</td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:26px 24px 24px;">
          <h1 style="margin:0 0 8px;color:#14294b;font-size:26px;line-height:1.5;">ยืนยันอีเมลของคุณ</h1>
          <p style="margin:0 0 20px;color:#405370;font-size:16px;line-height:1.65;">${instruction}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td align="center" bgcolor="#eef4ff" style="padding:18px 8px;border:1px solid #cfdefb;border-radius:12px;">
              <p style="margin:0 0 4px;color:#28457c;font-size:14px;line-height:1.6;">รหัสยืนยัน</p>
              <p dir="ltr" style="margin:0;color:#1748bd;font:bold 36px/1.35 Consolas,'Courier New',monospace;letter-spacing:4px;">${code}</p>
              <p style="margin:8px 0 0;color:#405370;font-size:14px;line-height:1.6;">${validity}</p>
            </td></tr>
          </table>
        </td></tr>
        <tr><td style="padding:16px 24px 20px;border-top:1px solid #e4eaf3;">
          <p style="margin:0 0 2px;color:#31445f;font-size:14px;line-height:1.65;"><strong>${privacy}</strong></p>
          <p style="margin:0;color:#52637a;font-size:14px;line-height:1.65;">${unsolicited}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
  const logo = await signupLogo(store);
  return mail.send(email,subject,text,{html,attachments:[{
    filename:'meteam.png',content:logo,contentType:'image/png',cid:logoCid,contentDisposition:'inline'
  }]});
}
