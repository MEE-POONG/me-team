import { taskUploadPayload } from './task-attachments';
import { api, ApiError, createRequestId } from './ui';

export function creationRequest(label:string, request = api) {
  let pending: {path:string; signature:string; files:File[]; requestId:string} | undefined;
  const matches = (path:string, fields:object, files:File[] = []) => pending?.path === path &&
    pending.signature === JSON.stringify(fields) && pending.files.length === files.length &&
    files.every((file,index) => file === pending.files[index]);
  async function send(path:string, fields:object, files:File[] = []) {
    const signature = JSON.stringify(fields);
    if (!matches(path,fields,files)) {
      pending = {path,signature,files:[...files],requestId:createRequestId()};
    }
    try {
      const result = await request<{id:string}>(path,'POST',taskUploadPayload({...fields,requestId:pending.requestId},files));
      pending = undefined;
      return result;
    } catch (error) {
      if (error.status && error.status < 500) {
        pending = undefined;
        throw error;
      }
      const reason = error.status && error.message || `ยังยืนยันผลการสร้าง${label}ไม่ได้`;
      throw new ApiError(`${reason} กดอีกครั้งเพื่อตรวจคำขอเดิม`,error.status ?? 503);
    }
  }
  return {send,matches};
}
