import { createHash, randomUUID } from 'node:crypto';
import { Binary } from 'mongodb';
import { nextSeq, rows, type Store } from './mongo.ts';
import { ApiError, noAccess } from './task-validation.ts';
import { maxAttachmentUploadBytes, type Attachment } from '../shared/attachments.ts';
import { matchesEntityTag } from './read-response.ts';
import type { ServerResponse } from 'node:http';

// Each chunk stays well below MongoDB's per-document size limit.
const chunkSize = 1024 * 1024;
export type PreparedFile = { file: Attachment; chunks: Binary[] };

export async function attachmentSignature(file:File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return [file.name,file.type,createHash('sha256').update(bytes).digest('hex')];
}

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

function singleByteRange(header: string | undefined, size: number) {
  const match = header && /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return;
  const [, start, end] = match;
  if (!start && !end) return;
  const first = start ? Number(start) : Math.max(0, size - Number(end));
  const last = start && end ? Math.min(Number(end), size - 1) : size - 1;
  return first >= size || first > last ? false : { first, last };
}

export async function readAttachment(tx: Store, taskId: string, commentId: string | null, fileId: string, headers: import('node:http').IncomingHttpHeaders) {
  const options = { session: tx.session };
  const file = await rows(tx, 'attachments').findOne({ _id: fileId, taskId, commentId }, options);
  if (!file) throw noAccess();
  const invalid = () => new ApiError(502, 'ข้อมูลไฟล์แนบไม่ครบถ้วน');
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maxAttachmentUploadBytes) throw invalid();
  const info = { name: file.name as string, size: file.size as number, tag: `"${fileId}"` };
  if (matchesEntityTag(headers['if-none-match'], info.tag)) return { ...info, status: 304 as const };
  const range = !headers['if-range'] || headers['if-range'] === info.tag ? singleByteRange(headers.range, info.size) : undefined;
  if (range === false) return { ...info, status: 416 as const };
  const { first, last } = range ?? { first: 0, last: info.size - 1 };
  const startIndex = Math.floor(first / chunkSize);
  const endIndex = Math.floor(last / chunkSize);
  const count = endIndex - startIndex + 1;
  const filter = range ? { taskId, fileId, index: { $gte: startIndex, $lte: endIndex } } : { taskId, fileId };
  const chunks = await rows(tx, 'attachment_chunks').find<{ index: number; data: Binary }>(filter, options)
    .sort({ index: 1 }).limit(count + 1).toArray();
  if (chunks.length !== count) throw invalid();
  const parts = chunks.map(({ index, data }, position) => {
    const offset = (startIndex + position) * chunkSize;
    const expected = Math.min(chunkSize, info.size - offset);
    if (index !== startIndex + position || !(data instanceof Binary) || data.length() !== expected) throw invalid();
    return data.value().subarray(Math.max(0, first - offset), Math.min(expected, last - offset + 1));
  });
  return { ...info, status: range ? 206 as const : 200 as const, parts, first, last };
}

export function downloadFileHeader(name: string) {
  const fallback = name.replace(/[^a-zA-Z0-9. _-]/g, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/[!'()*]/g, character =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function sendFileAttachment(res:ServerResponse,file:Awaited<ReturnType<typeof readAttachment>>) {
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
