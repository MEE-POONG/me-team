import type { NotificationFeed } from '../shared/notifications';
import { sharedOverviewScope, workspaceSnapshotPath, type WorkspaceScope } from '../shared/workspace-state';
import type { AppState } from './types';
import { apiJson, ApiError } from './ui';

declare global {
  interface Window {
    meteamInitialSnapshot?: { path: string; controller: AbortController; response: Promise<Response> };
  }
}

export async function readWorkspaceSnapshot(scope: WorkspaceScope, tag: string | null, signal: AbortSignal, pending?: Promise<Response>) {
  const response = await (pending ?? fetch(workspaceSnapshotPath(scope), {
    credentials: 'same-origin', cache: 'no-store', signal,
    headers: tag ? { 'If-None-Match': tag } : undefined,
  }));
  return {
    scope,
    next: response.status === 304 ? null : await apiJson<AppState>(response),
    tag: response.headers.get('etag'),
  };
}

export async function readWorkspaceNotifications(signal: AbortSignal, priority: RequestPriority = 'low') {
  const response = await fetch('/api/notifications?includeAccount=1', { credentials: 'same-origin', signal, priority });
  return apiJson<NotificationFeed & {accountId:string}>(response);
}

export function readWorkspaceState(scope: WorkspaceScope, tag: string | null, signal: AbortSignal, pending?: Promise<Response>) {
  return readWorkspaceSnapshot(scope,tag,signal,pending).catch(error => {
    if (scope && scope !== sharedOverviewScope && error instanceof ApiError && error.status === 404) {
      const fallback = scope.startsWith('sharedProjectId=') ? sharedOverviewScope : null;
      return readWorkspaceSnapshot(fallback,null,signal);
    }
    throw error;
  });
}

export function readWorkspaceData(scope: WorkspaceScope, signal: AbortSignal) {
  const initial = window.meteamInitialSnapshot;
  delete window.meteamInitialSnapshot;
  let pending: Promise<Response> | undefined;
  if (initial?.path === workspaceSnapshotPath(scope)) {
    signal.addEventListener('abort', () => initial.controller.abort(), { once: true });
    pending = initial.response;
  } else {
    initial?.controller.abort();
  }
  const snapshot = readWorkspaceState(scope,null,signal,pending);
  const notifications = readWorkspaceNotifications(signal);
  // Either request can finish before the workspace module is ready to consume it.
  void snapshot.catch(() => {});
  void notifications.catch(() => {});
  return {snapshot,notifications};
}
