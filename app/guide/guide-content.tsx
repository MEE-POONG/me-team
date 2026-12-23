import WorkspacePreviewImage from '../workspace-preview-image';
import { billingPlans, creationLimitText, joinedLimitText, teamProjectJoinText } from '../../shared/billing-plans';
import { projectCreationRolesText } from '../../shared/workspace-permissions';
import { paths } from '../../shared/icons';
import { workspacePath, workspaceRoutePath } from '../../shared/routes';
import { FaqAccordion, ViewExplorer, WorkflowExplorer } from './guide-interactive';
import styles from './guide.module.css';

type IconName = keyof typeof paths;

function GuideIcon({ name, size = 20 }: { name: IconName; size?: number }) {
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

const signInPath = `${workspacePath}?signin=1`;
const demoPath = `${workspacePath}#demo-enter`;

const tocItems = [
  { href: '#concept', num: '1', label: 'เข้าใจโครงสร้าง' },
  { href: '#quick-start', num: '2', label: 'เริ่มต้นใน 4 ขั้นตอน' },
  { href: '#screen-tour', num: '3', label: 'รู้จักเมนูบนหน้าจอ' },
  { href: '#task-details', num: '4', label: 'จัดการงานและคุยงาน' },
  { href: '#views', num: '5', label: 'มุมมองติดตามงาน' },
  { href: '#workflow', num: '6', label: 'ขั้นตอนของงาน' },
  { href: '#team-share', num: '7', label: 'ทีมและการแชร์งาน' },
  { href: '#tips', num: '8', label: 'เคล็ดลับใช้งานไว' },
  { href: '#faq', num: '9', label: 'คำถามที่พบบ่อย' },
  { href: '#usage-rules', num: '10', label: 'กฏการใช้งาน' },
] as const;

const hierarchyLevels = [
  {
    level: 'ชั้นที่ 1 · ใหญ่สุด',
    title: 'พื้นที่ทำงาน (Workspace)',
    analogy: 'เปรียบเหมือน “ออฟฟิศ” หรือ “โต๊ะทำงาน”',
    description: 'ใช้แยกขอบเขตงานให้ชัด เช่น พื้นที่ส่วนตัว ทีม/กลุ่ม หรือองค์กร งานในแต่ละพื้นที่แยกออกจากกันอย่างเป็นระเบียบ',
    icon: 'layers' as IconName,
    tone: styles.toneBlue,
  },
  {
    level: 'ชั้นที่ 2 · หมวดงาน',
    title: 'โปรเจกต์ (Project)',
    analogy: 'เปรียบเหมือน “แฟ้มงานหลัก”',
    description: 'รวบรวมงานที่เป็นเรื่องเดียวกันไว้ในที่เดียว ตั้งสีประจำโปรเจกต์ กำหนดสมาชิก และดูเปอร์เซ็นต์ความสำเร็จรวมได้',
    icon: 'folder' as IconName,
    tone: styles.toneGreen,
  },
  {
    level: 'ชั้นที่ 3 · ตัวงาน',
    title: 'งาน การ์ด และงานย่อย',
    analogy: 'เปรียบเหมือน “ใบสั่งงาน”',
    description: 'คลิกชื่องานเพื่อเปิดบอร์ดแล้วกด “เพิ่มการ์ด” เปิดการ์ดเพื่อสร้างงานย่อย แต่ละงานย่อยมีบอร์ดของตัวเอง',
    icon: 'clipboard-list' as IconName,
    tone: styles.tonePurple,
  },
  {
    level: 'ชั้นที่ 4 · รายละเอียดย่อย',
    title: 'เช็กลิสต์ (Checklist)',
    analogy: 'เปรียบเหมือน “รายการติ๊กถูก”',
    description: 'เพิ่มรายการที่ติ๊กเองได้ในการ์ด เมื่อสร้างงานย่อยจะมีรายการเชื่อมเพิ่มให้อัตโนมัติ และสถานะจะตรงกับงานย่อยเสมอ',
    icon: 'list-checks' as IconName,
    tone: styles.toneAmber,
  },
];

const quickStartSteps = [
  {
    step: '1',
    title: 'สมัครสมาชิก หรือกด “ทดลองใช้งาน” ก่อน',
    body: 'สมัครใช้งานด้วยอีเมลและชื่อผู้ใช้ หรือกดเข้าสู่ระบบด้วย Google ได้ทันทีที่หน้าสมัครสมาชิก หากยังไม่แน่ใจ สามารถกดปุ่ม “ทดลองใช้งาน” ที่หน้าเข้าสู่ระบบเพื่อลองเล่นกับข้อมูลตัวอย่างก่อนได้',
    tip: 'บัญชีทดลองจะแยกข้อมูลเฉพาะเบราว์เซอร์ของคุณ ลองกดเล่นได้เต็มที่โดยไม่กระทบใคร',
  },
  {
    step: '2',
    title: 'เลือกหรือสร้าง “พื้นที่ทำงาน”',
    body: 'กดกล่องชื่อพื้นที่ทำงานด้านซ้ายบนของหน้าจอเพื่อสลับพื้นที่ หรือกดสร้างใหม่ได้ทั้งแบบ “ส่วนตัว” (ใช้คนเดียว), “สร้างทีม” (ทำงานเป็นกลุ่มและเชิญเพื่อนได้) หรือ “องค์กร”',
    tip: 'หากเพื่อนส่งรหัสเชิญทีมมาให้ กดที่กล่องชื่อพื้นที่ทำงานแล้วเลือกปุ่ม “ใช้รหัสเชิญ” ได้เลย',
  },
  {
    step: '3',
    title: 'สร้าง “โปรเจกต์” เพื่อแยกหมวดหมู่ (ไม่บังคับ)',
    body: 'กด “+” ข้างหัวข้อ “โปรเจกต์” ในแถบซ้าย หรือกด “สร้างโปรเจกต์” จากหน้างานของฉัน ตรวจพื้นที่ปลายทาง โควตาที่ใช้ และจำนวนที่สร้างได้อีกก่อนกดสร้าง',
    tip: 'เมื่อเปลี่ยนพื้นที่ปลายทาง ระบบจะตรวจโควตาของพื้นที่ใหม่ให้ทันที',
  },
  {
    step: '4',
    title: 'กดปุ่ม “+ สร้างงาน” แล้วเริ่มติดตามผล',
    body: 'กรอกชื่องาน ใส่รายละเอียด วันครบกำหนด และเลือกผู้รับผิดชอบ จากนั้นคลิกที่ชื่องานเพื่อเปิดบอร์ดเพิ่มการ์ด พูดคุยในความคิดเห็น หรืออัปเดตสถานะตามความคืบหน้าจริง',
    tip: 'ยิ่งใส่วันครบกำหนดให้ชัดเจน หน้า “ภาพรวมงาน” และ “การแจ้งเตือน” จะช่วยเตือนก่อนถึงกำหนดอัตโนมัติ',
  },
];

const workspaceQuickStartSteps = [{
  step: '1',
  title: 'เลือกงานแรกที่อยากจัดการ',
  body: 'เริ่มจากงานที่มีเป้าหมายชัดเจนและรู้ว่าต้องเสร็จเมื่อไร จากนั้นเลือกพื้นที่และโปรเจกต์ในขั้นตอนถัดไป',
  tip: 'เริ่มจากงานที่กำลังทำอยู่ เพื่อดูว่าข้อมูลไหนช่วยให้ติดตามความคืบหน้าได้ง่ายขึ้น',
}, ...quickStartSteps.slice(1)];

const menuItems = [
  {
    name: 'ภาพรวมงาน',
    desc: 'หน้าแรกที่สรุปตัวเลขงานหลัก กราฟงานครบกำหนดใน 7 วัน งานที่ต้องรีบติดตาม และความคืบหน้ารวม',
    icon: 'layout-dashboard' as IconName,
    tone: styles.toneBlue,
  },
  {
    name: 'งานของฉัน',
    desc: 'ดูงานที่คุณรับผิดชอบและสรุปสถานะ หรือสลับไปแท็บงานที่แชร์กับฉันเพื่อดูงานจากคนอื่นและคำเชิญ',
    icon: 'circle-check-big' as IconName,
    tone: styles.toneGreen,
  },
  {
    name: 'งานที่แชร์กับฉัน',
    desc: 'อยู่ในเมนูงานของฉัน ใช้เปิดคำเชิญและงานที่คนอื่นแชร์ให้ดูหรือแก้ไข',
    icon: 'user-round-plus' as IconName,
    tone: styles.toneTeal,
  },
  {
    name: 'การแจ้งเตือน',
    desc: 'กดกระดิ่งมุมขวาบนเพื่อดูงานใกล้ครบกำหนด การมอบหมาย และความเคลื่อนไหวของงาน หรือกรองเฉพาะที่ยังไม่อ่าน',
    icon: 'bell' as IconName,
    tone: styles.tonePurple,
  },
  {
    name: 'โปรเจกต์',
    desc: 'รายชื่อโปรเจกต์ในพื้นที่ทำงาน คลิกเพื่อดูเฉพาะงานในโปรเจกต์นั้นพร้อมแถบเปอร์เซ็นต์ความสำเร็จ',
    icon: 'folder' as IconName,
    tone: styles.toneAmber,
  },
  {
    name: 'ทีมและสมาชิก',
    desc: 'แสดงในพื้นที่แบบทีม ใช้ดูรายชื่อสมาชิก สร้างรหัสเชิญเพื่อน ตั้งค่าชื่อ/โลโก้ทีม หรือออกจากทีม',
    icon: 'users' as IconName,
    tone: styles.toneTeal,
  },
  {
    name: 'ถังขยะ',
    desc: 'เก็บงานที่เพิ่งลบไว้ชั่วคราว สามารถกด “กู้คืน” กลับมาได้ภายใน 30 วันก่อนระบบลบถาวร',
    icon: 'trash-2' as IconName,
    tone: styles.toneAmber,
  },
  {
    name: 'ตั้งค่า & บัญชีผู้ใช้',
    desc: 'เปิดป๊อปอัปบัญชีเพื่อเข้าตั้งค่า ปรับธีมและการแจ้งเตือน แก้ไขโปรไฟล์ หรือดูแพ็กเกจ',
    icon: 'settings' as IconName,
    tone: styles.toneBlue,
  },
];

const taskFeatures = [
  {
    title: 'ข้อมูลงานครบในหน้าเดียว',
    desc: 'ระบุชื่องาน รายละเอียด (วางลิงก์เว็บไซต์แล้วคลิกเปิดได้ทันที) รูปปกงาน วันที่เริ่ม–กำหนดส่ง ระดับความสำคัญ (ต่ำ / ปกติ / สูง) และผู้รับผิดชอบได้หลายคน',
    icon: 'clipboard-list' as IconName,
    tone: styles.toneBlue,
  },
  {
    title: 'ป้าย “ติดปัญหา” ส่งสัญญาณให้ทีมรู้',
    desc: 'หากงานสะดุด รอข้อมูล หรือเจอปัญหา สามารถติ๊กป้าย “ติดปัญหา” เพื่อให้ทุกคนมองเห็นเครื่องหมายเตือนบนการ์ดและเข้ามาช่วยได้เร็วขึ้น',
    icon: 'flag' as IconName,
    tone: styles.toneAmber,
  },
  {
    title: 'แตกงานย่อย + เช็กลิสต์ไม่ให้ตกหล่น',
    desc: 'เปิดการ์ดแล้วเลือก “เพิ่มงานย่อย” หรือ “เพิ่มเช็กลิสต์” หากต้องการแยกงานย่อยเป็นงานอิสระ ให้กด “ตัดการเชื่อมโยง” ที่รายการนั้น บอร์ดและประวัติยังอยู่ครบ',
    icon: 'list-checks' as IconName,
    tone: styles.toneGreen,
  },
  {
    title: 'แนบไฟล์ในงานและความคิดเห็น',
    desc: 'แนบเอกสาร ZIP หรือไฟล์ทั่วไปได้ที่รายละเอียดงานหรือในความคิดเห็น สูงสุด 10 ไฟล์รวม 20 MB ต่อครั้ง คลิกชื่อไฟล์เพื่อดูตัวอย่าง PDF รูปภาพ ข้อความ DOCX XLSX หรือรายชื่อไฟล์ใน ZIP พิมพ์ @ เพื่อแจ้งเตือนสมาชิกที่ต้องการคุยด้วย',
    icon: 'message-square' as IconName,
    tone: styles.tonePurple,
  },
  {
    title: 'ตรวจสอบประวัติ & ย้อนค่าได้เมื่อแก้ผิด',
    desc: 'แท็บ “ประวัติ” จะบันทึกทุกการเปลี่ยนแปลงว่าใครแก้อะไรเมื่อไหร่ เปรียบเทียบค่าก่อน–หลัง และกดปุ่ม “ย้อนค่าช่องนี้” เพื่อคืนค่าเดิมได้ทันที',
    icon: 'history' as IconName,
    tone: styles.toneTeal,
  },
  {
    title: 'ปรับแต่งคอลัมน์บนบอร์ดได้อิสระ',
    desc: 'ในบอร์ดงาน สามารถเพิ่มคอลัมน์ใหม่ เปลี่ยนชื่อคอลัมน์ หรือลบคอลัมน์ที่ไม่ใช้ (โดยเลือกย้ายการ์ดข้างในไปเก็บคอลัมน์อื่นก่อนได้)',
    icon: 'columns-3' as IconName,
    tone: styles.toneBlue,
  },
];

const usageRules = [
  {
    title: 'ดูแลบัญชีของตัวเอง',
    body: 'ใช้บัญชีของคุณเองและเก็บรหัสผ่าน รหัสยืนยัน และโทเค็นไว้เป็นส่วนตัว ออกจากระบบเมื่อใช้เครื่องร่วมกับผู้อื่น',
    icon: 'lock-keyhole',
    tone: styles.toneBlue,
  },
  {
    title: 'ตรวจสอบสิทธิ์ก่อนเชิญหรือแชร์งาน',
    body: 'ตรวจชื่อผู้รับและสิทธิ์ที่ให้ก่อนส่งคำเชิญ แชร์ลิงก์หรือรหัสเชิญเฉพาะกับคนที่เกี่ยวข้อง และให้เจ้าของพื้นที่ทำงานตรวจสิทธิ์อีกครั้งเมื่อมีคนออกจากทีม',
    icon: 'user-plus',
    tone: styles.toneGreen,
  },
  {
    title: 'ปกป้องข้อมูลส่วนตัวและไฟล์ของทีม',
    body: 'เก็บข้อมูลส่วนตัวของผู้อื่นและข้อมูลลับของทีมไว้ในพื้นที่ที่จำกัดผู้เข้าถึง ใช้ข้อมูลหรือไฟล์ที่คุณมีสิทธิ์นำมาใช้ และขออนุญาตก่อนเผยแพร่ข้อมูลของทีมออกนอกพื้นที่ทำงาน',
    icon: 'shield-check',
    tone: styles.tonePurple,
  },
  {
    title: 'สื่อสารกับเพื่อนร่วมทีมอย่างสุภาพ',
    body: 'ใช้ความคิดเห็นและการกล่าวถึงเพื่อคุยเรื่องงาน ห้ามคุกคาม ดูหมิ่น ปลอมตัวเป็นผู้อื่น หรือส่งข้อความรบกวนซ้ำ ๆ',
    icon: 'message-square',
    tone: styles.toneAmber,
  },
  {
    title: 'ใช้งานโดยไม่รบกวนระบบหรือผู้อื่น',
    body: 'ห้ามแนบไฟล์อันตราย ส่งลิงก์หลอกลวง หรือพยายามเข้าถึงบัญชีและพื้นที่ทำงานที่คุณไม่มีสิทธิ์',
    icon: 'shield-check',
    tone: styles.toneTeal,
  },
  {
    title: 'แจ้งปัญหาผ่านช่องทางในระบบ',
    body: 'เมื่อพบการใช้งานผิดปกติ ให้แจ้งเจ้าของพื้นที่ทำงาน หรือเข้าสู่ระบบแล้วกดไอคอนส่งข้อเสนอแนะที่มุมขวาบนเพื่อแจ้งทีมพัฒนา ระบุสิ่งที่พบและเวลาที่เกิดเหตุ โดยเว้นข้อมูลลับและข้อมูลส่วนตัวที่ไม่เกี่ยวข้อง',
    icon: 'flag',
    tone: styles.toneBlue,
  },
] as const;

export default function GuideContent({inWorkspace = false}: {inWorkspace?:boolean}) {
  return (
    <>
        {/* Hero */}
        <section className={styles.hero} aria-labelledby="guide-title">
          <div className={styles.heroInner}>
            <span className={styles.heroPill}>
              <GuideIcon name="sparkles" size={15} />
              คู่มือฉบับมือใหม่ · อ่านจบใน 5 นาที
            </span>
            <h1 id="guide-title">
              คู่มือและกฏการใช้งาน <span>MeTeam</span>
            </h1>
            <p className={styles.heroLede}>
              เรียนรู้วิธีสร้างงานแรก จัดการโปรเจกต์ และแชร์งานกับทีม พร้อมกฏที่ช่วยให้ทุกคนทำงานร่วมกันได้อย่างปลอดภัย
            </p>
            <div className={styles.heroActions}>
              <a className={`${styles.button} ${styles.primary}`} href="#concept">
                เริ่มอ่านทีละขั้น
                <GuideIcon name="arrow-down" size={17} />
              </a>
              {inWorkspace ? <a className={`${styles.button} ${styles.secondary}`} href={workspaceRoutePath('overview')} data-page="overview">
                ไปหน้าภาพรวมงาน
                <GuideIcon name="arrow-right" size={17} />
              </a> : <a className={`${styles.button} ${styles.secondary}`} href={demoPath}>
                ลองใช้งานด้วยบัญชีทดลอง
                <GuideIcon name="arrow-right" size={17} />
              </a>}
            </div>

            <nav className={styles.toc} aria-label="สารบัญคู่มือ">
              {tocItems.map((item) => (
                <a key={item.href} href={item.href} className={styles.tocLink}>
                  <span className={styles.tocNum}>{item.num}</span>
                  {item.label}
                </a>
              ))}
            </nav>
          </div>
        </section>

        {/* Section 1: Mental Model */}
        <section id="concept" className={styles.section} aria-labelledby="concept-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="layers" size={15} />
              บทที่ 1 · ภาพรวมที่ต้องรู้ก่อนเริ่ม
            </p>
            <h2 id="concept-title">MeTeam จัดระเบียบงานอย่างไร?</h2>
            <p>
              เพื่อให้ไม่สับสนระหว่างคำว่า “พื้นที่ทำงาน” “โปรเจกต์” และ “งาน” ลองนึกภาพเหมือนการจัดโต๊ะทำงานจริง
              โดยเรียงจากกล่องใหญ่สุดลงไปหาชิ้นเล็กสุด 4 ชั้นดังนี้ครับ
            </p>
          </div>

          <div className={styles.hierarchyGrid}>
            {hierarchyLevels.map((item) => (
              <article key={item.title} className={styles.hierarchyCard}>
                <span className={`${styles.levelTag} ${item.tone}`}>{item.level}</span>
                <span className={`${styles.iconBadge} ${item.tone}`}>
                  <GuideIcon name={item.icon} size={22} />
                </span>
                <h3>{item.title}</h3>
                <div className={styles.analogy}>{item.analogy}</div>
                <p>{item.description}</p>
              </article>
            ))}
          </div>

          <div className={styles.exampleStrip} aria-label="ตัวอย่างการจัดระเบียบงานจริง">
            <strong>ตัวอย่างจริง:</strong>
            <span className={styles.crumb}>พื้นที่ทำงาน: ทีมการตลาด</span>
            <span className={styles.crumbArrow} aria-hidden="true">→</span>
            <span className={styles.crumb}>โปรเจกต์: แคมเปญปีใหม่</span>
            <span className={styles.crumbArrow} aria-hidden="true">→</span>
            <span className={styles.crumb}>งานหลัก: ทำสื่อโปรโมต</span>
            <span className={styles.crumbArrow} aria-hidden="true">→</span>
            <span className={styles.crumb}>การ์ดออกแบบโปสเตอร์ (เช็กลิสต์ 3 ข้อ)</span>
          </div>
        </section>

        {/* Section 2: Quick Start */}
        <section id="quick-start" className={styles.section} aria-labelledby="quick-start-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="arrow-right" size={15} />
              บทที่ 2 · เริ่มต้นใช้งานครั้งแรก
            </p>
            <h2 id="quick-start-title">เริ่มใช้งานเป็นใน 4 ขั้นตอน</h2>
            <p>ทำตาม 4 ข้อนี้ตามลำดับ คุณจะพร้อมวางแผนและติดตามงานชิ้นแรกได้ทันที</p>
          </div>

          <div className={styles.stepsGrid}>
            {(inWorkspace ? workspaceQuickStartSteps : quickStartSteps).map((item) => (
              <article key={item.step} className={styles.stepCard}>
                <div className={styles.stepNumber} aria-hidden="true">
                  {item.step}
                </div>
                <div className={styles.stepBody}>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                  <p className={styles.stepTip}>
                    <strong>จำง่ายๆ:</strong> {item.tip}
                  </p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Section 3: Screen Tour */}
        <section id="screen-tour" className={styles.section} aria-labelledby="screen-tour-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="layout-dashboard" size={15} />
              บทที่ 3 · รู้จักหน้าจอหลัก
            </p>
            <h2 id="screen-tour-title">เมนูแต่ละปุ่มบนหน้าจอใช้ทำอะไร?</h2>
            <p>
              แถบเมนูด้านซ้ายคือศูนย์กลางในการสลับหน้าต่างๆ (บนมือถือให้กดปุ่ม 3 ขีดที่มุมซ้ายบนเพื่อเปิดแถบเมนู)
            </p>
          </div>

          <div className={styles.tourLayout}>
            <div className={styles.menuGrid}>
              {menuItems.map((item) => (
                <article key={item.name} className={styles.menuCard}>
                  <span className={`${styles.menuCardIcon} ${item.tone}`}>
                    <GuideIcon name={item.icon} size={18} />
                  </span>
                  <div>
                    <h3>{item.name}</h3>
                    <p>{item.desc}</p>
                  </div>
                </article>
              ))}
            </div>

            <figure className={styles.previewFrame}>
              <WorkspacePreviewImage
                slot="guide-workspace-image"
                alt="ตัวอย่างหน้าจอพื้นที่ทำงานของ MeTeam แสดงแถบเมนูด้านซ้ายและรายการงาน"
              />
              <figcaption className={styles.previewCaption}>
                <strong>ดูให้คุ้นตา:</strong> ด้านซ้ายมือไว้เลือกพื้นที่ทำงาน เปลี่ยนเมนู และเข้าโปรเจกต์
                ส่วนพื้นที่ตรงกลางแสดงข้อมูลงาน แถบค้นหา ตัวกรอง และปุ่ม <strong>+ สร้างงาน</strong> มุมขวาบน
              </figcaption>
            </figure>
          </div>
        </section>

        {/* Section 4: Task Details */}
        <section id="task-details" className={styles.section} aria-labelledby="task-details-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="clipboard-list" size={15} />
              บทที่ 4 · ใช้งานในใบงานเดียวให้คุ้ม
            </p>
            <h2 id="task-details-title">สร้างงาน แตกงานย่อย และคุยงานในที่เดียว</h2>
            <p>
              ไม่ต้องสลับแอปแชตไปมาให้ข้อมูลตกหล่น ทุกอย่างที่เกี่ยวกับงานหนึ่งชิ้นเก็บไว้ในหน้าต่างงานเดียวกันได้เลย
            </p>
          </div>

          <div className={styles.featureGrid}>
            {taskFeatures.map((item) => (
              <article key={item.title} className={styles.featureCard}>
                <span className={`${styles.iconBadge} ${item.tone}`}>
                  <GuideIcon name={item.icon} size={20} />
                </span>
                <h3>{item.title}</h3>
                <p>{item.desc}</p>
              </article>
            ))}
          </div>
        </section>

        {/* Section 5: Interactive Views */}
        <section id="views" className={styles.section} aria-labelledby="views-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="columns-3" size={15} />
              บทที่ 5 · มุมมองติดตามงาน
            </p>
            <h2 id="views-title">เลือกดูงานได้หลายมุมมองตามถนัด</h2>
            <p>
              ลองกดเลือกแท็บด้านล่างเพื่อดูตัวอย่างว่ามุมมองแต่ละแบบใน MeTeam หน้าตาเป็นอย่างไร และเหมาะกับงานแบบไหน
            </p>
          </div>

          <ViewExplorer />
        </section>

        {/* Section 6: Interactive Workflow */}
        <section id="workflow" className={styles.section} aria-labelledby="workflow-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="workflow" size={15} />
              บทที่ 6 · ขั้นตอนของงาน (Workflow)
            </p>
            <h2 id="workflow-title">เข้าใจแผนงาน Easy, Normal และ Hard</h2>
            <p>
              MeTeam มีรูปแบบลำดับขั้นตอนให้เลือก 3 ระดับตามความละเอียดของงาน ลองกดสลับด้านล่างเพื่อดูลำดับสถานะของแต่ละแผน
            </p>
          </div>

          <WorkflowExplorer />
        </section>

        {/* Section 7: Team & Sharing */}
        <section id="team-share" className={styles.section} aria-labelledby="team-share-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="users" size={15} />
              บทที่ 7 · ทำงานร่วมกับคนอื่น
            </p>
            <h2 id="team-share-title">ชวนเพื่อนร่วมทีม หรือแชร์แค่บางงานก็ได้</h2>
            <p>
              เลือกวิธีทำงานร่วมกันได้ 2 แบบตามความเหมาะสม จะอยู่ทีมเดียวกันยาวๆ หรือแชร์ให้ดูแค่เฉพาะงานก็ได้
            </p>
          </div>

          <div className={styles.collabGrid}>
            <article className={styles.collabCard}>
              <div className={styles.collabHead}>
                <span className={`${styles.iconBadge} ${styles.toneBlue}`}>
                  <GuideIcon name="users" size={21} />
                </span>
                <div>
                  <h3>แบบที่ 1: สร้าง “ทีม” ทำงานร่วมกัน</h3>
                  <small>เหมาะกับเพื่อนร่วมงานที่ต้องทำหลายโปรเจกต์ด้วยกัน</small>
                </div>
              </div>
              <ul className={styles.checkList}>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>กดกล่องชื่อพื้นที่ทำงานมุมซ้ายบน แล้วเลือกปุ่ม <strong>สร้างทีม</strong></span>
                </li>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>เปิดเมนู <strong>ทีมและสมาชิก</strong> → กด <strong>สร้างรหัสเชิญ</strong> ส่งรหัสเดียวให้เพื่อนหลายคนใช้เข้าร่วมได้จนกว่าจะหมดอายุ</span>
                </li>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>เพื่อนกดกล่องพื้นที่ทำงาน → เลือก <strong>ใช้รหัสเชิญ</strong> → วางรหัสแล้วเข้าทีมได้ทันที</span>
                </li>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>หัวหน้าพื้นที่สามารถกำหนด <strong>สมาชิกโปรเจกต์</strong> แยกย่อยในแต่ละโปรเจกต์ได้อีกชั้น</span>
                </li>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>{teamProjectJoinText} ดูยอดใช้จริงได้ที่ <strong>บัญชี → แพ็กเกจและโควตาโปรเจกต์</strong></span>
                </li>
              </ul>
            </article>

            <article className={styles.collabCard}>
              <div className={styles.collabHead}>
                <span className={`${styles.iconBadge} ${styles.toneTeal}`}>
                  <GuideIcon name="user-round-plus" size={21} />
                </span>
                <div>
                  <h3>แบบที่ 2: “แชร์งาน” เฉพาะใบงาน</h3>
                  <small>เหมาะกับชวนลูกค้า ฟรีแลนซ์ หรือเพื่อนต่างทีมมาดู/ช่วยทำแค่งานเดียว</small>
                </div>
              </div>
              <ul className={styles.checkList}>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>เปิดงานที่ต้องการ แล้วกดปุ่ม <strong>แชร์งาน</strong> หรือ <strong>เชิญเพื่อน</strong> บนหน้าบอร์ด</span>
                </li>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>เลือกสิทธิ์ได้ 2 ระดับ: <strong>ดูได้</strong> (อ่านอย่างเดียว) หรือ <strong>แก้ไขได้</strong> (ช่วยอัปเดตและเพิ่มงานย่อยได้)</span>
                </li>
                <li>
                  <GuideIcon name="check" size={16} />
                  <span>ปรับเปลี่ยนสิทธิ์หรือกด <strong>ถอนสิทธิ์</strong> เมื่อจบงานได้ทุกเมื่อ</span>
                </li>
              </ul>
              <div className={styles.shareMethodList} aria-label="ช่องทางการเชิญที่รองรับ">
                <span className={styles.shareTag}>
                  <GuideIcon name="user-plus" size={14} />
                  เชิญบัญชี MeTeam
                </span>
                <span className={styles.shareTag}>
                  <GuideIcon name="key-round" size={14} />
                  รหัสเชิญ (7 วัน)
                </span>
                <span className={styles.shareTag}>
                  <GuideIcon name="link" size={14} />
                  สร้างลิงก์ส่งเอง
                </span>
                <span className={styles.shareTag}>
                  <GuideIcon name="mail" size={14} />
                  ส่งทางอีเมล
                </span>
              </div>
            </article>
          </div>
        </section>

        {/* Section 8: Tips */}
        <section id="tips" className={styles.section} aria-labelledby="tips-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="sparkles" size={15} />
              บทที่ 8 · ตัวช่วยและเคล็ดลับ
            </p>
            <h2 id="tips-title">ฟีเจอร์เล็กๆ ที่ช่วยให้ใช้งานคล่องขึ้นเยอะ</h2>
            <p>รวมตัวช่วยจัดระเบียบและการตั้งค่าที่หลายคนชอบใช้เมื่อเริ่มมีงานเยอะขึ้น</p>
          </div>

          <div className={styles.tipsGrid}>
            <article className={styles.tipCard}>
              <span className={`${styles.iconBadge} ${styles.toneBlue}`}>
                <GuideIcon name="search" size={20} />
              </span>
              <div>
                <h3>ค้นหางานทันใจด้วยคีย์ลัด</h3>
                <p>
                  กด <kbd className={styles.kbd}>Ctrl</kbd> + <kbd className={styles.kbd}>K</kbd> (บน Mac กด{' '}
                  <kbd className={styles.kbd}>⌘</kbd> + <kbd className={styles.kbd}>K</kbd>) เพื่อพิมพ์ค้นหาชื่องาน
                  รายละเอียด โปรเจกต์ หรือชื่อผู้รับผิดชอบได้ทันทีจากทุกหน้า
                </p>
              </div>
            </article>

            <article className={styles.tipCard}>
              <span className={`${styles.iconBadge} ${styles.toneGreen}`}>
                <GuideIcon name="folder-plus" size={20} />
              </span>
              <div>
                <h3>โฟลเดอร์ทีมและโฟลเดอร์ส่วนตัว</h3>
                <p>
                  กด “สร้างโฟลเดอร์ทีม” ในโปรเจกต์ สมาชิกทีมที่เปิดโปรเจกต์ได้จะเห็นโฟลเดอร์เดียวกัน
                  และเห็นงานตามสิทธิ์ของตัวเอง หากเคยสร้างโฟลเดอร์ส่วนตัวไว้ เลือก “ย้ายจากส่วนตัว”
                  แล้วเลือกงานในโปรเจกต์นี้ งานที่เหลือจะอยู่ในโฟลเดอร์ส่วนตัว
                  แผนที่เข้าโฟลเดอร์ทีมแล้วจะอยู่ในโปรเจกต์เดิม หากต้องการใช้ส่วนตัวให้กด “คัดลอกแผนไปพื้นที่ส่วนตัว” บนการ์ด
                </p>
              </div>
            </article>

            <article className={styles.tipCard}>
              <span className={`${styles.iconBadge} ${styles.tonePurple}`}>
                <GuideIcon name="sliders-horizontal" size={20} />
              </span>
              <div>
                <h3>ใช้ตัวกรองและปุ่มสลับขอบเขตงาน</h3>
                <p>
                  งานเยอะแค่ไหนก็หาเจอ กดสลับดูเฉพาะ <strong>งานทั้งหมด / ของฉัน / ส่วนร่วม</strong> หรือกดปุ่ม{' '}
                  <strong>ตัวกรอง</strong> เพื่อเลือกดูเฉพาะสถานะหรือระดับความสำคัญที่ต้องการ
                </p>
              </div>
            </article>

            <article className={styles.tipCard}>
              <span className={`${styles.iconBadge} ${styles.toneAmber}`}>
                <GuideIcon name="moon" size={20} />
              </span>
              <div>
                <h3>ปรับธีมพื้นที่ทำงาน</h3>
                <p>
                  กดไอคอนจานสีด้านบน หรือไปที่ <strong>บัญชีผู้ใช้ → ตั้งค่า → ปรับแต่งธีม</strong> เพื่อเลือกธีมสำเร็จรูป
                  ปรับสี พื้นหลัง และแบบอักษร ดูตัวอย่างแล้วกดบันทึกเพื่อใช้ธีมกับบัญชีของคุณ
                </p>
              </div>
            </article>
          </div>
        </section>

        {/* Section 9: FAQ */}
        <section id="faq" className={styles.section} aria-labelledby="faq-title">
          <div className={styles.sectionHead}>
            <p className={styles.sectionKicker}>
              <GuideIcon name="circle-help" size={15} />
              บทที่ 9 · คำถามที่พบบ่อย
            </p>
            <h2 id="faq-title">ข้อสงสัยยอดฮิตของมือใหม่</h2>
          </div>

          <article id="project-quota" className={`${styles.tipCard} ${styles.quotaGuide}`} aria-labelledby="project-quota-title">
            <div>
              <h3 id="project-quota-title">โควตาการสร้างและเข้าร่วมโปรเจกต์</h3>
              <p>{projectCreationRolesText} พื้นที่ส่วนตัว องค์กร และทีมที่ไม่มีสิทธิ์แพ็กเกจทีมใช้โควตาจากบัญชีผู้สร้างก้อนเดียวกัน</p>
              <ul>
                <li><strong>บัญชี{billingPlans.free.label}</strong> {creationLimitText('free')} รวมรายการที่เสร็จแล้ว และมี{joinedLimitText('free')}</li>
                <li><strong>แพ็กเกจ{billingPlans.individual.label}</strong> {creationLimitText('individual')} และ{joinedLimitText('individual')}</li>
                <li><strong>{billingPlans.legacy_plus.label} เดิมที่ยังมีสิทธิ์</strong> {creationLimitText('legacy_plus')} และ{joinedLimitText('legacy_plus')}</li>
                <li><strong>ทีมที่มีแพ็กเกจใช้งานอยู่หรือ Team Pro ถาวร</strong> {creationLimitText('team')} โดยใช้โควตาร่วมกันของทีมนั้น</li>
              </ul>
              <p>สำหรับแพ็กเกจรายบุคคลและทีม โปรเจกต์ต้องมีงานอย่างน้อยหนึ่งรายการและงานทั้งหมดรวมถึงงานย่อยต้องเสร็จ จึงจะคืนช่องโควตา หากกลับมามีงานค้าง โปรเจกต์จะกลับมานับอีกครั้ง</p>
              <p>{teamProjectJoinText} บัญชีฟรีใช้โควตาส่วนตัวเมื่อรับสิทธิ์ระดับโปรเจกต์ผ่านการเป็นสมาชิก คำเชิญแชร์ หรือบทบาทร่วมงาน ระบบนับหนึ่งครั้งต่อโปรเจกต์ การเปิดอ่านโปรเจกต์สาธารณะไม่ใช้โควตา</p>
              <p>เลือกพื้นที่ปลายทางแล้วระบบจะแสดงสิทธิ์และจำนวนที่สร้างได้ก่อนเริ่มกรอก ฟอร์มตรวจซ้ำตอนกดสร้าง หากช่องสุดท้ายถูกใช้ไปแล้ว ร่างยังอยู่และเลือกพื้นที่ที่มีโควตาว่างหรือตรวจโควตาอีกครั้งได้ ดูยอดรวมได้ที่ <strong>บัญชี → แพ็กเกจและโควตาโปรเจกต์</strong></p>
            </div>
          </article>

          <FaqAccordion />
        </section>

        <section id="usage-rules" className={styles.section} aria-labelledby="usage-rules-title">
          <div className={styles.sectionHead}>
            <h2 id="usage-rules-title">กฏการใช้งาน MeTeam</h2>
          </div>

          <div className={styles.tipsGrid}>
            {usageRules.map((rule) => (
              <article key={rule.title} className={styles.tipCard}>
                <span className={`${styles.iconBadge} ${rule.tone}`}>
                  <GuideIcon name={rule.icon} />
                </span>
                <div>
                  <h3>{rule.title}</h3>
                  <p>{rule.body}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Bottom CTA */}
        {inWorkspace ? null : <section className={styles.ctaBanner} aria-labelledby="guide-cta-title">
          <div>
            <h2 id="guide-cta-title">พร้อมเริ่มจัดระเบียบงานกับ MeTeam แล้วหรือยัง?</h2>
            <p>สมัครใช้งานฟรีในไม่กี่วินาที หรือทดลองใช้งานก่อนได้ทันทีโดยไม่ต้องสมัคร</p>
          </div>
          <div className={styles.ctaActions}>
            <a className={`${styles.button} ${styles.ctaWhite}`} href="/register">
              สมัครสมาชิกฟรี
              <GuideIcon name="arrow-right" size={17} />
            </a>
            <a className={`${styles.button} ${styles.ctaOutline}`} href={signInPath}>
              เข้าสู่ระบบ
            </a>
          </div>
        </section>}
    </>
  );
}
