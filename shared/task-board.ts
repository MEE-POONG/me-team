export interface BoardColumn {
  id: string;
  title: string;
}

export interface BoardPlacement {
  column: string;
  rank?: number;
}

export interface TaskBoard {
  columns?: BoardColumn[];
  names?: Record<string, string>;
  hiddenStatuses?: Status[];
  columnOrder?: string[];
}

export type BoardColumnDeleteReview = { title:string; cardCount:number; destinations:BoardColumn[]; review:string };
export const boardColumnDeleteReviewChangedCode = 'board_column_delete_review_changed';
export const boardColumnRenameConflictCode = 'board_column_rename_conflict';
export const boardColumnOrderChangedCode = 'board_column_order_changed';
export const boardCardPositionChangedCode = 'board_card_position_changed';
export const boardNoLongerEmptyCode = 'board_no_longer_empty';

export function canCompleteEmptyTaskBoard(task: {status:Status} & Plan) {
  return !['done','cancelled','closed','mixed'].includes(task.status)
    && (!isDecisionStage(task.status) || nextStatus(task) === 'done');
}

export function boardPositionRevisionForMove(actorId: string, moveId: string) {
  return `${actorId}:${moveId}`;
}

export const boardMoveMembershipMessage = 'ต้องเป็นสมาชิกโปรเจกต์ก่อนย้ายการ์ด';

export function boardMoveNeedsProjectMembership(project: { memberIds?: string[] } | null | undefined, actorId: string, restrictedWork: boolean) {
  return Boolean(project && !restrictedWork && !project.memberIds?.includes(actorId));
}

export function taskBoardColumnIds(board: TaskBoard): string[] {
  return [...(['todo','doing','done'] as const).filter(status=>!board.hiddenStatuses?.includes(status)),
    ...(board.columns ?? []).map(column=>column.id)];
}

// Display order must not change the fallback lane of cards without a visible status or placement.
export function taskBoardDisplayOrder(board: TaskBoard, visible = taskBoardColumnIds(board)): string[] {
  const remaining = new Set(visible);
  const saved = (board.columnOrder ?? []).filter(id => remaining.delete(id));
  return [...saved, ...remaining];
}

export function taskBoardColumnTitle(board:TaskBoard,id:string) {
  return board.names?.[id] ?? board.columns?.find(column=>column.id===id)?.title ?? statusLabel[id as Status];
}

export function taskBoardColumn(task: {status:Status;boardPlacement?:BoardPlacement}, visible: readonly string[]) {
  const placement = task.boardPlacement?.column;
  if (placement && visible.includes(placement)) return placement;
  if (visible.includes(task.status)) return task.status;
  if (['rework','review','testing','approval'].includes(task.status) && visible.includes('doing')) return 'doing';
  return visible.includes('todo') ? 'todo' : visible[0];
}
import { isDecisionStage, nextStatus, statusLabel, type Plan, type Status } from './workflow.ts';

