import type { Metadata } from 'next';
import SiteHeader from '../../site-header';
import PublicProjectExplorer from './public-project-explorer';

// Render each request with the CSP nonce set by the MeTeam server.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'เยี่ยมชมโปรเจกต์สาธารณะ · MeTeam',
  description: 'ค้นหาและเปิดดูโปรเจกต์ที่ทีมต่าง ๆ เผยแพร่บน MeTeam',
  robots: { index: false, follow: false },
};

export default function PublicProjectsPage() {
  return <>
    <SiteHeader currentPage="projects" />
    <main className="public-directory-guest">
      <PublicProjectExplorer />
    </main>
  </>;
}
