import type { NotificationFeed } from '../shared/notifications';
import type { AppState } from './types';
import { apiJson } from './ui';

export async function readWorkspaceState(tag: string | null, signal?: AbortSignal) {
  const response = await fetch('/api/state?view=summary', {
    credentials: 'same-origin', cache: 'no-store', signal,
    headers: tag ? { 'If-None-Match': tag } : undefined,
  });
  return {
    next: response.status === 304 ? null : await apiJson<AppState>(response),
    tag: response.headers.get('etag'),
  };
}

export function readWorkspaceData(tag: string | null = null, signal?: AbortSignal) {
  return Promise.all([
    readWorkspaceState(tag, signal),
    fetch('/api/notifications', { credentials: 'same-origin', signal }).then(apiJson<NotificationFeed>),
  ]);
}
