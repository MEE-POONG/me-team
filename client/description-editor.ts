import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { showNotice } from './notice';
import { icon } from './ui';

const controls = [
  { name: 'bold', label: 'ตัวหนา', glyph: 'B', run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { name: 'italic', label: 'ตัวเอียง', glyph: 'I', run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { name: 'underline', label: 'ขีดเส้นใต้', glyph: 'U', run: (editor: Editor) => editor.chain().focus().toggleUnderline().run() },
  { name: 'heading', label: 'หัวข้อ', glyph: 'H', run: (editor: Editor) => editor.chain().focus().toggleHeading({level: 2}).run() },
  { name: 'bulletList', label: 'รายการหัวข้อย่อย', glyph: icon('list', 17), run: (editor: Editor) => editor.chain().focus().toggleBulletList().run() },
  { name: 'orderedList', label: 'รายการลำดับเลข', glyph: '1.', run: (editor: Editor) => editor.chain().focus().toggleOrderedList().run() },
  { name: 'blockquote', label: 'ข้อความอ้างอิง', glyph: '❝', run: (editor: Editor) => editor.chain().focus().toggleBlockquote().run() },
];

function httpUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

export function createDescriptionEditor(root: HTMLElement, content: string) {
  root.innerHTML = `<div class="td-rich-toolbar" role="group" aria-label="จัดรูปแบบรายละเอียด">
      ${controls.map(({name,label,glyph}) => `<button type="button" data-rich-format="${name}" aria-label="${label}" title="${label}" aria-pressed="false">${glyph}</button>`).join('')}
      <button type="button" data-rich-link aria-label="จัดการลิงก์" title="จัดการลิงก์" aria-haspopup="dialog">${icon('link', 17)}</button>
    </div><div data-rich-text></div>`;
  const toolbar = root.querySelector('.td-rich-toolbar');
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-rich-format]')];
  const linkButton = root.querySelector<HTMLButtonElement>('[data-rich-link]');
  let linkDialog: HTMLDialogElement | undefined;

  function sync(editor: Editor) {
    for (const button of buttons) {
      const name = button.dataset.richFormat;
      button.setAttribute('aria-pressed', String(name === 'heading' ? editor.isActive(name, {level: 2}) : editor.isActive(name)));
    }
    root.classList.toggle('td-rich-empty', editor.isEmpty);
  }

  const editor = new Editor({
    element: root.querySelector('[data-rich-text]'),
    content,
    parseOptions: { preserveWhitespace: 'full' },
    extensions: [StarterKit.configure({
      heading: {levels: [2, 3]},
      horizontalRule: false,
      link: {
        openOnClick: false,
        defaultProtocol: 'https',
        isAllowedUri: value => Boolean(httpUrl(value)),
      },
    })],
    editorProps: {
      attributes: {
        id: 'td-description', class: 'td-rich-content', role: 'textbox', 'aria-multiline': 'true',
        'aria-labelledby': 'td-description-label', 'aria-placeholder': 'เพิ่มรายละเอียดของงาน',
        'data-placeholder': 'เพิ่มรายละเอียดของงาน',
      },
    },
    onTransaction: ({editor}) => sync(editor),
  });
  const initialHtml = editor.getHTML();
  sync(editor);
  toolbar.addEventListener('mousedown', event => { if (event.target instanceof Element && event.target.closest('button')) event.preventDefault(); });
  buttons.forEach((button, index) => { button.onclick = () => { controls[index].run(editor); }; });

  linkButton.onclick = () => {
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
  };

  return {
    changedHtml() {
      const html = editor.getHTML();
      return html === initialHtml ? undefined : html;
    },
    setEditable(value: boolean) { editor.setEditable(value); },
    destroy() {
      editor.destroy();
      linkDialog?.close();
      linkDialog?.remove();
    },
  };
}
