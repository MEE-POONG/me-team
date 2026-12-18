import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { brandingImageDefaults } from '../shared/branding.ts';
import { deliveryUrl, MAX_IMAGE_BYTES } from './image-resource.ts';
import { rows, type Store } from './mongo.ts';

type EmailContent = {
  title:string;
  instruction:string;
  note?:string;
  footer?:string;
} & (
  {code:string; codeLabel:string; reference?:string} |
  {action:{label:string;url:string}}
);

const logoCid = 'logo@meteam';
const defaultLogoUrl = new URL(`../public${brandingImageDefaults.logo}`,import.meta.url);
let defaultLogo:Promise<Buffer | undefined> | undefined;

function logoPng(source:Buffer) {
  return sharp(source,{limitInputPixels:80_000_000,density:144})
    .resize(64,64,{fit:'contain',background:'#00000000'}).png().toBuffer();
}

async function emailLogo(store:Store | undefined) {
  try {
    const image = store && await rows(store,'site_branding').findOne({_id:'logo'},{projection:{publicUrl:1}});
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
    // A broken custom logo must not interrupt account or invitation email.
  }
  return defaultLogo ??= readFile(defaultLogoUrl).then(logoPng).catch(() => undefined);
}

const escapes:Record<string,string> = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const htmlText = (value:string) => value.replace(/[&<>"']/g,character => escapes[character]);

export async function emailPresentation(store:Store | undefined, content:EmailContent) {
  const logo = await emailLogo(store);
  const {title,instruction,note,footer} = content;
  const main = 'code' in content
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;">
        <tr><td align="center" bgcolor="#edf3ff" style="padding:16px 8px;border:1px solid #cfddfa;border-radius:12px;">
          <p style="margin:0;color:#2f4c7a;font-size:13px;line-height:1.6;">${htmlText(content.codeLabel)}</p>
          <p dir="ltr" style="margin:2px 0 0;color:#1744b0;font:bold 32px/1.4 Consolas,'Courier New',monospace;letter-spacing:2px;">${htmlText(content.code)}</p>
          ${content.reference ? `<p style="margin:8px 0 0;color:#2f4c7a;font-size:14px;line-height:1.6;">เลขอ้างอิง <strong dir="ltr">${htmlText(content.reference)}</strong></p>` : ''}
        </td></tr>
      </table>`
    : `<table role="presentation" cellpadding="0" cellspacing="0">
        <tr><td align="center" bgcolor="#2155d6" style="border-radius:8px;mso-padding-alt:12px 20px;">
          <a href="${htmlText(content.action.url)}" style="display:inline-block;padding:12px 20px;color:#ffffff;font-size:16px;font-weight:700;line-height:1.5;text-decoration:none;mso-padding-alt:0;">${htmlText(content.action.label)}</a>
        </td></tr>
      </table>`;
  const fallbackLink = 'action' in content
    ? `<p style="margin:16px 0 0;color:#435570;font-size:13px;line-height:1.65;word-break:break-all;">
        ลิงก์สำหรับเปิดในเบราว์เซอร์<br><a href="${htmlText(content.action.url)}" style="color:#1744b0;text-decoration:underline;word-wrap:break-word;word-break:break-all;">${htmlText(content.action.url)}</a></p>`
    : '';
  const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${htmlText(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5fb;color:#172741;font-family:Tahoma,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f1f5fb">
    <tr><td align="center" style="padding:24px 12px;">
      <!--[if mso]><table role="presentation" width="544" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"
        style="width:100%;max-width:544px;table-layout:fixed;border:1px solid #dbe4f2;border-top:4px solid #2155d6;border-radius:14px;text-align:left;">
        <tr><td style="padding:17px 22px;border-bottom:1px solid #e4eaf3;">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            ${logo ? `<td valign="middle" style="padding-right:10px;"><img src="cid:${logoCid}" alt="" width="32" height="32" style="display:block;border:0;"></td>` : ''}
            <td valign="middle" style="color:#172741;font:700 22px/32px Tahoma,Arial,sans-serif;">MeTeam</td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:22px;">
          <h1 style="margin:0 0 8px;color:#172741;font-size:24px;line-height:1.45;overflow-wrap:anywhere;">${htmlText(title)}</h1>
          <p style="margin:0 0 18px;color:#344a68;font-size:15px;line-height:1.7;overflow-wrap:anywhere;">${htmlText(instruction)}</p>
          ${main}
          ${note ? `<p style="margin:14px 0 0;color:#344a68;font-size:14px;line-height:1.7;">${htmlText(note)}</p>` : ''}
          ${fallbackLink}
        </td></tr>
        ${footer ? `<tr><td bgcolor="#f5f8fd" style="padding:15px 22px;border-top:1px solid #e4eaf3;">
          <p style="margin:0;color:#435570;font-size:13px;line-height:1.7;">${htmlText(footer)}</p>
        </td></tr>` : ''}
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
  return {
    html,
    ...(logo && {attachments:[{filename:'meteam.png',content:logo,contentType:'image/png',cid:logoCid,contentDisposition:'inline' as const}]}),
  };
}
