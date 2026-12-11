import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { parseWorkspaceRoute, workspacePath } from '../../../shared/routes';
import Workspace from '../../workspace';

export const metadata: Metadata = { title: 'พื้นที่ทำงาน · MeTeam' };
export const dynamic = 'force-dynamic';

export default async function WorkspaceSectionPage({
  params,
}: {
  params: Promise<{ section: string[] }>;
}) {
  const { section } = await params;
  const pathname = `${workspacePath}/${section.map(encodeURIComponent).join('/')}`;
  const route = parseWorkspaceRoute(pathname);
  if (!route) notFound();
  return <Workspace profile={route.page === 'profile'} />;
}
