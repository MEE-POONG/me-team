export const workspacePath = '/workspace';
export const googleTaskLinkKey = 'meteam-google-task-link';

export type WorkspacePage = 'overview' | 'tasks' | 'mine' | 'shared' | 'inbox' | 'trash' | 'profile' | 'project';
export type WorkspaceRoute = { page: WorkspacePage; projectId: string | null };

const pagePaths: Record<Exclude<WorkspacePage, 'project'>, string> = {
  overview: `${workspacePath}/overview`,
  tasks: `${workspacePath}/tasks`,
  mine: `${workspacePath}/mine`,
  shared: `${workspacePath}/shared`,
  inbox: `${workspacePath}/inbox`,
  trash: `${workspacePath}/trash`,
  profile: `${workspacePath}/profile`,
};

export function workspaceRoutePath(page: WorkspacePage, projectId: string | null = null): string {
  if (page === 'project' && projectId) return `${workspacePath}/projects/${encodeURIComponent(projectId)}`;
  if (page === 'shared' && projectId) return `${pagePaths.shared}/projects/${encodeURIComponent(projectId)}`;
  return pagePaths[page === 'project' ? 'overview' : page] ?? pagePaths.overview;
}

export function taskLinkPath(id: string): string {
  return `${pagePaths.tasks}?${new URLSearchParams({task: id})}`;
}

export function readTaskLink(url: URL): string | null {
  if (parseWorkspaceRoute(url.pathname)?.page !== 'tasks') return null;
  const id = url.searchParams.get('task') ?? '';
  return /^[\w-]{1,128}$/.test(id) ? id : null;
}

export function parseWorkspaceRoute(pathname: string): WorkspaceRoute | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (trimmed === workspacePath || trimmed === pagePaths.overview) return { page: 'overview', projectId: null };
  if (trimmed === pagePaths.tasks) return { page: 'tasks', projectId: null };
  if (trimmed === pagePaths.mine) return { page: 'mine', projectId: null };
  if (trimmed === pagePaths.shared) return { page: 'shared', projectId: null };
  const sharedProject = /^\/workspace\/shared\/projects\/([\w-]+)$/.exec(trimmed);
  if (sharedProject) return { page: 'shared', projectId: sharedProject[1] };
  if (trimmed === pagePaths.inbox) return { page: 'inbox', projectId: null };
  if (trimmed === pagePaths.trash) return { page: 'trash', projectId: null };
  if (trimmed === pagePaths.profile) return { page: 'profile', projectId: null };
  const project = /^\/workspace\/projects\/([\w-]+)$/.exec(trimmed);
  if (project) return { page: 'project', projectId: project[1] };
  return null;
}
