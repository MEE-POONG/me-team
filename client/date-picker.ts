import { positionFieldPopover } from './dropdown';
import { esc, icon, todayKey } from './ui';

const dateFormat = new Intl.DateTimeFormat('th-TH', {dateStyle: 'medium', timeZone: 'UTC'});
const dayFormat = new Intl.DateTimeFormat('th-TH', {dateStyle: 'full', timeZone: 'UTC'});
const monthFormat = new Intl.DateTimeFormat('th-TH', {month: 'long', year: 'numeric', timeZone: 'UTC'});
const weekdays = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

const fromKey = (value: string) => new Date(`${value}T00:00:00Z`);
const dateKey = (date: Date) => date.toISOString().slice(0, 10);
function addDays(source: Date, days: number) {
  const date = new Date(source);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}
function addMonths(source: Date, months: number) {
  const date = new Date(source);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(date);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(source.getUTCDate(), lastDay.getUTCDate()));
  return date;
}

export function createDatePicker(input: HTMLInputElement, id: string, label: string) {
  const root = document.createElement('span');
  root.className = 'mt-date-picker';
  root.innerHTML = `<button class="mt-date-trigger" type="button" aria-label="${esc(label)}" aria-haspopup="dialog"
      aria-expanded="false" aria-controls="${id}" aria-describedby="${id}-value">
      <span class="mt-date-value" id="${id}-value"></span>${icon('calendar-days', 17)}
    </button>
    <span class="mt-date-popup" id="${id}" role="dialog" aria-label="ปฏิทิน ${esc(label)}" popover="auto">
      <span class="mt-date-head">
        <button type="button" data-month="-1" aria-label="เดือนก่อนหน้า">${icon('chevron-left', 17)}</button>
        <strong aria-live="polite"></strong>
        <button type="button" data-month="1" aria-label="เดือนถัดไป">${icon('chevron-right', 17)}</button>
      </span>
      <span class="mt-date-grid" role="grid" aria-label="วันที่">
        <span role="row">${weekdays.map(day => `<span role="columnheader">${day}</span>`).join('')}</span>
        <span data-calendar-days role="rowgroup"></span>
      </span>
      <span class="mt-date-footer">
        <button type="button" data-clear-date>ล้างวันที่</button>
        <button type="button" data-today>วันนี้</button>
      </span>
    </span>`;
  const trigger = root.querySelector<HTMLButtonElement>('.mt-date-trigger');
  const caption = root.querySelector<HTMLElement>('.mt-date-value');
  const popup = root.querySelector<HTMLElement>('.mt-date-popup');
  const days = popup.querySelector<HTMLElement>('[data-calendar-days]');
  const heading = popup.querySelector<HTMLElement>('strong');
  const clear = popup.querySelector<HTMLButtonElement>('[data-clear-date]');
  const today = popup.querySelector<HTMLButtonElement>('[data-today]');
  const monthButtons = [...popup.querySelectorAll<HTMLButtonElement>('[data-month]')];
  let active = fromKey(todayKey());
  let browsing: AbortController | undefined;
  const isOpen = () => popup.matches(':popover-open');
  const allowed = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(key) && key >= '0001-01-01'
    && (!input.min || key >= input.min) && (!input.max || key <= input.max);

  function render(focusDay = false) {
    const first = new Date(active);
    first.setUTCDate(1);
    const gridStart = addDays(first, -first.getUTCDay());
    const todayValue = todayKey();
    heading.textContent = monthFormat.format(active);
    days.innerHTML = Array.from({length: 6}, (_, week) => `<span role="row">${Array.from({length: 7}, (_, index) => {
      const date = addDays(gridStart, week * 7 + index);
      const key = dateKey(date);
      return `<span role="gridcell" aria-selected="${key === input.value}"><button type="button" data-day="${key}"
        tabindex="${key === dateKey(active) ? 0 : -1}" aria-label="${esc(dayFormat.format(date))}"${key === todayValue ? ' aria-current="date"' : ''}
        ${date.getUTCMonth() !== active.getUTCMonth() ? 'data-outside' : ''}${allowed(key) ? '' : ' disabled'}>${date.getUTCDate()}</button></span>`;
    }).join('')}</span>`).join('');
    monthButtons[0].disabled = Boolean(input.min && dateKey(addDays(first, -1)) < input.min) || first.getUTCFullYear() === 1 && first.getUTCMonth() === 0;
    monthButtons[1].disabled = Boolean(input.max && dateKey(addMonths(first, 1)) > input.max) || first.getUTCFullYear() === 9999 && first.getUTCMonth() === 11;
    today.disabled = !allowed(todayValue);
    clear.disabled = input.required || !input.value;
    if (focusDay) days.querySelector<HTMLElement>('[tabindex="0"]')?.focus({preventScroll: true});
  }

  function position() {
    if (!root.isConnected || !trigger.getClientRects().length) { close(); return; }
    positionFieldPopover(trigger, popup, 292, 390);
  }

  function close(focus = false) {
    browsing?.abort();
    trigger.setAttribute('aria-expanded', 'false');
    if (root.isConnected && isOpen()) popup.hidePopover();
    if (focus) trigger.focus({preventScroll: true});
  }

  function open() {
    const key = input.value || todayKey();
    const start = input.min && key < input.min ? input.min : key;
    active = fromKey(input.max && start > input.max ? input.max : start);
    render();
    popup.showPopover();
    trigger.setAttribute('aria-expanded', 'true');
    position();
    browsing = new AbortController();
    const {signal} = browsing;
    document.addEventListener('scroll', event => {
      if (!event.composedPath().includes(popup)) position();
    }, {capture: true, signal});
    window.addEventListener('resize', position, {signal});
    days.querySelector<HTMLElement>('[tabindex="0"]')?.focus({preventScroll: true});
  }

  function select(key: string) {
    input.value = key;
    close(true);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }

  trigger.onclick = () => { if (isOpen()) close(true); else open(); };
  popup.addEventListener('toggle', () => { if (!isOpen()) close(); });
  monthButtons.forEach(button => {
    button.onclick = () => {
      const moved = dateKey(addMonths(active, Number(button.dataset.month)));
      const next = input.min && moved < input.min ? input.min : moved;
      active = fromKey(input.max && next > input.max ? input.max : next);
      render();
      position();
      if (button.disabled) days.querySelector<HTMLElement>('[tabindex="0"]')?.focus({preventScroll: true});
    };
  });
  today.onclick = () => select(todayKey());
  clear.onclick = () => select('');
  days.onclick = event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-day]');
    if (button && !button.disabled) select(button.dataset.day);
  };
  popup.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!(event.target instanceof HTMLButtonElement) || !event.target.dataset.day) return;
    const source = fromKey(event.target.dataset.day);
    let next: Date;
    switch (event.key) {
      case 'ArrowLeft': next = addDays(source, -1); break;
      case 'ArrowRight': next = addDays(source, 1); break;
      case 'ArrowUp': next = addDays(source, -7); break;
      case 'ArrowDown': next = addDays(source, 7); break;
      case 'Home': next = addDays(source, -source.getUTCDay()); break;
      case 'End': next = addDays(source, 6 - source.getUTCDay()); break;
      case 'PageUp': next = addMonths(source, event.shiftKey ? -12 : -1); break;
      case 'PageDown': next = addMonths(source, event.shiftKey ? 12 : 1); break;
      default: return;
    }
    event.preventDefault();
    if (!allowed(dateKey(next))) return;
    active = next;
    render(true);
    position();
  };

  return {
    root, trigger, close,
    sync() {
      const text = input.value ? dateFormat.format(fromKey(input.value)) : 'เลือกวันที่';
      if (caption.textContent !== text) caption.textContent = text;
      caption.toggleAttribute('data-empty', !input.value);
      trigger.disabled = input.matches(':disabled') || input.readOnly;
      if (trigger.disabled) close();
      if (input.validity.valid) trigger.removeAttribute('aria-invalid');
    },
  };
}
