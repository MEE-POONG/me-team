import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Workspace from '../workspace';
import WorkspaceBoot from '../workspace-boot';

export const metadata: Metadata = { title: null };
export const dynamic = 'force-dynamic';

export default async function WorkspacePage() {
  const requestHeaders = await headers();
  return <>
    <WorkspaceBoot policy={requestHeaders.get('content-security-policy')} />
    <Workspace />
  </>;
}
