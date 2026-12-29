import { rows, type Store } from './mongo.ts';
import { ApiError, noAccess } from './task-validation.ts';

export const workspaceOrder = { seq: 1, _id: 1 } as const;

export function protectedWorkspaceId<T extends { id: string; type?: string; role?: string }>(workspaces: T[]) {
  // Older accounts identify their original personal workspace by creation order.
  return (workspaces.find(workspace => workspace.type === 'personal' && workspace.role === 'owner') ?? workspaces[0])?.id;
}

export async function deleteWorkspace(store: Store, user: { id: string; demo?: boolean }, workspaceId: string) {
  if (user.demo) throw new ApiError(403, 'กรุณาเข้าสู่ระบบด้วยบัญชีจริง');
  const options = { session: store.session };
  const members = rows(store, 'members');
  const memberships = await members.find({ userId: user.id }, options).toArray();
  const roles = new Map(memberships.map(member => [member.workspaceId, member.role]));
  const role = roles.get(workspaceId);
  if (!role) throw noAccess();
  if (role !== 'owner') throw new ApiError(403, 'เฉพาะเจ้าของพื้นที่เท่านั้นที่ลบพื้นที่ทำงานได้');

  const workspaces = rows(store, 'workspaces');
  const available = await workspaces.find({ _id: { $in: [...roles.keys()] } }, options).sort(workspaceOrder).toArray();
  const workspace = available.find(item => item._id === workspaceId);
  if (!workspace) throw noAccess();
  if (protectedWorkspaceId(available.map(item => ({ id: item._id, type: item.type, role: roles.get(item._id) }))) === workspaceId) {
    throw new ApiError(409, 'พื้นที่ทำงานเริ่มต้นไม่สามารถลบได้');
  }

  // Workspace mutations already coordinate through writes to this document.
  const inWorkspace = { workspaceId };
  const removed = await workspaces.deleteOne({ _id: workspaceId }, options);
  if (!removed.deletedCount) throw noAccess();
  const tasks = await rows(store, 'tasks').find(inWorkspace, { ...options, projection: { image: 1 } }).toArray();
  const projects = await rows(store, 'projects').find(inWorkspace, { ...options, projection: { image: 1 } }).toArray();
  const inTasks = { taskId: { $in: tasks.map(task => task._id) } };
  const events = await rows(store, 'history').find(inTasks, { ...options, projection: { _id: 1 } }).toArray();
  const images = await rows(store, 'comment_images').find(inTasks, { ...options, projection: { resourceId: 1 } }).toArray();
  const attachmentImages = await rows(store, 'attachments').distinct('resourceId', {...inTasks, resourceId: {$exists: true}}, options);
  const resourceIds = [...new Set([
    workspace.image?.resourceId, ...projects.map(project => project.image?.resourceId),
    ...tasks.map(task => task.image?.resourceId), ...images.map(image => image.resourceId), ...attachmentImages,
  ].filter((id): id is string => typeof id === 'string' && Boolean(id)))];
  if (resourceIds.length) {
    const queuedAt = new Date();
    await rows(store, 'image_cleanup').bulkWrite(resourceIds.map(id => ({
      updateOne: { filter: { _id: id }, update: { $set: { queuedAt } }, upsert: true },
    })), options);
  }

  const eventIds = events.map(event => event._id);
  await rows(store, 'planning_poker').deleteMany({ _id: inTasks.taskId }, options);
  await rows(store, 'history_changes').deleteMany({ eventId: { $in: eventIds } }, options);
  await rows(store, 'task_transitions').deleteMany({ _id: { $in: eventIds } }, options);
  for (const name of ['assignments', 'comments', 'history', 'task_folder_links', 'reminder_reads', 'task_notifications', 'comment_images', 'attachments', 'attachment_chunks', 'board_move_receipts', 'checklist_add_receipts']) {
    await rows(store, name).deleteMany(inTasks, options);
  }
  for (const name of ['members', 'invitations', 'task_shares', 'task_invite_codes', 'project_shares', 'collaboration_invitations', 'collaboration_invitation_receipts', 'project_audit', 'project_notifications', 'project_join_requests', 'project_creation_receipts', 'project_import_receipts', 'publication_receipts', 'public_project_follows', 'public_project_template_tasks', 'projects', 'tasks']) {
    await rows(store, name).deleteMany(inWorkspace, options);
  }
  return resourceIds;
}
