export const collaborationScopeTypes = ['team', 'project', 'task'] as const;
export const collaborationRoles = ['member', 'responsible', 'helper', 'manager', 'advisor'] as const;
export const projectAssistRoles = ['helper', 'advisor'] as const;
export const projectGuestRoles = [...projectAssistRoles, 'responsible'] as const;
export const projectRoleChangedCode = 'project_role_changed';
export const projectOwnerLeaveMessage = 'โอนสิทธิ์ความเป็นหัวหน้าก่อน';
export const projectAssistRoleConflictCode = 'project_assist_role_conflict';
export type ProjectWithdrawalReview = { review:string; keepsMembership:boolean };
export const collaborationStatusChangedCode = 'collaboration_status_changed';
export const collaborationQuery = 'collaboration';
export const projectJoinFragment = 'project-join-invite';
export const pendingProjectInvitationImagePath = /^\/api\/projects\/([\w-]+)\/pending-invitations\/([\w-]+)\/image$/;

export function readCollaborationId(url:URL) {
  const id = url.searchParams.get(collaborationQuery);
  return id && /^[a-f0-9-]{36}$/i.test(id) ? id : null;
}
export type ProjectGuestRole = typeof projectGuestRoles[number];
export type ProjectAssistRole = typeof projectAssistRoles[number];
export type ProjectGuest = { id:string; recipientId?:string; name:string; role:ProjectGuestRole; canManage:boolean; canRemove:boolean; teamMember:boolean;
  requiresMembership:boolean; assistRoles?:ProjectAssistRole[]; assistRevision?:string };
export type ParticipationTag = 'responsible' | 'contributor' | 'member';
export function participationTag(responsible:boolean, teamMember:boolean, invitedContributor:boolean):ParticipationTag|undefined {
  if (responsible) return 'responsible';
  if (teamMember) return 'member';
  if (invitedContributor) return 'contributor';
}
export const participationTagLabels:Record<ParticipationTag,string> = {
  responsible:'ผู้รับผิดชอบ', contributor:'ผู้มีส่วนร่วม', member:'สมาชิกพื้นที่ทำงาน',
};
export type ProjectPeopleRoster = {acceptedMemberIds:string[]; guests:ProjectGuest[]};
export const collaborationActions = ['review', 'object', 'approve', 'override', 'deny', 'accept', 'decline', 'cancel', 'revoke', 'resend'] as const;
export const collaborationStatuses = ['pending_review','pending_approval','objected','pending_acceptance','accepted',
  'declined','denied','cancelled','revoked','expired'] as const;

export type CollaborationScopeType = typeof collaborationScopeTypes[number];
export type CollaborationRole = typeof collaborationRoles[number];
export type ProjectInvitationIdentity = { id:string; username?:string; emailHint?:string };
export type ProjectInvitationCandidates = Partial<Record<CollaborationRole,string[]>> & {people?:ProjectInvitationIdentity[]};
export type PendingProjectInvitation = {
  id: string; name: string; role: CollaborationRole; status: CollaborationStatus; requiresOwnerApproval?: boolean;
  canCancel?: boolean; hasPhoto?: boolean;
};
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
  requiresOwnerApproval?: boolean;
  reason?: string;
  inviterName?: string;
  link?: string;
  emailAttemptId?: string;
};

export type CollaborationInbox = {
  received: CollaborationEntry[]; review: CollaborationEntry[]; sent: CollaborationEntry[]; emailAvailable: boolean;
  legacy?: { tasks: {id:string;title:string;role:'view'|'edit'}[]; projects: {id:string;title:string;role:'view'}[] };
};
