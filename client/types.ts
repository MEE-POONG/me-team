import type { Plan, Status } from '../shared/workflow';

export interface Person { id: string; name: string; imageUrl?: string; bio?: string }
export interface User extends Person {
  email: string; demo: boolean; accent: 'green' | 'blue'; mode: 'system' | 'light' | 'dark';
  emailVerified: boolean; hasPassword: boolean; username?: string;
}
export interface Workspace {
  id: string; name: string; type: 'personal' | 'group' | 'organization';
  role: 'owner' | 'manager' | 'member'; memberIds: string[]; description?: string; imageUrl?: string;
}
export interface Project extends Plan {
  id: string; workspaceId: string; name: string; color: string; imageUrl?: string;
}
export interface Task extends Plan {
  id: string; workspaceId: string; projectId: string | null; parentId: string | null;
  title: string; description: string; status: Status; blocked: boolean;
  priority: 'low' | 'normal' | 'high'; startDate: string; dueDate: string; version: number;
  assigneeIds: string[]; canEdit: boolean; canDelete: boolean; canApprove: boolean;
  canShare: boolean; shared?: boolean;
  canEditWorkflow: boolean; commentCount: number; imageUrl?: string;
}
export interface TrashedTask extends Task {expiresAt:string; deletedCount:number}
export interface AppState {
  user: User; workspaces: Workspace[]; projects: Project[]; people: Person[]; tasks: Task[]; trash: TrashedTask[];
}
export interface TaskContext {
  getState: () => AppState; getWorkspaceId: () => string; refresh: () => Promise<void>; toast: (message:string) => void;
}
export interface Reminder {
  taskId:string; workspaceId:string; workspaceName:string; title:string; dueDate:string;
  kind:'upcoming'|'overdue'; alreadyRead:boolean;
}
export interface Reminders { enabled:boolean; items:Reminder[] }
