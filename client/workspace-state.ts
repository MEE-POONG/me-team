import type { NotificationFeed } from '../shared/notifications';
import type { AppState } from './types';
import { apiJson, ApiError } from './ui';

export async function readWorkspaceSnapshot(scope: string | null, tag: string | null, signal: AbortSignal) {
  const params = new URLSearchParams({view:'summary',deferInvites:'1'});
  if (scope) params.set('projectId', scope);
  const response = await fetch(`/api/state?${params}`, {
    credentials: 'same-origin', cache: 'no-store', signal,
    headers: tag ? { 'If-None-Match': tag } : undefined,
  });
  return {
    scope,
    next: response.status === 304 ? null : await apiJson<AppState>(response),
    tag: response.headers.get('etag'),
  };
}

export async function readWorkspaceNotifications(signal: AbortSignal) {
  const response = await fetch('/api/notifications?includeAccount=1', { credentials: 'same-origin', signal });
  return apiJson<NotificationFeed & {accountId?:string}>(response);
}

export function readWorkspaceState(scope: string | null, tag: string | null, signal: AbortSignal) {
  return readWorkspaceSnapshot(scope,tag,signal).catch(error => {
    if (scope && error instanceof ApiError && error.status === 404) return readWorkspaceSnapshot(null,null,signal);
    throw error;
  });
}

export function readWorkspaceData(scope: string | null, signal: AbortSignal) {
  const snapshot = readWorkspaceState(scope,null,signal);
  const notifications = readWorkspaceNotifications(signal);
  // Either request can finish before the workspace module is ready to consume it.
  void snapshot.catch(() => {});
  void notifications.catch(() => {});
  return {snapshot,notifications};
}
