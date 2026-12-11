import { BlobReader, ZipReader, type FileEntry } from '@zip.js/zip.js/lib/zip-native.js';
import { fileSize } from './task-attachments';
import { contentSkeleton } from './ui';

const xmlLimit = 4 * 1024 * 1024;
const sheetRowLimit = 150;
const sheetColumnLimit = 30;
const archiveOrigin = 'https://attachment.invalid';

function elements(parent: Document | Element, name: string) {
  return parent.getElementsByTagNameNS('*', name);
}

async function officeXml(files: Map<string, FileEntry>, path: string, signal: AbortSignal) {
  const entry = files.get(path);
  if (!entry || entry.encrypted || entry.uncompressedSize > xmlLimit) throw new Error('Office entry unavailable');
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  const writer = new WritableStream<Uint8Array>({
    write(chunk) {
      bytes += chunk.length;
      if (bytes > xmlLimit) throw new Error('Office entry too large');
      text += decoder.decode(chunk, { stream: true });
    },
  });
  await entry.getData(writer, { signal, checkSignature: true, useWebWorkers: false });
  signal.throwIfAborted();
  text += decoder.decode();
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Unexpected XML declaration');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (elements(xml, 'parsererror').length) throw new Error('Invalid Office document');
  return xml;
}

function note(text: string) {
  const p = document.createElement('p');
  p.className = 'td-preview-note';
  p.textContent = text;
  return p;
}

function wordParagraph(paragraph: Element) {
  const p = document.createElement('p');
  const text = [];
  for (const item of paragraph.getElementsByTagName('*')) {
    if (item.localName === 't') text.push(item.textContent ?? '');
    else if (item.localName === 'tab') text.push('\t');
    else if (item.localName === 'br' || item.localName === 'cr') text.push('\n');
  }
  p.textContent = text.join('');
  return p;
}

function wordPreview(xml: Document, body: HTMLElement) {
  const root = elements(xml, 'body')[0];
  if (!root) throw new Error('Word body unavailable');
  const paper = document.createElement('article');
  paper.className = 'td-preview-paper';
  let displayed = 0;
  for (const item of root.children) {
    if (displayed >= 300) {
      paper.append(note('แสดงเฉพาะส่วนต้นของเอกสาร'));
      break;
    }
    if (item.localName === 'p') {
      paper.append(wordParagraph(item));
      displayed++;
    } else if (item.localName === 'tbl') {
      const table = document.createElement('table');
      for (const row of elements(item, 'tr')) {
        if (displayed >= 300) break;
        const tr = table.insertRow();
        for (const cell of [...row.children].filter(child => child.localName === 'tc').slice(0, sheetColumnLimit)) {
          tr.insertCell().append(...Array.from(elements(cell, 'p'), wordParagraph));
        }
        displayed++;
      }
      paper.append(table);
    }
  }
  if (!paper.textContent?.trim()) paper.append(note('เอกสารนี้ไม่มีข้อความให้แสดง'));
  body.replaceChildren(paper);
}

function sheetPath(target: string) {
  const path = new URL(target, `${archiveOrigin}/xl/workbook.xml`);
  if (path.origin !== archiveOrigin) return '';
  return decodeURIComponent(path.pathname.slice(1));
}

function columnIndex(reference: string) {
  const letters = /^[A-Z]{1,3}/.exec(reference)?.[0];
  return letters ? [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1 : -1;
}

function spreadsheetTable(xml: Document, strings: string[]) {
  const rows = elements(xml, 'row');
  const table = document.createElement('table');
  table.className = 'td-preview-sheet';
  const tbody = table.createTBody();
  let columnCount = 0;
  let omitted = rows.length > sheetRowLimit;
  let hasContent = false;
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, sheetRowLimit); rowIndex++) {
    const source = rows[rowIndex];
    const cells = new Map<number, string>();
    let nextColumn = 0;
    for (const cell of elements(source, 'c')) {
      const reference = columnIndex(cell.getAttribute('r') ?? '');
      const index = reference < 0 ? nextColumn : reference;
      nextColumn = index + 1;
      if (index >= sheetColumnLimit) { omitted = true; continue; }
      const type = cell.getAttribute('t');
      const value = elements(cell, 'v')[0]?.textContent ?? '';
      let text = value;
      if (type === 's') text = strings[Number(value)] ?? '';
      else if (type === 'inlineStr') text = Array.from(elements(cell, 't'), part => part.textContent).join('');
      else if (type === 'b') text = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value;
      if (text) hasContent = true;
      cells.set(index, text);
      columnCount = Math.max(columnCount, index + 1);
    }
    const row = tbody.insertRow();
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = source.getAttribute('r') || String(rowIndex + 1);
    row.append(label);
    for (let index = 0; index < nextColumn && index < sheetColumnLimit; index++) {
      row.insertCell().textContent = cells.get(index) ?? '';
    }
  }
  if (!hasContent) return note('ชีตนี้ไม่มีข้อมูลให้แสดง');
  for (const row of tbody.rows) {
    while (row.cells.length <= columnCount) row.insertCell();
  }
  const header = table.createTHead().insertRow();
  for (let index = -1; index < columnCount; index++) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    if (index >= 0) cell.textContent = index < 26 ? String.fromCharCode(65 + index) : 'A' + String.fromCharCode(39 + index);
    header.append(cell);
  }
  const region = document.createElement('div');
  region.className = 'td-preview-table-region';
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', 'ตารางข้อมูลในชีต');
  region.append(table);
  const container = document.createElement('div');
  container.append(region);
  if (omitted) container.append(note(`แสดงข้อมูลสูงสุด ${sheetRowLimit} แถวและ ${sheetColumnLimit} คอลัมน์`));
  return container;
}

async function spreadsheetPreview(files: Map<string, FileEntry>, body: HTMLElement, tools: HTMLElement, signal: AbortSignal, unavailable: string) {
  const [workbook, links, shared] = await Promise.all([
    officeXml(files, 'xl/workbook.xml', signal),
    officeXml(files, 'xl/_rels/workbook.xml.rels', signal),
    files.has('xl/sharedStrings.xml') ? officeXml(files, 'xl/sharedStrings.xml', signal) : null,
  ]);
  const paths = new Map(Array.from(elements(links, 'Relationship'), item => [item.getAttribute('Id'), item.getAttribute('TargetMode') === 'External' ? '' : sheetPath(item.getAttribute('Target') ?? '')]));
  const strings = shared ? Array.from(elements(shared, 'si'), item => Array.from(elements(item, 't'), part => part.textContent).join('')) : [];
  const sheets = Array.from(elements(workbook, 'sheet')).flatMap(item => {
    const relation = Array.from(item.attributes).find(attribute => attribute.localName === 'id');
    const target = paths.get(relation?.value ?? '');
    return target && files.has(target) && [null, 'visible'].includes(item.getAttribute('state'))
      ? [{ target, name: item.getAttribute('name') || 'ชีต' }] : [];
  });
  if (!sheets.length) throw new Error('Spreadsheet has no visible sheets');
  const tabs = document.createElement('div');
  tabs.className = 'td-preview-sheets';
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'เลือกชีต');
  let request = 0;
  async function show(index: number) {
    const activeRequest = ++request;
    [...tabs.children].forEach((button, position) => button.setAttribute('aria-pressed', String(position === index)));
    body.innerHTML = contentSkeleton('กำลังเปิดชีต…', 'detail');
    try {
      const xml = await officeXml(files, sheets[index].target, signal);
      if (activeRequest === request) body.replaceChildren(spreadsheetTable(xml, strings));
    } catch {
      if (!signal.aborted && activeRequest === request) body.replaceChildren(note(unavailable));
    }
  }
  for (const [index, sheet] of sheets.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'td-btn td-btn-secondary';
    button.textContent = sheet.name;
    button.addEventListener('click', () => void show(index));
    tabs.append(button);
  }
  if (sheets.length > 1) tools.replaceChildren(tabs);
  await show(0);
}

export async function renderArchivePreview(blob: Blob, extension: string, body: HTMLElement, tools: HTMLElement, signal: AbortSignal, unavailable: string) {
  signal.throwIfAborted();
  const reader = new ZipReader(new BlobReader(blob));
  let keepOpen = false;
  try {
    if (extension === 'zip') {
      const list = document.createElement('ul');
      list.className = 'td-preview-zip';
      const limit = 200;
      let truncated = false;
      for await (const entry of reader.getEntriesGenerator()) {
        signal.throwIfAborted();
        if (list.children.length >= limit) { truncated = true; break; }
        const row = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = entry.filename;
        const info = document.createElement('small');
        info.textContent = entry.directory ? 'โฟลเดอร์' : fileSize(entry.uncompressedSize);
        row.append(name, info);
        list.append(row);
      }
      body.replaceChildren(list.children.length ? list : note('ไฟล์ ZIP นี้ว่างเปล่า'));
      if (truncated) body.append(note(`แสดง ${limit} รายการแรก`));
      return;
    }
    const files = new Map<string, FileEntry>();
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted();
      if ('getData' in entry) files.set(entry.filename, entry);
      if (files.size > 2_000) throw new Error('Too many Office entries');
    }
    if (extension === 'docx') {
      wordPreview(await officeXml(files, 'word/document.xml', signal), body);
      return;
    }
    await spreadsheetPreview(files, body, tools, signal, unavailable);
    signal.throwIfAborted();
    keepOpen = true;
    signal.addEventListener('abort', () => { void reader.close().catch(() => {}); }, { once: true });
  } finally {
    if (!keepOpen) await reader.close();
  }
}
