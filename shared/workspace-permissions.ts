export const projectCreationDenied = 'คุณไม่มีสิทธิ์สร้างโปรเจกต์ในพื้นที่นี้';
export const projectCreationRolesText = 'เจ้าของพื้นที่มีสิทธิ์สร้างโปรเจกต์ในพื้นที่ส่วนตัวและองค์กร ในพื้นที่ทีม เจ้าของ ผู้จัดการ และสมาชิกทีมสร้างโปรเจกต์ได้';

export function canCreateWorkspaceProject(role: string | undefined, workspaceType: string | undefined) {
  return role === 'owner' || (workspaceType === 'group' && (role === 'member' || role === 'manager'));
}

export function isPersonalProjectMoveToGroup(sourceType: string, destinationType: string) {
  return sourceType === 'personal' && destinationType === 'group';
}

export function canReceiveMovedProject(sourceType: string, destinationType: string, destinationRole: string | undefined) {
  return isPersonalProjectMoveToGroup(sourceType, destinationType)
    ? canCreateWorkspaceProject(destinationRole, destinationType)
    : destinationRole === 'owner';
}

export function supportsProjectMove(sourceType: string, destinationType: string) {
  return isPersonalProjectMoveToGroup(sourceType, destinationType) ||
    sourceType === 'organization' || destinationType === 'organization';
}
