import { ApiError } from './tasks.ts';
import { configuration, deliveryUrl, MAX_IMAGE_BYTES, extensions, providerId, request, unavailable, uploadImage as uploadResourceImage, type UploadedImage } from './image-resource.ts';
export { MAX_IMAGE_BYTES, deleteImage, type UploadedImage } from './image-resource.ts';

export type ImageModel = 'TaskComment' | 'User' | 'Workspace' | 'Project' | 'Task' | 'UserTheme';
export async function uploadImage(file: File, recordId: string, model: ImageModel = 'TaskComment', fieldName = 'image', visibility: 'PUBLIC' | 'PRIVATE' = 'PUBLIC'): Promise<UploadedImage> {
  return uploadResourceImage(file,recordId,model,fieldName,visibility);
}

// Older private records have no CDN URL and still use the authenticated content endpoint.
function imageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}

function filePath(id: string) {
  if (!providerId.test(id)) throw new ApiError(404, 'ไม่พบรูปแนบนี้');
  return id;
}

export async function readImage(resourceId: string, legacyPublicUrl?:string): Promise<{bytes: Buffer; mimeType: string}> {
  const path = filePath(resourceId) + '/content';
  const response = legacyPublicUrl ? await fetchPublicImage(legacyPublicUrl) :
    await request(configuration(),path,'GET');
  if (!response.ok) throw unavailable();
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

function fetchPublicImage(url:string) {
  return fetch(deliveryUrl(url),{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:Object.keys(extensions).join(', ')}})
    .catch(()=>{throw unavailable();});
}

export async function publicImageGone(url:string) {
  const response = await fetchPublicImage(url);
  void response.body?.cancel().catch(()=>{});
  if (response.status === 404 || response.status === 410) return true;
  if (response.ok) return false;
  throw unavailable();
}
