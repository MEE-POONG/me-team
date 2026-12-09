import type { Metadata } from 'next';
import styles from './safety.module.css';

export const metadata: Metadata = {
  title: 'ภาพรวมความปลอดภัย · MeTeam',
  description: 'ต้นแบบภาพรวมสถานะการตรวจเนื้อหาและมาตรการความเป็นส่วนตัว',
};

const queue = [
  {name:'ภาพแนบในโปรเจกต์ A', type:'ภาพ · ตรวจตัวอย่าง', status:'รอเชื่อมตัวตรวจ'},
  {name:'ภาพแนบในโปรเจกต์ B', type:'ภาพ · ตรวจตัวอย่าง', status:'รอเชื่อมตัวตรวจ'},
  {name:'ข้อความในโปรเจกต์ C', type:'ข้อความ · ตรวจตัวอย่าง', status:'รอเชื่อมตัวตรวจ'},
] as const;

const controls = [
  {number:'01', title:'ไม่แสดงไฟล์ต้นฉบับ', detail:'หน้านี้ไม่มีภาพหรือข้อความที่ผู้ใช้อัปโหลด', state:'พร้อมในหน้าต้นแบบ'},
  {number:'02', title:'บันทึกประวัติแบบเพิ่มอย่างเดียว', detail:'การเขียนและข้อจำกัดระดับฐานข้อมูลยังรอออกแบบ', state:'ยังไม่เชื่อม'},
  {number:'03', title:'คำขอเข้าถึงแบบจำกัดเวลา', detail:'ขั้นอนุมัติและโทเคนหมดอายุยังไม่เชื่อม', state:'ยังไม่เชื่อม'},
] as const;

export default function SafetyPage() {
  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <header className={styles.topbar}>
          <a className={styles.brand} href="/" aria-label="MeTeam กลับหน้าแรก"><img className={styles.brandMark} src="/api/branding/logo" alt="" width={30} height={30} /> MeTeam <span className={styles.brandDivider}>/</span> Safety</a>
          <span className={styles.environment}><i aria-hidden="true" /> ต้นแบบ · ข้อมูลตัวอย่าง</span>
        </header>
        <section className={styles.intro} aria-labelledby="page-title">
          <div className={styles.introCopy}>
            <p className={styles.eyebrow}><span>PLATFORM SAFETY</span><span>PHASE 01 · SPEC</span></p>
            <h1 id="page-title">ภาพรวมความปลอดภัย</h1>
            <p className={styles.lede}>ดูสถานะการตรวจและมาตรการปกป้องข้อมูล โดยไม่เปิดเผยเนื้อหาต้นฉบับ</p>
          </div>
          <a className={styles.backLink} href="/">กลับหน้า MeTeam <span aria-hidden="true">↗</span></a>
        </section>
        <section className={styles.stats} aria-label="สรุปตัวอย่าง">
          <article className={styles.statCard}><span>รายการที่ตรวจ</span><strong>—</strong><small>ยังไม่มีข้อมูลจริงเชื่อมต่อ</small><span className={`${styles.statIcon} ${styles.blueIcon}`} aria-hidden="true">▤</span></article>
          <article className={styles.statCard}><span>สถานะต้องตรวจสอบ</span><strong>—</strong><small>ไม่มีการสร้างผลจำลอง</small><span className={`${styles.statIcon} ${styles.amberIcon}`} aria-hidden="true">◇</span></article>
          <article className={styles.statCard}><span>เนื้อหาต้นฉบับที่แสดง</span><strong>0</strong><small>หน้านี้แสดงเฉพาะสถานะ</small><span className={`${styles.statIcon} ${styles.greenIcon}`} aria-hidden="true">⌑</span></article>
        </section>
        <section className={styles.mainGrid} aria-label="สถานะระบบ">
          <article className={styles.panel} aria-labelledby="queue-title">
            <div className={styles.panelHeading}><div><p className={styles.sectionKicker}>DETECTION QUEUE</p><h2 id="queue-title">รายการตรวจล่าสุด</h2></div><span className={styles.subtleBadge}>ตัวอย่างโครงหน้า</span></div>
            <div className={styles.queueList}>{queue.map((item, index) => <div className={styles.queueRow} key={item.name}>
              <span className={styles.queueIndex}>0{index + 1}</span><div className={styles.queueInfo}><strong>{item.name}</strong><span>{item.type}</span></div>
              <span className={styles.status}><i aria-hidden="true" />{item.status}</span>
            </div>)}</div>
            <p className={styles.panelFootnote}><span aria-hidden="true">ⓘ</span> แถวด้านบนเป็นตัวอย่างการจัดวาง ไม่ใช่ข้อมูลจากฐานข้อมูล</p>
          </article>
          <article className={styles.panel} aria-labelledby="privacy-title">
            <div className={styles.panelHeading}><div><p className={styles.sectionKicker}>PRIVACY BY DEFAULT</p><h2 id="privacy-title">มาตรการความเป็นส่วนตัว</h2></div><span className={styles.shield} aria-hidden="true">⌑</span></div>
            <ul className={styles.controlList}>{controls.map((item) => <li className={styles.controlRow} key={item.number}><span className={styles.controlNumber}>{item.number}</span><div><strong>{item.title}</strong><p>{item.detail}</p></div><span className={styles.controlState}>{item.state}</span></li>)}</ul>
            <p className={styles.panelFootnote}>หน้านี้ไม่มีลิงก์หรือปุ่มเปิดดูเนื้อหาต้นฉบับ</p>
          </article>
        </section>
        <section className={styles.nextStep} aria-labelledby="next-title">
          <span className={styles.nextNumber}>01</span><div><p className={styles.sectionKicker}>NEXT IN PHASE 01</p><h2 id="next-title">ยืนยันขอบเขตข้อมูลก่อนต่อระบบตรวจ</h2><p>กำหนดฟิลด์สถานะที่แสดง สิทธิ์ผู้ดูแล และวิธีจัดเก็บไฟล์กักกัน ก่อนสร้าง API หรือเชื่อมบริการภายนอก</p></div><span className={styles.phaseTag}>SPECIFICATION</span>
        </section>
        <footer className={styles.footer}><span>MeTeam Safety · Phase 01</span><span>ต้นแบบในเครื่อง · ยังไม่เชื่อมข้อมูลจริง</span></footer>
      </div>
    </main>
  );
}
