export const maxAttachmentsPerUpload = 10;
export const maxAttachmentUploadBytes = 20 * 1024 * 1024;

export type Attachment = { id: string; name: string; size: number };

const imageTypes = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['gif', 'image/gif'], ['webp', 'image/webp'],
]);

export function attachmentImageMime(name: string) {
  return imageTypes.get((name.match(/\.([a-z]+)$/i)?.[1] ?? '').toLowerCase());
}

export function attachmentPath(taskId: string, fileId: string, commentId?: string) {
  const task = `/api/tasks/${encodeURIComponent(taskId)}`;
  const parent = commentId ? `${task}/comments/${encodeURIComponent(commentId)}` : task;
  return `${parent}/files/${encodeURIComponent(fileId)}`;
}

export function commentImagePath(taskId: string, commentId: string) {
  return `/api/tasks/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(commentId)}/image`;
}

export function attachmentSelectionError(files: readonly Pick<File, 'name' | 'size'>[]) {
  if (files.length > maxAttachmentsPerUpload) {
    return { status: 400, message: `แนบได้ไม่เกิน ${maxAttachmentsPerUpload} ไฟล์ต่อครั้ง` };
  }
  if (files.reduce((total, file) => total + file.size, 0) > maxAttachmentUploadBytes) {
    return { status: 413, message: 'รูปและไฟล์แนบต้องมีขนาดรวมไม่เกิน 20 MB ต่อครั้ง' };
  }
  for (const file of files) {
    const name = file.name.trim();
    if (!name || name === '.' || name === '..' || name.length > 255 || /[\x00-\x1f\x7f/\\]/u.test(name)) {
      return { status: 400, message: 'ชื่อไฟล์แนบไม่ถูกต้อง' };
    }
    if (!file.size) return { status: 400, message: `ไฟล์ ${name} ไม่มีข้อมูล` };
  }
}
