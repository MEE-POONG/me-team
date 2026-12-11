import { createHash } from 'node:crypto';
import { rows, type Store } from './mongo.ts';
import { getTask } from './tasks.ts';
import { ApiError } from './task-validation.ts';

function receiptKey(actorId: string, taskId: string, moveId: unknown) {
  if (typeof moveId !== 'string' || !/^[a-f0-9]{32}$/.test(moveId)) {
    throw new ApiError(400,'รหัสคำสั่งย้ายไม่ถูกต้อง');
  }
  return JSON.stringify([actorId,taskId,moveId]);
}

export async function readBoardMoveReceipt(store: Store, actorId: string, taskId: string, moveId: unknown) {
  const _id = receiptKey(actorId,taskId,moveId);
  await getTask(store,actorId,taskId);
  const receipt = await rows(store,'board_move_receipts').findOne({_id},{session:store.session,projection:{_id:1}});
  return {saved:Boolean(receipt)};
}

export async function applyTrackedBoardMove(store: Store, actorId: string, taskId: string, moveId: unknown,
    command: object, apply: () => Promise<unknown>) {
  if (moveId === undefined) return apply();
  const _id = receiptKey(actorId,taskId,moveId);
  const commandHash = createHash('sha256').update(JSON.stringify(command)).digest('hex');
  const receipts = rows(store,'board_move_receipts');
  const options = {session:store.session};
  const existing = await receipts.findOne({_id},options);
  if (existing) {
    await getTask(store,actorId,taskId);
    if (existing.commandHash !== commandHash) throw new ApiError(409,'รหัสคำสั่งย้ายนี้ถูกใช้กับรายการอื่นแล้ว');
    return;
  }
  // The API commits the move and its receipt in the same transaction.
  // Board writes serialize on the board or workspace before inserting a receipt.
  await apply();
  await receipts.insertOne({_id,taskId,commandHash},options);
}
