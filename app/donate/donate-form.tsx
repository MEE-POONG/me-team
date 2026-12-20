'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import styles from './donate.module.css';

const money = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB' });
const labels: Record<string, string> = {
  SUCCEEDED: 'ยืนยันการชำระแล้ว', PARTIALLY_REFUNDED: 'คืนเงินบางส่วน', REFUNDED: 'คืนเงินแล้ว',
  DISPUTED: 'รายการอยู่ระหว่างตรวจสอบ', EXPIRED: 'รายการหมดอายุ', FAILED: 'ชำระไม่สำเร็จ', CANCELLED: 'ยกเลิกแล้ว',
};
type DonateOption = { enabled: boolean; label?: string };
type Receipt = { label: string; amountSatang: number; status: string; expiresAt: string };

export function DonateForm({ project, receipt }: { project?: string; receipt?: string }) {
  const [option, setOption] = useState<DonateOption>();
  const [result, setResult] = useState<Receipt>();
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const requestId = useRef('');

  useEffect(() => {
    const controller = new AbortController();
    const params = receipt ? { receipt } : project ? { project } : {};
    fetch('/api/donate?' + new URLSearchParams(params), { signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (receipt) setResult(data);
        else setOption(data);
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message || 'โหลดข้อมูล Donate ไม่สำเร็จ'); });
    return () => controller.abort();
  }, [project, receipt, refresh]);

  async function checkout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError('');
    requestId.current ||= crypto.randomUUID();
    try {
      const response = await fetch('/api/donate/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: requestId.current, amountBaht: Number(amount), projectKey: project }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      location.assign(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'เปิดหน้าชำระเงินไม่สำเร็จ');
      setSending(false);
    }
  }

  function reload() {
    setError('');
    setRefresh(value => value + 1);
  }

  if (!option && !result && !error) return <div role="status" aria-label="กำลังโหลด Donate" className={styles.panel}>
    <div className={styles.skeleton} aria-hidden="true" />
    <div className={styles.skeleton} aria-hidden="true" />
    <div className={styles.skeleton} aria-hidden="true" />
  </div>;
  if (result) return <section className={styles.panel}>
    <p>รายการทดสอบสำหรับ {result.label}</p>
    <strong className={styles.amount}>{money.format(result.amountSatang / 100)}</strong>
    <p role="status">{labels[result.status] ?? 'รอผลจาก MeCoin'}</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" onClick={reload}>ตรวจสถานะอีกครั้ง</button>
  </section>;
  if (!option) return <section className={styles.panel}>
    <p role="alert">{error}</p><button type="button" onClick={reload}>ลองโหลดอีกครั้ง</button>
  </section>;
  if (!option.enabled) return <section className={styles.panel}><p>ยังไม่เปิดรับ Donate ผ่าน MeTeam</p></section>;
  return <form className={styles.panel} onSubmit={checkout}>
    <p>สนับสนุน {option.label} ผ่าน MeCoin</p>
    <p>โหมดทดสอบ</p>
    <label>จำนวนเงิน (บาท)<input type="number" required min={10} max={10000} step={1} inputMode="numeric"
      value={amount} disabled={sending} onChange={event => { setAmount(event.target.value); requestId.current = ''; }} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={sending || !amount}>{sending ? 'กำลังเปิดหน้าชำระเงิน…' : 'ไปยังหน้าชำระเงิน'}</button>
  </form>;
}
