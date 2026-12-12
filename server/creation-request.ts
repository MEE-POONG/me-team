import { createHash } from 'node:crypto';
import { ApiError } from './task-validation.ts';

export function readCreationRequest(input:Record<string,unknown>, label:string) {
  const {requestId,...fields} = input;
  return {requestId:readRequestId(requestId,`รหัสคำขอสร้าง${label}ไม่ถูกต้อง`),fields};
}

export function readRequestId(value:unknown, message:string) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new ApiError(400,message);
  return value;
}

export function orderedCreationFields(fields:Record<string,unknown>) {
  return Object.keys(fields).sort().map(key=>[key,fields[key]]);
}

export function creationRequestHash(payload:unknown) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
