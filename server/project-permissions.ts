import { projectDetailsAreVisible, type ProjectDiscovery } from '../shared/project-discovery.ts';

type ProjectMembership = {
  creatorId?: string;
  memberIds?: string[];
  managerIds?: string[];
};
type ProjectParticipation = ProjectMembership & {assigneeIds?:string[];discovery?:ProjectDiscovery};

export function projectManagementAccess(project: ProjectMembership, userId: string, workspaceRole?: string) {
  const isProjectMember = Boolean(workspaceRole && project.memberIds?.includes(userId));
  const canManageManagers = workspaceRole === 'owner' || (isProjectMember && project.creatorId === userId);
  return {
    canManageManagers,
    canManage: canManageManagers || (isProjectMember && Boolean(project.managerIds?.includes(userId))),
  };
}

export function canWorkInProject(project:ProjectParticipation,userId:string,workspaceRole?:string) {
  return Boolean(workspaceRole && (workspaceRole === 'manager' || projectManagementAccess(project,userId,workspaceRole).canManage
    || project.assigneeIds?.includes(userId)));
}

export function isProjectVisitor(project:ProjectParticipation,userId:string,workspaceRole?:string) {
  return Boolean(workspaceRole && project.memberIds?.includes(userId) && !canWorkInProject(project,userId,workspaceRole));
}

export function canReadProjectWork(project:ProjectParticipation,userId:string,workspaceRole:string | undefined,
  workspaceType:string | undefined, grant?:{access:'view'|'edit';advisor?:boolean}) {
  return workspaceType !== 'group' || canWorkInProject(project,userId,workspaceRole) || grant?.access === 'edit' || grant?.advisor === true;
}

export function canReadPublishedProjectWork(project:ProjectParticipation,workspaceRole?:string,workspaceType?:string) {
  return Boolean(workspaceRole && workspaceType === 'group' && project.discovery?.teamPublished === true
    && projectDetailsAreVisible(project.discovery));
}

export function projectAudience(project:ProjectParticipation,userId:string,workspaceRole:string | undefined,
  workspaceType:string | undefined, hasProjectGrant = false) {
  if (!workspaceRole) return 'hidden';
  if (workspaceType !== 'group' || canWorkInProject(project,userId,workspaceRole) || hasProjectGrant || project.memberIds?.includes(userId)) return 'member';
  return projectDetailsAreVisible(project.discovery) ? 'details' : 'hidden';
}
