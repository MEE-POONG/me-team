'use client';

import { useState } from 'react';
import { paths } from '../../client/icons';
import { billingPlans, creationLimitText, joinedLimitText } from '../../shared/billing-plans';
import { defaultTesting, statusLabel, workflowNames, workflowSteps, type Workflow } from '../../shared/workflow';
import styles from './guide.module.css';

type IconName = keyof typeof paths;

function GuideIcon({ name, size = 18 }: { name: IconName; size?: number }) {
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

type ViewId = 'list' | 'board' | 'calendar' | 'timeline';

const viewTabs: Array<{
  id: ViewId;
  label: string;
  icon: IconName;
  title: string;
  summary: string;
  bestFor: string;
}> = [
  {
    id: 'list',
    label: 'การ์ด & ลิสต์',
    icon: 'layout-grid',
    title: 'ดูงานรวมทั้งหมดแบบการ์ดหรือตาราง',
    summary:
      'ในหน้า "รายการงาน", "งานของฉัน" หรือหน้าโปรเจกต์ คุณสามารถสลับดูแบบ การ์ด (เห็นรายละเอียดชัดพร้อมแถบความคืบหน้า) หรือแบบ ลิสต์ (ตารางเรียงตามชื่องาน ผู้รับผิดชอบ กำหนดส่ง หรือความสำคัญได้)',
    bestFor: 'เหมาะกับการไล่ดูงานทั้งหมดในทีม ค้นหา กรองสถานะ และจัดหมวดเข้าโฟลเดอร์หรือโปรเจกต์',
  },
  {
    id: 'board',
    label: 'บอร์ดงาน (Kanban)',
    icon: 'columns-3',
    title: 'ลากการ์ดงานย่อยข้ามคอลัมน์ได้ทันที',
    summary:
      'เมื่อคลิกเข้าไปในงานหลัก จะเจอบอร์ดงานย่อยที่แยกคอลัมน์ชัดเจน (เช่น รอดำเนินการ → กำลังทำ → เสร็จสิ้น) สามารถลากการ์ดเพื่อย้ายคอลัมน์ เพิ่มงานย่อยด่วนจากท้ายคอลัมน์ รวมถึงเพิ่มหรือเปลี่ยนชื่อคอลัมน์เองได้',
    bestFor: 'เหมาะกับการแบ่งงานย่อยให้เพื่อนช่วยทำ และอัปเดตสถานะความคืบหน้าแบบเห็นภาพ',
  },
  {
    id: 'calendar',
    label: 'ปฏิทิน',
    icon: 'calendar-days',
    title: 'เห็นกำหนดส่งของแต่ละวันชัดเจน',
    summary:
      'มุมมองปฏิทินในบอร์ดงานย่อยจะวางงานแต่ละชิ้นลงบนวันที่ครบกำหนด ช่วยให้มองเห็นได้ทันทีว่าวันไหนงานแน่นเกินไป หรือมีงานไหนกำลังจะถึงกำหนดส่ง',
    bestFor: 'เหมาะกับการวางแผนส่งงานตามวันจริง ป้องกันงานชนกันหรือลืมส่งงาน',
  },
  {
    id: 'timeline',
    label: 'ไทม์ไลน์ & แกนต์',
    icon: 'chart-gantt',
    title: 'มองเห็นช่วงเวลาเริ่ม–จบต่อเนื่องกัน',
    summary:
      'มุมมองไทม์ไลน์และแกนต์จะแสดงแถบระยะเวลาตั้งแต่วันที่เริ่มจนถึงวันครบกำหนดของแต่ละงานย่อย ทำให้รู้ว่างานไหนต้องทำก่อน–หลัง และงานไหนทำขนานกันได้',
    bestFor: 'เหมาะกับงานที่มีหลายขั้นตอนต่อเนื่องกัน เช่น เตรียมงานอีเวนต์ หรือแผนเปิดตัวสินค้า',
  },
];

export function ViewExplorer() {
  const [selected, setSelected] = useState<ViewId>('list');
  const active = viewTabs.find((tab) => tab.id === selected) ?? viewTabs[0];

  return (
    <div className={styles.interactiveBox}>
      <div className={styles.tabList} role="tablist" aria-label="ตัวอย่างมุมมองติดตามงาน">
        {viewTabs.map((tab) => {
          const isCurrent = tab.id === selected;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              className={`${styles.tabBtn} ${isCurrent ? styles.tabBtnActive : ''}`}
              onClick={() => setSelected(tab.id)}
            >
              <GuideIcon name={tab.icon} size={16} />
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className={styles.viewPanel} role="tabpanel">
        <div className={styles.viewCopy}>
          <h3>{active.title}</h3>
          <p>{active.summary}</p>
          <p className={styles.bestFor}>
            <strong>เหมาะกับเมื่อไหร่:</strong> {active.bestFor}
          </p>
        </div>

        <div className={styles.viewDemo} aria-hidden="true">
          {selected === 'list' && (
            <div className={styles.mockList}>
              <div className={styles.mockRow}>
                <div>
                  <strong>ออกแบบโปสเตอร์โปรโมชัน</strong>
                </div>
                <span className={`${styles.mockPill} ${styles.toneBlue}`}>กำลังทำ</span>
              </div>
              <div className={styles.mockRow}>
                <div>
                  <strong>สรุปรายชื่อลูกค้าประจำเดือน</strong>
                </div>
                <span className={`${styles.mockPill} ${styles.toneAmber}`}>รอดำเนินการ</span>
              </div>
              <div className={styles.mockRow}>
                <div>
                  <strong>ส่งใบเสนอราคาให้ลูกค้า A</strong>
                </div>
                <span className={`${styles.mockPill} ${styles.toneGreen}`}>เสร็จสิ้น</span>
              </div>
            </div>
          )}

          {selected === 'board' && (
            <div className={styles.mockBoard}>
              <div className={styles.mockLane}>
                <div className={styles.mockLaneHead}>
                  <span>รอดำเนินการ</span>
                  <span>2</span>
                </div>
                <div className={styles.mockCard}>
                  เตรียมข้อความโฆษณา
                  <small>ครบกำหนด พรุ่งนี้</small>
                </div>
                <div className={styles.mockCard}>
                  จัดเตรียมรูปสินค้า
                  <small>เช็กลิสต์ 0/3</small>
                </div>
              </div>
              <div className={styles.mockLane}>
                <div className={styles.mockLaneHead}>
                  <span>กำลังทำ</span>
                  <span>1</span>
                </div>
                <div className={styles.mockCard}>
                  ทำภาพแบนเนอร์หลัก
                  <small>เช็กลิสต์ 2/3</small>
                </div>
              </div>
              <div className={styles.mockLane}>
                <div className={styles.mockLaneHead}>
                  <span>เสร็จสิ้น</span>
                  <span>1</span>
                </div>
                <div className={styles.mockCard}>
                  สรุปบรีฟกับทีม
                  <small>เรียบร้อยแล้ว</small>
                </div>
              </div>
            </div>
          )}

          {selected === 'calendar' && (
            <div className={styles.mockCalendar}>
              <div className={styles.mockDay}>
                <span>จ. 12</span>
                <div className={`${styles.mockEvent} ${styles.toneBlue}`}>ประชุมเริ่มงาน</div>
              </div>
              <div className={styles.mockDay}>
                <span>อ. 13</span>
              </div>
              <div className={styles.mockDay}>
                <span>พ. 14</span>
                <div className={`${styles.mockEvent} ${styles.toneAmber}`}>ส่งดราฟต์แรก</div>
              </div>
              <div className={styles.mockDay}>
                <span>พฤ. 15</span>
                <div className={`${styles.mockEvent} ${styles.tonePurple}`}>ตรวจแก้รอบ 1</div>
              </div>
              <div className={styles.mockDay}>
                <span>ศ. 16</span>
                <div className={`${styles.mockEvent} ${styles.toneGreen}`}>ส่งงานสมบูรณ์</div>
              </div>
            </div>
          )}

          {selected === 'timeline' && (
            <div className={styles.mockTimeline}>
              <div className={styles.mockBarRow}>
                <strong>1. วางแผน</strong>
                <div className={styles.mockBarTrack}>
                  <div className={styles.mockBarFill} style={{ left: '4%', width: '34%', background: '#2155d6' }}>
                    วันที่ 1 – 3
                  </div>
                </div>
              </div>
              <div className={styles.mockBarRow}>
                <strong>2. ลงมือทำ</strong>
                <div className={styles.mockBarTrack}>
                  <div className={styles.mockBarFill} style={{ left: '28%', width: '46%', background: '#147687' }}>
                    วันที่ 3 – 7
                  </div>
                </div>
              </div>
              <div className={styles.mockBarRow}>
                <strong>3. ตรวจและส่ง</strong>
                <div className={styles.mockBarTrack}>
                  <div className={styles.mockBarFill} style={{ left: '68%', width: '28%', background: '#107b54' }}>
                    วันที่ 8 – 10
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const workflowDetails: Record<
  Workflow,
  { badge: string; headline: string; description: string; note: string }
> = {
  easy: {
    badge: '3 ขั้นตอน · เร็วและกระชับ',
    headline: 'Easy — เหมาะกับงานส่วนตัวหรืองานไวๆ',
    description:
      'ไม่ต้องผ่านขั้นตรวจสอบหรืออนุมัติ แค่เริ่มทำแล้วกดเสร็จสิ้นได้ทันที เหมาะกับรายการงานประจำวันหรืองานที่ทำคนเดียว',
    note: 'เคล็ดลับ: ถ้าเพิ่งเริ่มต้นใช้งาน ลองเริ่มจากแผน Easy ก่อนจะช่วยให้คล่องตัวและไม่ซับซ้อน',
  },
  normal: {
    badge: 'มาตรฐานทีม · มีขั้นตรวจสอบ',
    headline: 'Normal — เหมาะกับงานทีมทั่วไป',
    description:
      'เพิ่มขั้นตอน "รอตรวจสอบ" เพื่อให้หัวหน้าหรือเพื่อนร่วมทีมช่วยตรวจก่อนจบงาน และมีสถานะ "รอแก้ไข" กรณีต้องนำกลับมาปรับปรุง',
    note: 'เมื่อผู้ตรวจส่งกลับไปแก้ไข ระบบจะแสดงบันทึก "ส่วนที่ไม่ผ่าน" และ "สิ่งที่ต้องแก้" ให้ชัดเจนในหน้างาน',
  },
  hard: {
    badge: 'ละเอียดครบทุกด่าน · ตรวจ + ทดสอบ + อนุมัติ',
    headline: 'Hard — เหมาะกับงานสำคัญที่ห้ามพลาด',
    description:
      'มีครบทั้งการตรวจสอบ การทดสอบ (Testing) และการอนุมัติ (Approval) ก่อนจะถือว่าเสร็จสิ้น เหมาะกับงานส่งลูกค้า งานระบบ หรืองานที่ต้องผ่านหลายฝ่าย',
    note: 'คุณสามารถกำหนดแผนเริ่มต้นไว้ที่ "ตั้งค่าโปรเจกต์" หรือเลือกแผนเฉพาะแต่ละงานตอนกดสร้างงานก็ได้',
  },
};

export function WorkflowExplorer() {
  const [workflow, setWorkflow] = useState<Workflow>('normal');
  const steps = workflowSteps(workflow, defaultTesting(workflow));
  const detail = workflowDetails[workflow];

  return (
    <div className={styles.interactiveBox}>
      <div className={styles.tabList} role="tablist" aria-label="เลือกรูปแบบขั้นตอนของงาน">
        {(['easy', 'normal', 'hard'] as const).map((key) => {
          const isCurrent = workflow === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              className={`${styles.tabBtn} ${isCurrent ? styles.tabBtnActive : ''}`}
              onClick={() => setWorkflow(key)}
            >
              <GuideIcon name="workflow" size={16} />
              แผน {workflowNames[key]}
            </button>
          );
        })}
      </div>

      <div className={styles.workflowCard} role="tabpanel">
        <div className={styles.workflowMeta}>
          <h3>{detail.headline}</h3>
          <span className={styles.workflowBadge}>{detail.badge}</span>
        </div>
        <p className={styles.workflowDesc}>{detail.description}</p>

        <ol className={styles.flowSteps} aria-label={`ลำดับสถานะของแผน ${workflowNames[workflow]}`}>
          {steps.map((step, index) => (
            <li key={step} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span className={`${styles.flowStep} ${step === 'done' ? styles.flowStepDone : ''}`}>
                <span className={styles.flowStepNum}>{index + 1}</span>
                {statusLabel[step]}
              </span>
              {index < steps.length - 1 && (
                <span className={styles.flowArrow} aria-hidden="true">
                  →
                </span>
              )}
            </li>
          ))}
        </ol>

        <p className={styles.workflowNote}>{detail.note}</p>
      </div>
    </div>
  );
}

const faqs = [
  {
    q: 'ยังไม่เคยใช้เลย สามารถลองเล่นก่อนสมัครสมาชิกได้ไหม?',
    a: 'ได้เลยครับ! กดเข้าสู่ระบบแล้วเลือกปุ่ม "ทดลองใช้งาน" ด้านล่าง ระบบจะเปิดบัญชีทดลองพร้อมข้อมูลตัวอย่างแยกเฉพาะเบราว์เซอร์ของคุณ ให้ลองกดสร้างงาน ย้ายการ์ด และดูเมนูต่างๆ ได้เต็มที่ก่อนตัดสินใจสมัครจริง',
  },
  {
    q: 'สร้างและเข้าร่วมโปรเจกต์ได้กี่รายการ?',
    a: `บัญชี${billingPlans.free.label}${creationLimitText('free')} และ${joinedLimitText('free')} แพ็กเกจ${billingPlans.individual.label}${creationLimitText('individual')} และ${joinedLimitText('individual')} ส่วนบัญชีที่ยังมีสิทธิ์ ${billingPlans.legacy_plus.label} เดิม${creationLimitText('legacy_plus')}และ${joinedLimitText('legacy_plus')} เมื่อสิทธิ์หมดอายุ โปรเจกต์เดิมยังใช้งานได้ ระบบใช้โควตาของแพ็กเกจปัจจุบันเมื่อสร้างหรือเข้าร่วมเพิ่ม`,
  },
  {
    q: 'ใครสร้างโปรเจกต์ในทีมได้ และใช้โควตาของใคร?',
    a: `เจ้าของ ผู้จัดการ และสมาชิกทีมสร้างโปรเจกต์ในทีมได้ ส่วนพื้นที่ส่วนตัวและองค์กรให้เจ้าของพื้นที่สร้าง ทีมที่มีแพ็กเกจใช้งานอยู่หรือได้รับ Pro ถาวร${creationLimitText('team')} พื้นที่อื่นใช้โควตาบัญชีของผู้สร้างร่วมกัน การเข้าร่วมโปรเจกต์ยังใช้โควตาของบัญชีแต่ละคน ดูพื้นที่ปลายทางและโควตาที่เหลือได้ก่อนส่งฟอร์มสร้างโปรเจกต์`,
  },
  {
    q: 'เผลอลบงานไป สามารถกู้คืนได้ไหม?',
    a: 'กู้คืนได้ครับ งานที่ถูกย้ายเข้าถังขยะ (รวมถึงงานย่อย ความคิดเห็น และประวัติ) จะเก็บอยู่ในเมนู "ถังขยะ" ใต้หัวข้อ "พื้นที่ทำงาน" ในแถบด้านซ้าย คุณสามารถเข้าไปกดปุ่ม "กู้คืน" ได้ภายใน 30 วัน',
  },
  {
    q: 'ถ้าลบโปรเจกต์ งานข้างในจะหายไปด้วยไหม?',
    a: 'ไม่หายครับ! เมื่อลบโปรเจกต์ งานทั้งหมดที่เคยอยู่ในโปรเจกต์นั้นจะไม่ถูกลบ แต่จะถูกย้ายกลับไปอยู่ใน "รายการงาน" รวมของพื้นที่ทำงานให้โดยอัตโนมัติ',
  },
  {
    q: 'ลืมรหัสผ่านเข้าสู่ระบบต้องทำอย่างไร?',
    a: 'ที่หน้าเข้าสู่ระบบ ให้กดปุ่ม "ลืมรหัสผ่าน?" เพื่อรีเซ็ตรหัสผ่าน หรือใช้ "รหัสกู้บัญชี" ที่ระบบให้เก็บไว้ตอนเปลี่ยนรหัสผ่าน/ตั้งค่าบัญชี หากผูกบัญชีกับ Google ไว้ ก็สามารถกด "เข้าสู่ระบบด้วย Google" ได้เช่นกัน',
  },
  {
    q: 'ใช้งานบนมือถือหรือแท็บเล็ตได้ไหม?',
    a: 'ใช้งานได้เต็มรูปแบบครับ บนหน้าจอขนาดเล็ก แถบเมนูด้านซ้ายจะซ่อนไว้เพื่อเพิ่มพื้นที่หน้าจอ สามารถกดปุ่มไอคอน 3 ขีดมุมซ้ายบนเพื่อเปิด-ปิดเมนูได้ตลอดเวลา',
  },
  {
    q: 'เจอปัญหาการใช้งานหรืออยากเสนอฟีเจอร์ใหม่ ติดต่อตรงไหน?',
    a: 'เมื่อเข้าสู่ระบบแล้ว ให้มองหาไอคอนรูปกล่องข้อความ (ส่งข้อเสนอแนะ) ที่มุมขวาบนของแถบด้านบน สามารถพิมพ์หัวข้อและรายละเอียดส่งถึงทีมพัฒนาได้โดยตรงเลยครับ',
  },
];

export function FaqAccordion() {
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <div className={styles.faqList}>
      {faqs.map((item, index) => {
        const isOpen = openIndex === index;
        return (
          <div key={item.q} className={`${styles.faqItem} ${isOpen ? styles.faqItemOpen : ''}`}>
            <button
              type="button"
              className={styles.faqTrigger}
              aria-expanded={isOpen}
              onClick={() => setOpenIndex(isOpen ? null : index)}
            >
              <span>{item.q}</span>
              <span className={styles.faqChevron}>
                <GuideIcon name="chevron-down" size={18} />
              </span>
            </button>
            {isOpen && <div className={styles.faqBody}>{item.a}</div>}
          </div>
        );
      })}
    </div>
  );
}
