import type { Document } from 'mongodb';
import { rows, type Store } from './mongo.ts';
import { imageUrlFor } from './image-url.ts';
import { shareWorkspaceTypes, taskShareRoles } from './task-shares.ts';
import { listAccountTaskInvites } from './task-invitations.ts';
import { listAccountProjectInvites } from './project-invitations.ts';
import { projectShareScopes } from './project-share-access.ts';
import { projectManagementAccess } from './project-permissions.ts';
import { protectedWorkspaceId, workspaceOrder } from './workspace-deletion.ts';

function groupUsers(links: Document[], key: 'taskId' | 'workspaceId') {
  const groups = new Map<string, string[]>();
  for (const link of links) {
    const id = link[key];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(link.userId);
  }
  return groups;
}

export async function getState(store: Store, user: { id: string, demo?: boolean }, summary = false) {
  const options = { session: store.session };
  const byCreation = workspaceOrder;
  const memberships = await rows(store, 'members').find({ userId: user.id }, options).toArray();
  const workspaceIds = memberships.map(link => link.workspaceId);
  const roles = new Map(memberships.map(link => [link.workspaceId, link.role]));
  const inWorkspace = { workspaceId: { $in: workspaceIds } };
  const shareRoles = user.demo ? new Map<string, 'view' | 'edit'>() : await taskShareRoles(store, user.id, workspaceIds);
  const projectScopes = user.demo ? [] : await projectShareScopes(store,user.id,workspaceIds);
  const externalProjects = projectScopes.length ? await rows(store,'projects').find({
    $or:projectScopes.map(scope=>({workspaceId:scope.workspaceId,_id:{$in:scope.projectIds}})),
  },{...options,projection:{_id:1,workspaceId:1,name:1,color:1,imageUrl:imageUrlFor('projects')}}).sort(byCreation).toArray() : [];
  const externalProjectWorkspaces = new Map(externalProjects.map(project=>[project._id,project.workspaceId]));
  const sharedProjects = externalProjects.map(project=>({id:project._id,name:project.name,color:project.color,imageUrl:project.imageUrl}));
  const externalTaskScopes:Document[] = externalProjects.map(project=>({workspaceId:project.workspaceId,projectId:project._id,deletedBatch:null}));
  if (shareRoles.size) externalTaskScopes.push({_id:{$in:[...shareRoles.keys()]},deletedBatch:null});
  const taskScope = externalTaskScopes.length ? {$or:[inWorkspace,...externalTaskScopes]} : inWorkspace;
  const members = await rows(store, 'members').find(inWorkspace, options).sort(byCreation).toArray();
  const memberIds = groupUsers(members, 'workspaceId');
  const available = (await rows(store, 'workspaces').find({ _id: { $in: workspaceIds } }, {
    ...options, projection: { _id: 0, id: 1, name: 1, type: 1, description:1, imageUrl:imageUrlFor('workspaces') },
  }).sort(byCreation).toArray()).map(row => ({
    ...row, role: roles.get(row.id), memberIds: memberIds.get(row.id) ?? [],
  }));
  const protectedId = protectedWorkspaceId(available.map(row => ({ id: row.id, type: row.type, role: row.role })));
  const workspaces = available.map(row => ({ ...row, canDelete: !user.demo && row.role === 'owner' && row.id !== protectedId }));
  const shareWorkspaces = new Set(workspaces.filter(row => shareWorkspaceTypes.includes(row.type)).map(row => row.id));
  const projects = (await rows(store, 'projects').find(inWorkspace, {
    ...options, projection: { _id: 0, id: 1, workspaceId: 1, name: 1, color: 1, workflow: 1, requiresTest: 1,
      creatorId:1, memberIds:1, managerIds:1, imageUrl:imageUrlFor('projects') },
  }).sort(byCreation).toArray()).map(row => {
    const role = roles.get(row.workspaceId);
    const memberIds:string[] = row.memberIds ?? [];
    const managers = new Set<string>(row.managerIds ?? []);
    return { ...row, requiresTest:Boolean(row.requiresTest), memberIds, managerIds:memberIds.filter(id=>managers.has(id)),
      ...projectManagementAccess(row,user.id,role),
      canShare:!user.demo && shareWorkspaces.has(row.workspaceId) && ['owner','manager'].includes(role),
    };
  });
  const personIds = [...new Set(members.map(member => member.userId))];
  const people = await rows(store, 'users').find({ _id: { $in: personIds } }, {
    ...options, projection: { _id: 0, id: 1, name: 1, bio:1, imageUrl:imageUrlFor('users') },
  }).sort(byCreation).toArray();

  const data = await rows(store, 'tasks').find(taskScope, {
    ...options, projection: {
      _id: 0, id: 1, workspaceId: 1, projectId: 1, parentId: 1, creatorId: 1, title: 1,
      description: 1, ...(!summary && {descriptionHtml: 1}), status: 1, blocked: 1, priority: 1, startDate: 1, dueDate: 1, version: 1,
      expiresAt: 1, deletedRoot: 1, deletedBatch: 1, workflow: 1, requiresTest: 1, imageUrl:imageUrlFor('tasks'),
      board: 1, boardPlacement: 1,
      checklistProgress: {$let:{
        vars:{items:{$ifNull:['$checklist',[]]}},
        in:{total:{$size:'$$items'},done:{$size:{$filter:{input:'$$items',as:'item',cond:{$eq:['$$item.done',true]}}}}},
      }},
    },
  }).sort(byCreation).toArray();
  const inTasks = { taskId: { $in: data.map(row => row.id) } };
  const inMemberTasks = { taskId: { $in: data.filter(row => roles.has(row.workspaceId)).map(row => row.id) } };
  const assignments = groupUsers(await rows(store, 'assignments').find(inMemberTasks, options).sort(byCreation).toArray(), 'taskId');
  const counts = await rows(store, 'comments').aggregate<{_id: string, count: number}>([
    { $match: inTasks }, { $group: { _id: '$taskId', count: { $sum: 1 } } },
  ], options).toArray();
  const commentCounts = new Map(counts.map(entry => [entry._id, entry.count]));

  const deletedCounts = new Map<string, number>();
  const parentIds = new Map(data.map(row => [row.id, row.parentId]));
  const projectIds = new Map(data.map(row => [row.id, row.projectId]));
  const startedParents = new Set<string>();
  for (const row of data) {
    if (row.deletedBatch) deletedCounts.set(row.deletedBatch, (deletedCounts.get(row.deletedBatch) ?? 0) + 1);
    if (row.status !== 'todo') {
      let parent = row.parentId;
      while (parent && !startedParents.has(parent)) {
        startedParents.add(parent);
        parent = parentIds.get(parent);
      }
    }
  }

  const tasks = [], trash = [];
  for (const { deletedRoot, deletedBatch, expiresAt, ...row } of data) {
    const item = {
      ...row, commentCount: commentCounts.get(row.id) ?? 0, blocked: Boolean(row.blocked),
      requiresTest: Boolean(row.requiresTest),
    };
    const share = shareRoles.get(row.id);
    const projectShare = externalProjectWorkspaces.has(row.projectId) && externalProjectWorkspaces.get(row.projectId) === row.workspaceId;
    if (share || projectShare) {
      const { creatorId, ...task } = item;
      tasks.push({ ...task, shared: true, workspaceId: '', projectId: projectShare ? row.projectId : null,
        parentId: (projectShare ? projectIds.get(row.parentId) === row.projectId : shareRoles.has(row.parentId)) ? row.parentId : null,
        canEdit: share === 'edit',
        canDelete: false, canApprove: false, canEditWorkflow: false, canShare: false, assigneeIds: [] });
      continue;
    }
    const role = roles.get(row.workspaceId);
    const manages = role === 'owner' || role === 'manager';
    const memberTask = {
      ...item, canEdit: true, canDelete: manages, canApprove: manages,
      canEditWorkflow: !row.parentId && row.status === 'todo' && !startedParents.has(row.id) && (role === 'owner' || row.creatorId === user.id),
      canShare: !deletedBatch && !user.demo && manages && shareWorkspaces.has(row.workspaceId),
      assigneeIds: assignments.get(row.id) ?? [],
    };
    if (!deletedBatch) tasks.push(memberTask);
    else if (manages && row.id === deletedRoot) trash.push({ ...memberTask, expiresAt, deletedCount: deletedCounts.get(deletedBatch) });
  }
  trash.sort((a, b) => b.expiresAt.localeCompare(a.expiresAt));
  const taskFolders = await rows(store,'task_folders').find({userId:user.id},{
    ...options,projection:{_id:0,id:1,name:1},
  }).sort({seq:-1}).toArray();
  const folderLinks = await rows(store,'task_folder_links').find({userId:user.id,taskId:{$in:tasks.map(task=>task.id)}},options).toArray();
  const taskFolderIds = Object.fromEntries(folderLinks.map(link=>[link.taskId,link.folderId]));
  const taskInvites = user.demo ? [] : await listAccountTaskInvites(store,user.id);
  const projectInvites = user.demo ? [] : await listAccountProjectInvites(store,user.id);
  return { user, workspaces, projects, sharedProjects, people, tasks, trash, taskFolders, taskFolderIds, taskInvites, projectInvites };
}
