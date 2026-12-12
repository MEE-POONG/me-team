export const collaborationScopeTypes = ['team', 'project', 'task'] as const;
export const collaborationRoles = ['member', 'responsible', 'helper', 'manager', 'advisor'] as const;
export const projectGuestRoles = ['helper', 'advisor', 'responsible'] as const;
export const projectRoleChangedCode = 'project_role_changed';
export type ProjectWithdrawalReview = { review:string; keepsMembership:boolean };
export const collaborationStatusChangedCode = 'collaboration_status_changed';
export const collaborationQuery = 'collaboration';

export function readCollaborationId(url:URL) {
  const id = url.searchParams.get(collaborationQuery);
  return id && /^[a-f0-9-]{36}$/i.test(id) ? id : null;
}
export type ProjectGuestRole = typeof projectGuestRoles[number];
export type ProjectGuest = { id:string; name:string; role:ProjectGuestRole; canManage:boolean; canRemove:boolean; teamMember:boolean };
export const collaborationActions = ['review', 'object', 'approve', 'override', 'deny', 'accept', 'decline', 'cancel', 'revoke', 'resend'] as const;
export const collaborationStatuses = ['pending_review','pending_approval','objected','pending_acceptance','accepted',
  'declined','denied','cancelled','revoked','expired'] as const;

export type CollaborationScopeType = typeof collaborationScopeTypes[number];
export type CollaborationRole = typeof collaborationRoles[number];
export type ProjectInvitationCandidates = Partial<Record<CollaborationRole, string[]>>;
export type CollaborationAction = typeof collaborationActions[number];
export type CollaborationStatus = typeof collaborationStatuses[number];
export type CollaborationDelivery = 'account' | 'link' | 'email';
export type CollaborationEmailFeedback = {
  deliveryFailed?: boolean;
  deliveryPending?: boolean;
  deliveryUnconfirmed?: boolean;
};

export type CollaborationEntry = CollaborationEmailFeedback & {
  id: string;
  scopeType: CollaborationScopeType;
  scopeId: string;
  workspaceId: string;
  title: string;
  recipientEmail: string;
  role: CollaborationRole;
  status: CollaborationStatus;
  actions: CollaborationAction[];
  includeDescendants: boolean;
  createdAt: string;
  reason?: string;
  inviterName?: string;
  link?: string;
  emailAttemptId?: string;
};

export type CollaborationInbox = {
  received: CollaborationEntry[]; review: CollaborationEntry[]; sent: CollaborationEntry[]; emailAvailable: boolean;
  legacy?: { tasks: {id:string;title:string;role:'view'|'edit'}[]; projects: {id:string;title:string;role:'view'}[] };
};
