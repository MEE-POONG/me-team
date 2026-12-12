import type { Person } from './types';
import { avatar, esc } from './ui';
import { positionFieldPopover } from './dropdown';

let sequence = 0;

export function personPicker(label: string, allowIdentifier = false) {
  const listId = `person-options-${++sequence}`;
  return `<div class="person-picker" data-person-picker>
    <label class="field">${label}<input type="text" ${allowIdentifier ? 'name="identifier" maxlength="254"' : ''} data-person-search required
      role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${listId}"
      autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <input type="hidden" name="${allowIdentifier ? 'recipientId' : 'userId'}">
    <ul class="person-picker-options" id="${listId}" role="listbox" aria-label="${esc(label)}" popover="manual" hidden></ul>
    <p class="form-help person-picker-empty" role="status"></p>
  </div>`;
}

export function bindPersonPicker(root: HTMLElement, people: Person[], allowIdentifier = false) {
  const input = root.querySelector<HTMLInputElement>('[data-person-search]');
  const selected = root.querySelector<HTMLInputElement>('input[type="hidden"]');
  const list = root.querySelector<HTMLUListElement>('ul');
  const status = root.querySelector('[role="status"]');
  let candidates = people;
  let matches: Person[] = [];
  let active = -1;
  let placement: AbortController | undefined;
  const supportsPopover = typeof list.showPopover === 'function';

  function close() {
    placement?.abort();
    placement = undefined;
    if (supportsPopover && list.matches(':popover-open')) list.hidePopover();
    active = -1;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function position() {
    if (!input.isConnected || !input.getClientRects().length) return close();
    positionFieldPopover(input, list, 0, Math.min(175, document.documentElement.clientHeight * 0.27));
  }
  function validate() {
    input.setCustomValidity(input.value && !selected.value && !allowIdentifier ? 'เลือกสมาชิกจากรายการ' : '');
  }
  function open() {
    const query = selected.value ? '' : input.value.trim().toLocaleLowerCase('th');
    matches = candidates.filter(person => person.name.toLocaleLowerCase('th').includes(query));
    active = -1;
    input.removeAttribute('aria-activedescendant');
    if (!matches.length) {
      close();
      status.textContent = allowIdentifier ? 'พิมพ์อีเมลหรือชื่อผู้ใช้เพื่อเชิญ' : 'ไม่พบสมาชิกที่เลือกได้';
      return;
    }
    status.textContent = '';
    list.innerHTML = matches.map((person, index) => `<li id="${list.id}-${index}" role="option" aria-selected="false" data-person-index="${index}">
      <span aria-hidden="true">${avatar(person)}</span><span>${esc(person.name)}</span>
    </li>`).join('');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (!supportsPopover) return;
    if (!list.matches(':popover-open')) list.showPopover();
    if (!placement) {
      placement = new AbortController();
      const options = {signal:placement.signal};
      document.addEventListener('scroll', event => {
        if (event.target !== list) position();
      }, {...options,capture:true});
      window.addEventListener('resize', position, options);
      root.closest('dialog')?.addEventListener('close', close, options);
    }
    position();
  }
  function select(index: number) {
    const person = matches[index];
    if (!person) return;
    input.value = person.name;
    selected.value = person.id;
    validate();
    input.focus();
    close();
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
  input.addEventListener('focus', open);
  input.addEventListener('click', () => { if (list.hidden) open(); });
  input.addEventListener('blur', close);
  input.addEventListener('input', () => { selected.value = ''; validate(); open(); });
  input.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      if (list.hidden) open();
      if (!matches.length) return;
      list.children[active]?.setAttribute('aria-selected', 'false');
      active = event.key === 'ArrowDown' ? (active + 1) % matches.length : (active <= 0 ? matches.length - 1 : active - 1);
      const option = list.children[active];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && !list.hidden && active >= 0) {
      event.preventDefault();
      select(active);
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      close();
    }
  });
  list.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('click', event => {
    const option = (event.target as Element).closest<HTMLElement>('[data-person-index]');
    if (option) select(Number(option.dataset.personIndex));
  });
  function reset() { selected.value = ''; input.value = ''; status.textContent = ''; validate(); close(); }
  function setPeople(next: Person[], keepSelection = false) {
    candidates = next;
    const removed = Boolean(!keepSelection && selected.value && !next.some(person=>person.id === selected.value));
    if (removed) reset();
    if (document.activeElement === input) open();
    else close();
    return removed;
  }
  return {setPeople,reset};
}
