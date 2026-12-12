import type { Metadata } from 'next';
import Image from 'next/image';
import { workspacePath } from '../../shared/routes';
import SiteHeader from '../site-header';
import GuideContent from './guide-content';
import styles from './guide.module.css';

export const metadata: Metadata = {
  title: 'คู่มือและกฏการใช้งาน · MeTeam',
  description: 'วิธีเริ่มต้นใช้งาน MeTeam ตั้งแต่สร้างงาน จัดโปรเจกต์ และแชร์งาน พร้อมกฏการใช้งานสำหรับการทำงานร่วมกัน',
};

// The custom server sets a per-request CSP nonce for Next.js hydration scripts.
export const dynamic = 'force-dynamic';

export default function GuidePage() {
  return <div className={styles.guide}>
    <SiteHeader currentPage="guide" />
    <main><GuideContent /></main>
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <a className={styles.brand} href="/" style={{ fontSize: 19 }}>
          <Image src="/api/branding/logo" alt="" width={26} height={26} unoptimized />
          MeTeam
        </a>
        <div className={styles.footerLinks}>
          <a href="/">หน้าแรก</a>
          <a href={workspacePath}>พื้นที่ทำงาน</a>
          <a href="/register">สมัครสมาชิก</a>
          <span>คู่มือและกฏการใช้งาน</span>
        </div>
      </div>
    </footer>
  </div>;
}
