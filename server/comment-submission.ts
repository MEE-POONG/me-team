import { createHash } from 'node:crypto';
import { rows, type Store } from './mongo.ts';
import { ApiError } from './task-validation.ts';
import { attachmentSignature } from './attachments.ts';

export type CommentSubmission = {requestId:string; requestHash:string};

export function requireCommentRequestId(value:unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) {
    throw new ApiError(400,'รหัสคำขอส่งความคิดเห็นไม่ถูกต้อง');
  }
  return value;
}

export async function commentSubmission(
  input:Record<string,unknown>, image?:File, files:File[] = [],
):Promise<CommentSubmission | undefined> {
  if (input.requestId === undefined) return;
  const requestId = requireCommentRequestId(input.requestId);
  const payload = JSON.stringify([
    input.body ?? '',input.bodyHtml ?? null,input.parentId || null,
    image ? await attachmentSignature(image) : null,await Promise.all(files.map(attachmentSignature)),
  ]);
  return {requestId,requestHash:createHash('sha256').update(payload).digest('hex')};
}

export async function hasSubmittedComment(store:Store,taskId:string,authorId:string,requestId:string) {
  const saved = await rows(store,'comments').findOne({taskId,authorId,requestId},{session:store.session,projection:{_id:1}});
  return Boolean(saved);
}

// Call after checking the author's current access to write on the task.
export async function findSubmittedComment(store:Store, taskId:string, authorId:string, submission?:CommentSubmission) {
  if (!submission) return;
  const saved = await rows(store,'comments').findOne<{_id:string; requestHash:string}>(
    {taskId,authorId,requestId:submission.requestId},{session:store.session,projection:{requestHash:1}},
  );
  if (saved && saved.requestHash !== submission.requestHash) {
    throw new ApiError(409,'รหัสคำขอนี้ถูกใช้กับความคิดเห็นอื่นแล้ว');
  }
  return saved?._id;
}
