import { MongoServerError } from 'mongodb';
import { attachmentSignature } from './attachments.ts';
import { creationRequestHash, orderedCreationFields, readCreationRequest } from './creation-request.ts';
import { rows, type Store } from './mongo.ts';
import { ApiError } from './task-validation.ts';
import { createTask, getTask } from './tasks.ts';

export type TaskCreationReceipt = { creationRequestId:string; creationRequestHash:string };

export async function taskCreationInput(input:Record<string,unknown>, advisorProjectId?:string, files:File[] = []) {
  const {requestId,fields} = readCreationRequest(input,'งาน');
  if (!requestId) return {fields,advisorProjectId};
  const receipt:TaskCreationReceipt = {
    creationRequestId:requestId,
    creationRequestHash:creationRequestHash([advisorProjectId ?? null,orderedCreationFields(fields),await Promise.all(files.map(attachmentSignature))]),
  };
  return {fields,advisorProjectId,receipt};
}

const changedRequest = () => new ApiError(409,'รหัสคำขอนี้ถูกใช้กับการสร้างงานอื่นแล้ว');

export async function submitTaskCreation(
  store:Store, actorId:string, {fields,advisorProjectId,receipt}:Awaited<ReturnType<typeof taskCreationInput>>,
) {
  if (receipt) {
    const saved = await rows(store,'tasks').findOne<{_id:string; creationRequestHash:string}>(
      {creatorId:actorId,creationRequestId:receipt.creationRequestId},
      {session:store.session,projection:{creationRequestHash:1}},
    );
    if (saved) {
      await getTask(store,actorId,saved._id);
      if (saved.creationRequestHash !== receipt.creationRequestHash) throw changedRequest();
      return {id:saved._id,created:false};
    }
  }
  try {
    const id = await createTask(store,actorId,fields,{advisorProjectId,creation:receipt});
    return {id,created:true};
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000 && error.keyPattern?.creationRequestId) {
      throw changedRequest();
    }
    throw error;
  }
}
