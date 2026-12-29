import sharp from 'sharp';
import { extname } from 'node:path';
import type { ServerResponse } from 'node:http';

// These two independently deployed MeTeam apps use the same Resource / CDN contract.
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const extensions: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'], 'image/gif': ['.gif'],
};
export const providerId = /^[a-f0-9]{24}$/i;

export class ImageStorageError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export class ImageStorageNotConfiguredError extends ImageStorageError {
  constructor(message: string) { super(503, message); }
}

export function deliveryOrigin() {
  const url = URL.parse(process.env.ME_IMAGE_DELIVERY_ORIGIN?.trim() || 'https://imagedelivery.net');
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new ImageStorageError(503, 'กรุณาตรวจสอบโดเมน Cloudflare Images');
  }
  return url.origin;
}

export function deliveryUrl(value: unknown) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || url.origin !== deliveryOrigin() || url.username || url.password || !url.pathname.slice(1)) {
    throw new ImageStorageError(502, 'ลิงก์รูปภาพจาก Me Resource ไม่ถูกต้อง');
  }
  return url;
}

export function redirectImage(res: ServerResponse, publicUrl?: string, fallback = '/mark.svg') {
  res.writeHead(302, { Location: publicUrl ? deliveryUrl(publicUrl).href : fallback, 'Cache-Control': 'no-store' });
  res.end();
}

export function configuration() {
  const projectCode = process.env.ME_DB_PROJECT_CODE?.trim();
  const key = process.env.ME_DB_API_KEY?.trim();
  const baseUrl = process.env.ME_DB_API_BASE_URL?.trim();
  if (!baseUrl || !projectCode || !key) throw new ImageStorageNotConfiguredError('ยังตั้งค่า Me Resource สำหรับรูปภาพไม่ครบ');
  const base = URL.parse(baseUrl);
  if (!base) throw new ImageStorageError(503, 'ยังตั้งค่า Me Resource สำหรับรูปภาพไม่ครบ');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) {
    throw new ImageStorageError(503, 'ที่อยู่ Me Resource ต้องใช้ HTTPS');
  }
  return { base, key, projectCode };
}

function reference(id: unknown) {
  return typeof id === 'string' && /^[a-z0-9-]{8,80}$/i.test(id) ? ` (รหัสอ้างอิง ${id})` : '';
}

export function unavailable(id?: unknown) {
  return new ImageStorageError(502, 'บริการจัดเก็บรูปภาพขัดข้อง กรุณาลองใหม่อีกครั้ง' + reference(id));
}

export async function request(config: ReturnType<typeof configuration>, path: string, method: string, body?: FormData) {
  const url = new URL('/api/v1/files/' + path, config.base);
  let response: Response;
  try {
    response = await fetch(url, { method, body, redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { 'x-api-key': config.key, 'x-project-code': config.projectCode } });
  } catch { throw unavailable(); }
  if (response.ok) return response;
  const payload = await response.json().catch(() => null);
  const code = payload?.error?.code;
  if (code === 'FILE_NOT_FOUND' && response.status === 404) throw new ImageStorageError(404, 'ไม่พบรูปภาพนี้');
  if (response.status === 413) throw new ImageStorageError(413, 'ไฟล์มีขนาดเกินขีดจำกัดของบริการจัดเก็บรูปภาพ');
  if (response.status === 415 || code === 'IMAGE_DIMENSIONS_INVALID') throw new ImageStorageError(415, 'อ่านไฟล์รูปภาพไม่ได้ กรุณาเลือกไฟล์ใหม่');
  if (code === 'IMAGE_TOO_SMALL') throw new ImageStorageError(422, 'Me Resource ปฏิเสธขนาดรูปภาพ');
  if (response.status === 429) throw new ImageStorageError(429, 'บริการจัดเก็บรูปภาพได้รับคำขอมากเกินไป กรุณารอสักครู่');
  if (code === 'IP_NOT_ALLOWED') throw new ImageStorageError(503, 'Me Resource ยังไม่อนุญาต IP ของเซิร์ฟเวอร์นี้');
  if ([401, 403].includes(response.status)) throw new ImageStorageError(503, 'กรุณาตรวจสอบ API Key และสิทธิ์ของ Me Resource');
  const requestId = payload?.meta?.requestId || response.headers.get('x-request-id');
  if (code === 'STORAGE_NOT_CONFIGURED' && method === 'POST') throw new ImageStorageError(503, 'Me Resource ยังไม่ได้ตั้งค่า Cloudflare Images' + reference(requestId));
  if (code === 'PRIVATE_STORAGE_NOT_CONFIGURED' || (code === 'STORAGE_NOT_CONFIGURED' && method === 'GET')) {
    throw new ImageStorageNotConfiguredError('Me Resource ยังไม่ได้ตั้งค่าที่เก็บไฟล์ส่วนตัว Cloudflare R2' + reference(requestId));
  }
  if (code === 'APP_URL_NOT_CONFIGURED' || code === 'APP_URL_INVALID') throw new ImageStorageError(503, 'กรุณาตรวจสอบ URL ของแอป Me Resource' + reference(requestId));
  throw unavailable(requestId);
}

export type UploadedImage = {resourceId: string; filename: string; mimeType: string; size: number; publicUrl?: string; imageId?: string};
export async function uploadImage(file: File, recordId: string, modelName = 'TaskComment', fieldName = 'image', visibility: 'PUBLIC' | 'PRIVATE' = 'PUBLIC') {
  if (!file.size) throw new ImageStorageError(400, 'กรุณาเลือกไฟล์รูปภาพที่มีข้อมูล');
  if (file.size > MAX_IMAGE_BYTES) throw new ImageStorageError(413, 'รูปภาพต้องมีขนาดไม่เกิน 20 MB');
  const filename = file.name.trim();
  const extension = extname(filename).toLowerCase();
  if (!filename || filename.length > 255 || /[\x00-\x1f\x7f/\\]/u.test(filename)) throw new ImageStorageError(400, 'ชื่อไฟล์รูปภาพไม่ถูกต้อง');
  const bytes = Buffer.from(await file.arrayBuffer());
  const picture = sharp(bytes, { animated: true, limitInputPixels: 80_000_000 });
  const metadata = await picture.metadata().catch(() => null);
  const mimeType = 'image/' + metadata?.format;
  if (!metadata || !extensions[mimeType]?.includes(extension) || (file.type && file.type !== 'application/octet-stream' && file.type !== mimeType)) {
    throw new ImageStorageError(415, 'รองรับไฟล์ JPEG, PNG, WebP และ GIF ที่มีนามสกุลตรงกับเนื้อหา');
  }
  let upload: Blob = file;
  const { width } = metadata;
  const height = metadata.pageHeight || metadata.height;
  if (visibility === 'PUBLIC' && (width < 1080 || height < 1080)) {
    const w = Math.max(width, 1080), h = Math.max(height, 1080);
    if (w * h * (metadata.pages || 1) > 80_000_000) throw new ImageStorageError(413, 'รูปภาพมีจำนวนพิกเซลหรือเฟรมมากเกินไป');
    const resized = await picture.resize(w, h, {fit: 'contain', background: mimeType === 'image/jpeg' ? '#ffffff' : '#00000000'})
      .keepIccProfile().toBuffer().catch(() => { throw new ImageStorageError(415, 'เตรียมรูปภาพไม่ได้ กรุณาเลือกไฟล์ใหม่'); });
    if (resized.length > MAX_IMAGE_BYTES) throw new ImageStorageError(413, 'รูปหลังปรับขนาดมีขนาดเกิน 20 MB');
    upload = new Blob([new Uint8Array(resized)], {type: mimeType});
  } else if (file.type !== mimeType) {
    upload = new Blob([file], {type: mimeType});
  }
  const config = configuration();
  const data = new FormData();
  for (const [key, value] of Object.entries({ projectCode: config.projectCode, modelName, recordId, fieldName, visibility })) data.set(key, value);
  data.set('file', upload, 'image' + extension);
  const response = await request(config, 'upload', 'POST', data);
  const result = await response.json().catch(() => null);
  const stored = result?.file;
  if (response.status !== 201 || typeof stored?.id !== 'string' || !providerId.test(stored.id)) throw unavailable();
  try {
    if (stored.visibility !== visibility || stored.storageProvider !== (visibility === 'PRIVATE' ? 'CLOUDFLARE_R2' : 'CLOUDFLARE_IMAGES') ||
        stored.mimeType !== mimeType || stored.size !== upload.size) throw unavailable();
    if (visibility === 'PRIVATE') return {resourceId:stored.id as string,filename,mimeType,size:upload.size};
    const url = deliveryUrl(stored.url);
    const imageId = url.pathname.split('/').at(-2);
    if (!imageId) throw unavailable();
    return {resourceId: stored.id as string, filename, mimeType, size: upload.size, publicUrl: url.href, imageId};
  } catch (error) {
    await deleteImage(stored.id).catch(() => console.error('Me Resource cleanup required for file', stored.id));
    throw error;
  }
}

export async function deleteImage(id: string) {
  if (!providerId.test(id)) throw new ImageStorageError(404, 'ไม่พบรูปภาพนี้');
  try {
    const response = await request(configuration(), id, 'DELETE');
    const result = await response.json().catch(() => null);
    if (result?.data?.status !== 'DELETED') throw unavailable();
  } catch (error) {
    if (!(error instanceof ImageStorageError) || error.status !== 404) throw error;
  }
}
