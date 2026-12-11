import { randomUUID } from 'node:crypto';
import { Binary } from 'mongodb';
import { nextSeq, rows, type Store } from './mongo.ts';
import { ApiError, noAccess } from './task-validation.ts';
import { maxAttachmentUploadBytes, type Attachment } from '../shared/attachments.ts';

// Each chunk stays well below MongoDB's per-document size limit.
const chunkSize = 1024 * 1024;
export type PreparedFile = { file: Attachment; chunks: Binary[] };

export async function prepareFiles(files: File[]): Promise<PreparedFile[]> {
  return Promise.all(files.map(async file => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunks: Binary[] = [];
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(new Binary(bytes.subarray(offset, offset + chunkSize)));
    }
    return { file: { id: randomUUID(), name: file.name.trim(), size: bytes.length }, chunks };
  }));
}

export async function storeAttachments(tx: Store, taskId: string, commentId: string | null, files: PreparedFile[]) {
  if (!files.length) return;
  const options = { session: tx.session };
  await rows(tx, 'attachments').insertMany(files.map(({ file }) => ({
    _id: file.id, name: file.name, size: file.size, taskId, commentId, seq: nextSeq(),
  })), options);
  await rows(tx, 'attachment_chunks').insertMany(files.flatMap(({ file, chunks }) =>
    chunks.map((data, index) => ({ taskId, fileId: file.id, index, data }))
  ), options);
}

export async function readAttachment(tx: Store, taskId: string, commentId: string | null, fileId: string) {
  const options = { session: tx.session };
  const file = await rows(tx, 'attachments').findOne({ _id: fileId, taskId, commentId }, options);
  if (!file) throw noAccess();
  const invalid = () => new ApiError(502, 'ข้อมูลไฟล์แนบไม่ครบถ้วน');
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maxAttachmentUploadBytes) throw invalid();
  const count = Math.ceil(file.size / chunkSize);
  const chunks = await rows(tx, 'attachment_chunks').find<{ index: number; data: Binary }>({ taskId, fileId }, options)
    .sort({ index: 1 }).limit(count + 1).toArray();
  if (chunks.length !== count) throw invalid();
  const parts = chunks.map(({ index, data }, position) => {
    const expected = Math.min(chunkSize, file.size - position * chunkSize);
    if (index !== position || !(data instanceof Binary) || data.length() !== expected) throw invalid();
    return data.value();
  });
  return { name: file.name as string, bytes: Buffer.concat(parts, file.size) };
}

export function downloadFileHeader(name: string) {
  const fallback = name.replace(/[^a-zA-Z0-9. _-]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/[!'()*]/g, character =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
