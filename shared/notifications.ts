import type { Status } from './workflow.ts';

export const notificationPreferences = ['due', 'assignments', 'comments', 'changes'] as const;
export const notificationRetentionSeconds = 90 * 24 * 60 * 60;
export type NotificationPreference = typeof notificationPreferences[number];
export type NotificationPreferences = Record<NotificationPreference, boolean>;

export const defaultNotificationPreferences: NotificationPreferences = {
  due: true, assignments: true, comments: true, changes: true,
};

export type TaskActivity =
  | { kind: 'assigned' }
  | { kind: 'comment' | 'reply' | 'mention'; commentId: string }
  | { kind: 'changed'; historyId: string; status?: { from: Status; to: Status }; deadline?: { from: string; to: string } };

export const activityPreference = {
  assigned: 'assignments', comment: 'comments', reply: 'comments', mention: 'comments', changed: 'changes',
} as const satisfies Record<TaskActivity['kind'], NotificationPreference>;

type NotificationTarget = {
  id: string; taskId: string; title: string; workspaceName?: string; alreadyRead: boolean;
};

export type DueNotification = NotificationTarget & {
  kind: 'upcoming' | 'overdue'; dueDate: string;
};

export type ActivityNotification = NotificationTarget & TaskActivity & {
  actorName: string; createdAt: string;
};

export type TaskNotification = DueNotification | ActivityNotification;

export interface NotificationFeed {
  preferences: NotificationPreferences;
  items: TaskNotification[];
}
