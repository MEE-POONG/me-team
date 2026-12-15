type ProjectMembership = {
  creatorId?: string;
  memberIds?: string[];
  managerIds?: string[];
};
type ProjectParticipation = ProjectMembership & {assigneeIds?:string[]};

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
