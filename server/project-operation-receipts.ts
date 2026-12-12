import { creationRequestHash, readRequestId } from './creation-request.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError, idField } from './task-validation.ts';

type ProjectOperationKind = 'move' | 'delete';
type ProjectOperationReceipt = {
  _id:string; actorId:string; projectId:string; kind:ProjectOperationKind; requestHash:string; expiresAt:Date;
};

const invalidRequestId = 'รหัสคำขอดำเนินการโปรเจกต์ไม่ถูกต้อง';
const receiptId = (actorId:string,projectId:string,requestId:string) => JSON.stringify([actorId,projectId,requestId]);

export function projectOperationReceipt(kind:ProjectOperationKind,actorId:string,projectId:string,request:unknown,
  expectedWorkspace:unknown,review:unknown,destinationId?:string):ProjectOperationReceipt | undefined {
  const requestId = readRequestId(request,invalidRequestId);
  if (requestId === undefined) return;
  if (expectedWorkspace === undefined || typeof review !== 'string' || !/^[a-f0-9]{64}$/.test(review)) {
    throw new ApiError(400,'กรุณาตรวจสอบพื้นที่และผลกระทบก่อนยืนยันดำเนินการโปรเจกต์');
  }
  const workspaceId = idField(expectedWorkspace);
  return {_id:receiptId(actorId,projectId,requestId),actorId,projectId,kind,
    requestHash:creationRequestHash([kind,workspaceId,review,destinationId ?? null]),
    expiresAt:new Date(Date.now()+24*60*60*1000),
  };
}

export async function replayProjectOperation(store:Store,receipt:ProjectOperationReceipt | undefined) {
  if (!receipt) return false;
  const saved = await rows(store,'project_operation_receipts').findOne({_id:receipt._id},{session:store.session});
  if (!saved) return false;
  if (saved.kind !== receipt.kind || saved.requestHash !== receipt.requestHash) {
    throw new ApiError(409,'รายละเอียดคำขอเปลี่ยนไป กรุณาตรวจสอบผลกระทบล่าสุด','project_operation_request_changed');
  }
  return true;
}

export async function saveProjectOperation(store:Store,receipt:ProjectOperationReceipt | undefined) {
  if (receipt) await rows(store,'project_operation_receipts').insertOne(receipt,{session:store.session});
}

export async function readProjectOperationReceipt(store:Store,actorId:string,id:unknown,request:unknown) {
  const projectId = idField(id);
  const requestId = readRequestId(request,invalidRequestId);
  if (requestId === undefined) throw new ApiError(400,invalidRequestId);
  const saved = await rows(store,'project_operation_receipts').findOne({_id:receiptId(actorId,projectId,requestId)},
    {session:store.session,projection:{_id:1}});
  return {accountId:actorId,saved:Boolean(saved)};
}
