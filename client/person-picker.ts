import type { Person } from './types';
import { avatar, esc } from './ui';
import { fieldViewportBounds, positionFieldPopover } from './dropdown';

let sequence = 0;
export type PersonPickerChoice = Person & {username?:string;emailHint?:string;suggestionImageUrl?:string};

const searchText = (value = '') => value.normalize('NFC').trim().toLocaleLowerCase('th');
const choiceHint = (person:PersonPickerChoice) => [person.username && `@${person.username}`,person.emailHint].filter(Boolean).join(' · ');
const ambiguousChoice = 'ชื่อและข้อมูลที่แสดงซ้ำกัน กรุณาระบุ @ชื่อผู้ใช้หรืออีเมลเต็มของผู้รับ';

function indistinguishableChoices(people:PersonPickerChoice[]) {
  const first = new Map<string,string>();
  const blocked = new Set<string>();
  for (const person of people) {
    const key = JSON.stringify([searchText(person.name),searchText(choiceHint(person))]);
    const other = first.get(key);
    if (other && other !== person.id) {
      blocked.add(other);
      blocked.add(person.id);
    } else first.set(key,person.id);
  }
  return blocked;
}

export function personPicker(label: string, allowIdentifier = false) {
  const listId = `person-options-${++sequence}`;
  return `<div class="person-picker" data-person-picker>
    <label class="field">${label}<input type="text" ${allowIdentifier ? 'name="identifier" maxlength="254"' : ''} data-person-search required
      role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${listId}"
      autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <input type="hidden" name="${allowIdentifier ? 'recipientId' : 'userId'}">
    <ul class="person-picker-options" id="${listId}" role="listbox" aria-label="${esc(label)}" popover="manual" hidden></ul>
    <p class="form-help person-picker-selection" id="${listId}-selection" data-person-selection hidden></p>
    <p class="form-help person-picker-empty" role="status"></p>
  </div>`;
}

export function bindPersonPicker(root: HTMLElement, people: PersonPickerChoice[], allowIdentifier = false, serverFiltered = false) {
  const input = root.querySelector<HTMLInputElement>('[data-person-search]');
  const selected = root.querySelector<HTMLInputElement>('input[type="hidden"]');
  const list = root.querySelector<HTMLUListElement>('ul');
  const selectedHint = root.querySelector<HTMLElement>('[data-person-selection]');
  const status = root.querySelector('[role="status"]');
  const dialogBody = root.closest('.dialog-body');
  let candidates = people;
  let blocked = allowIdentifier ? indistinguishableChoices(candidates) : new Set<string>();
  let matches: PersonPickerChoice[] = [];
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
    const viewport = fieldViewportBounds(true);
    const field = input.getBoundingClientRect();
    const clip = dialogBody?.getBoundingClientRect();
    const top = Math.max(viewport.top, clip?.top ?? viewport.top);
    const bottom = Math.min(viewport.top + viewport.height, clip?.bottom ?? viewport.top + viewport.height);
    if (field.bottom <= top || field.top >= bottom) return close();
    positionFieldPopover(input, list, 0, Math.min(175, viewport.height * 0.27), viewport);
  }
  function validate() {
    input.setCustomValidity(input.value && !selected.value && !allowIdentifier ? 'เลือกสมาชิกจากรายการ' : '');
  }
  function showSelectionHint() {
    const person = candidates.find(item=>item.id === selected.value);
    const hint = person ? choiceHint(person) : '';
    selectedHint.textContent = hint ? `ผู้รับที่เลือก · ${hint}` : '';
    selectedHint.hidden = !hint;
    if (hint) input.setAttribute('aria-describedby',selectedHint.id);
    else input.removeAttribute('aria-describedby');
  }
  function highlight(index: number) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = list.children[active];
    if (!option) return;
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    const bounds = list.getBoundingClientRect();
    const item = option.getBoundingClientRect();
    const top = bounds.top + list.clientTop;
    const bottom = top + list.clientHeight;
    if (item.top < top) list.scrollTop += item.top - top;
    else if (item.bottom > bottom) list.scrollTop += item.bottom - bottom;
  }
  function open(activeId?: string) {
    const query = selected.value ? '' : searchText(input.value);
    const usernameOnly = allowIdentifier && query.startsWith('@');
    const username = usernameOnly ? query.slice(1) : query;
    const exactUsername = (person:PersonPickerChoice) => Number(Boolean(username) && searchText(person.username) === username);
    matches = serverFiltered ? candidates : candidates.filter(person => (!usernameOnly && searchText(person.name).includes(query))
      || Boolean(person.username && searchText(person.username).startsWith(username)));
    if (!serverFiltered && username) {
      const exact = usernameOnly ? matches.filter(exactUsername) : [];
      if (exact.length) matches = exact;
      else matches.sort((a,b)=>exactUsername(b) - exactUsername(a));
    }
    active = -1;
    input.removeAttribute('aria-activedescendant');
    if (!matches.length) {
      close();
      status.textContent = serverFiltered ? '' : allowIdentifier ? 'พิมพ์อีเมลหรือชื่อผู้ใช้เพื่อเชิญ' : 'ไม่พบสมาชิกที่เลือกได้';
      return;
    }
    status.textContent = matches.some(person=>blocked.has(person.id)) ? ambiguousChoice : '';
    list.innerHTML = matches.map((person, index) => {
      const hint = choiceHint(person);
      const photo = person.suggestionImageUrl ? `<span class="avatar"><img alt="" src="${esc(person.suggestionImageUrl)}"></span>` : avatar(person);
      return `<li id="${list.id}-${index}" role="option" aria-selected="false" data-person-index="${index}"${blocked.has(person.id) ? ' aria-disabled="true"' : ''}>
        <span aria-hidden="true" data-person-avatar>${photo}</span><span class="person-picker-option-text">${esc(person.name)}${hint ? `<small>${esc(hint)}</small>` : ''}</span>
      </li>`;
    }).join('');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (supportsPopover) {
      if (!list.matches(':popover-open')) list.showPopover();
      if (!placement) {
        placement = new AbortController();
        const options = {signal:placement.signal};
        document.addEventListener('scroll', event => {
          if (event.target !== list) position();
        }, {...options,capture:true});
        window.addEventListener('resize', position, options);
        window.visualViewport?.addEventListener('resize', position, options);
        window.visualViewport?.addEventListener('scroll', position, options);
        root.closest('dialog')?.addEventListener('close', close, options);
      }
      position();
    }
    if (activeId && !list.hidden && !blocked.has(activeId)) highlight(matches.findIndex(person => person.id === activeId));
  }
  function select(index: number) {
    const person = matches[index];
    if (!person) return;
    if (blocked.has(person.id)) { status.textContent = ambiguousChoice; return; }
    input.value = person.name;
    selected.value = person.id;
    validate();
    showSelectionHint();
    input.focus();
    close();
    status.textContent = '';
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
  input.addEventListener('focus', () => open());
  input.addEventListener('click', () => { if (list.hidden) open(); });
  input.addEventListener('blur', close);
  input.addEventListener('input', () => { selected.value = ''; validate(); showSelectionHint(); open(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Tab') {
      close();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      if (list.hidden) open();
      if (list.hidden) return;
      const selectable = matches.flatMap((person,index)=>blocked.has(person.id) ? [] : [index]);
      if (!selectable.length) return;
      const index = selectable.indexOf(active);
      const next = event.key === 'ArrowDown' ? (index + 1) % selectable.length : (index <= 0 ? selectable.length - 1 : index - 1);
      highlight(selectable[next]);
    } else if (event.key === 'Enter' && (allowIdentifier || !list.hidden)) {
      event.preventDefault();
      if (list.hidden) {
        if (!selected.value && input.value.trim()) status.textContent = 'กดส่งคำเชิญเพื่อใช้ชื่อผู้ใช้หรืออีเมลที่พิมพ์';
      } else if (active >= 0 || matches.length === 1) select(active >= 0 ? active : 0);
      else status.textContent = matches.every(person=>blocked.has(person.id)) ? ambiguousChoice : 'เลือกสมาชิกจากรายการก่อน';
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      close();
    }
  });
  list.addEventListener('error', event => {
    if (!(event.target instanceof HTMLImageElement)) return;
    const imageSlot = event.target.closest<HTMLElement>('[data-person-avatar]');
    const option = imageSlot?.closest<HTMLElement>('[data-person-index]');
    const person = option && matches[Number(option.dataset.personIndex)];
    if (person) imageSlot.innerHTML = avatar({...person,imageUrl:undefined});
  }, {capture:true});
  list.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('click', event => {
    const option = (event.target as Element).closest<HTMLElement>('[data-person-index]');
    if (option) select(Number(option.dataset.personIndex));
  });
  function reset() { selected.value = ''; input.value = ''; status.textContent = ''; validate(); showSelectionHint(); close(); }
  function setPeople(next: PersonPickerChoice[], keepSelection = false) {
    const activeId = matches[active]?.id;
    candidates = next;
    if (allowIdentifier) blocked = indistinguishableChoices(candidates);
    const removed = Boolean(!keepSelection && selected.value && !next.some(person=>person.id === selected.value));
    if (removed) reset();
    else showSelectionHint();
    if (document.activeElement === input) open(activeId);
    else close();
    return removed;
  }
  return {setPeople,reset};
}
