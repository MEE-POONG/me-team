import { api, apiForAccount, ApiError, createRequestId } from './ui';

export class BoardMoveUnconfirmed extends Error {
  constructor() {
    super('ยังตรวจผลการย้ายไม่ได้ กรุณาตรวจผลอีกครั้งเมื่อเชื่อมต่อได้');
  }
}

export function createBoardMove(taskId: string, endpoint: 'board' | 'board-status', accountId: string, payload: Record<string, unknown>) {
  const moveId = createRequestId();
  const taskPath = '/api/tasks/' + encodeURIComponent(taskId);
  return {
    accountId,
    path: `${taskPath}/${endpoint}`,
    receiptPath: `${taskPath}/board-move?moveId=${moveId}`,
    body: { ...payload, moveId },
  };
}

export type BoardMoveRequest = ReturnType<typeof createBoardMove>;

async function hasBoardMoveReceipt(move: BoardMoveRequest) {
  try {
    const result = await api<{saved: boolean}>(move.receiptPath);
    if (typeof result.saved === 'boolean') return result.saved;
  } catch (error) {
    if (error instanceof ApiError && [401,403,404].includes(error.status)) throw error;
  }
  throw new BoardMoveUnconfirmed();
}

export async function sendBoardMove(move: BoardMoveRequest, retry = false, onCheck?: () => void) {
  if (retry) {
    onCheck?.();
    if (await hasBoardMoveReceipt(move)) return;
  }
  try {
    const result = await apiForAccount(move.accountId)<{ok: boolean}>(move.path,'PATCH',move.body);
    if (result.ok !== true) throw new BoardMoveUnconfirmed();
  } catch (error) {
    if (error instanceof ApiError && error.status < 500 && error.status !== 408) throw error;
    onCheck?.();
    if (await hasBoardMoveReceipt(move)) return;
    throw new BoardMoveUnconfirmed();
  }
}
