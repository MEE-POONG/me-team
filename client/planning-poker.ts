import { isPokerVote, isStoryPoints, pokerDeck, storyPointValues, type PlanningPoker, type PokerAction, type PokerVote, type StoryPoints } from '../shared/planning-poker';
import { expectedAccountConflictCode } from '../shared/request-account';
import { ApiError, apiForAccount, contentSkeleton, esc, icon } from './ui';

type Options = {
  taskId: string;
  accountId: string;
  title: string;
  storyPoints?: StoryPoints;
  onEstimate: (points: StoryPoints) => void;
  onAccessError: (error: ApiError) => void;
  onClose: () => void;
};

const statuses = { voting: 'กำลังโหวต', revealed: 'เปิดผลแล้ว', finalized: 'บันทึกคะแนนแล้ว' };

function deck(values: readonly PokerVote[], selected: PokerVote | null, choose: 'vote' | 'pick') {
  return `<div class="poker-deck" role="group" aria-label="${choose === 'vote' ? 'เลือกไพ่โหวต' : 'เลือกคะแนนสุดท้าย'}">
    ${values.map(value => `<button type="button" class="poker-card" data-poker="${choose}" data-value="${value}"
      aria-label="${value === '?' ? 'ยังประเมินไม่ได้' : `${value} คะแนน`}" aria-pressed="${value === selected}">${value}</button>`).join('')}
  </div>`;
}

function roundMarkup(state: PlanningPoker, selected: StoryPoints | null) {
  const { round, canVote, canManage } = state;
  if (!round) return `<p class="poker-empty">ยังไม่มีรอบโหวต${canManage ? '' : ' กรุณารอผู้ดูแลงานเปิดรอบ'}</p>
    ${canManage ? '<div class="poker-actions"><button class="td-btn td-btn-primary" type="button" data-poker="start">เริ่มรอบโหวต</button></div>' : ''}`;

  const heading = `<div class="poker-round"><span class="poker-phase">${statuses[round.status]}</span><span>โหวตแล้ว ${round.voteCount} คน</span></div>`;
  if (round.status === 'voting') {
    return `${heading}<p>${canVote ? 'เลือกไพ่ของคุณ คะแนนของคนอื่นจะแสดงหลังเปิดผล' : 'คะแนนจะแสดงหลังผู้ดูแลงานเปิดผล'}</p>
      ${canVote ? deck(pokerDeck, round.myVote, 'vote') : ''}
      ${canManage ? `<div class="poker-actions"><button type="button" class="td-btn td-btn-primary" data-poker="reveal"${round.voteCount ? '' : ' disabled'}>${icon('eye', 16)} เปิดผลโหวต</button></div>` : ''}`;
  }

  const tally = `<dl class="poker-results" aria-label="ผลโหวตรวม">${round.results?.map(({ value, count }) => `<div>
    <dt aria-label="${value === '?' ? 'ยังประเมินไม่ได้' : `${value} คะแนน`}">${value}</dt><dd>${count} เสียง</dd></div>`).join('')}</dl>`;
  if (round.status === 'finalized') {
    return `${heading}${tally}
      ${canManage ? '<div class="poker-actions"><button type="button" class="td-btn td-btn-secondary" data-poker="start">เริ่มรอบใหม่</button></div>' : ''}`;
  }
  return `${heading}${tally}${canManage ? `<div class="poker-finalize"><h3>เลือก Story Points ที่ทีมตกลง</h3>${deck(storyPointValues, selected, 'pick')}</div>
    <div class="poker-actions"><button type="button" class="td-btn td-btn-secondary" data-poker="start">โหวตใหม่</button>
    <button type="button" class="td-btn td-btn-primary" data-poker="finalize"${selected === null ? ' disabled' : ''}>บันทึก Story Points</button></div>`
    : '<p class="poker-empty">รอผู้ดูแลงานยืนยันคะแนน</p>'}`;
}

export function openPlanningPoker(options: Options) {
  const request = apiForAccount(options.accountId);
  const endpoint = `/api/tasks/${encodeURIComponent(options.taskId)}/planning-poker`;
  const dialog = document.createElement('dialog');
  dialog.className = 'td-dialog poker-dialog';
  dialog.setAttribute('aria-labelledby', 'poker-title');
  dialog.innerHTML = `<header class="td-top"><div class="poker-heading"><span>${icon('layers', 22)}</span><div>
    <h2 id="poker-title">Planning Poker</h2><p>${esc(options.title)}</p></div></div>
    <button type="button" class="td-icon-btn" data-poker="close" aria-label="ปิด Planning Poker" autofocus>${icon('x', 18)}</button></header>
    <div class="td-scroll poker-body">
      <div class="poker-estimate"><span>Story Points ของงาน</span><strong data-poker-estimate></strong></div>
      <div data-poker-round tabindex="-1">${contentSkeleton('กำลังโหลดรอบโหวต…', 'form')}</div>
      <p class="poker-error" data-poker-error role="alert"></p>
    </div>`;
  const body = dialog.querySelector<HTMLElement>('[data-poker-round]')!;
  const estimate = dialog.querySelector<HTMLElement>('[data-poker-estimate]')!;
  const error = dialog.querySelector<HTMLElement>('[data-poker-error]')!;
  const listeners = new AbortController();
  let state: PlanningPoker | undefined;
  let selected: StoryPoints | null = null;
  let points = options.storyPoints ?? null;
  let reading = false;
  let saving = false;
  let epoch = 0;
  let readError = '';
  let actionError = '';
  estimate.textContent = points === null ? 'ยังไม่ระบุ' : String(points);

  function render() {
    const focused = document.activeElement instanceof HTMLButtonElement && body.contains(document.activeElement)
      ? document.activeElement.dataset : undefined;
    body.innerHTML = state ? roundMarkup(state, selected)
      : '<button type="button" class="td-btn td-btn-secondary" data-poker="retry">ลองโหลดอีกครั้ง</button>';
    if (focused) {
      const next = [...body.querySelectorAll<HTMLButtonElement>('button')].find(button =>
        !button.disabled && button.dataset.poker === focused.poker && button.dataset.value === focused.value);
      (next ?? body).focus({ preventScroll: true });
    }
  }

  function report() {
    const message = actionError || readError;
    if (error.textContent !== message) error.textContent = message;
  }

  function apply(next: PlanningPoker, finalized = false) {
    if (state?.round?.id !== next.round?.id) selected = null;
    const changed = JSON.stringify(state) !== JSON.stringify(next);
    state = next;
    estimate.textContent = next.storyPoints === null ? 'ยังไม่ระบุ' : String(next.storyPoints);
    if (next.storyPoints !== null && (points !== next.storyPoints || finalized)) options.onEstimate(next.storyPoints);
    points = next.storyPoints;
    if (changed) render();
  }

  function accessError(failure: unknown) {
    if (!(failure instanceof ApiError) || (failure.status !== 401 && failure.status !== 404 && failure.code !== expectedAccountConflictCode)) return false;
    dialog.close();
    options.onAccessError(failure);
    return true;
  }

  async function refresh() {
    if (reading || saving || !dialog.open || document.hidden) return;
    const requestEpoch = ++epoch;
    reading = true;
    try {
      const next = await request<PlanningPoker>(endpoint);
      if (dialog.open && requestEpoch === epoch) { readError = ''; apply(next); report(); }
    } catch (failure) {
      if (dialog.open && requestEpoch === epoch && !accessError(failure)) {
        readError = failure instanceof Error ? failure.message : 'โหลดรอบโหวตไม่ได้';
        if (!state) render();
        report();
      }
    } finally { reading = false; }
  }

  async function send(payload: PokerAction) {
    saving = true;
    ++epoch;
    actionError = '';
    report();
    body.setAttribute('aria-busy', 'true');
    let reload = false;
    try {
      const next = await request<PlanningPoker>(endpoint, 'POST', payload);
      if (dialog.open) { readError = ''; apply(next, payload.action === 'finalize'); }
    } catch (failure) {
      if (dialog.open && !accessError(failure)) {
        actionError = failure instanceof Error ? failure.message : 'บันทึกการโหวตไม่ได้';
        reload = failure instanceof ApiError && (failure.status === 409 || failure.status === 403);
      }
    } finally {
      saving = false;
      body.removeAttribute('aria-busy');
      report();
      if (reload) void refresh();
    }
  }

  dialog.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-poker]');
    if (!button) return;
    const action = button.dataset.poker;
    if (action === 'close') { dialog.close(); return; }
    if (action === 'retry') { void refresh(); return; }
    if (!state || saving) return;
    const roundId = state.round?.id ?? null;
    if (action === 'start' || action === 'reveal') { void send({ action, roundId }); return; }
    if (action === 'finalize' && selected !== null) { void send({ action, roundId, value: selected }); return; }
    const value = button.dataset.value === '?' ? '?' : Number(button.dataset.value);
    if (action === 'vote' && isPokerVote(value)) void send({ action, roundId, value });
    else if (action === 'pick' && isStoryPoints(value)) { selected = value; render(); }
  });

  const timer = window.setInterval(refresh, 4500);
  document.addEventListener('visibilitychange', refresh, { signal: listeners.signal });
  document.addEventListener('planning-poker-changed',refresh,{signal:listeners.signal});
  dialog.addEventListener('close', () => {
    clearInterval(timer);
    listeners.abort();
    dialog.remove();
    options.onClose();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  void refresh();
  return () => { if (dialog.open) dialog.close(); };
}
