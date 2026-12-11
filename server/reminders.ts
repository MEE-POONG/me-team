import type { Reminder, Reminders } from '../client/types.ts';
import { rows, type Store } from './mongo.ts';
import { readWorkRoles } from './work-visibility.ts';

const bangkokDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
});

function reminderKey(userId: string, taskId: string, dueDate: string, kind: Reminder['kind']) {
  return JSON.stringify([userId, taskId, dueDate, kind]);
}

export function dueNotificationId(item: Reminder) {
  return JSON.stringify([item.taskId, item.dueDate, item.kind]);
}

export async function getReminders(store: Store, userId: string, now = new Date()): Promise<Reminders> {
  const options = { session: store.session };
  const preference = await rows(store, 'reminder_settings').findOne({ _id: userId }, options);
  const enabled = preference?.enabled === undefined || Boolean(preference.enabled);
  if (!enabled) return { enabled, items: [] };

  const today = bangkokDate.format(now);
  const lastDay = bangkokDate.format(new Date(now.getTime() + 3 * 86400000));
  const memberships = await rows(store, 'members').find({ userId }, { ...options, projection: {workspaceId: 1} }).toArray();
  const workspaces = await rows(store, 'workspaces').find({ _id: { $in: memberships.map(link => link.workspaceId) } }, {
    ...options, projection: { id: 1, name: 1 },
  }).toArray();
  const workspaceNames = new Map(workspaces.map(row => [row.id, row.name]));
  const assigned = await rows(store, 'assignments').find({ userId }, { ...options, projection: {taskId: 1} }).toArray();
  const tasks = await rows(store, 'tasks').find({
    _id: { $in: assigned.map(link => link.taskId) }, workspaceId: { $in: [...workspaceNames.keys()] },
    deletedBatch: null, status: { $nin: ['done', 'cancelled', 'closed', 'mixed'] }, dueDate: { $gt: '', $lte: lastDay },
  }, { ...options, projection: { id: 1, workspaceId: 1, title: 1, dueDate: 1, workAccessRootId:1 } }).sort({ dueDate: 1, title: 1, id: 1 }).toArray();
  const {visible} = await readWorkRoles(store,userId,tasks);
  const items: Reminder[] = tasks.filter(visible).map(task => ({
    taskId: task.id, workspaceId: task.workspaceId, title: task.title, dueDate: task.dueDate,
    workspaceName: workspaceNames.get(task.workspaceId), kind: task.dueDate < today ? 'overdue' : 'upcoming', alreadyRead: false,
  }));
  const keys = items.map(item => reminderKey(userId, item.taskId, item.dueDate, item.kind));
  const receipts = await rows(store, 'reminder_reads').find({ _id: { $in: keys } }, { ...options, projection: { _id: 1 } }).toArray();
  const read = new Set(receipts.map(row => row._id));
  items.forEach((item, index) => { item.alreadyRead = read.has(keys[index]); });
  return { enabled, items };
}

export async function setReminderReads(store: Store, userId: string, items: Reminder[], alreadyRead: boolean) {
  const changed = items.filter(item => item.alreadyRead !== alreadyRead);
  if (!changed.length) return;
  const options = { session: store.session };
  const workspaceIds = [...new Set(changed.map(item => item.workspaceId))];
  await rows(store, 'workspaces').updateMany({ _id: { $in: workspaceIds } }, { $inc: { mutationVersion: 1 } }, options);
  await rows(store, 'reminder_reads').bulkWrite(changed.map(({ taskId, dueDate, kind }) => {
    const filter = { _id: reminderKey(userId, taskId, dueDate, kind) };
    return alreadyRead
      ? { updateOne: { filter, update: { $setOnInsert: { userId, taskId, dueDate, kind } }, upsert: true } }
      : { deleteOne: { filter } };
  }), options);
}

export async function updateReminders(store: Store, userId: string, body: {enabled?: unknown, readAll?: unknown, taskId?: unknown}) {
  const options = { session: store.session };
  if (typeof body?.enabled === 'boolean') {
    await rows(store, 'reminder_settings').updateOne({ _id: userId }, {
      $set: { userId, enabled: Number(body.enabled) },
    }, { ...options, upsert: true });
  }
  const result = await getReminders(store, userId);
  if (body?.readAll !== true && typeof body?.taskId !== 'string') return result;
  const marking = result.items.filter(item => body.readAll === true || item.taskId === body.taskId);
  await setReminderReads(store, userId, marking, true);
  for (const item of marking) item.alreadyRead = true;
  return result;
}
