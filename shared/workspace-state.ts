import { parseWorkspaceRoute, readTaskBoardLink, readTaskLink, type WorkspaceRoute } from './routes.ts';

export const sharedOverviewScope = 'sharedOverview=1';
export const teamReportScope = 'teamReport=1';
export const workspaceSnapshotHeader = 'x-meteam-workspace-snapshot';
export type WorkspaceScope = `${'projectId' | 'sharedProjectId'}=${string}` | typeof sharedOverviewScope | typeof teamReportScope | null;

export function projectScopeForRoute(route: WorkspaceRoute | null, linkedWork?: URL): WorkspaceScope {
  if (route?.page === 'team-report') return teamReportScope;
  if (!route?.projectId) {
    if (route?.page !== 'shared' || (linkedWork && (readTaskBoardLink(linkedWork) || readTaskLink(linkedWork)))) return null;
    return sharedOverviewScope;
  }
  const id = encodeURIComponent(route.projectId);
  if (route.page === 'project') return `projectId=${id}`;
  if (route.page === 'shared') return `sharedProjectId=${id}`;
  return null;
}

export function initialWorkspaceScope(url: URL) {
  if (url.hash || url.searchParams.has('auth') || url.searchParams.get('forgot') === '1') return undefined;
  const route = parseWorkspaceRoute(url.pathname);
  return route ? projectScopeForRoute(route, url) : undefined;
}

export function workspaceSnapshotPath(scope: WorkspaceScope) {
  const params = new URLSearchParams(scope ?? '');
  params.set('view','summary');
  params.set('deferInvites','1');
  params.set('deferProfiles','1');
  return `/api/state?${params}`;
}
