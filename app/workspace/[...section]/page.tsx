import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { projectSkeletonKind } from '../../../client/project-skeleton';
import { parseWorkspaceRoute, readTaskBoardLink, taskBoardQuery, workspacePath } from '../../../shared/routes';
import { workspaceSnapshotHeader } from '../../../shared/workspace-state';
import Workspace from '../../workspace';
import { workspaceThemeBootScript } from '../../workspace-theme-boot';

export const metadata: Metadata = { title: null };
export const dynamic = 'force-dynamic';

// Start the same request the workspace will consume, before its JavaScript is ready.
const initialSnapshotScript = `(() => {
  if (location.hash) return;
  const path = document.currentScript.dataset.snapshot;
  const controller = new AbortController();
  const response = fetch(path, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
  void response.catch(() => {});
  window.meteamInitialSnapshot = { path, controller, response };
})();`;

export default async function WorkspaceSectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string[] }>;
  searchParams: Promise<{ board?: string | string[] }>;
}) {
  const { section } = await params;
  const pathname = `${workspacePath}/${section.map(encodeURIComponent).join('/')}`;
  const route = parseWorkspaceRoute(pathname);
  if (!route) notFound();
  const requestHeaders = await headers();
  const { board } = await searchParams;
  const url = new URL(pathname, 'http://localhost');
  if (board) url.searchParams.set(taskBoardQuery, Array.isArray(board) ? board[0] : board);
  const snapshotPath = requestHeaders.get(workspaceSnapshotHeader);
  const nonce = requestHeaders.get('content-security-policy')?.match(/'nonce-([a-z\d+/=]+)'/i)?.[1];
  return <>
    {nonce && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: workspaceThemeBootScript }} />}
    {snapshotPath && nonce && <script nonce={nonce} data-snapshot={snapshotPath} dangerouslySetInnerHTML={{ __html: initialSnapshotScript }} />}
    <Workspace profile={route.page === 'profile'} project={projectSkeletonKind(route, Boolean(readTaskBoardLink(url)))} />
  </>;
}
