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
}

export const boardMoveMembershipMessage = 'ต้องเป็นสมาชิกโปรเจกต์ก่อนย้ายการ์ด';

export function boardMoveNeedsProjectMembership(project: { memberIds?: string[] } | null | undefined, actorId: string, restrictedWork: boolean) {
  return Boolean(project && !restrictedWork && !project.memberIds?.includes(actorId));
}

export function taskBoardColumnIds(board: TaskBoard): string[] {
  return [...(['todo','doing','done'] as const).filter(status=>!board.hiddenStatuses?.includes(status)),
    ...(board.columns ?? []).map(column=>column.id)];
}

export function taskBoardColumn(task: {status:Status;boardPlacement?:BoardPlacement}, visible: readonly string[]) {
  const placement = task.boardPlacement?.column;
  if (placement && visible.includes(placement)) return placement;
  if (visible.includes(task.status)) return task.status;
  if (['rework','review','testing','approval'].includes(task.status) && visible.includes('doing')) return 'doing';
  return visible.includes('todo') ? 'todo' : visible[0];
}
import type { Status } from './workflow.ts';

