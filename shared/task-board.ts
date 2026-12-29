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

export function boardPositionRevisionForMove(actorId: string, moveId: string) {
  return `${actorId}:${moveId}`;
}

export const boardMoveMembershipMessage = 'ต้องเป็นสมาชิกโปรเจกต์ก่อนย้ายการ์ด';

export function boardMoveNeedsProjectMembership(project: { memberIds?: string[] } | null | undefined, actorId: string, restrictedWork: boolean) {
  return Boolean(project && !restrictedWork && !project.memberIds?.includes(actorId));
}

export const taskBoardStatuses = ['todo','doing','done'] as const;
export type TaskBoardStatus = typeof taskBoardStatuses[number];

export function isTaskBoardStatus(status: unknown): status is TaskBoardStatus {
  return status === 'todo' || status === 'doing' || status === 'done';
}

export function taskBoardColumnIds(board: TaskBoard): string[] {
  return [...taskBoardStatuses.filter(status=>!board.hiddenStatuses?.includes(status)),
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

type BoardCard = {status:Status;boardPlacement?:BoardPlacement};
type BoardTask = BoardCard & {board?:TaskBoard;emptyBoardStatus?:TaskBoardStatus};

export function emptyTaskBoardStatus(task: BoardTask): TaskBoardStatus {
  if (task.emptyBoardStatus === task.status && isTaskBoardStatus(task.status)) return task.status;
  // Older completions from the task itself did not save a parent-board position.
  return task.status === 'done' && task.emptyBoardStatus === undefined && !task.boardPlacement ? 'done' : 'todo';
}

export function canMoveEmptyTaskBoard(task: BoardTask & Plan, target: TaskBoardStatus) {
  return emptyTaskBoardStatus(task) !== target && !['cancelled','closed','mixed'].includes(task.status)
    && (!isDecisionStage(task.status) || nextStatus(task) === target);
}

export function taskBoardColumn(task: BoardCard, visible: readonly string[]) {
  const placement = task.boardPlacement?.column;
  if (placement && visible.includes(placement)) return placement;
  if (visible.includes(task.status)) return task.status;
  if (['rework','review','testing','approval'].includes(task.status) && visible.includes('doing')) return 'doing';
  return visible.includes('todo') ? 'todo' : visible[0];
}

export function taskBoardProgress(task: BoardTask, cards: readonly BoardCard[]) {
  if (!cards.length) return {total:0,done:0,status:emptyTaskBoardStatus(task)} as const;
  const visible = taskBoardColumnIds(task.board ?? {});
  let done = 0, started = false;
  for (const card of cards) {
    const column = taskBoardColumn(card,visible);
    if (column === 'done') done++;
    if (column && column !== 'todo') started = true;
  }
  const total = cards.length;
  const status = done === total ? 'done' : started ? 'doing' : 'todo';
  return {total,done,status} as const;
}

type ProjectTask = BoardTask & {id:string; parentId:string | null; boardOnly?:boolean};

export function projectTaskBoardProgress(tasks: readonly ProjectTask[]) {
  const cardsByTask = new Map<string,BoardCard[]>();
  for (const card of tasks) {
    if (!card.parentId) continue;
    const cards = cardsByTask.get(card.parentId);
    if (cards) cards.push(card);
    else cardsByTask.set(card.parentId,[card]);
  }
  return new Map(tasks.filter(task => !task.boardOnly)
    .map(task => [task.id,taskBoardProgress(task,cardsByTask.get(task.id) ?? [])]));
}
import { isDecisionStage, nextStatus, statusLabel, type Plan, type Status } from './workflow.ts';

