import type { Status } from './workflow.ts';

export const notificationPreferences = ['due', 'assignments', 'comments', 'changes', 'publication', 'access'] as const;
export const notificationRetentionSeconds = 90 * 24 * 60 * 60;
export type NotificationPreference = typeof notificationPreferences[number];
export type NotificationPreferences = Record<NotificationPreference, boolean>;

export const defaultNotificationPreferences: NotificationPreferences = {
  due: true, assignments: true, comments: true, changes: true, publication: true, access: true,
};

export type TaskActivity =
  | { kind: 'assigned' | 'duty' }
  | { kind: 'comment' | 'reply' | 'mention'; commentId: string }
  | { kind: 'changed'; historyId: string; status?: { from: Status; to: Status }; deadline?: { from: string; to: string } };

export const activityPreference = {
  assigned: 'assignments', duty: 'assignments', comment: 'comments', reply: 'comments', mention: 'comments', changed: 'changes',
} as const satisfies Record<TaskActivity['kind'], NotificationPreference>;

type NotificationTarget = {
  id: string; title: string; workspaceName?: string; alreadyRead: boolean;
};

export type DueNotification = NotificationTarget & {
  taskId: string; kind: 'upcoming' | 'overdue'; dueDate: string;
};

export type ActivityNotification = NotificationTarget & TaskActivity & {
  taskId: string; actorName: string; createdAt: string;
};

export const publicationResultLabel = {
  'publication-approved':'อนุมัติคำขอเผยแพร่แล้ว',
  'publication-rejected':'ไม่อนุมัติคำขอเผยแพร่',
  'publication-cancelled':'ฉบับแก้ถูกยกเลิกหลังเพิกถอนหน้าสาธารณะ',
} as const;
export type PublicationResultKind = keyof typeof publicationResultLabel;
export type PublicationNotificationKind = 'publication-request' | PublicationResultKind;
export type PublicationNotification = NotificationTarget & {
  kind: PublicationNotificationKind; projectId: string; createdAt: string;
};
export type AccessNotification = NotificationTarget & {
  kind: 'access-invited' | 'access-approved' | 'access-granted';
  invitationId?: string; accessProjectId?: string; createdAt: string;
};
export type FeedbackNotification = NotificationTarget & {
  kind:'feedback-replied'; threadId:string; replyId:string; createdAt:string;
};
export type InboxNotification = DueNotification | ActivityNotification | PublicationNotification | AccessNotification | FeedbackNotification;

export interface NotificationFeed {
  preferences: NotificationPreferences;
  items: InboxNotification[];
}
