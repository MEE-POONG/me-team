import type { Plan, Status } from '../shared/workflow';
import type { Theme } from '../shared/theme';
import type { ProfileDetail, ProfileDetailRow, ProfileDisplay } from '../shared/profile';
import type { ExecutionMode, TaskDependency } from '../shared/project-sequence';
import type { PublicationStatus } from '../shared/project-publication';
import type { ProjectJoinStatus } from '../shared/project-discovery';
import type { WorkspaceSubscription } from '../shared/billing-plans';

export interface Person {
  id: string; name: string; imageUrl?: string; bio?: string;
  hideProfilePhoto?: boolean; profileDetails?: ProfileDetail[];
}
export interface User extends Person {
  email: string; demo: boolean; accent: 'green' | 'blue'; mode: 'system' | 'light' | 'dark';
  emailVerified: boolean; hasPassword: boolean; username?: string;
  theme: Theme; themeVersion: string | null; themeImageUrl?: string;
  profileDisplay?: ProfileDisplay;
  profileDetailRows?: ProfileDetailRow[];
}
export interface Workspace {
  id: string; name: string; type: 'personal' | 'group' | 'organization';
  role: 'owner' | 'manager' | 'member'; canDelete: boolean; memberIds: string[]; ownerIds?: string[]; description?: string; imageUrl?: string;
  subscription?: WorkspaceSubscription;
}
export interface Project extends Plan {
  id: string; workspaceId: string; name: string; color: string; imageUrl?: string;
  description?: string; descriptionPreview?: string; repositoryUrls?: string[];
  creatorId?: string; memberIds: string[]; managerIds?: string[]; assigneeIds: string[]; guestAssigneeIds?: string[];
  canShare?: boolean; canManage?: boolean; canManageManagers?: boolean; canInvite?: boolean; canCreateTask?: boolean;
  canOpenTasks?: boolean;
  teamPublicationOnly?: true;
  canReadDetails?: boolean;
  canManageDiscovery?: boolean;
  canRequestJoin?: boolean;
  joinRequestStatus?: ProjectJoinStatus;
  joinRequestId?: string;
  pendingJoinRequestCount?: number;
  creatorResponsibilityWithdrawn?: boolean; canWithdrawResponsibility?: boolean; canCreateAsAdvisor?: boolean;
  executionMode?: ExecutionMode;
  publicationStatus?: PublicationStatus;
  publicationRevisionPending?: boolean;
  taskFolders?: TaskFolder[];
}
export type SharedProject = Pick<Project, 'id' | 'name' | 'color' | 'imageUrl'> & { responsible?: boolean; advisor?: boolean; canEdit?: boolean };
export interface Task extends Plan {
  id: string; workspaceId: string; projectId: string | null; parentId: string | null;
  projectFolderId?: string;
  teamPlan?: true;
  publishedViewOnly?: true;
  boardOnly?: true;
  creatorId?: string; taskKey?: string;
  title: string; description: string; descriptionHtml?: string | null; status: Status; blocked: boolean;
  priority: 'low' | 'normal' | 'high'; startDate: string; dueDate: string; version: number;
  assigneeIds: string[]; guestAssigneeIds?: string[]; canEdit: boolean; canDelete: boolean; canApprove: boolean;
  canShare: boolean; shared?: boolean;
  canEditAsAdvisor?: boolean;
  dependencyIds?: string[]; waitingFor?: TaskDependency[];
  workAccessRootId?: string; workMemberIds?: string[]; workParticipantIds?: string[]; guestContributorIds?:string[];
  canManageWorkAccess?: boolean; canCreateSubtasks?: boolean; canManageBoardCards?: boolean; canMoveProjectCards?: boolean;
  canInvite?: boolean; canManageStructure?: boolean; canChangeStatus?: boolean;
  boardMoveBlockedByMembership?: boolean;
  canEditWorkflow: boolean; commentCount: number; imageUrl?: string;
  board?: import('../shared/task-board').TaskBoard;
  boardPlacement?: import('../shared/task-board').BoardPlacement;
  emptyBoardStatus?: import('../shared/task-board').TaskBoardStatus;
  boardPositionRevision?: string;
  storyPoints?: import('../shared/planning-poker').StoryPoints;
  checklistProgress?: {total:number;done:number};
  hasUnfinishedSubtasks?: boolean;
}
export interface TrashedTask extends Task {expiresAt:string; deletedCount:number}
export interface TaskFolder {id:string; name:string; linkedTaskCount?:number}
export interface AppState {
  user: User; workspaces: Workspace[]; projects: Project[]; people: Person[]; tasks: Task[]; trash: TrashedTask[];
  taskFolders: TaskFolder[]; taskFolderIds: Record<string,string | undefined>;
  taskInvites: {id:string;title:string;role:'view'|'edit'}[];
  sharedProjects?: SharedProject[];
  projectInvites?: {id:string;title:string;role:'view'}[];
}
export interface TaskContext {
  getState: () => AppState; getWorkspaceId: () => string; refresh: () => Promise<void>; notify: (message:string) => void;
  onCollaborationChange?: () => void;
  onAccountChanged?: (accountId:string) => void;
  onTaskOpen: (id:string) => void;
  onTaskDismiss: (id:string) => void;
  getBoardId: () => string | null;
  onOpenBoard: (id:string) => void;
  confirmBoardMove: (cards:Task[],target:Status) => Promise<boolean | null>;
  saveBoardMove: (move:import('./board-move').BoardMoveRequest, userId:string) => Promise<boolean>;
  onDeleteTask: (id:string,onDeleted:()=>void) => void;
  onWorkAccess: (id:string,restoreFocus:()=>void) => void;
}
export interface Reminder {
  taskId:string; workspaceId:string; workspaceName:string; title:string; dueDate:string;
  kind:'upcoming'|'overdue'; alreadyRead:boolean;
}
export interface Reminders { enabled:boolean; items:Reminder[] }
