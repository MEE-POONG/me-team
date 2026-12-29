import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Binary } from 'mongodb';
import sharp from 'sharp';
import { nextSeq, readSnapshot, rows, type Store } from './mongo.ts';
import { ApiError, noAccess } from './task-validation.ts';
import { maxAttachmentUploadBytes, type Attachment } from '../shared/attachments.ts';
import { matchesEntityTag } from './read-response.ts';
import { extensions, ImageStorageNotConfiguredError } from './image-resource.ts';
import { imageMime } from './resource.ts';
import type { ImageService } from './comment-files.ts';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';

// Each chunk stays well below MongoDB's per-document size limit.
const chunkSize = 1024 * 1024;
const imageExtensions = new Set(Object.values(extensions).flat());
type ResourceImage = {resourceId: string; mimeType: string};
export type PreparedFile = {file: Attachment; chunks: Binary[]; image?: ResourceImage};

export async function attachmentSignature(file:File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return [file.name,file.type,createHash('sha256').update(bytes).digest('hex')];
}

export async function prepareFiles(files: File[], uploadImage: ImageService['uploadImage'], inComment = false): Promise<PreparedFile[]> {
  const prepared = await Promise.allSettled(files.map(async file => {
    const attachment = {id: randomUUID(), name: file.name.trim(), size: file.size};
    if (file.type.startsWith('image/') || imageExtensions.has(extname(attachment.name).toLowerCase()) ||
        imageMime(Buffer.from(await file.slice(0, 12).arrayBuffer()))) {
      try {
        const {resourceId, mimeType} = await uploadImage(file, attachment.id, inComment ? 'TaskCommentAttachment' : 'TaskAttachment', 'file', 'PRIVATE');
        return {file: attachment, image: {resourceId, mimeType}, chunks: []};
      } catch (error) {
        if (!(error instanceof ImageStorageNotConfiguredError)) throw error;
      }
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunks: Binary[] = [];
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(new Binary(bytes.subarray(offset, offset + chunkSize)));
    }
    return {file: attachment, chunks};
  }));
  // Let every in-flight upload finish so a failed batch can clean up all successful uploads.
  return prepared.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

export async function storeAttachments(tx: Store, taskId: string, commentId: string | null, files: PreparedFile[]) {
  if (!files.length) return;
  const options = { session: tx.session };
  await rows(tx, 'attachments').insertMany(files.map(({ file, image }) => ({
    _id: file.id, name: file.name, size: file.size, taskId, commentId, seq: nextSeq(), ...image,
  })), options);
  const chunks = files.flatMap(({ file, chunks }) =>
    chunks.map((data, index) => ({ taskId, fileId: file.id, index, data }))
  );
  if (chunks.length) await rows(tx, 'attachment_chunks').insertMany(chunks, options);
}

function singleByteRange(header: string | undefined, size: number) {
  const match = header && /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return;
  const [, start, end] = match;
  if (!start && !end) return;
  const first = start ? Number(start) : Math.max(0, size - Number(end));
  const last = start && end ? Math.min(Number(end), size - 1) : size - 1;
  return first >= size || first > last ? false : { first, last };
}

const invalidAttachment = () => new ApiError(502, 'ข้อมูลไฟล์แนบไม่ครบถ้วน');

async function readAttachmentSelection(tx: Store, taskId: string, commentId: string | null, fileId: string, headers: IncomingHttpHeaders) {
  const options = { session: tx.session };
  const file = await rows(tx, 'attachments').findOne({ _id: fileId, taskId, commentId }, options);
  if (!file) throw noAccess();
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maxAttachmentUploadBytes) throw invalidAttachment();
  const info = { name: file.name as string, size: file.size as number, tag: `"${fileId}"` };
  if (matchesEntityTag(headers['if-none-match'], info.tag)) return { ...info, status: 304 as const };
  const range = !headers['if-range'] || headers['if-range'] === info.tag ? singleByteRange(headers.range, info.size) : undefined;
  if (range === false) return { ...info, status: 416 as const };
  const { first, last } = range ?? { first: 0, last: info.size - 1 };
  const selection = { ...info, status: range ? 206 as const : 200 as const, first, last };
  if (file.resourceId) return {...selection, image: {resourceId: String(file.resourceId), mimeType: String(file.mimeType)}};
  const startIndex = Math.floor(first / chunkSize);
  const endIndex = Math.floor(last / chunkSize);
  const count = endIndex - startIndex + 1;
  const filter = range ? { taskId, fileId, index: { $gte: startIndex, $lte: endIndex } } : { taskId, fileId };
  const chunks = await rows(tx, 'attachment_chunks').find<{ index: number; data: Binary }>(filter, options)
    .sort({ index: 1 }).limit(count + 1).toArray();
  if (chunks.length !== count) throw invalidAttachment();
  const parts = chunks.map(({ index, data }, position) => {
    const offset = (startIndex + position) * chunkSize;
    const expected = Math.min(chunkSize, info.size - offset);
    if (index !== startIndex + position || !(data instanceof Binary) || data.length() !== expected) throw invalidAttachment();
    return data.value().subarray(Math.max(0, first - offset), Math.min(expected, last - offset + 1));
  });
  return {...selection, parts};
}

async function makeThumbnail(parts: Uint8Array[]) {
  const bytes = Buffer.concat(parts);
  const unavailable = () => new ApiError(415, 'เปิดรูปตัวอย่างของไฟล์นี้ไม่ได้');
  if (!imageMime(bytes)) throw unavailable();
  return sharp(bytes, {limitInputPixels: 80_000_000}).autoOrient()
    .resize({width: 320, height: 240, fit: 'inside', withoutEnlargement: true})
    .webp({quality: 78}).toBuffer().catch(() => { throw unavailable(); });
}

export async function readAttachment(store: Store, authorize: (tx: Store) => Promise<string>, commentId: string | null,
  fileId: string, headers: IncomingHttpHeaders, service: Pick<ImageService, 'readImage'>, thumbnail = false) {
  const {taskId, selection} = await readSnapshot(store, async tx => {
    const taskId = await authorize(tx);
    return {taskId, selection: await readAttachmentSelection(tx, taskId, commentId, fileId, thumbnail ? {} : headers)};
  });
  let response: Exclude<typeof selection, {image: ResourceImage}>;
  if ('image' in selection) {
    const {image, ...range} = selection;
    const {bytes, mimeType} = await service.readImage(image.resourceId);
    if (bytes.length !== range.size || mimeType !== image.mimeType) throw invalidAttachment();
    response = {...range, parts: [bytes.subarray(range.first, range.last + 1)]};
  } else {
    response = selection;
  }
  const preview = thumbnail && 'parts' in response ? await makeThumbnail(response.parts) : undefined;
  await readSnapshot(store, async tx => {
    if (await authorize(tx) !== taskId || !await rows(tx, 'attachments').findOne(
      {_id: fileId, taskId, commentId}, {session: tx.session, projection: {_id: 1}},
    )) throw noAccess();
  });
  return preview ? {thumbnail: preview} : response;
}

export function downloadFileHeader(name: string) {
  const fallback = name.replace(/[^a-zA-Z0-9. _-]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/[!'()*]/g, character =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function sendFileAttachment(res:ServerResponse,file:Awaited<ReturnType<typeof readAttachment>>) {
  if ('thumbnail' in file) {
    res.writeHead(200, {'Content-Type':'image/webp', 'Content-Length':file.thumbnail.length, 'Cache-Control':'private, no-store'});
    return res.end(file.thumbnail);
  }
  const headers = {'Accept-Ranges':'bytes','Cache-Control':'private, no-store',ETag:file.tag};
  if (file.status === 304 || file.status === 416) {
    res.writeHead(file.status,{...headers,...(file.status === 416 ? {'Content-Range':`bytes */${file.size}`} : {})});
    return res.end();
  }
  res.writeHead(file.status,{
    ...headers,'Content-Type':'application/octet-stream','Content-Length':file.last-file.first+1,
    ...(file.status === 206 ? {'Content-Range':`bytes ${file.first}-${file.last}/${file.size}`} : {}),
    'Content-Disposition':downloadFileHeader(file.name),'Content-Security-Policy':"sandbox; default-src 'none'",
  });
  for (const part of file.parts) res.write(part);
  return res.end();
}
