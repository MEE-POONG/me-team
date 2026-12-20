import type { Metadata } from 'next';
import SiteHeader from '../site-header';
import { DonateForm } from './donate-form';
import styles from './donate.module.css';

export const metadata: Metadata = {
  title: 'สนับสนุน MeTeam',
  robots: { index: false, follow: false },
};

export default async function DonatePage({ searchParams }: {
  searchParams: Promise<{ project?: string; receipt?: string }>;
}) {
  const { project, receipt } = await searchParams;
  return (
    <>
      <SiteHeader currentPage="donate" />
      <main className={styles.page}>
        <h1>Donate</h1>
        <DonateForm project={typeof project === 'string' ? project : undefined}
          receipt={typeof receipt === 'string' ? receipt : undefined} />
      </main>
    </>
  );
}
