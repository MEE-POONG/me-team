import { activeBillingExpiry, billingPlans, checkoutPlanBenefits, checkoutTermText, type BillingStatus, type CheckoutPlan } from '../shared/billing-plans';
import type { Workspace } from './types';
import { ApiError, api, contentSkeleton, esc, icon, setLoadingNotice } from './ui';

export type BillingReturn = {
  outcome: 'success' | 'cancelled';
  sessionId: string | null;
  workspaceId?: string;
  clear: () => void;
};

const currency = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB', minimumFractionDigits: 0 });
const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Bangkok' });
const plans: readonly CheckoutPlan[] = ['individual', 'team'];
const planAudience = { individual: 'สิทธิ์สำหรับบัญชีของคุณ', team: 'สิทธิ์ร่วมกันสำหรับสมาชิกในพื้นที่ทีม' };
const closedNotices = {
  failed: 'ชำระเงินไม่สำเร็จ สามารถเปิด Checkout ใหม่ได้',
  expired: 'รายการชำระเงินหมดอายุ สามารถเปิด Checkout ใหม่ได้',
  cancelled: 'รายการชำระเงินถูกยกเลิก',
  refunded: 'รายการนี้คืนเงินเต็มจำนวนแล้ว ตรวจสิทธิ์ปัจจุบันได้ในหน้าแพ็กเกจ',
};

export function workspacePackageLabel(workspace: Workspace) {
  const subscription = workspace.subscription;
  if (!subscription) return '';
  if (subscription.plan === 'team_lifetime') return 'Pro ถาวร';
  if (!activeBillingExpiry(subscription.paidUntil)) return '';
  const label = billingPlans[subscription.plan].label;
  return subscription.plan === 'legacy_plus' ? label : `แพ็กเกจ${label}`;
}

export function workspacePackageBadge(label: string) {
  return label ? `<span class="workspace-package-badge">${icon('circle-check', 13)}${esc(label)}</span>` : '';
}

export const billingMarkup = `<div data-billing-panel>
  <section class="billing-account" aria-label="แพ็กเกจปัจจุบัน">
    <div class="billing-account-head">
      <h3>แพ็กเกจบัญชีปัจจุบัน</h3>
      <button type="button" class="secondary billing-refresh" data-billing-refresh>${icon('refresh-cw', 15)}ตรวจสถานะ</button>
    </div>
    <div data-billing-loading hidden>${contentSkeleton('กำลังตรวจสถานะแพ็กเกจ…', 'text')}</div>
    <div class="billing-account-details" data-billing-details hidden>
      <div class="billing-account-name">
        <strong data-billing-current></strong>
        <p data-billing-expiry hidden></p>
      </div>
      <dl class="billing-usage">
        <div><dt>โปรเจกต์ที่สร้าง</dt><dd data-billing-created></dd></div>
        <div><dt>โปรเจกต์ที่เข้าร่วม</dt><dd data-billing-joined></dd></div>
      </dl>
    </div>
    <p class="billing-status" role="status" data-billing-status></p>
  </section>
  <fieldset class="billing-options">
    <legend>เลือกแพ็กเกจ</legend>
    <div class="billing-plans">${plans.map(plan => {
      const { label, priceBaht } = billingPlans[plan];
      return `<label class="billing-plan">
        <span class="billing-plan-name" id="billing-plan-${plan}"><span>${icon(plan === 'team' ? 'users' : 'user', 17)}</span>${label}</span>
        <input type="radio" name="billing-plan" value="${plan}" aria-labelledby="billing-plan-${plan}" aria-describedby="billing-price-${plan} billing-benefits-${plan}">
        <span class="billing-plan-audience">${planAudience[plan]}</span>
        <span class="billing-plan-price" id="billing-price-${plan}"><strong>${currency.format(priceBaht)}</strong> / 1 ปี</span>
        <span class="billing-plan-benefits" id="billing-benefits-${plan}">
          ${checkoutPlanBenefits(plan).map(benefit => `<span>${icon('check', 15)}<span>${benefit}</span></span>`).join('')}
        </span>
      </label>`;
    }).join('')}</div>
  </fieldset>
  <div class="billing-review">
    <section class="billing-recipient" aria-label="พื้นที่รับสิทธิ์">
      <label class="field">พื้นที่ทำงานที่จะรับแพ็กเกจ
        <select data-billing-workspace required disabled><option value="">เลือกพื้นที่ทำงาน</option></select>
      </label>
      <p class="form-help" data-billing-individual hidden>สิทธิ์รายบุคคลใช้กับบัญชี MeTeam ของคุณ</p>
      <div class="billing-team-status" data-billing-team-details hidden>
        <p class="form-help" data-team-status role="status"></p>
        <p class="form-help" data-team-expiry hidden></p>
        <p class="form-help">เมื่อแพ็กเกจหมดอายุ สมาชิกยังเข้าถึงโปรเจกต์ที่เข้าร่วมไปแล้วด้วยสิทธิ์ทีมได้</p>
      </div>
    </section>
    <section class="billing-summary" aria-label="สรุปรายการชำระเงิน">
      <div class="billing-summary-top">
        <div><h3>สรุปยอดชำระ</h3><p data-billing-purchase-name hidden></p><small data-billing-destination hidden></small></div>
        <strong class="billing-total" data-billing-price>—</strong>
      </div>
      <p class="form-help billing-terms">${icon('calendar-check', 16)}<span>${checkoutTermText}</span></p>
      <p class="form-help billing-terms" data-mecoin-payment-methods hidden>${icon('lock-keyhole', 16)}<span>MeCoin รองรับพร้อมเพย์และบัตร</span></p>
      <p class="billing-unavailable" role="status" data-checkout-unavailable hidden></p>
      <p class="form-error" role="alert" data-checkout-error></p>
      <button type="button" class="primary billing-checkout" data-checkout disabled>ไปชำระเงิน</button>
    </section>
  </div>
</div>`;

export function bindBillingPanel(
  dialog: HTMLDialogElement,
  workspaces: Workspace[],
  returned?: BillingReturn,
  onConfirmed?: () => void,
) {
  const panel = dialog.querySelector<HTMLElement>('[data-billing-panel]');
  const loading = panel.querySelector<HTMLElement>('[data-billing-loading]');
  const details = panel.querySelector<HTMLElement>('[data-billing-details]');
  const current = panel.querySelector<HTMLElement>('[data-billing-current]');
  const expiry = panel.querySelector<HTMLElement>('[data-billing-expiry]');
  const created = panel.querySelector<HTMLElement>('[data-billing-created]');
  const joined = panel.querySelector<HTMLElement>('[data-billing-joined]');
  const workspaceSelect = panel.querySelector<HTMLSelectElement>('[data-billing-workspace]');
  const teamStatus = panel.querySelector<HTMLElement>('[data-team-status]');
  const teamExpiry = panel.querySelector<HTMLElement>('[data-team-expiry]');
  const individualDetails = panel.querySelector<HTMLElement>('[data-billing-individual]');
  const teamDetails = panel.querySelector<HTMLElement>('[data-billing-team-details]');
  const planOptions = panel.querySelectorAll<HTMLInputElement>('input[name="billing-plan"]');
  const purchaseName = panel.querySelector<HTMLElement>('[data-billing-purchase-name]');
  const destination = panel.querySelector<HTMLElement>('[data-billing-destination]');
  const price = panel.querySelector<HTMLElement>('[data-billing-price]');
  const meCoinMethods = panel.querySelector<HTMLElement>('[data-mecoin-payment-methods]');
  const unavailable = panel.querySelector<HTMLElement>('[data-checkout-unavailable]');
  const checkoutError = panel.querySelector<HTMLElement>('[data-checkout-error]');
  const checkoutButton = panel.querySelector<HTMLButtonElement>('[data-checkout]');
  const refresh = panel.querySelector<HTMLButtonElement>('[data-billing-refresh]');
  const status = panel.querySelector<HTMLElement>('[data-billing-status]');
  const sessionId = returned?.outcome === 'success' ? returned.sessionId : null;
  const active = () => dialog.open && panel.isConnected;
  let billing: BillingStatus | null = null;
  let attempts = 0;
  let confirmed = false;
  let timer: ReturnType<typeof setTimeout>;

  const planWorkspaces = {
    individual:workspaces.filter(workspace => workspace.type === 'personal'),
    team:workspaces.filter(workspace => workspace.type === 'group'),
  };
  let selectedPlan: CheckoutPlan | undefined;

  function selectedWorkspace() {
    return selectedPlan && planWorkspaces[selectedPlan].find(workspace => workspace.id === workspaceSelect.value);
  }

  function awaitingConfirmation(result: BillingStatus | null) {
    return Boolean(sessionId && !result?.checkoutConfirmed && !result?.checkoutWorkspaceMissing && !result?.checkoutClosed);
  }

  function selectedTeamBilling() {
    return selectedPlan === 'team' && billing?.team?.workspaceId === workspaceSelect.value ? billing.team : undefined;
  }

  function syncActions(busy = false) {
    const forTeam = selectedPlan === 'team';
    const workspace = selectedWorkspace();
    const selectedTeam = selectedTeamBilling();
    const plan = selectedPlan && billingPlans[selectedPlan];
    const allowed = Boolean(workspace && (forTeam ? selectedTeam?.canCheckout : billing?.checkoutEnabled && billing.plan !== 'legacy_plus'));
    const meCoin = (forTeam ? selectedTeam?.checkoutProvider : billing?.checkoutProvider) === 'mecoin';
    const renewing = forTeam ? Boolean(selectedTeam?.paidUntil) : billing?.plan === 'individual';
    individualDetails.hidden = selectedPlan !== 'individual';
    teamDetails.hidden = !forTeam;
    purchaseName.hidden = !plan;
    purchaseName.textContent = plan ? `MeTeam ${plan.label} · 1 ปี` : '';
    destination.textContent = workspace?.name ?? '';
    destination.hidden = !workspace;
    price.textContent = plan ? currency.format(plan.priceBaht) : '—';
    meCoinMethods.hidden = !allowed || !meCoin;
    checkoutButton.textContent = selectedPlan
      ? `${renewing ? 'ต่ออายุ' : 'ซื้อแพ็กเกจ'}${meCoin && allowed ? 'ผ่าน MeCoin' : ''}`
      : 'ไปชำระเงิน';
    checkoutButton.disabled = busy || awaitingConfirmation(billing) || !allowed;
    refresh.disabled = busy;
    workspaceSelect.disabled = busy || !selectedPlan || !planWorkspaces[selectedPlan].length;

    teamStatus.textContent = selectedTeam?.lifetime || selectedTeam?.paidUntil
      ? `โปรเจกต์ที่ยังไม่เสร็จ ${selectedTeam.createdProjects} จาก ${selectedTeam.projectLimit} โปรเจกต์`
      : selectedTeam ? 'ทีมนี้ยังไม่ได้ใช้แพ็กเกจทีม' : '';
    teamExpiry.hidden = !selectedTeam?.lifetime && !selectedTeam?.paidUntil;
    teamExpiry.textContent = selectedTeam?.lifetime ? 'Pro ถาวร · ไม่มีวันหมดอายุ'
      : selectedTeam?.paidUntil ? `ใช้ได้ถึง ${date.format(new Date(selectedTeam.paidUntil))} น.` : '';

    let message = '';
    if (!selectedPlan) message = 'เลือกแพ็กเกจก่อนดำเนินการ';
    else if (forTeam && !planWorkspaces.team.length) message = 'สร้างพื้นที่ทีมก่อนซื้อแพ็กเกจทีม';
    else if (!forTeam && !planWorkspaces.individual.length) message = 'ไม่พบพื้นที่ทำงานส่วนตัวของบัญชี';
    else if (!workspace) message = 'เลือกพื้นที่ทำงานที่จะรับแพ็กเกจ';
    else if (busy && !billing) message = 'กำลังตรวจสอบสิทธิ์ซื้อแพ็กเกจ…';
    else if (forTeam && selectedTeam?.lifetime) message = 'ทีมนี้มีสิทธิ์ Pro ถาวรแล้ว';
    else if (forTeam && workspace?.role !== 'owner') message = 'เจ้าของพื้นที่ทีมเป็นผู้ซื้อและต่ออายุแพ็กเกจทีมได้';
    else if (!forTeam && billing?.plan === 'legacy_plus') message = 'ซื้อแพ็กเกจรายบุคคลได้เมื่อสิทธิ์ MeTeam Plus เดิมหมดอายุ';
    else if (!busy && billing && !allowed) message = forTeam ? 'พื้นที่ทีมนี้ยังเปิดหน้าชำระเงินไม่ได้' : 'บัญชีนี้ยังเปิดหน้าชำระเงินไม่ได้';
    unavailable.textContent = message;
    unavailable.hidden = !message;
  }

  function showBilling(result: BillingStatus) {
    const { plan, createdProjects, projectLimit, joinedProjects, joinedLimit, paidUntil,
      checkoutConfirmed, checkoutWorkspaceMissing, checkoutClosed } = result;
    const projectUnit = billingPlans[plan].excludesCompleted ? 'โปรเจกต์ที่ยังไม่เสร็จ' : 'โปรเจกต์';
    current.textContent = billingPlans[plan].label;
    created.textContent = projectLimit === null
      ? `${createdProjects} โปรเจกต์ · สร้างได้ไม่จำกัด`
      : `${createdProjects} จาก ${projectLimit} ${projectUnit}`;
    joined.textContent = joinedLimit === null
      ? `${joinedProjects} โปรเจกต์ · เข้าร่วมได้ไม่จำกัด`
      : `${joinedProjects} จาก ${joinedLimit} โปรเจกต์`;
    expiry.hidden = !paidUntil;
    if (paidUntil) expiry.textContent = `ใช้ได้ถึง ${date.format(new Date(paidUntil))} น.`;
    details.hidden = false;

    const cancelledReturn = returned?.outcome === 'cancelled';
    const notice = cancelledReturn ? 'ออกจากหน้าชำระเงินแล้ว'
      : checkoutWorkspaceMissing ? 'ยืนยันการชำระเงินแล้ว แต่พื้นที่ทีมถูกลบ กรุณาติดต่อทีมพัฒนา'
      : checkoutConfirmed ? 'ยืนยันการชำระเงินแล้ว'
      : checkoutClosed ? closedNotices[checkoutClosed]
      : !sessionId && returned?.outcome === 'success' ? 'ตรวจสอบหมายเลขรายการชำระเงินไม่ได้' : '';
    const pending = !notice && sessionId ? 'กำลังรอระบบยืนยันการชำระเงิน กดตรวจสถานะอีกครั้งได้' : '';
    if (status.textContent !== (notice || pending)) status.textContent = notice || pending;
    status.toggleAttribute('data-confirmed', Boolean(checkoutConfirmed && !checkoutWorkspaceMissing && !cancelledReturn));
    if (checkoutConfirmed && !confirmed && !checkoutWorkspaceMissing) {
      confirmed = true;
      onConfirmed?.();
    }
    if (checkoutConfirmed || checkoutWorkspaceMissing || checkoutClosed || cancelledReturn) returned?.clear();
  }

  async function loadBilling(showLoading = true) {
    if (refresh.disabled) return;
    clearTimeout(timer);
    syncActions(true);
    if (showLoading) {
      checkoutError.textContent = '';
      if (details.hidden) loading.hidden = false;
      else setLoadingNotice(dialog, 'กำลังตรวจสถานะแพ็กเกจ…');
    }
    const query = new URLSearchParams();
    const workspaceId = (selectedPlan === 'team' ? selectedWorkspace()?.id : undefined) ?? (sessionId ? returned?.workspaceId : undefined);
    if (workspaceId) query.set('workspace_id', workspaceId);
    if (sessionId) query.set('session_id', sessionId);
    try {
      const result = await api<BillingStatus>(query.size ? '/api/billing?' + query : '/api/billing');
      if (!active()) return;
      billing = result;
      showBilling(result);
      if (awaitingConfirmation(result) && ++attempts < 6) {
        timer = setTimeout(() => { if (active()) void loadBilling(false); }, 2000);
      }
    } catch (e) {
      billing = null;
      if (active()) {
        status.removeAttribute('data-confirmed');
        status.textContent = e instanceof ApiError ? e.message : 'ตรวจสถานะแพ็กเกจไม่ได้ กรุณาลองอีกครั้ง';
      }
    } finally {
      syncActions();
      loading.hidden = true;
      if (active()) setLoadingNotice(dialog);
    }
  }

  async function checkout() {
    const workspace = selectedWorkspace();
    if (checkoutButton.disabled || !workspace) return;
    clearTimeout(timer);
    const payload = selectedPlan === 'team' ? { plan:'team', workspaceId:workspace.id } : { plan:'individual' };
    syncActions(true);
    checkoutError.textContent = '';
    for (const option of planOptions) option.disabled = true;
    setLoadingNotice(dialog, 'กำลังเปิดหน้าชำระเงิน…');
    try {
      const { url } = await api<{ url: string }>('/api/billing/checkout', 'POST', payload);
      if (!active()) return;
      const target = new URL(url);
      if (target.origin !== 'https://checkout.stripe.com' || target.username || target.password) throw new Error('Invalid checkout URL');
      location.assign(target);
    } catch (e) {
      if (!active()) return;
      syncActions();
      for (const option of planOptions) option.disabled = false;
      setLoadingNotice(dialog);
      if (!dialog.contains(document.activeElement)) checkoutButton.focus({ preventScroll: true });
      checkoutError.textContent = e instanceof ApiError ? e.message : 'เปิดหน้าชำระเงินไม่ได้ กรุณาลองอีกครั้ง';
    }
  }

  refresh.onclick = () => { void loadBilling(); };
  workspaceSelect.onchange = () => { void loadBilling(); };
  for (const option of planOptions) option.onchange = () => {
    if (!option.checked) return;
    selectedPlan = option.value === 'team' ? 'team' : 'individual';
    workspaceSelect.replaceChildren(new Option('เลือกพื้นที่ทำงาน', '', true, true),
      ...planWorkspaces[selectedPlan].map(workspace => new Option(workspace.name, workspace.id)));
    checkoutError.textContent = '';
    syncActions(refresh.disabled);
  };
  checkoutButton.onclick = () => { void checkout(); };
  dialog.addEventListener('close', () => clearTimeout(timer), { once: true });
  void loadBilling();
}
