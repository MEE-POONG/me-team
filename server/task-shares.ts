import { rows, type Store } from './mongo.ts';
import { shareWorkspaceTypes } from './project-share-access.ts';

export { shareWorkspaceTypes } from './project-share-access.ts';
export type ShareRole = 'view' | 'edit';

type ShareTask = {id:string; workspaceId:string; parentId?:string | null; projectId?:string | null};

export async function taskShareAccess(store:Store, userId:string, task:ShareTask, forWrite = false):Promise<ShareRole | null> {
  const options = {session:store.session};
  const grants = await rows(store,'task_shares').find({userId,workspaceId:task.workspaceId},options).toArray();
  if (!grants.length) return null;
  const workspace = {_id:task.workspaceId,type:{$in:shareWorkspaceTypes}};
  if (!await rows(store,'workspaces').findOne(workspace,options)) return null;

  const roles = new Map<string,ShareRole>(grants.map(grant => [grant.taskId,grant.role]));
  let role:ShareRole | null = null;
  let current:ShareTask | null = task;
  while (current) {
    const directRole = roles.get(current.id);
    if (directRole === 'edit') {
      if (forWrite) await rows(store,'workspaces').updateOne(workspace,{$inc:{mutationVersion:1}},options);
      return 'edit';
    }
    if (directRole === 'view') role = 'view';
    if (!current.parentId) break;
    current = await rows(store,'tasks').findOne({
      _id:current.parentId,workspaceId:task.workspaceId,projectId:task.projectId ?? null,deletedBatch:null,
    },{...options,projection:{id:1,workspaceId:1,parentId:1,projectId:1}}) as ShareTask | null;
  }
  return role;
}

export async function taskShareRoles(store:Store, userId:string, memberWorkspaceIds:string[], project?:{workspaceId:string;projectId:string}):Promise<Map<string,ShareRole>> {
  const options = {session:store.session};
  const roles = new Map<string,ShareRole>();
  const grants = await rows(store,'task_shares').find({
    userId,workspaceId:{$nin:memberWorkspaceIds,...(project && {$eq:project.workspaceId})},
  },options).toArray();
  if (!grants.length) return roles;
  const workspaces = await rows(store,'workspaces').find({
    _id:{$in:[...new Set(grants.map(grant => grant.workspaceId))]},type:{$in:shareWorkspaceTypes},
  },{...options,projection:{_id:1}}).toArray();
  const tasks = await rows(store,'tasks').find({
    workspaceId:{$in:workspaces.map(workspace => workspace._id)},deletedBatch:null,...(project && {projectId:project.projectId}),
  },{...options,projection:{id:1,workspaceId:1,parentId:1,projectId:1}}).toArray() as ShareTask[];
  const tasksById = new Map(tasks.map(task => [task.id,task]));
  const children = new Map<string,ShareTask[]>();
  for (const task of tasks) {
    const parent = tasksById.get(task.parentId);
    if (!parent || parent.workspaceId !== task.workspaceId || (parent.projectId ?? null) !== (task.projectId ?? null)) continue;
    const siblings = children.get(parent.id);
    if (siblings) siblings.push(task);
    else children.set(parent.id,[task]);
  }
  for (const grant of grants) {
    const root = tasksById.get(grant.taskId);
    if (root?.workspaceId !== grant.workspaceId) continue;
    const remaining = [root];
    while (remaining.length) {
      const task = remaining.pop();
      const previous = roles.get(task.id);
      if (previous === 'edit' || previous === grant.role) continue;
      roles.set(task.id,grant.role);
      for (const child of children.get(task.id) ?? []) remaining.push(child);
    }
  }
  return roles;
}
