import { billingPlans, creationLimitText, joinedLimitText, type BillingStatus, type CheckoutPlan } from '../shared/billing-plans';
import type { Workspace } from './types';
import { ApiError, api, contentSkeleton, setLoadingNotice } from './ui';
import { showNotice } from './notice';

export type BillingReturn = {
  outcome: 'success' | 'cancelled';
  sessionId: string | null;
  workspaceId?: string;
  clear: () => void;
};

const currency = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB', minimumFractionDigits: 0 });
const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Bangkok' });
const { free, individual, team } = billingPlans;
const meCoinMethods = 'ชำระเป็นเงินบาทผ่าน MeCoin แนะนำ PromptPay และรองรับบัตร';
const closedNotices = {
  failed: 'ชำระเงินไม่สำเร็จ สามารถเปิด Checkout ใหม่ได้',
  expired: 'รายการชำระเงินหมดอายุ สามารถเปิด Checkout ใหม่ได้',
  cancelled: 'รายการชำระเงินถูกยกเลิก',
  refunded: 'รายการนี้คืนเงินเต็มจำนวนแล้ว ตรวจสิทธิ์ปัจจุบันได้ในหน้าแพ็กเกจ',
};

export const billingMarkup = `<div data-billing-panel>
  <p class="form-help" role="status" data-billing-status></p>
  <div data-billing-loading hidden>${contentSkeleton('กำลังตรวจสถานะแพ็กเกจ…', 'list')}</div>
  <section class="billing-account" data-billing-details hidden>
    <h3 data-billing-current></h3>
    <p class="form-help" data-billing-created></p>
    <p class="form-help" data-billing-joined></p>
    <p class="form-help" data-billing-expiry hidden></p>
  </section>
  <div class="billing-plans">
    <section class="billing-plan">
      <h3>${free.label}</h3>
      <p class="form-help">${creationLimitText('free')}</p>
      <p class="form-help">${joinedLimitText('free')}</p>
    </section>
    <section class="billing-plan">
      <h3>${individual.label} · ${currency.format(individual.priceBaht)} / ปี</h3>
      <p class="form-help">${creationLimitText('individual')}</p>
      <p class="form-help">${joinedLimitText('individual')}</p>
      <p class="form-help" data-mecoin-payment-methods="individual" hidden>${meCoinMethods}</p>
      <button type="button" class="primary billing-checkout" data-checkout="individual" hidden>ซื้อแพ็กเกจรายบุคคล</button>
    </section>
    <section class="billing-plan">
      <h3>${team.label} · ${currency.format(team.priceBaht)} / ปี</h3>
      <p class="form-help">${creationLimitText('team')}</p>
      <p class="form-help">สมาชิกใช้สิทธิ์ทีมในการเข้าร่วมโปรเจกต์ของพื้นที่ แพ็กเกจหมดอายุแล้ว สิทธิ์ทีมที่ใช้เข้าร่วมไปแล้วยังได้รับการยกเว้นโควตาส่วนตัว</p>
      <label class="field billing-team-picker" data-billing-team-picker hidden>พื้นที่ทีม
        <select data-billing-team><option value="">เลือกทีม</option></select>
      </label>
      <p class="form-help" data-team-status></p>
      <p class="form-help" data-team-expiry hidden></p>
      <p class="form-help" data-mecoin-payment-methods="team" hidden>${meCoinMethods}</p>
      <button type="button" class="primary billing-checkout" data-checkout="team" hidden>ซื้อแพ็กเกจทีม</button>
    </section>
  </div>
  <p class="form-help billing-terms">แพ็กเกจชำระครั้งเดียว ใช้ได้ 1 ปี ต่ออายุเมื่อพร้อม</p>
  <p class="form-help" data-checkout-unavailable hidden>ระบบยังไม่เปิดรับชำระเงิน</p>
  <div class="dialog-actions">
    <button type="button" class="secondary" data-billing-refresh>ตรวจสถานะอีกครั้ง</button>
  </div>
</div>`;

export function bindBillingPanel(
  dialog: HTMLDialogElement,
  workspaces: Workspace[],
  currentWorkspaceId: string | undefined,
  returned?: BillingReturn,
) {
  const panel = dialog.querySelector<HTMLElement>('[data-billing-panel]');
  const loading = panel.querySelector<HTMLElement>('[data-billing-loading]');
  const details = panel.querySelector<HTMLElement>('[data-billing-details]');
  const current = panel.querySelector<HTMLElement>('[data-billing-current]');
  const expiry = panel.querySelector<HTMLElement>('[data-billing-expiry]');
  const created = panel.querySelector<HTMLElement>('[data-billing-created]');
  const joined = panel.querySelector<HTMLElement>('[data-billing-joined]');
  const teamPicker = panel.querySelector<HTMLElement>('[data-billing-team-picker]');
  const teamSelect = panel.querySelector<HTMLSelectElement>('[data-billing-team]');
  const teamStatus = panel.querySelector<HTMLElement>('[data-team-status]');
  const teamExpiry = panel.querySelector<HTMLElement>('[data-team-expiry]');
  const individualMethods = panel.querySelector<HTMLElement>('[data-mecoin-payment-methods="individual"]');
  const teamMethods = panel.querySelector<HTMLElement>('[data-mecoin-payment-methods="team"]');
  const unavailable = panel.querySelector<HTMLElement>('[data-checkout-unavailable]');
  const individualCheckout = panel.querySelector<HTMLButtonElement>('[data-checkout="individual"]');
  const teamCheckout = panel.querySelector<HTMLButtonElement>('[data-checkout="team"]');
  const refresh = panel.querySelector<HTMLButtonElement>('[data-billing-refresh]');
  const status = panel.querySelector<HTMLElement>('[data-billing-status]');
  const sessionId = returned?.outcome === 'success' ? returned.sessionId : null;
  const active = () => dialog.open && panel.isConnected;
  let billing: BillingStatus | null = null;
  let lastCheckoutNotice = '';
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout>;

  const teams = workspaces.filter(workspace => workspace.type === 'group');
  for (const workspace of teams) teamSelect.add(new Option(workspace.name, workspace.id));
  const initialTeam = returned?.workspaceId ?? currentWorkspaceId;
  if (teams.some(workspace => workspace.id === initialTeam)) teamSelect.value = initialTeam;
  teamPicker.hidden = !teams.length;

  function awaitingConfirmation(result: BillingStatus | null) {
    return Boolean(sessionId && !result?.checkoutConfirmed && !result?.checkoutWorkspaceMissing && !result?.checkoutClosed);
  }

  function syncActions(busy = false) {
    const disabled = busy || awaitingConfirmation(billing);
    individualCheckout.disabled = disabled || !billing?.checkoutEnabled;
    teamCheckout.disabled = disabled || !billing?.team?.canCheckout;
    refresh.disabled = busy;
    teamSelect.disabled = busy;
  }

  function showBilling(result: BillingStatus) {
    const { plan, createdProjects, projectLimit, joinedProjects, joinedLimit, paidUntil, checkoutEnabled,
      checkoutProvider, checkoutConfirmed, checkoutWorkspaceMissing, checkoutClosed } = result;
    const selectedTeam = result.team;
    const projectLabel = billingPlans[plan].excludesCompleted ? 'โปรเจกต์ของบัญชีที่ยังไม่เสร็จ' : 'โปรเจกต์ที่สร้างด้วยโควตาบัญชี';
    current.textContent = `แพ็กเกจบัญชี · ${billingPlans[plan].label}`;
    created.textContent = projectLimit === null
      ? `${projectLabel} ${createdProjects} โปรเจกต์ · สร้างเพิ่มได้ไม่จำกัด`
      : `${projectLabel} ${createdProjects} จาก ${projectLimit} โปรเจกต์`;
    joined.textContent = joinedLimit === null
      ? `เข้าร่วมด้วยสิทธิ์บัญชี ${joinedProjects} โปรเจกต์ · เข้าร่วมเพิ่มได้ไม่จำกัด`
      : `ใช้โควตาเข้าร่วมส่วนตัว ${joinedProjects} จาก ${joinedLimit} โปรเจกต์`;
    expiry.hidden = !paidUntil;
    if (paidUntil) expiry.textContent = `ใช้ได้ถึง ${date.format(new Date(paidUntil))} น.`;
    details.hidden = false;

    if (selectedTeam?.lifetime || selectedTeam?.paidUntil) {
      teamStatus.textContent = `โปรเจกต์ที่ยังไม่เสร็จ ${selectedTeam.createdProjects} จาก ${selectedTeam.projectLimit} โปรเจกต์`;
    } else if (selectedTeam) {
      teamStatus.textContent = 'ทีมนี้ยังไม่ได้ใช้แพ็กเกจทีม';
    } else {
      teamStatus.textContent = teams.length ? '' : 'สร้างทีมก่อนซื้อแพ็กเกจทีม';
    }
    teamExpiry.hidden = !selectedTeam?.lifetime && !selectedTeam?.paidUntil;
    if (selectedTeam?.lifetime) teamExpiry.textContent = 'Pro ถาวร · ไม่มีวันหมดอายุ';
    else if (selectedTeam?.paidUntil) teamExpiry.textContent = `ใช้ได้ถึง ${date.format(new Date(selectedTeam.paidUntil))} น.`;
    if (checkoutEnabled && selectedTeam && !selectedTeam.lifetime && !selectedTeam.canCheckout) {
      teamStatus.textContent += ' · เจ้าของทีมเป็นผู้จัดการแพ็กเกจ';
    }
    unavailable.hidden = checkoutEnabled || Boolean(selectedTeam?.canCheckout);
    individualMethods.hidden = checkoutProvider !== 'mecoin' || plan === 'legacy_plus';
    teamMethods.hidden = selectedTeam?.checkoutProvider !== 'mecoin';
    individualCheckout.hidden = !checkoutEnabled || plan === 'legacy_plus';
    individualCheckout.textContent = plan === 'individual' ? 'ต่ออายุแพ็กเกจรายบุคคล' : 'ซื้อแพ็กเกจรายบุคคล';
    teamCheckout.hidden = !selectedTeam?.canCheckout;
    teamCheckout.textContent = selectedTeam?.paidUntil ? 'ต่ออายุแพ็กเกจทีม' : 'ซื้อแพ็กเกจทีม';

    const cancelledReturn = returned?.outcome === 'cancelled';
    const notice = cancelledReturn ? 'ออกจากหน้าชำระเงินแล้ว'
      : checkoutWorkspaceMissing ? 'ยืนยันการชำระเงินแล้ว แต่พื้นที่ทีมถูกลบ กรุณาติดต่อทีมพัฒนา'
      : checkoutConfirmed ? 'ยืนยันการชำระเงินแล้ว'
      : checkoutClosed ? closedNotices[checkoutClosed]
      : !sessionId && returned?.outcome === 'success' ? 'ตรวจสอบหมายเลขรายการชำระเงินไม่ได้' : '';
    const pending = !notice && sessionId ? 'กำลังรอระบบยืนยันการชำระเงิน กดตรวจสถานะอีกครั้งได้' : '';
    if (status.textContent !== pending) status.textContent = pending;
    if (checkoutConfirmed || checkoutWorkspaceMissing || checkoutClosed || cancelledReturn) returned?.clear();
    if (notice === lastCheckoutNotice) return '';
    lastCheckoutNotice = notice;
    return notice;
  }

  async function loadBilling(showLoading = true) {
    if (refresh.disabled) return;
    clearTimeout(timer);
    syncActions(true);
    if (showLoading) {
      if (details.hidden) loading.hidden = false;
      else setLoadingNotice(dialog, 'กำลังตรวจสถานะแพ็กเกจ…');
    }
    const query = new URLSearchParams();
    if (teamSelect.value) query.set('workspace_id', teamSelect.value);
    if (sessionId) query.set('session_id', sessionId);
    let notice = '';
    try {
      const result = await api<BillingStatus>(query.size ? '/api/billing?' + query : '/api/billing');
      if (!active()) return;
      billing = result;
      notice = showBilling(result);
      if (awaitingConfirmation(result) && ++attempts < 6) {
        timer = setTimeout(() => { if (active()) void loadBilling(false); }, 2000);
      }
    } catch (e) {
      billing = null;
      if (active()) {
        status.textContent = '';
        notice = e instanceof ApiError ? e.message : 'ตรวจสถานะแพ็กเกจไม่ได้ กรุณาลองอีกครั้ง';
      }
    } finally {
      syncActions();
      loading.hidden = true;
      if (active()) setLoadingNotice(dialog);
    }
    if (notice && active()) {
      if (!dialog.contains(document.activeElement)) refresh.focus({ preventScroll: true });
      showNotice(notice);
    }
  }

  async function checkout(button: HTMLButtonElement, plan: CheckoutPlan) {
    const allowed = plan === 'team' ? billing?.team?.canCheckout : billing?.checkoutEnabled;
    if (button.disabled || !allowed) return;
    clearTimeout(timer);
    syncActions(true);
    setLoadingNotice(dialog, 'กำลังเปิดหน้าชำระเงิน…');
    const payload = plan === 'team' ? { plan, workspaceId: billing.team?.workspaceId } : { plan };
    try {
      const { url } = await api<{ url: string }>('/api/billing/checkout', 'POST', payload);
      if (!active()) return;
      const target = new URL(url);
      if (target.protocol !== 'https:' || target.hostname !== 'checkout.stripe.com') throw new Error('Invalid checkout URL');
      location.assign(target);
    } catch (e) {
      if (!active()) return;
      syncActions();
      setLoadingNotice(dialog);
      if (!dialog.contains(document.activeElement)) button.focus({ preventScroll: true });
      showNotice(e instanceof ApiError ? e.message : 'เปิดหน้าชำระเงินไม่ได้ กรุณาลองอีกครั้ง');
    }
  }

  refresh.onclick = () => { void loadBilling(); };
  teamSelect.onchange = () => {
    teamStatus.textContent = '';
    teamExpiry.hidden = true;
    teamCheckout.hidden = true;
    teamMethods.hidden = true;
    void loadBilling();
  };
  individualCheckout.onclick = () => { void checkout(individualCheckout, 'individual'); };
  teamCheckout.onclick = () => { void checkout(teamCheckout, 'team'); };
  dialog.addEventListener('close', () => clearTimeout(timer), { once: true });
  void loadBilling();
}
