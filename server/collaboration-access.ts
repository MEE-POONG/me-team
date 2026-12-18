import { rows, type Store } from './mongo.ts';
import { projectManagementAccess } from './project-permissions.ts';

type Scope = { workspaceId: string; projectId?: string | null; parentId?: string | null };
type TaskScope = Scope & { id: string; creatorId?: string; advisorCreated?: boolean };
type Project = { creatorId?: string; memberIds?: string[]; managerIds?: string[]; assigneeIds?: string[] };
type Grant = Scope & {
  scopeType: 'project' | 'task'; scopeId: string; role: 'member' | 'helper' | 'responsible' | 'advisor';
  requiresMembership: boolean; includeDescendants: boolean;
};
export type CollaborationAccess = 'view' | 'edit';

const isTeamLeader = (role?: string) => role === 'owner' || role === 'manager';
const sameProject = (left: Scope, right: Scope) => left.workspaceId === right.workspaceId &&
  (left.projectId ?? null) === (right.projectId ?? null);
const matchesTask = (grant: Grant, task: TaskScope) => sameProject(grant, task) &&
  (grant.parentId ?? null) === (task.parentId ?? null);
const grantAccess = (grant: Grant): CollaborationAccess => grant.role === 'member' || grant.role === 'advisor' ? 'view' : 'edit';

export function taskCollaborationPermissions(task: TaskScope, userId: string, {
  workspaceType, memberRole, project, assigned, unassigned, grantRole, responsibleGrant,
}: {
  workspaceType?: string; memberRole?: string; project?: Project | null;
  assigned?: boolean; unassigned?: boolean; grantRole?: CollaborationAccess | null; responsibleGrant?: boolean;
}) {
  const member = Boolean(memberRole);
  const team = workspaceType === 'group';
  const teamProject = team && Boolean(task.projectId);
  const projectManager = Boolean(project && projectManagementAccess(project, userId, memberRole).canManage);
  const appointedManager = projectManager && project?.managerIds?.includes(userId) === true;
  const creator = task.creatorId === userId && !task.advisorCreated;
  const manages = member && (isTeamLeader(memberRole) || (team && (projectManager || creator || assigned === true)));
  const projectAssignee = member && project?.assigneeIds?.includes(userId) === true;
  const memberCanEdit = member && (!teamProject || manages || projectAssignee);
  return {
    canEdit: memberCanEdit || grantRole === 'edit',
    canManageStructure: member && (!teamProject || manages),
    ...(teamProject && projectAssignee ? {canCreateSubtasks:true} : {}),
    canMoveProjectCards: teamProject && (appointedManager || projectAssignee || responsibleGrant === true),
    canApprove: isTeamLeader(memberRole) || (teamProject && member && projectManager),
    canDelete: isTeamLeader(memberRole) || (team && Boolean(task.parentId) && memberCanEdit && (assigned === true || unassigned === true)),
    canInvite: team && manages,
  };
}

async function acceptedGrants(store: Store, userId: string, filters: Record<string, unknown> = {}) {
  return rows(store, 'collaboration_invitations').find<Grant>({
    recipientId: userId, status: 'accepted', scopeType: { $in: ['project', 'task'] },
    role: { $in: ['member', 'helper', 'responsible', 'advisor'] }, ...filters,
  }, { session: store.session, projection: {
    _id: 0, workspaceId: 1, projectId: 1, parentId: 1, scopeType: 1, scopeId: 1,
    role: 1, requiresMembership: 1, includeDescendants: 1,
  } }).toArray();
}

function appliesToMember(grant: Grant, member: boolean) {
  return grant.requiresMembership ? member : true;
}

export async function hasCollaborationProjectGrant(
  store: Store, userId: string, workspaceId: string, projectId: string, member: boolean,
  roles: Grant['role'][] = ['helper', 'responsible', 'advisor'],
) {
  const [grant] = await acceptedGrants(store, userId, {
    workspaceId, scopeType: 'project', scopeId: projectId, projectId,
    role: { $in: roles }, ...(!member ? { requiresMembership: false } : {}),
  });
  return Boolean(grant);
}

export async function collaborationTaskGrant(store: Store, userId: string, task: TaskScope, member: boolean, requiresDescendants = false) {
  const grants = (await acceptedGrants(store, userId, {
    workspaceId: task.workspaceId, projectId: task.projectId ?? null,
  })).filter(grant => appliesToMember(grant, member));
  const projectGrants = grants.filter(grant => grant.scopeType === 'project' && grant.scopeId === task.projectId
    && (!member || grant.role !== 'member'));
  const responsible = projectGrants.some(grant => grant.role === 'responsible' && grant.parentId == null);
  const access: CollaborationAccess | null = projectGrants.some(grant => grantAccess(grant) === 'edit')
    ? 'edit' : projectGrants.length ? 'view' : null;
  if (access === 'edit') return {access,responsible};
  const taskGrants = grants.filter(grant => grant.scopeType === 'task' && (!requiresDescendants || grant.includeDescendants));
  if (!taskGrants.length) return {access,responsible};
  let effectiveAccess = access;
  const seen = new Set<string>();
  for (let current: TaskScope | null = task; current && !seen.has(current.id);) {
    for (const grant of taskGrants) {
      if (grant.scopeId !== current.id || !matchesTask(grant, current) || (current.id !== task.id && !grant.includeDescendants)) continue;
      if (grantAccess(grant) === 'edit') return {access:'edit' as const,responsible};
      effectiveAccess = 'view';
    }
    if (!current.parentId || !taskGrants.some(grant => grant.includeDescendants)) break;
    seen.add(current.id);
    current = await rows(store, 'tasks').findOne<TaskScope>({
      _id: current.parentId, workspaceId: task.workspaceId, projectId: task.projectId ?? null, deletedBatch: null,
    }, { session: store.session, projection: { _id: 0, id: 1, workspaceId: 1, projectId: 1, parentId: 1 } });
  }
  return {access:effectiveAccess,responsible};
}

export async function hasCollaborationTaskGrant(store: Store, userId: string, task: TaskScope, member: boolean, requiresDescendants = false) {
  return (await collaborationTaskGrant(store,userId,task,member,requiresDescendants)).access === 'edit';
}

export type ProjectCollaborationGrant = { workspaceId: string; access: CollaborationAccess; advisor?: boolean; responsible?: boolean };

export async function collaborationGrantScopes(store: Store, userId: string, memberWorkspaceIds: string[], project?: {workspaceId:string;projectId:string}) {
  const projectGrants = new Map<string, ProjectCollaborationGrant>();
  const taskGrants = new Map<string, CollaborationAccess>();
  const grants = (await acceptedGrants(store, userId, project)).filter(grant => appliesToMember(grant, memberWorkspaceIds.includes(grant.workspaceId)));
  if (!grants.length) return { projectGrants, taskGrants };
  const options = { session: store.session };
  const workspaceIds = await rows(store, 'workspaces').distinct('_id', {
    _id: { $in: [...new Set(grants.map(grant => grant.workspaceId))] }, type: 'group',
  }, options);
  const activeWorkspaces = new Set(workspaceIds);
  const projectIds = [...new Set(grants.flatMap(grant => grant.projectId ? [grant.projectId] : []))];
  const projects = projectIds.length ? await rows(store,'projects').find({ _id:{ $in:projectIds } }, {
    ...options, projection:{ _id:1, workspaceId:1 },
  }).toArray() : [];
  const projectWorkspaces = new Map(projects.map(project => [project._id, project.workspaceId]));
  const active = grants.filter(grant => activeWorkspaces.has(grant.workspaceId) &&
    (!grant.projectId || projectWorkspaces.get(grant.projectId) === grant.workspaceId));
  for (const grant of active.filter(grant => grant.scopeType === 'project' && grant.scopeId === grant.projectId)) {
    const existing = projectGrants.get(grant.scopeId);
    projectGrants.set(grant.scopeId, { workspaceId: grant.workspaceId,
      access: existing?.access === 'edit' ? 'edit' : grantAccess(grant),
      ...(existing?.advisor || grant.role === 'advisor' ? {advisor:true} : {}),
      ...(existing?.responsible || grant.role === 'responsible' && grant.parentId == null ? {responsible:true} : {}),
    });
  }

  const scoped = active.filter(grant => grant.scopeType === 'task');
  if (!scoped.length) return { projectGrants, taskGrants };
  const roots = await rows(store, 'tasks').find<TaskScope>({ _id: { $in: scoped.map(grant => grant.scopeId) }, deletedBatch: null }, {
    ...options, projection: { _id: 0, id: 1, workspaceId: 1, projectId: 1, parentId: 1 },
  }).toArray();
  const byId = new Map(roots.map(task => [task.id, task]));
  for (const grant of scoped) {
    const root = byId.get(grant.scopeId);
    if (!root || !matchesTask(grant, root)) continue;
    const access = grantAccess(grant);
    const seen = new Set<string>([root.id]);
    let current = [root.id];
    while (current.length) {
      for (const id of current) if (taskGrants.get(id) !== 'edit') taskGrants.set(id, access);
      if (!grant.includeDescendants) break;
      const children = await rows(store, 'tasks').distinct('id', {
        workspaceId: root.workspaceId, projectId: root.projectId ?? null, parentId: { $in: current }, deletedBatch: null,
      }, options);
      current = children.filter(id => !seen.has(id));
      for (const id of current) seen.add(id);
    }
  }
  return { projectGrants, taskGrants };
}
