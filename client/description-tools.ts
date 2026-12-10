import { Node, type Editor } from '@tiptap/core';
import { icon } from './ui';

const panels = [
  ['info', 'กล่องข้อมูล'], ['success', 'กล่องสำเร็จ'],
  ['warning', 'กล่องข้อควรระวัง'], ['error', 'กล่องปัญหา'],
] as const;

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'info',
        parseHTML: element => element.getAttribute('data-callout'),
        renderHTML: ({kind}) => ({'data-callout': kind}),
      },
    };
  },
  parseHTML: () => [{tag: 'div[data-callout]'}],
  renderHTML: ({HTMLAttributes}) => ['div', HTMLAttributes, 0],
});

export const headingLevels = [1, 2, 3, 4, 5, 6] as const;
export const alignments = [
  ['left', 'ชิดซ้าย'], ['center', 'กึ่งกลาง'], ['right', 'ชิดขวา'], ['justify', 'เต็มบรรทัด'],
] as const;

export const colors = [
  ['#164fa0', 'น้ำเงิน'], ['#126047', 'เขียว'], ['#974b0c', 'ส้ม'],
  ['#ab2940', 'แดง'], ['#6c4296', 'ม่วง'], ['#596579', 'เทา'],
] as const;
export const highlights = [
  ['#fff0a3', 'เหลือง'], ['#c9eed8', 'เขียว'], ['#cbe8fa', 'ฟ้า'],
  ['#ffd6e4', 'ชมพู'], ['#e6dbff', 'ม่วง'], ['#e4e8ed', 'เทา'],
] as const;

type Tool = {
  name: string;
  label: string;
  glyph: string;
  toggle?: boolean;
  can?: (editor: Editor) => boolean;
  run: (editor: Editor) => boolean;
};

const listItem = (editor: Editor) => editor.isActive('taskItem') ? 'taskItem' : 'listItem';

export const toolGroups: Tool[][] = [
  [
    {name: 'bold', label: 'ตัวหนา', glyph: 'B', toggle: true, run: editor => editor.chain().focus().toggleBold().run()},
    {name: 'italic', label: 'ตัวเอียง', glyph: 'I', toggle: true, run: editor => editor.chain().focus().toggleItalic().run()},
    {name: 'underline', label: 'ขีดเส้นใต้', glyph: 'U', toggle: true, run: editor => editor.chain().focus().toggleUnderline().run()},
    {name: 'strike', label: 'ขีดฆ่า', glyph: 'S', toggle: true, run: editor => editor.chain().focus().toggleStrike().run()},
    {name: 'code', label: 'โค้ดในบรรทัด', glyph: '&lt;/&gt;', toggle: true, run: editor => editor.chain().focus().toggleCode().run()},
  ],
  [
    {name: 'bulletList', label: 'รายการหัวข้อย่อย', glyph: icon('list', 17), toggle: true, run: editor => editor.chain().focus().toggleBulletList().run()},
    {name: 'orderedList', label: 'รายการลำดับเลข', glyph: '1.', toggle: true, run: editor => editor.chain().focus().toggleOrderedList().run()},
    {name: 'taskList', label: 'เช็กลิสต์', glyph: '☑', toggle: true, run: editor => editor.chain().focus().toggleTaskList().run()},
    {name: 'indent', label: 'เพิ่มระดับรายการ', glyph: '⇥', can: editor => editor.can().sinkListItem(listItem(editor)), run: editor => editor.chain().focus().sinkListItem(listItem(editor)).run()},
    {name: 'outdent', label: 'ลดระดับรายการ', glyph: '⇤', can: editor => editor.can().liftListItem(listItem(editor)), run: editor => editor.chain().focus().liftListItem(listItem(editor)).run()},
  ],
  [
    {name: 'clear', label: 'ล้างรูปแบบ', glyph: 'Tx', run: editor => editor.chain().focus().unsetAllMarks().unsetTextAlign().clearNodes().run()},
    {name: 'undo', label: 'ย้อนกลับ', glyph: '↶', can: editor => editor.can().undo(), run: editor => editor.chain().focus().undo().run()},
    {name: 'redo', label: 'ทำซ้ำ', glyph: '↷', can: editor => editor.can().redo(), run: editor => editor.chain().focus().redo().run()},
  ],
];

type InsertTool = {name: string; label: string; run: (editor: Editor) => void};
export const insertTools: InsertTool[] = [
  {name: 'table', label: 'เพิ่มตาราง', run: editor => editor.chain().focus().insertTable({rows: 3, cols: 3, withHeaderRow: true}).run()},
  {name: 'code', label: 'เพิ่มบล็อกโค้ด', run: editor => editor.chain().focus().setCodeBlock().run()},
  {name: 'quote', label: 'เพิ่มข้อความอ้างอิง', run: editor => editor.chain().focus().toggleBlockquote().run()},
  {name: 'divider', label: 'เพิ่มเส้นคั่น', run: editor => editor.chain().focus().setHorizontalRule().run()},
  {name: 'checklist', label: 'เพิ่มเช็กลิสต์', run: editor => editor.chain().focus().toggleTaskList().run()},
  ...panels.map(([kind, label]) => ({name: kind, label, run: (editor: Editor) => editor.chain().focus().toggleWrap('callout', {kind}).run()})),
];

export const tableTools = [
  ['addRowBefore', 'แทรกแถวด้านบน'], ['addRowAfter', 'แทรกแถวด้านล่าง'], ['deleteRow', 'ลบแถว'],
  ['addColumnBefore', 'แทรกคอลัมน์ซ้าย'], ['addColumnAfter', 'แทรกคอลัมน์ขวา'], ['deleteColumn', 'ลบคอลัมน์'],
  ['toggleHeaderRow', 'สลับแถวหัวตาราง'], ['toggleHeaderColumn', 'สลับคอลัมน์หัวตาราง'],
  ['mergeCells', 'รวมเซลล์ที่เลือก'], ['splitCell', 'แยกเซลล์'], ['deleteTable', 'ลบตาราง'],
] as const;
