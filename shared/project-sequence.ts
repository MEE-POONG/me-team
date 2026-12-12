import type { Status } from './workflow.ts';

export const executionModes = ['parallel', 'sequential'] as const;
export type ExecutionMode = typeof executionModes[number];
export type TaskDependency = { id:string; title:string };

export function canEditProjectSequence(workspaceType?:string, role?:string) {
  return role === 'owner' || (workspaceType === 'group' && role === 'manager');
}

export function requiresCompletedPredecessors(status: Status | undefined, current: Status) {
  return Boolean(status && status !== current && status !== 'todo' && status !== 'cancelled' && status !== 'closed');
}
