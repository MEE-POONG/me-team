import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { projectSkeletonKind } from '../../../client/project-skeleton';
import { parseWorkspaceRoute, readTaskBoardLink, taskBoardQuery, workspacePath } from '../../../shared/routes';
import { workspaceSnapshotHeader } from '../../../shared/workspace-state';
import Workspace from '../../workspace';
import WorkspaceBoot from '../../workspace-boot';

export const metadata: Metadata = { title: null };
export const dynamic = 'force-dynamic';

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
  return <>
    <WorkspaceBoot policy={requestHeaders.get('content-security-policy')} snapshotPath={snapshotPath} />
    <Workspace profile={route.page === 'profile'} projectIndex={route.page === 'projects'} teamReport={route.page === 'team-report'}
      project={projectSkeletonKind(route, Boolean(readTaskBoardLink(url)))} />
  </>;
}
