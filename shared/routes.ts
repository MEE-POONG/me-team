export const workspacePath = '/workspace';
export const googleTaskLinkKey = 'meteam-google-task-link';
export const googleTaskBoardLinkKey = 'meteam-google-task-board-link';
export const taskBoardQuery = 'board';

export type WorkspacePage = 'overview' | 'team-report' | 'tasks' | 'mine' | 'shared' | 'public-projects' | 'inbox' | 'feedback' | 'trash' | 'profile' | 'project' | 'projects' | 'guide';
export type WorkspaceRoute = { page: WorkspacePage; projectId: string | null };

const pagePaths: Record<Exclude<WorkspacePage, 'project'>, string> = {
  overview: `${workspacePath}/overview`,
  'team-report': `${workspacePath}/overview/team-report`,
  tasks: `${workspacePath}/tasks`,
  mine: `${workspacePath}/mine`,
  shared: `${workspacePath}/shared`,
  'public-projects': `${workspacePath}/mine/public`,
  inbox: `${workspacePath}/inbox`,
  feedback: `${workspacePath}/feedback`,
  trash: `${workspacePath}/trash`,
  profile: `${workspacePath}/profile`,
  projects: `${workspacePath}/projects`,
  guide: `${workspacePath}/guide`,
};

export function workspaceRoutePath(page: WorkspacePage, projectId: string | null = null): string {
  if (page === 'project' && projectId) return `${workspacePath}/projects/${encodeURIComponent(projectId)}`;
  if (page === 'shared' && projectId) return `${pagePaths.shared}/projects/${encodeURIComponent(projectId)}`;
  return pagePaths[page === 'project' ? 'overview' : page] ?? pagePaths.overview;
}

export function taskLinkPath(id: string): string {
  return `${pagePaths.tasks}?${new URLSearchParams({task: id})}`;
}

function readTaskLocationId(url: URL, key: string): string | null {
  const route = parseWorkspaceRoute(url.pathname);
  if (!route || route.page === 'guide' || route.page === 'projects' || route.page === 'feedback' || route.page === 'team-report' || route.page === 'public-projects') return null;
  const id = url.searchParams.get(key) ?? '';
  return /^[\w-]{1,128}$/.test(id) ? id : null;
}

export function readTaskLink(url: URL): string | null {
  return readTaskLocationId(url, 'task');
}

export function readTaskBoardLink(url: URL): string | null {
  return readTaskLocationId(url, taskBoardQuery);
}

export function taskBoardLinkPath(url: URL): string | null {
  const id = readTaskBoardLink(url);
  const route = parseWorkspaceRoute(url.pathname);
  if (!id || !route) return null;
  const params = new URLSearchParams({[taskBoardQuery]:id});
  const taskId = readTaskLink(url);
  if (taskId) params.set('task',taskId);
  return `${workspaceRoutePath(route.page,route.projectId)}?${params}`;
}

export function parseWorkspaceRoute(pathname: string): WorkspaceRoute | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (trimmed === workspacePath || trimmed === pagePaths.overview) return { page: 'overview', projectId: null };
  if (trimmed === pagePaths['team-report']) return { page: 'team-report', projectId: null };
  if (trimmed === pagePaths.tasks) return { page: 'tasks', projectId: null };
  if (trimmed === pagePaths.mine) return { page: 'mine', projectId: null };
  if (trimmed === pagePaths['public-projects']) return { page: 'public-projects', projectId: null };
  if (trimmed === pagePaths.shared) return { page: 'shared', projectId: null };
  const sharedProject = /^\/workspace\/shared\/projects\/([\w-]+)$/.exec(trimmed);
  if (sharedProject) return { page: 'shared', projectId: sharedProject[1] };
  if (trimmed === pagePaths.inbox) return { page: 'inbox', projectId: null };
  if (trimmed === pagePaths.feedback) return { page: 'feedback', projectId: null };
  if (trimmed === pagePaths.trash) return { page: 'trash', projectId: null };
  if (trimmed === pagePaths.profile) return { page: 'profile', projectId: null };
  if (trimmed === pagePaths.guide) return { page: 'guide', projectId: null };
  if (trimmed === pagePaths.projects) return { page: 'projects', projectId: null };
  const project = /^\/workspace\/projects\/([\w-]+)$/.exec(trimmed);
  if (project) return { page: 'project', projectId: project[1] };
  return null;
}
