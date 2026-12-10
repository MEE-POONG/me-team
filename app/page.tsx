import type { Metadata } from 'next';
import Image from 'next/image';
import { paths } from '../client/icons';
import { workspacePath } from '../shared/routes';
import LegacyWorkspaceLink from './legacy-workspace-link';
import styles from './landing.module.css';

export const metadata: Metadata = {
  title: 'MeTeam · จัดการงานทีมได้ในที่เดียว',
  description: 'วางแผนโปรเจกต์ มอบหมายงาน และติดตามความคืบหน้าของทีมใน MeTeam',
};

export const dynamic = 'force-dynamic';

const signInPath = workspacePath + '?signin=1';

const features = [
  {
    title: 'วางแผนโปรเจกต์',
    description: 'จัดงานเป็นโปรเจกต์และเรียงตามความสำคัญ',
    icon: 'panels-top-left',
    color: styles.blue,
  },
  {
    title: 'มอบหมายงาน',
    description: 'ระบุผู้รับผิดชอบและวันครบกำหนด',
    icon: 'users',
    color: styles.green,
  },
  {
    title: 'ติดตามความคืบหน้า',
    description: 'ดูสถานะของงานผ่านรายการ บอร์ด หรือปฏิทิน',
    icon: 'chart-column-increasing',
    color: styles.purple,
  },
] as const;

function LandingIcon({ name, size }: { name: keyof typeof paths; size: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      dangerouslySetInnerHTML={{ __html: paths[name] }}
    />
  );
}

function LandingBrand() {
  return (
    <a className={styles.brand} href="/">
      <Image src="/api/branding/logo" alt="" width={36} height={36} unoptimized />
      MeTeam
    </a>
  );
}

export default function Home() {
  return (
    <div className={styles.landing}>
      <LegacyWorkspaceLink />
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <LandingBrand />
          <nav className={styles.headerActions} aria-label="บัญชีผู้ใช้">
            <a className={styles.textLink} href="/guide">คู่มือการใช้งาน</a>
            <a className={styles.textLink} href={signInPath}>เข้าสู่ระบบ</a>
            <a className={`${styles.button} ${styles.primary} ${styles.headerButton}`} href="/register">
              เริ่มใช้งาน
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className={styles.hero} aria-labelledby="landing-title">
          <div className={styles.heroIntro}>
            <h1 id="landing-title">จัดการงานทีม <span>ได้ในที่เดียว</span></h1>
            <p>
              วางแผนโปรเจกต์ มอบหมายงาน และติดตามความคืบหน้า{' '}
              <br className={styles.descriptionBreak} />
              ให้ทุกคนเห็นว่างานไหนต้องทำต่อ
            </p>
            <div className={styles.heroActions}>
              <a className={`${styles.button} ${styles.primary}`} href="/register">
                เริ่มใช้งาน
                <LandingIcon name="arrow-right" size={19} />
              </a>
              <a className={`${styles.button} ${styles.secondary}`} href="#workspace-preview">
                ดูตัวอย่าง
                <LandingIcon name="arrow-down" size={17} />
              </a>
            </div>
          </div>

          <figure className={styles.preview} id="workspace-preview" tabIndex={-1}>
            <div className={styles.previewViewport}>
              <Image
                src="/landing-workspace.webp"
                alt="ภาพรวมงานใน MeTeam แสดงสถานะงาน โปรเจกต์ ผู้รับผิดชอบ และกำหนดส่ง"
                width={1600}
                height={840}
                loading="eager"
                unoptimized
              />
            </div>
          </figure>
        </section>

        <ul className={styles.features} aria-label="ฟีเจอร์ MeTeam">
          {features.map(({ title, description, icon, color }) => (
            <li className={styles.feature} key={title}>
              <span className={`${styles.featureIcon} ${color}`}>
                <LandingIcon name={icon} size={27} />
              </span>
              <div>
                <h2>{title}</h2>
                <p>{description}</p>
              </div>
            </li>
          ))}
        </ul>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <LandingBrand />
          <div className={styles.headerActions}>
            <a className={styles.textLink} href="/guide">คู่มือการใช้งาน</a>
            <span className={styles.textLink}>V1.1</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
