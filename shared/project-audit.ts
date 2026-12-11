export const auditEntities = ['project', 'work', 'card', 'subtask', 'membership', 'sharing', 'donate'] as const;
export type AuditEntity = typeof auditEntities[number];

export const auditActions = ['create', 'update', 'move', 'delete', 'restore', 'sequence', 'role', 'invite', 'decision',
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
};
export type ProjectAudit = { events: AuditEvent[]; next: string | null };

export function canReadProjectAudit(workspaceRole:string | undefined, memberIds:string[] | undefined, userId:string) {
  return Boolean(workspaceRole && (workspaceRole === 'owner' || memberIds?.includes(userId)));
}
