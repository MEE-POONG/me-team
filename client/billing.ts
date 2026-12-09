import { ApiError, api, setLoadingNotice } from './ui';

export type BillingReturn = {
  outcome: 'success' | 'cancelled';
  sessionId: string | null;
  clear: () => void;
};

type Billing = {
  createdProjects: number;
  projectLimit: number | null;
  paidUntil: string | null;
  priceBaht: number;
  checkoutEnabled: boolean;
  checkoutConfirmed?: boolean;
};

const currency = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB', minimumFractionDigits: 0 });
const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Bangkok' });

export const billingMarkup = `<div data-billing-panel>
  <div data-billing-details hidden>
    <h3 data-billing-current></h3>
    <p class="form-help" data-billing-expiry hidden></p>
    <p class="form-help" data-billing-quota></p>
    <p class="form-help">เข้าร่วมโปรเจกต์ของผู้อื่นได้ไม่จำกัดทุกบัญชี</p>
    <div class="setting-row">
      <h3>MeTeam Plus <span data-billing-price></span></h3>
      <p class="form-help">สร้างโปรเจกต์ได้ไม่จำกัด ชำระครั้งเดียว ใช้ได้ 1 ปี ต่ออายุด้วยตัวเอง</p>
      <p class="form-help">เมื่อหมดอายุ โปรเจกต์เดิมยังใช้งานได้ และการสร้างโปรเจกต์ใหม่จะใช้โควตาฟรี</p>
      <p class="form-help" data-checkout-unavailable hidden>ระบบยังไม่เปิดรับชำระเงิน</p>
    </div>
  </div>
  <p class="form-help" role="status" data-billing-status></p>
  <p class="form-error" role="alert" data-error></p>
  <div class="dialog-actions">
    <button type="button" class="primary" data-checkout hidden>ชำระเงิน 1 ปี</button>
    <button type="button" class="secondary" data-billing-refresh>ตรวจสถานะอีกครั้ง</button>
  </div>
</div>`;

export function bindBillingPanel(dialog: HTMLDialogElement, returned?: BillingReturn) {
  const panel = dialog.querySelector<HTMLElement>('[data-billing-panel]');
  const details = panel.querySelector<HTMLElement>('[data-billing-details]');
  const current = panel.querySelector<HTMLElement>('[data-billing-current]');
  const expiry = panel.querySelector<HTMLElement>('[data-billing-expiry]');
  const quota = panel.querySelector<HTMLElement>('[data-billing-quota]');
  const price = panel.querySelector<HTMLElement>('[data-billing-price]');
  const unavailable = panel.querySelector<HTMLElement>('[data-checkout-unavailable]');
  const checkout = panel.querySelector<HTMLButtonElement>('[data-checkout]');
  const refresh = panel.querySelector<HTMLButtonElement>('[data-billing-refresh]');
  const status = panel.querySelector<HTMLElement>('[data-billing-status]');
  const error = panel.querySelector<HTMLElement>('[data-error]');
  const sessionId = returned?.outcome === 'success' ? returned.sessionId : null;
  const query = sessionId ? `?${new URLSearchParams({ session_id: sessionId })}` : '';
  const active = () => dialog.open && panel.isConnected;
  let billing: Billing | null = null;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout>;

  function showBilling() {
    const { createdProjects, projectLimit, paidUntil, priceBaht, checkoutEnabled, checkoutConfirmed } = billing;
    const paid = projectLimit === null;
    current.textContent = paid ? 'แพ็กเกจปัจจุบัน · MeTeam Plus' : 'แพ็กเกจปัจจุบัน · ฟรี';
    expiry.hidden = !paidUntil;
    if (paidUntil) expiry.textContent = `${paid ? 'ใช้ได้ถึง' : 'MeTeam Plus หมดอายุเมื่อ'} ${date.format(new Date(paidUntil))} น.`;
    quota.textContent = paid
      ? `โปรเจกต์ที่สร้าง ${createdProjects} โปรเจกต์ · สร้างเพิ่มได้ไม่จำกัด`
      : `โปรเจกต์ที่สร้าง ${createdProjects} จากโควตา ${projectLimit} โปรเจกต์ รวมทุกพื้นที่ทำงาน`;
    price.textContent = `· ${currency.format(priceBaht)} / ปี`;
    unavailable.hidden = checkoutEnabled;
    checkout.hidden = !checkoutEnabled;
    checkout.textContent = paidUntil ? 'ต่ออายุ 1 ปี' : 'ชำระเงิน 1 ปี';
    details.hidden = false;

    const message = returned?.outcome === 'cancelled' ? 'ยกเลิกการชำระเงินแล้ว'
      : checkoutConfirmed ? 'ยืนยันการชำระเงินแล้ว'
      : sessionId ? 'กำลังรอระบบยืนยันการชำระเงิน กดตรวจสถานะอีกครั้งได้'
      : returned?.outcome === 'success' ? 'ตรวจสอบหมายเลขรายการชำระเงินไม่ได้' : '';
    if (status.textContent !== message) status.textContent = message;
    if (checkoutConfirmed) returned?.clear();
  }

  async function loadBilling(showLoading = true) {
    if (refresh.disabled) return;
    clearTimeout(timer);
    refresh.disabled = true;
    checkout.disabled = true;
    error.textContent = '';
    if (showLoading) setLoadingNotice(dialog, 'กำลังตรวจสถานะแพ็กเกจ…');
    try {
      billing = await api<Billing>('/api/billing' + query);
      if (!active()) return;
      showBilling();
      if (sessionId && !billing.checkoutConfirmed && ++attempts < 6) {
        timer = setTimeout(() => { if (active()) void loadBilling(false); }, 2000);
      }
    } catch (e) {
      if (active()) error.textContent = e instanceof ApiError ? e.message : 'ตรวจสถานะแพ็กเกจไม่ได้ กรุณาลองอีกครั้ง';
    } finally {
      refresh.disabled = false;
      checkout.disabled = !billing?.checkoutEnabled || Boolean(sessionId && !billing?.checkoutConfirmed);
      if (active()) setLoadingNotice(dialog);
    }
  }

  refresh.onclick = () => { void loadBilling(); };
  checkout.onclick = async () => {
    if (checkout.disabled || !billing?.checkoutEnabled) return;
    checkout.disabled = true;
    refresh.disabled = true;
    error.textContent = '';
    setLoadingNotice(dialog, 'กำลังเปิดหน้าชำระเงิน…');
    try {
      const { url } = await api<{ url: string }>('/api/billing/checkout', 'POST', {});
      if (!active()) return;
      const target = new URL(url);
      if (target.protocol !== 'https:' || target.hostname !== 'checkout.stripe.com') throw new Error('Invalid checkout URL');
      location.assign(target);
    } catch (e) {
      if (!active()) return;
      error.textContent = e instanceof ApiError ? e.message : 'เปิดหน้าชำระเงินไม่ได้ กรุณาลองอีกครั้ง';
      checkout.disabled = false;
      refresh.disabled = false;
      setLoadingNotice(dialog);
    }
  };
  void loadBilling();
}
