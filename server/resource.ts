import { extname } from 'node:path';
import { ApiError } from './tasks.ts';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const extensions: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
};
const providerId = /^[a-f0-9]{24}$/i;

function imageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}

function configuration() {
  const projectCode = process.env.ME_DB_PROJECT_CODE?.trim();
  const key = process.env.ME_DB_API_KEY?.trim();
  const base = URL.parse(process.env.ME_DB_API_BASE_URL?.trim() || '');
  if (!base || !projectCode || !key) throw new ApiError(503, 'ยังตั้งค่า Me Resource สำหรับรูปแนบไม่ครบ');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) {
    throw new ApiError(503, 'ที่อยู่ Me Resource ต้องใช้ HTTPS');
  }
  return {base, key, projectCode};
}

function unavailable() {
  return new ApiError(502, 'ติดต่อบริการจัดเก็บรูปภาพไม่ได้ กรุณาลองใหม่อีกครั้ง');
}

async function request(config: ReturnType<typeof configuration>, path: string, method: string, body?: FormData) {
  const url = new URL('/api/v1/files/' + path, config.base);
  let response: Response;
  try {
    response = await fetch(url, {
      method, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {'x-api-key': config.key, 'x-project-code': config.projectCode},
    });
  } catch {
    throw unavailable();
  }
  if (response.ok) return response;
  const failure = await response.json().catch(() => null);
  const code = failure?.error?.code;
  if (code === 'FILE_NOT_FOUND' && response.status === 404) throw new ApiError(404, 'ไม่พบรูปแนบนี้');
  if (response.status === 413) throw new ApiError(413, 'ไฟล์มีขนาดเกินขีดจำกัดของบริการจัดเก็บรูปภาพ');
  if (response.status === 415) throw new ApiError(415, 'ชนิดหรือนามสกุลไฟล์รูปภาพไม่ถูกต้อง');
  if (code === 'IMAGE_TOO_SMALL') throw new ApiError(422, 'รูปภาพต้องกว้างและสูงอย่างน้อย 1080 × 1080 พิกเซล');
  if (code === 'IMAGE_DIMENSIONS_INVALID') throw new ApiError(422, 'อ่านขนาดรูปภาพไม่ได้ กรุณาเลือกไฟล์ใหม่');
  if (response.status === 429) throw new ApiError(429, 'บริการจัดเก็บรูปภาพได้รับคำขอมากเกินไป กรุณารอสักครู่');
  if (code === 'IP_NOT_ALLOWED') throw new ApiError(503, 'Me Resource ยังไม่อนุญาต IP ของเซิร์ฟเวอร์นี้');
  if ([401, 403].includes(response.status)) throw new ApiError(503, 'กรุณาตรวจสอบ API Key และสิทธิ์จัดการรูปภาพของ Me Resource');
  throw unavailable();
}

export type UploadedImage = {resourceId: string; filename: string; mimeType: string; size: number};
export type ImageModel = 'TaskComment' | 'User' | 'Workspace' | 'Project' | 'Task';

export async function uploadImage(file: File, recordId: string, modelName: ImageModel = 'TaskComment'): Promise<UploadedImage> {
  if (!file.size) throw new ApiError(400, 'กรุณาเลือกไฟล์รูปภาพที่มีข้อมูล');
  if (file.size > MAX_IMAGE_BYTES) throw new ApiError(413, 'รูปภาพต้องมีขนาดไม่เกิน 20 MB');
  const filename = file.name.trim();
  if (!filename || filename.length > 255 || /[\x00-\x1f\x7f/\\]/u.test(filename)) {
    throw new ApiError(400, 'ชื่อไฟล์รูปภาพไม่ถูกต้อง');
  }
  const mimeType = imageMime(Buffer.from(await file.slice(0, 12).arrayBuffer()));
  const extension = extname(filename).toLowerCase();
  if (!mimeType || !extensions[mimeType].includes(extension) || (file.type && file.type !== 'application/octet-stream' && file.type !== mimeType)) {
    throw new ApiError(415, 'รองรับไฟล์ JPEG, PNG, WebP และ GIF ที่มีนามสกุลตรงกับเนื้อหา');
  }
  const config = configuration();
  const data = new FormData();
  data.set('projectCode', config.projectCode);
  data.set('modelName', modelName);
  data.set('recordId', recordId);
  data.set('fieldName', 'image');
  data.set('visibility', 'PRIVATE');
  // Use a short transport name so Resource's filename normalization preserves the extension.
  data.set('file', file, 'image' + extension);
  const response = await request(config, 'upload', 'POST', data);
  const result = await response.json().catch(() => null);
  const stored = result?.file;
  if (typeof stored?.id !== 'string' || !providerId.test(stored.id)) throw unavailable();
  if (stored.visibility !== 'PRIVATE' || stored.mimeType !== mimeType || stored.size !== file.size) {
    await deleteImage(stored.id);
    throw unavailable();
  }
  return {resourceId: stored.id, filename, size: file.size, mimeType};
}

function filePath(id: string) {
  if (!providerId.test(id)) throw new ApiError(404, 'ไม่พบรูปแนบนี้');
  return id;
}

export async function readImage(resourceId: string): Promise<{bytes: Buffer; mimeType: string}> {
  const path = filePath(resourceId) + '/content';
  const response = await request(configuration(), path, 'GET');
  const mimeType = response.headers.get('content-type')?.split(';')[0].trim();
  const length = Number(response.headers.get('content-length'));
  if (!response.body || !Object.hasOwn(extensions, mimeType || '') || length > MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    throw unavailable();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw unavailable();
      }
      chunks.push(value);
    }
  } catch {
    throw unavailable();
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, size);
  if ((length && length !== size) || imageMime(bytes) !== mimeType) throw unavailable();
  return {bytes, mimeType};
}

export async function deleteImage(resourceId: string): Promise<void> {
  const path = filePath(resourceId);
  try {
    const response = await request(configuration(), path, 'DELETE');
    const result = await response.json().catch(() => null);
    if (result?.data?.status !== 'DELETED') throw unavailable();
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
  }
}
