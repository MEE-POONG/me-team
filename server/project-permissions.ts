type ProjectMembership = {
  creatorId?: string;
  memberIds?: string[];
  managerIds?: string[];
};

export function projectManagementAccess(project: ProjectMembership, userId: string, workspaceRole?: string) {
  const isProjectMember = Boolean(workspaceRole && project.memberIds?.includes(userId));
  const canManageManagers = workspaceRole === 'owner' || (isProjectMember && project.creatorId === userId);
  return {
    canManageManagers,
    canManage: canManageManagers || (isProjectMember && Boolean(project.managerIds?.includes(userId))),
  };
}
