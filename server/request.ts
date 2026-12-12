import type { IncomingMessage } from 'node:http';
import { ApiError } from './tasks.ts';
import { MAX_IMAGE_BYTES } from './resource.ts';
import { attachmentSelectionError, maxAttachmentUploadBytes } from '../shared/attachments.ts';

export function checkOrigin(req:IncomingMessage) {
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new ApiError(403,'ไม่อนุญาตคำขอจากเว็บไซต์อื่น');
  if (req.headers.origin) {
    const origin = URL.parse(req.headers.origin);
    if (!origin || origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)) throw new ApiError(403,'ที่มาของคำขอไม่ถูกต้อง');
  }
}

export async function readBytes(req:IncomingMessage,limit:number) {
  if (Number(req.headers['content-length']) > limit) throw new ApiError(413,'ข้อมูลที่ส่งมีขนาดใหญ่เกินไป');
  let size = 0;
  const parts:Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new ApiError(413,'ข้อมูลที่ส่งมีขนาดใหญ่เกินไป');
    parts.push(chunk);
  }
  return Buffer.concat(parts,size);
}

export async function readJson(req:IncomingMessage, limit = 65536):Promise<Record<string,any>> {
  const bytes = await readBytes(req,limit);
  if (!bytes.length) return {};
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new ApiError(415,'กรุณาส่งข้อมูลแบบ JSON');
  try {
    const data = JSON.parse(bytes.toString('utf8'));
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error();
    return data;
  } catch { throw new ApiError(400,'รูปแบบข้อมูล JSON ไม่ถูกต้อง'); }
}

async function readMultipart(req:IncomingMessage,maxBytes:number) {
  if (!/^multipart\/form-data\b/i.test(req.headers['content-type'] || '')) {
    throw new ApiError(415,'กรุณาส่งไฟล์แบบ multipart/form-data');
  }
  const bytes = await readBytes(req,maxBytes);
  try {
    return await new Response(new Uint8Array(bytes),{headers:{'Content-Type':req.headers['content-type']}}).formData();
  } catch { throw new ApiError(400,'อ่านแบบฟอร์มไฟล์แนบไม่ได้'); }
}

export async function readImageForm(req:IncomingMessage, maxFormBytes = 65536) {
  const form = await readMultipart(req,MAX_IMAGE_BYTES + maxFormBytes);
  const images = form.getAll('image');
  if (images.length !== 1 || !(images[0] instanceof File)) throw new ApiError(400,'กรุณาแนบรูปภาพหนึ่งรูป');
  return {image:images[0],form};
}

export async function readCommentForm(req:IncomingMessage) {
  const form = await readMultipart(req,maxAttachmentUploadBytes + 128 * 1024);
  const images = form.getAll('image');
  if (images.length > 1) throw new ApiError(400,'แนบรูปสำหรับแสดงในความคิดเห็นได้หนึ่งรูป');
  const files = form.getAll('files');
  validateFileEntries([...images,...files]);
  const bodyHtml = form.get('bodyHtml');
  const requestId = form.get('requestId');
  const expectedDraftScope = form.get('expectedDraftScope');
  return {
    image:images[0] as File | undefined,files:files as File[],
    input:{body:form.get('body') ?? '',parentId:form.get('parentId'),
      ...(bodyHtml !== null ? {bodyHtml} : {}),...(requestId !== null ? {requestId} : {}),
      ...(expectedDraftScope !== null ? {expectedDraftScope} : {})},
  };
}

export async function readTaskFilesForm(req:IncomingMessage) {
  const files = (await readMultipart(req,maxAttachmentUploadBytes + 64 * 1024)).getAll('files');
  validateFileEntries(files);
  return files;
}

export async function readTaskEditForm(req:IncomingMessage) {
  const form = await readMultipart(req,maxAttachmentUploadBytes + 256 * 1024);
  const files = form.getAll('files');
  validateFileEntries(files);
  let input: unknown;
  try { input = JSON.parse(String(form.get('task') ?? '')); }
  catch { throw new ApiError(400,'รูปแบบข้อมูลงานไม่ถูกต้อง'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400,'รูปแบบข้อมูลงานไม่ถูกต้อง');
  return { files, input: input as Record<string,unknown> };
}

function validateFileEntries(entries:FormDataEntryValue[]):asserts entries is File[] {
  if (!entries.length || entries.some(entry => !(entry instanceof File))) throw new ApiError(400,'กรุณาเลือกไฟล์แนบ');
  const problem = attachmentSelectionError(entries as File[]);
  if (problem) throw new ApiError(problem.status,problem.message);
}

