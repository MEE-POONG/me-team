import { MongoServerError } from 'mongodb';
import { attachmentSignature } from './attachments.ts';
import { creationRequestHash, orderedCreationFields, readCreationRequest, readRequestId } from './creation-request.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError, idField } from './task-validation.ts';
import { createTask, getTask } from './tasks.ts';

export type TaskCreationReceipt = { creationRequestId:string; creationRequestHash:string };
export type QuickTaskCreation = {
  at:number; workspaceId:string; projectId:string|null; parentId:string|null; boardColumn:string|null; parentScope?:string;
};
const creationReceiptLifetime = 24*60*60*1000;
const futureClockAllowance = 5*60*1000;
const receiptId = (actorId:string,requestId:string) => JSON.stringify([actorId,requestId]);
const invalidQuickCreate = () => new ApiError(400,'ข้อมูลคำขอสร้างงานด่วนไม่ถูกต้อง');

function readQuickTaskCreation(fields:Record<string,unknown>,allowed:boolean,requestId?:string):QuickTaskCreation | undefined {
  if (!Object.hasOwn(fields,'quickCreateAt') && !Object.hasOwn(fields,'quickCreateParentScope')) return;
  const {quickCreateAt:at,workspaceId,projectId,parentId,boardColumn,quickCreateParentScope:parentScope} = fields;
  if (!allowed || !requestId || typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at > Date.now()+futureClockAllowance) {
    throw invalidQuickCreate();
  }
  const parent = parentId == null ? null : idField(parentId);
  if (parent && !Object.hasOwn(fields,'projectId') || parentScope !== undefined &&
    (typeof parentScope !== 'string' || !/^[a-f0-9]{64}$/.test(parentScope) || !parent)) throw invalidQuickCreate();
  return {at,workspaceId:workspaceId === '' && parent ? '' : idField(workspaceId),projectId:projectId == null ? null : idField(projectId),
    parentId:parent,boardColumn:boardColumn == null ? null : idField(boardColumn),parentScope:parentScope as string|undefined};
}

export async function taskCreationInput(input:Record<string,unknown>, advisorProjectId?:string, files:File[] = [], allowQuickCreate = false) {
  const {requestId,fields} = readCreationRequest(input,'งาน');
  const quick = readQuickTaskCreation(fields,allowQuickCreate && !advisorProjectId && !files.length,requestId);
  if (!requestId) return {fields,advisorProjectId,quick};
  const receipt:TaskCreationReceipt = {
    creationRequestId:requestId,
    creationRequestHash:creationRequestHash([advisorProjectId ?? null,orderedCreationFields(fields),await Promise.all(files.map(attachmentSignature))]),
  };
  return {fields,advisorProjectId,receipt,quick};
}

const changedRequest = () => new ApiError(409,'รหัสคำขอนี้ถูกใช้กับการสร้างงานอื่นแล้ว');
const changedQuickRequest = () => new ApiError(409,'รายละเอียดคำขอสร้างงานด่วนเปลี่ยนไป','task_quick_create_request_changed');

export async function readQuickTaskCreationReceipt(store:Store,actorId:string,request:unknown) {
  const requestId = readRequestId(request,'รหัสคำขอสร้างงานไม่ถูกต้อง');
  if (!requestId) throw invalidQuickCreate();
  const receipt = await rows(store,'task_creation_receipts').findOne({_id:receiptId(actorId,requestId)},
    {session:store.session,projection:{_id:1}});
  return {accountId:actorId,saved:Boolean(receipt)};
}

export async function findSubmittedTaskCreation(
  store:Store, actorId:string, {receipt,quick}:Awaited<ReturnType<typeof taskCreationInput>>,
) {
  if (!receipt) return;
  const id = receiptId(actorId,receipt.creationRequestId);
  const proof = await rows(store,'task_creation_receipts').findOne({_id:id},{session:store.session,projection:{taskId:1,hash:1}});
  if (proof) {
    if (!quick || proof.hash !== receipt.creationRequestHash) throw quick ? changedQuickRequest() : changedRequest();
    return proof.taskId as string;
  }
  const saved = await rows(store,'tasks').findOne<{_id:string; creationRequestHash:string}>(
    {creatorId:actorId,creationRequestId:receipt.creationRequestId},
    {session:store.session,projection:{creationRequestHash:1}},
  );
  if (!saved) return;
  if (quick && saved.creationRequestHash !== receipt.creationRequestHash) throw changedQuickRequest();
  await getTask(store,actorId,saved._id);
  if (saved.creationRequestHash !== receipt.creationRequestHash) throw changedRequest();
  return saved._id;
}

export async function submitTaskCreation(store:Store, actorId:string, creation:Awaited<ReturnType<typeof taskCreationInput>>) {
  const {fields,advisorProjectId,receipt,quick} = creation;
  const submitted = await findSubmittedTaskCreation(store,actorId,creation);
  if (submitted) return {id:submitted,created:false};
  if (quick && quick.at+creationReceiptLifetime <= Date.now()) {
    throw new ApiError(409,'คำขอสร้างงานด่วนหมดอายุแล้ว กรุณาตรวจสอบงานก่อนสร้างใหม่','task_quick_create_expired');
  }
  try {
    const id = await createTask(store,actorId,fields,{advisorProjectId,creation:receipt,quick});
    if (quick && receipt) await rows(store,'task_creation_receipts').insertOne({
      _id:receiptId(actorId,receipt.creationRequestId),taskId:id,hash:receipt.creationRequestHash,
      expiresAt:new Date(Date.now()+creationReceiptLifetime),
    },{session:store.session});
    return {id,created:true};
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000 && error.keyPattern?.creationRequestId) {
      throw quick ? changedQuickRequest() : changedRequest();
    }
    throw error;
  }
}
