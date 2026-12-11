export const collaborationScopeTypes = ['team', 'project', 'task'] as const;
export const collaborationRoles = ['member', 'responsible', 'helper', 'manager'] as const;
export const collaborationActions = ['review', 'object', 'approve', 'override', 'deny', 'accept', 'decline', 'cancel', 'revoke', 'resend'] as const;

export type CollaborationScopeType = typeof collaborationScopeTypes[number];
export type CollaborationRole = typeof collaborationRoles[number];
export type CollaborationAction = typeof collaborationActions[number];
export type CollaborationStatus = 'pending_review' | 'pending_approval' | 'objected' | 'pending_acceptance' | 'accepted'
  | 'declined' | 'denied' | 'cancelled' | 'revoked' | 'expired';
export type CollaborationDelivery = 'account' | 'link' | 'email';

export type CollaborationEntry = {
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
  deliveryFailed?: boolean;
};

export type CollaborationInbox = {
  received: CollaborationEntry[]; review: CollaborationEntry[]; sent: CollaborationEntry[]; emailAvailable: boolean;
  legacy?: { tasks: {id:string;title:string;role:'view'|'edit'}[]; projects: {id:string;title:string;role:'view'}[] };
};
