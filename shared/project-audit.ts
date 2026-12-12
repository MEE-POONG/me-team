import type { WorkContributionAudit } from './work-access.ts';
import type { ChecklistHistoryChange } from './task-checklist.ts';

export const auditEntities = ['project', 'work', 'card', 'subtask', 'membership', 'sharing', 'donate'] as const;
export type AuditEntity = typeof auditEntities[number];
export const auditWorkEntities = ['work','card','subtask'] as const;
export const auditSystemActor = 'system';
export const auditCursorUnavailable = 'AUDIT_CURSOR_UNAVAILABLE';

export const auditActions = ['create', 'update', 'move', 'delete', 'restore', 'sequence', 'checklist', 'role', 'invite', 'decision',
  'publish-request', 'publish-approve', 'publish-reject', 'publish-revoke',
  'publish-revision-request', 'publish-revision-approve', 'publish-revision-reject'] as const;
export type AuditAction = typeof auditActions[number];

export type AuditValues = Record<string, string | number | boolean | null | string[]>;
export type AuditEvent = {
  id: string;
  entity: AuditEntity;
  entityId: string;
  action: AuditAction;
  title: string;
  createdAt: string;
  actorName: string;
  before: AuditValues;
  after: AuditValues;
  contribution?: WorkContributionAudit;
  checklistChange?: ChecklistHistoryChange;
};
export type AuditOptions = {
  actors:{id:string;name:string}[];
  items:{id:string;title:string;entity:typeof auditWorkEntities[number]}[];
};
export type ProjectAudit = { events: AuditEvent[]; next: string | null; options?: AuditOptions };

export function canReadProjectAudit(workspaceRole:string | undefined, memberIds:string[] | undefined, userId:string) {
  return Boolean(workspaceRole && (workspaceRole === 'owner' || memberIds?.includes(userId)));
}
