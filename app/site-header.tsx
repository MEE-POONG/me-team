import Image from 'next/image';
import { publicProjectDirectoryPath } from '../shared/project-publication';
import { workspacePath } from '../shared/routes';
import styles from './site-header.module.css';

export default function SiteHeader({ currentPage }: { currentPage: 'home' | 'guide' | 'projects' | 'donate' }) {
  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <a className={styles.brand} href="/">
          <Image src="/api/branding/logo" alt="" width={36} height={36} unoptimized />
          MeTeam
        </a>
        <nav className={styles.actions} aria-label="เมนูหลัก">
          <a className={styles.link} href="/" aria-current={currentPage === 'home' ? 'page' : undefined}>
            หน้าแรก
          </a>
          <a className={`${styles.link} ${styles.visitLink}`} href={publicProjectDirectoryPath} aria-current={currentPage === 'projects' ? 'page' : undefined}>
            เยี่ยมชมโปรเจกต์
          </a>
          <a className={`${styles.link} ${styles.guideLink}`} href="/guide" aria-current={currentPage === 'guide' ? 'page' : undefined}>
            คู่มือและกฏการใช้งาน
          </a>
          {process.env.METEAM_DONATE_MODE === 'test' && <a className={styles.link} href="/donate"
            aria-current={currentPage === 'donate' ? 'page' : undefined}>Donate</a>}
          <a className={styles.link} href={`${workspacePath}?signin=1`}>เข้าสู่ระบบ</a>
          <a className={styles.start} href="/register">เริ่มใช้งาน</a>
        </nav>
      </div>
    </header>
  );
}
