import { expectedAccountConflictCode } from '../shared/request-account';
import { ApiError, apiForAccount } from './ui';

export type PendingProjectOperation = {
  kind:'move'|'delete';
  projectId:string;
  projectName:string;
  requestId:string;
  startedAt:number;
  saved?:true;
};

export const projectOperationLifetime = 24 * 60 * 60 * 1000;
const entryLifetime = 2 * projectOperationLifetime;
const accountPrefix = (accountId:string) => `meteam-project-operation:${JSON.stringify(accountId)}:`;
const entryKey = (accountId:string,requestId:string) => accountPrefix(accountId) + requestId;
const inMemory = new Map<string,PendingProjectOperation>();

function validEntry(value:unknown,key:string,accountId:string):value is PendingProjectOperation {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<PendingProjectOperation>;
  const age = Date.now() - entry.startedAt;
  return (entry.kind === 'move' || entry.kind === 'delete')
    && typeof entry.requestId === 'string' && /^[a-f0-9]{32}$/.test(entry.requestId) && key === entryKey(accountId,entry.requestId)
    && typeof entry.projectId === 'string' && /^[\w-]{1,100}$/.test(entry.projectId)
    && typeof entry.projectName === 'string' && entry.projectName.length <= 100
    && Number.isSafeInteger(entry.startedAt) && age >= 0 && age < entryLifetime
    && (entry.saved === undefined || entry.saved === true);
}

export function rememberProjectOperation(accountId:string,entry:PendingProjectOperation) {
  const key = entryKey(accountId,entry.requestId);
  if (!validEntry(entry,key,accountId)) return;
  inMemory.set(key,entry);
  try { sessionStorage.setItem(key,JSON.stringify(entry)); } catch { /* The dialog can still recover this request until reload. */ }
}

export function forgetProjectOperation(accountId:string,requestId:string) {
  const key = entryKey(accountId,requestId);
  inMemory.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* Tab storage may be unavailable. */ }
}

export function pendingProjectOperations(accountId:string) {
  const prefix = accountPrefix(accountId);
  const entries = new Map<string,PendingProjectOperation>();
  for (const [key,entry] of inMemory) {
    if (!key.startsWith(prefix)) continue;
    if (validEntry(entry,key,accountId)) entries.set(key,entry);
    else inMemory.delete(key);
  }
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(prefix)) continue;
      let entry:unknown;
      try { entry = JSON.parse(sessionStorage.getItem(key)); } catch { /* Remove malformed entries below. */ }
      if (validEntry(entry,key,accountId)) entries.set(key,entry);
      else sessionStorage.removeItem(key);
    }
  } catch { /* Use entries from this page when tab storage is unavailable. */ }
  return [...entries.values()].sort((a,b) => b.startedAt - a.startedAt);
}

export function clearProjectOperationRecovery(accountId:string) {
  for (const entry of pendingProjectOperations(accountId)) forgetProjectOperation(accountId,entry.requestId);
}

export function markProjectOperationSaved(accountId:string,requestId:string) {
  const entry = pendingProjectOperations(accountId).find(item => item.requestId === requestId);
  if (entry && !entry.saved) rememberProjectOperation(accountId,{...entry,saved:true});
}

export async function checkProjectOperation(accountId:string,projectId:string,requestId:string) {
  const path = `/api/projects/${encodeURIComponent(projectId)}/operation-receipts/${encodeURIComponent(requestId)}`;
  const result = await apiForAccount(accountId)<{accountId:string;saved:boolean}>(path);
  if (result?.accountId !== accountId) throw new ApiError('บัญชีที่เปิดอยู่เปลี่ยนแล้ว',409,expectedAccountConflictCode);
  if (typeof result.saved !== 'boolean') throw new Error('อ่านผลการบันทึกไม่ได้');
  return result.saved;
}
