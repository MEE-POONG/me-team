import { Editor, Extension } from '@tiptap/core';
import { Highlight } from '@tiptap/extension-highlight';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { TextAlign } from '@tiptap/extension-text-align';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import StarterKit from '@tiptap/starter-kit';
import { alignments, Callout, colors, headingLevels, highlights, insertTools, tableTools, toolGroups } from './description-tools';
import { bindDropdowns, dropdown } from './dropdown';
import { showNotice } from './notice';
import { icon } from './ui';
import { CommentMention, createMentionPicker } from './comment-mentions';
import type { Person } from './types';

function httpUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

const languages = [
  ['', 'ข้อความธรรมดา'], ['javascript', 'JavaScript'], ['typescript', 'TypeScript'],
  ['python', 'Python'], ['sql', 'SQL'], ['json', 'JSON'], ['html', 'HTML'],
  ['css', 'CSS'], ['bash', 'Shell'], ['java', 'Java'], ['go', 'Go'],
] as const;

function editorContent(editor: Editor) {
  return {html: editor.getHTML(), text: editor.getText({blockSeparator: '\n'}), empty: editor.isEmpty};
}

export function createDescriptionEditor(root: HTMLElement, content: string, {
  field = 'description', onUpdate, mentionPeople, onEscape,
}: {
  field?: 'description' | 'comment';
  onUpdate?: (content: ReturnType<typeof editorContent>) => void;
  mentionPeople?: () => Person[];
  onEscape?: () => void;
} = {}) {
  const isComment = field === 'comment';
  const groupLabel = isComment ? 'จัดรูปแบบความคิดเห็น' : 'จัดรูปแบบรายละเอียด';
  const placeholder = isComment ? 'เขียนความคิดเห็น…' : 'เพิ่มรายละเอียดของงาน';
  const dropdownName = (name: string) => `${field}-${name}`;
  const renderDropdown: typeof dropdown = (name, ...options) => dropdown(dropdownName(name), ...options);
  const tools = toolGroups.flat();
  const toolMarkup = toolGroups.map(group => `<div class="td-rich-tools">${group.map(({name,label,glyph,toggle}) =>
    `<button type="button" data-rich-format="${name}" aria-label="${label}" title="${label}"${toggle ? ' aria-pressed="false"' : ''}>${glyph}</button>`).join('')}</div>`);
  root.innerHTML = `<div class="td-rich-toolbar" role="group" aria-label="${groupLabel}">
      ${renderDropdown('heading', 'รูปแบบย่อหน้า', [[0, 'ย่อหน้า'], ...headingLevels.map(level => [level, `หัวข้อ ${level}`] as const)])}
      ${toolMarkup[0]}
      <div class="td-rich-tools">
        ${renderDropdown('color', 'สีข้อความ', colors, 'สีข้อความ')}
        ${renderDropdown('highlight', 'สีไฮไลต์', highlights, 'ไฮไลต์')}
        ${renderDropdown('align', 'การจัดแนว', alignments, 'จัดแนว')}
      </div>
      ${toolMarkup[1]}
      <div class="td-rich-tools">
        ${mentionPeople ? `<button type="button" data-rich-mention aria-label="แท็กสมาชิก" title="แท็กสมาชิก (@)">${icon('at-sign', 17)}</button>` : ''}
        <button type="button" data-rich-link aria-label="จัดการลิงก์" title="จัดการลิงก์" aria-pressed="false" aria-haspopup="dialog">${icon('link', 17)}</button>
        ${renderDropdown('insert', 'แทรกเนื้อหา', [['link', 'แทรกลิงก์'], ...insertTools.map(({name, label}) => [name, label] as const)], '＋ แทรก')}
      </div>
      ${toolMarkup[2]}
      <div class="td-rich-tools" data-rich-context hidden>
        ${renderDropdown('table', 'จัดการตาราง', tableTools, 'จัดการตาราง')}
        ${renderDropdown('language', 'ภาษาของบล็อกโค้ด', languages)}
      </div>
    </div><div data-rich-text></div>
    <div class="td-rich-slash" role="listbox" aria-label="แทรกเนื้อหา" hidden></div>
    ${mentionPeople ? '<div class="td-rich-menu td-mention-menu" role="listbox" data-mention-picker aria-label="เลือกสมาชิกที่ต้องการแท็ก" hidden></div>' : ''}`;

  const toolbar = root.querySelector('.td-rich-toolbar');
  const menus = bindDropdowns();
  const bind = (name: string, change: (value: string) => void, actions = false) =>
    menus.bind(toolbar.querySelector<HTMLElement>(`[data-dropdown="${dropdownName(name)}"]`), change, {actions});
  const heading = bind('heading', value => {
    const level = headingLevels.find(level => String(level) === value);
    if (level) editor.chain().focus().setHeading({level}).run();
    else editor.chain().focus().setParagraph().run();
  });
  const alignment = bind('align', value => {
    if (value) editor.chain().focus().setTextAlign(value).run();
    else editor.chain().focus().unsetTextAlign().run();
  });
  const color = bind('color', value => {
    if (value) editor.chain().focus().setColor(value).run();
    else editor.chain().focus().unsetColor().run();
  });
  const highlight = bind('highlight', value => {
    if (value) editor.chain().focus().setHighlight({color: value}).run();
    else editor.chain().focus().unsetHighlight().run();
  });
  const insert = bind('insert', value => slashTools.find(tool => tool.name === value)?.run(editor), true);
  const table = bind('table', value => {
    const action = tableTools.find(([name]) => name === value)?.[0];
    if (action) editor.chain().focus()[action]().run();
  }, true);
  const language = bind('language', value => {
    editor.chain().focus().updateAttributes('codeBlock', {language: value || null}).run();
  });
  const contextTools = root.querySelector<HTMLElement>('[data-rich-context]');
  const slashMenu = root.querySelector<HTMLElement>('.td-rich-slash');
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-rich-format]')];
  const linkButton = root.querySelector<HTMLButtonElement>('[data-rich-link]');
  const mentionButton = root.querySelector<HTMLButtonElement>('[data-rich-mention]');
  const mentions = mentionPeople ? createMentionPicker(root, mentionPeople) : undefined;
  const slashTools = [{name: 'link', label: 'แทรกลิงก์', run: openLink}, ...insertTools];
  let linkDialog: HTMLDialogElement | undefined;
  let slash: {from: number; to: number; query: string} | undefined;
  let dismissed = '';
  let activeOption = 0;
  let visibleTools: typeof slashTools = [];

  function highlightOption() {
    const choices = [...slashMenu.children];
    choices.forEach((choice, i) => choice.setAttribute('aria-selected', String(i === activeOption)));
    choices[activeOption]?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }

  function updateSlash(editor: Editor) {
    const {$from, empty} = editor.state.selection;
    const prefix = empty && $from.parent.type.name === 'paragraph'
      ? $from.parent.textBetween(0, $from.parentOffset, ' ', ' ') : '';
    const match = editor.isEditable && editor.isFocused ? /^\s*\/([^/\n]{0,35})$/u.exec(prefix) : null;
    if (!match) dismissed = '';
    const query = match?.[1].toLowerCase();
    const from = match ? $from.pos - match[1].length - 1 : 0;
    const key = match ? `${from}:${query}` : '';
    const previous = slash;
    visibleTools = match && key !== dismissed ? slashTools.filter(tool => `${tool.name} ${tool.label}`.toLowerCase().includes(query)) : [];
    slash = visibleTools.length ? {from, to: $from.pos, query} : undefined;
    slashMenu.hidden = !slash;
    if (!slash || (previous?.query === query && previous.from === from)) return;
    activeOption = 0;
    slashMenu.innerHTML = visibleTools.map(({label}, i) =>
      `<button type="button" tabindex="-1" role="option" data-rich-command="${i}" aria-selected="${i === 0}">${label}</button>`).join('');
    const cursor = editor.view.coordsAtPos($from.pos);
    const bounds = root.getBoundingClientRect();
    const viewport = root.closest('.td-scroll')?.getBoundingClientRect();
    const menuHeight = slashMenu.offsetHeight;
    const above = viewport && cursor.bottom + menuHeight > viewport.bottom && cursor.top - menuHeight >= viewport.top;
    slashMenu.style.top = `${(above ? cursor.top - menuHeight : cursor.bottom) - bounds.top + 3}px`;
  }

  function runSlash(index: number) {
    const tool = visibleTools[index];
    if (!slash || !tool) return false;
    const {from, to} = slash;
    editor.chain().focus().deleteRange({from, to}).run();
    tool.run(editor);
    return true;
  }

  function sync(editor: Editor) {
    const editable = editor.isEditable;
    buttons.forEach((button, index) => {
      const {name, toggle, can} = tools[index];
      if (toggle) button.setAttribute('aria-pressed', String(editor.isActive(name)));
      button.disabled = !editable || (can ? !can(editor) : false);
    });
    linkButton.setAttribute('aria-pressed', String(editor.isActive('link')));
    linkButton.disabled = !editable;
    if (mentionButton) mentionButton.disabled = !editable || !mentionPeople().length;
    heading.update(String(editor.getAttributes('heading').level || 0), editable);
    alignment.update(alignments.find(([value]) => editor.isActive({textAlign: value}))?.[0] || '', editable);
    color.update(editor.getAttributes('textStyle').color || '', editable);
    highlight.update(editor.getAttributes('highlight').color || '', editable);
    insert.update('', editable);
    const inTable = editor.isActive('table');
    const inCode = editor.isActive('codeBlock');
    table.update('', editable, inTable);
    language.update(editor.getAttributes('codeBlock').language || '', editable, inCode);
    contextTools.hidden = !inTable && !inCode;
    if (inTable) {
      const can = editor.can();
      const supported = new Set<string>(tableTools.filter(([name]) => can[name]()).map(([name]) => name));
      table.disableOptions(value => !supported.has(value));
    }
    root.classList.toggle('td-rich-empty', editor.isEmpty);
    updateSlash(editor);
    mentions?.update(editor);
  }

  const editor = new Editor({
    element: root.querySelector('[data-rich-text]'),
    content,
    parseOptions: {preserveWhitespace: 'full'},
    extensions: [
      StarterKit.configure({
        link: {openOnClick: false, defaultProtocol: 'https', isAllowedUri: value => Boolean(httpUrl(value))},
      }),
      TextStyle, Color, Highlight.configure({multicolor: true}),
      TextAlign.configure({types: ['heading', 'paragraph']}),
      TaskList, TaskItem.configure({nested: true, HTMLAttributes: {'data-type': 'taskItem'}}),
      TableKit.configure({table: {renderWrapper: true}}), Callout,
      ...(mentions ? [CommentMention] : []),
      Extension.create({
        name: 'descriptionShortcuts',
        addKeyboardShortcuts: () => ({'Mod-k': () => { openLink(); return true; }}),
      }),
    ],
    editorProps: {
      attributes: {
        id: `td-${field}`, class: 'td-rich-content', role: 'textbox', 'aria-multiline': 'true',
        'aria-labelledby': `td-${field}-label`, 'aria-placeholder': placeholder,
        'data-placeholder': placeholder,
        ...(mentions ? { 'aria-autocomplete': 'list' } : {}),
      },
      handleKeyDown(_view, event) {
        if (mentions?.handleKey(event)) return true;
        if (event.isComposing) return false;
        if (!slash) {
          if (event.key !== 'Escape' || !onEscape) return false;
          queueMicrotask(onEscape);
          return true;
        }
        if (event.key === 'Enter' && !event.shiftKey) return runSlash(activeOption);
        if (event.key === 'Escape') {
          dismissed = `${slash.from}:${slash.query}`;
          slash = undefined;
          slashMenu.hidden = true;
          return true;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
        activeOption = (activeOption + (event.key === 'ArrowDown' ? 1 : -1) + visibleTools.length) % visibleTools.length;
        highlightOption();
        return true;
      },
    },
    onTransaction: ({editor}) => sync(editor),
    onFocus: ({editor}) => mentions?.update(editor),
    onBlur: () => mentions?.close(),
    onUpdate: ({editor}) => onUpdate?.(editorContent(editor)),
  });

  const initialHtml = editor.getHTML();
  sync(editor);
  const keepSelection = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
  };
  toolbar.addEventListener('mousedown', keepSelection);
  slashMenu.addEventListener('mousedown', keepSelection);
  slashMenu.onclick = event => {
    const option = (event.target as Element).closest<HTMLElement>('[data-rich-command]');
    if (option) runSlash(Number(option.dataset.richCommand));
  };
  buttons.forEach((button, index) => { button.onclick = () => { tools[index].run(editor); }; });
  linkButton.onclick = openLink;
  if (mentionButton) mentionButton.onclick = () => mentions?.insertTrigger(editor);

  function openLink() {
    if (linkDialog?.open || !editor.isEditable) return;
    const dialog = document.createElement('dialog');
    linkDialog = dialog;
    dialog.className = 'app-dialog';
    dialog.setAttribute('aria-labelledby', 'td-link-title');
    dialog.innerHTML = `<header class="dialog-head"><h2 id="td-link-title">จัดการลิงก์</h2></header>
      <div class="dialog-body"><form method="dialog">
        <label class="field">URL<input type="url" required placeholder="https://example.com" autofocus></label>
        <div class="form-footer">
          ${editor.isActive('link') ? '<button type="submit" class="text-btn" value="remove" formnovalidate>เอาลิงก์ออก</button>' : ''}
          <button type="submit" class="secondary" value="cancel" formnovalidate>ยกเลิก</button>
          <button type="submit" class="primary" value="save">บันทึกลิงก์</button>
        </div>
      </form></div>`;
    const input = dialog.querySelector('input');
    input.value = editor.getAttributes('link').href || '';
    dialog.querySelector('form').addEventListener('submit', event => {
      const action = (event.submitter as HTMLButtonElement)?.value;
      if (action === 'cancel' || action === 'remove' || httpUrl(input.value)) return;
      event.preventDefault();
      showNotice('กรุณาระบุลิงก์ที่ขึ้นต้นด้วย http:// หรือ https://', 'ตรวจสอบลิงก์', () => input.focus());
    });
    dialog.addEventListener('close', () => {
      linkDialog = undefined;
      dialog.remove();
      if (editor.isDestroyed || !root.isConnected) return;
      if (dialog.returnValue === 'remove') editor.chain().focus().extendMarkRange('link').unsetLink().run();
      if (dialog.returnValue !== 'save') return;
      const href = httpUrl(input.value);
      if (!href) return;
      if (editor.state.selection.empty && !editor.isActive('link')) {
        editor.chain().focus().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: {href} }] }).run();
      } else editor.chain().focus().extendMarkRange('link').setLink({href}).run();
    }, {once: true});
    document.body.append(dialog);
    dialog.showModal();
  }

  return {
    content: () => editorContent(editor),
    focus: () => editor.commands.focus(),
    changedHtml() {
      const html = editor.getHTML();
      return html === initialHtml ? undefined : html;
    },
    setEditable(value: boolean) {
      editor.setEditable(value);
      sync(editor);
    },
    destroy() {
      menus.destroy();
      mentions?.destroy();
      editor.destroy();
      linkDialog?.close();
      linkDialog?.remove();
    },
  };
}
