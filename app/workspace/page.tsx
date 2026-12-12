import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Workspace from '../workspace';
import { workspaceThemeBootScript } from '../workspace-theme-boot';

export const metadata: Metadata = { title: null };
export const dynamic = 'force-dynamic';

export default async function WorkspacePage() {
  const requestHeaders = await headers();
  const nonce = requestHeaders.get('content-security-policy')?.match(/'nonce-([a-z\d+/=]+)'/i)?.[1];
  return <>
    {nonce && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: workspaceThemeBootScript }} />}
    <Workspace />
  </>;
}
