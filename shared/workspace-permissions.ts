export function canCreateWorkspaceProject(role: string | undefined, workspaceType: string | undefined) {
  return role === 'owner' || (workspaceType === 'group' && (role === 'member' || role === 'manager'));
}
