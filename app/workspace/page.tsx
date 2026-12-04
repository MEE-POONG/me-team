import type { Metadata } from 'next';
import Workspace from '../workspace';

export const metadata: Metadata = { title: 'พื้นที่ทำงาน · MeTeam' };
export const dynamic = 'force-dynamic';

export default function WorkspacePage() {
  return <Workspace />;
}
