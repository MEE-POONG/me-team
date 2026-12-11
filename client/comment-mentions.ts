import { Node, type Editor } from '@tiptap/core';
import type { Person } from './types';
import { avatar, esc } from './ui';

export const CommentMention = Node.create({
  name: 'commentMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() {
    return { userId: { default: '' }, label: { default: '' } };
  },
  parseHTML() {
    return [{
      tag: 'span[data-mention-id]',
      getAttrs: element => ({
        userId: element.getAttribute('data-mention-id'),
        label: element.textContent?.replace(/^@/, '') ?? '',
      }),
    }];
  },
  renderHTML({ node }) {
    return ['span', { 'data-mention-id': node.attrs.userId }, '@' + node.attrs.label];
  },
  renderText({ node }) {
    return '@' + node.attrs.label;
  },
});

const trigger = /(?:^|[\s([{>\uFFFC])@([^\s@[\]{}()<>,;:/]{0,50})$/u;
const boundary = /[\s([{>\uFFFC]$/u;
let nextMenuId = 0;

export function createMentionPicker(root: HTMLElement, people: () => Person[]) {
  const menu = root.querySelector<HTMLElement>('[data-mention-picker]')!;
  menu.id = 'td-mention-options-' + ++nextMenuId;
  const scroll = root.closest<HTMLElement>('.td-scroll');
  let editor: Editor | undefined;
  let match: {from: number; to: number; key: string} | undefined;
  let dismissed = '';
  let items: Person[] = [];
  let selected = 0;

  function highlight() {
    const options = [...menu.querySelectorAll<HTMLElement>('[role="option"]')];
    options.forEach((option, index) => option.setAttribute('aria-selected', String(index === selected)));
    const active = options[selected];
    if (active && editor) {
      editor.view.dom.setAttribute('aria-activedescendant', active.id);
      if (active.offsetTop < menu.scrollTop) menu.scrollTop = active.offsetTop;
      else if (active.offsetTop + active.offsetHeight > menu.scrollTop + menu.clientHeight) {
        menu.scrollTop = active.offsetTop + active.offsetHeight - menu.clientHeight;
      }
    } else editor?.view.dom.removeAttribute('aria-activedescendant');
  }

  function close() {
    match = undefined;
    menu.hidden = true;
    editor?.view.dom.removeAttribute('aria-activedescendant');
    editor?.view.dom.removeAttribute('aria-controls');
  }

  function position() {
    if (!match || !editor || !menu.isConnected) return;
    const cursor = editor.view.coordsAtPos(match.to);
    const bounds = root.getBoundingClientRect();
    const viewport = scroll?.getBoundingClientRect();
    const top = Math.max(0, viewport?.top ?? 0);
    const bottom = Math.min(window.innerHeight, viewport?.bottom ?? window.innerHeight);
    const above = cursor.top - top - 4;
    const below = bottom - cursor.bottom - 4;
    menu.style.maxHeight = '';
    const openAbove = below < menu.offsetHeight && above > below;
    menu.style.maxHeight = `${Math.max(40, Math.min(185, openAbove ? above : below))}px`;
    menu.style.top = `${(openAbove ? cursor.top - menu.offsetHeight - 4 : cursor.bottom + 4) - bounds.top}px`;
    menu.style.left = `${Math.max(8, Math.min(cursor.left - bounds.left, bounds.width - menu.offsetWidth - 8))}px`;
  }

  function update(current: Editor) {
    editor = current;
    const { $from, empty } = current.state.selection;
    const prefix = current.isEditable && current.isFocused && empty && !$from.parent.type.spec.code && !current.isActive('code')
      ? $from.parent.textBetween(0, $from.parentOffset, '\n', '\uFFFC') : '';
    const found = trigger.exec(prefix);
    if (!found) {
      dismissed = '';
      close();
      return;
    }
    const from = $from.pos - found[1].length - 1;
    const query = found[1].normalize('NFC').toLocaleLowerCase('th');
    const key = `${from}:${query}`;
    if (key === dismissed) return;
    if (match?.key === key) { position(); return; }
    match = { from, to: $from.pos, key };
    items = people().filter(person => person.name.normalize('NFC').toLocaleLowerCase('th').includes(query)).slice(0, 8);
    selected = 0;
    menu.innerHTML = items.length ? items.map((person, index) =>
      `<button type="button" tabindex="-1" role="option" aria-label="${esc(person.name)}" id="${menu.id}-${index}" data-mention-option="${index}">
        ${avatar(person)}<span>${esc(person.name)}</span>
      </button>`).join('') : '<div class="td-mention-empty" role="status">ไม่พบสมาชิกที่ตรงกัน</div>';
    menu.hidden = false;
    editor.view.dom.setAttribute('aria-controls', menu.id);
    position();
    highlight();
  }

  function select(index: number) {
    const person = items[index];
    if (!editor || !match || !person) return false;
    return editor.chain().focus().insertContentAt({ from: match.from, to: match.to }, [
      { type: CommentMention.name, attrs: { userId: person.id, label: person.name } },
      { type: 'text', text: ' ' },
    ]).run();
  }

  menu.addEventListener('mousedown', event => event.preventDefault());
  menu.addEventListener('click', event => {
    const option = (event.target as Element).closest<HTMLElement>('[data-mention-option]');
    if (option) select(Number(option.dataset.mentionOption));
  });
  root.addEventListener('scroll', event => { if (event.target !== menu) position(); }, { capture: true });
  const lifetime = new AbortController();
  scroll?.addEventListener('scroll', position, { passive: true, signal: lifetime.signal });
  window.addEventListener('resize', position, { signal: lifetime.signal });

  return {
    update, close,
    insertTrigger(editor: Editor) {
      const { $to } = editor.state.selection;
      const prefix = $to.parent.textBetween(0, $to.parentOffset, '\n', '\uFFFC');
      editor.chain().focus().setTextSelection($to.pos).insertContent(prefix && !boundary.test(prefix) ? ' @' : '@').run();
    },
    handleKey(event: KeyboardEvent) {
      if (!match || event.isComposing) return false;
      if (event.key === 'Escape') {
        dismissed = match.key;
        close();
        return true;
      }
      if (event.key === 'Enter' && !event.shiftKey) return select(selected);
      if (!items.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return false;
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      highlight();
      return true;
    },
    destroy() { lifetime.abort(); close(); },
  };
}
