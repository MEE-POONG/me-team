import { randomUUID } from 'node:crypto';
import { activityPreference, defaultNotificationPreferences, notificationPreferences, notificationRetentionSeconds } from '../shared/notifications.ts';
import type { AccessNotification, ActivityNotification, NotificationFeed, TaskActivity } from '../shared/notifications.ts';
import { rows, type Store } from './mongo.ts';
import { readWorkRoles } from './work-visibility.ts';
import { dueNotificationId, getReminders, setReminderReads } from './reminders.ts';
import { taskShareRoles } from './task-shares.ts';
import { projectShareScopes } from './project-share-access.ts';
import { ApiError } from './task-validation.ts';
import { collaborationGrantScopes } from './collaboration-access.ts';
import { visiblePublicationNotifications } from './publication-notifications.ts';
import { setOwnFeedbackRead, visibleFeedbackNotifications } from './feedback.ts';
import { canReadProjectWork, canReadPublishedProjectWork } from './project-permissions.ts';

type AccessEvent = Pick<AccessNotification,'kind' | 'invitationId' | 'accessProjectId'>;
type StoredAccess = AccessEvent & {_id:string; userId:string; createdAt:Date; alreadyRead:boolean};

export async function recordAccessNotification(store:Store, userId:string | undefined, actorId:string, event:AccessEvent) {
  if (!userId || userId === actorId) return;
  const options = {session:store.session};
  if (await rows(store,'reminder_settings').findOne({_id:userId,'activity.access':false},options)) return;
  await rows(store,'access_notifications').insertOne({
    _id:randomUUID(),userId,...event,createdAt:new Date(),alreadyRead:false,
  },options);
}

async function visibleAccessNotifications(store:Store,userId:string):Promise<AccessNotification[]> {
  const options = {session:store.session};
  const entries = await rows(store,'access_notifications').find<StoredAccess>({
    userId,createdAt:{$gt:new Date(Date.now() - notificationRetentionSeconds * 1000)},
  },options).toArray();
  const invitationIds = entries.flatMap(entry=>entry.invitationId ? [entry.invitationId] : []);
  const visibleInvitations = new Set(invitationIds.length ? await rows(store,'collaboration_invitations').distinct('_id',{
    _id:{$in:invitationIds},recipientId:userId,
    $or:[{status:'accepted'},{status:'pending_acceptance',expiresAt:{$gt:Date.now()}}],
  },options) : []);
  return entries.filter(entry=>!entry.invitationId || visibleInvitations.has(entry.invitationId))
    .map(({_id,kind,invitationId,accessProjectId,createdAt,alreadyRead})=>({
      id:_id,kind,invitationId,accessProjectId,createdAt:createdAt.toISOString(),alreadyRead,
      title:invitationId ? 'คำเชิญและคำขอ' : 'สิทธิ์ในโปรเจกต์',
    }));
}

type StoredActivity = TaskActivity & {
  _id: string; taskId: string; actorId: string; createdAt: Date; alreadyRead: boolean;
};

export async function recordTaskActivity(
  store: Store, taskId: string, actorId: string, recipientIds: string[], activity: TaskActivity,
) {
  const recipients = [...new Set(recipientIds.filter(id => id && id !== actorId))];
  if (!recipients.length) return;
  const options = { session: store.session };
  const preference = activityPreference[activity.kind];
  const muted = new Set(await rows(store, 'reminder_settings').distinct('userId', {
    _id: { $in: recipients }, [`activity.${preference}`]: false,
  }, options));
  const createdAt = new Date();
  const entries = recipients.filter(id => !muted.has(id)).map(userId => ({
    _id: randomUUID(), userId, taskId, actorId, ...activity, createdAt, alreadyRead: false,
  }));
  if (entries.length) await rows(store, 'task_notifications').insertMany(entries, options);
}

async function visibleActivity(store: Store, userId: string, kinds: TaskActivity['kind'][]) {
  if (!kinds.length) return [];
  const options = { session: store.session };
  const activity = await rows(store, 'task_notifications').find<StoredActivity>({
    userId, kind: { $in: kinds }, createdAt: { $gt: new Date(Date.now() - notificationRetentionSeconds * 1000) },
  }, options).sort({ createdAt: -1, _id: -1 }).toArray();
  if (!activity.length) return [];

  const memberships = await rows(store,'members').find({userId},{...options,projection:{workspaceId:1,role:1}}).toArray();
  const workspaceIds = memberships.map(member=>member.workspaceId);
  const workspaceRoles = new Map(memberships.map(member=>[member.workspaceId,member.role]));
  const workspaces = await rows(store, 'workspaces').find({
    _id: { $in: workspaceIds },
  }, { ...options, projection: { name: 1, type: 1 } }).toArray();
  const workspaceNames = new Map(workspaces.map(workspace => [workspace._id, workspace.name]));
  const workspaceTypes = new Map(workspaces.map(workspace => [workspace._id, workspace.type]));
  const candidates = await rows(store, 'tasks').find({
    _id: { $in: [...new Set(activity.map(item => item.taskId))] }, deletedBatch: null,
  }, { ...options, projection: { title: 1, workspaceId: 1, projectId: 1, workAccessRootId:1, creatorId:1, advisorCreated:1,
    'workContributions.userId':1 } }).toArray();
  const {visible:canRead} = await readWorkRoles(store,userId,candidates);
  const tasks = candidates.filter(canRead);
  const shareRoles = tasks.some(task => !workspaceNames.has(task.workspaceId))
    ? await taskShareRoles(store, userId, workspaceIds) : new Map();
  const projectScopes = tasks.some(task => task.projectId && !workspaceNames.has(task.workspaceId) && !shareRoles.has(task._id))
    ? await projectShareScopes(store, userId, workspaceIds) : [];
  const projects = projectScopes.length ? await rows(store, 'projects').find({
    $or: projectScopes.map(scope => ({ workspaceId: scope.workspaceId, _id: { $in: scope.projectIds } })),
  }, { ...options, projection: { workspaceId: 1 } }).toArray() : [];
  const sharedProjects = new Map(projects.map(project => [project._id, project.workspaceId]));
  const teamProjectTasks = tasks.filter(task=>task.projectId && !task.workAccessRootId
    && workspaceTypes.get(task.workspaceId) === 'group' && workspaceRoles.get(task.workspaceId) === 'member');
  const teamProjectIds = [...new Set(teamProjectTasks.map(task=>task.projectId))];
  const collaboration = teamProjectIds.length || tasks.some(task => !workspaceNames.has(task.workspaceId))
    ? await collaborationGrantScopes(store, userId, workspaceIds) : null;
  const teamProjects = new Map(teamProjectIds.length ? (await rows(store,'projects').find(
    {_id:{$in:teamProjectIds},workspaceId:{$in:workspaceIds}},{...options,projection:{workspaceId:1,creatorId:1,memberIds:1,managerIds:1,assigneeIds:1,discovery:1}},
  ).toArray()).map(project=>[project._id,project]) : []);
  const assigned = new Set(teamProjectIds.length ? await rows(store,'assignments').distinct('taskId',{
    userId,taskId:{$in:teamProjectTasks.map(task=>task._id)},
  },options) : []);
  const blocked = new Set(teamProjectTasks.filter(task=>{
    const project = teamProjects.get(task.projectId);
    const grant = collaboration?.projectGrants.get(task.projectId);
    return project?.workspaceId === task.workspaceId
      && !canReadProjectWork(project,userId,'member','group',grant?.workspaceId === task.workspaceId ? grant : undefined)
      && !canReadPublishedProjectWork(project,'member','group')
      && !assigned.has(task._id) && !collaboration?.taskGrants.has(task._id)
      && !(task.creatorId === userId && !task.advisorCreated)
      && !task.workContributions?.some((item:{userId:string})=>item.userId === userId);
  }).map(task=>task._id));
  const accessibleTasks = new Map(tasks.filter(task => !blocked.has(task._id) && (workspaceNames.has(task.workspaceId)
    || shareRoles.has(task._id) || sharedProjects.get(task.projectId) === task.workspaceId
    || collaboration?.taskGrants.has(task._id) || collaboration?.projectGrants.get(task.projectId)?.workspaceId === task.workspaceId))
    .map(task => [task._id, task]));

  const visible = activity.filter(item => accessibleTasks.has(item.taskId));
  if (!visible.length) return [];
  const people = await rows(store, 'users').find({
    _id: { $in: [...new Set(visible.map(item => item.actorId))] },
  }, { ...options, projection: { name: 1 } }).toArray();
  const names = new Map(people.map(person => [person._id, person.name]));
  return visible.map(({ _id, actorId, createdAt, taskId, alreadyRead, ...event }): ActivityNotification => {
    const task = accessibleTasks.get(taskId)!;
    // Respond with public fields only. Mongo records also contain the recipient account ID.
    const payload: TaskActivity = event.kind === 'changed'
      ? { kind: event.kind, historyId: event.historyId, status: event.status, deadline: event.deadline }
      : 'commentId' in event ? { kind: event.kind, commentId: event.commentId } : { kind: event.kind };
    return {
      ...payload, id: _id, taskId, title: task.title, workspaceName: workspaceNames.get(task.workspaceId),
      actorName: names.get(actorId) ?? 'สมาชิก', createdAt: createdAt.toISOString(), alreadyRead,
    };
  });
}

async function notificationSnapshot(store: Store, userId: string) {
  const settings = await rows(store, 'reminder_settings').findOne({ _id: userId }, { session: store.session });
  const due = await getReminders(store, userId);
  const preferences = { ...defaultNotificationPreferences, due: due.enabled };
  for (const key of notificationPreferences) {
    if (key !== 'due' && typeof settings?.activity?.[key] === 'boolean') preferences[key] = settings.activity[key];
  }
  const kinds = (Object.keys(activityPreference) as TaskActivity['kind'][]).filter(kind => preferences[activityPreference[kind]]);
  const activity = await visibleActivity(store, userId, kinds);
  const publication = preferences.publication ? await visiblePublicationNotifications(store,userId) : [];
  const access = preferences.access ? await visibleAccessNotifications(store,userId) : [];
  const feedback = await visibleFeedbackNotifications(store,userId);
  const dueItems = due.items.map(item => ({
    id: dueNotificationId(item), taskId: item.taskId, title: item.title, workspaceName: item.workspaceName,
    kind: item.kind, dueDate: item.dueDate, alreadyRead: item.alreadyRead,
  }));
  const recent = [...activity,...publication,...access,...feedback].sort((a,b)=>b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const feed: NotificationFeed = { preferences, items: [...dueItems, ...recent] };
  return { feed, dueItems: due.items, activity, publication, access, feedback };
}

export async function getNotifications(store: Store, userId: string) {
  return (await notificationSnapshot(store, userId)).feed;
}

export async function updateNotifications(store: Store, userId: string, body: Record<string, unknown>) {
  const { preference, enabled, id, read, readAll } = body;
  const options = { session: store.session };
  if (typeof enabled === 'boolean' && notificationPreferences.some(key => key === preference)) {
    const change = preference === 'due' ? { enabled: Number(enabled) } : { [`activity.${preference}`]: enabled };
    await rows(store, 'reminder_settings').updateOne({ _id: userId }, {
      $set: { userId, ...change },
    }, { ...options, upsert: true });
    return getNotifications(store, userId);
  }
  if (readAll !== true && (typeof id !== 'string' || typeof read !== 'boolean' || id.length > 200)) {
    throw new ApiError(400, 'ข้อมูลการแจ้งเตือนไม่ถูกต้อง');
  }
  const alreadyRead = readAll === true || read === true;
  const { feed, dueItems, activity, publication, access, feedback } = await notificationSnapshot(store, userId);
  const selected = (item: { id: string; alreadyRead: boolean }) => (readAll === true || item.id === id) && item.alreadyRead !== alreadyRead;
  const markingDue = dueItems.filter(item => selected({ id: dueNotificationId(item), alreadyRead: item.alreadyRead }));
  await setReminderReads(store, userId, markingDue, alreadyRead);
  const activityIds = activity.filter(selected).map(item => item.id);
  if (activityIds.length) {
    await rows(store, 'task_notifications').updateMany({ userId, _id: { $in: activityIds } }, { $set: { alreadyRead } }, options);
  }
  const publicationIds = publication.filter(selected).map(item=>item.id);
  if (publicationIds.length) {
    await rows(store,'project_notifications').updateMany({userId,_id:{$in:publicationIds}},{$set:{alreadyRead}},options);
  }
  const accessIds = access.filter(selected).map(item=>item.id);
  if (accessIds.length) {
    await rows(store,'access_notifications').updateMany({userId,_id:{$in:accessIds}},{$set:{alreadyRead}},options);
  }
  for (const item of feedback.filter(selected)) {
    await setOwnFeedbackRead(store,userId,item.threadId,item.replyId,alreadyRead);
  }
  for (const item of feed.items.filter(selected)) item.alreadyRead = alreadyRead;
  return feed;
}
