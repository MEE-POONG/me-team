import { DomUtils, Parser, parseDocument } from 'htmlparser2';
import sanitizeHtml from 'sanitize-html';

const alignedBlocks = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const textBlocks = new Set([...alignedBlocks, 'pre']);
const containers = new Set(['li', 'blockquote', 'td', 'th', 'div']);
const structuralBlocks = new Set(['hr', 'table']);
const panelKinds = new Set(['info', 'success', 'warning', 'error']);
const safeColor = /^(?:#(?:[\da-f]{3}|[\da-f]{6})|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i;
const safeAlignment = {'text-align': [/^(?:left|center|right|justify)$/]};
const boundedSpan = /^(?:[1-9]|[1-9]\d|100)$/;
const mentionAttribute = 'data-mention-id';

export function commentMentionIds(source: string) {
  const ids = new Set<string>();
  if (source.includes(mentionAttribute)) {
    new Parser({ onopentag(tag, attrs) {
      const id = attrs[mentionAttribute];
      if (tag === 'span' && /^[\w-]{1,100}$/.test(id ?? '')) ids.add(id);
    } }).end(source);
  }
  return [...ids];
}

export function cleanTaskDescription(source: string, mentionNames?: ReadonlyMap<string, string>) {
  const allowMentions = Boolean(mentionNames?.size);
  let html = sanitizeHtml(source, {
    allowedTags: [...alignedBlocks, 'br', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'a',
      'span', 'mark', 'hr', 'div', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
    allowedAttributes: {
      ...Object.fromEntries(alignedBlocks.map(tag => [tag, ['style']])),
      a: ['href', 'target', 'rel'], ol: ['start'], span: allowMentions ? ['style', mentionAttribute] : ['style'], mark: ['style', 'data-color'],
      ul: ['data-type'], li: ['data-type', 'data-checked'], div: ['data-callout'],
      code: ['class'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'],
    },
    allowedClasses: {code: [/^language-[a-z0-9_-]{1,24}$/]},
    allowedStyles: {
      ...Object.fromEntries(alignedBlocks.map(tag => [tag, safeAlignment])),
      span: {color: [safeColor]},
      mark: {'background-color': [safeColor]},
    },
    allowedSchemes: ['http', 'https'],
    allowProtocolRelative: false,
    nestingLimit: 24,
    transformTags: {
      a(_tag, {href = ''}) {
        const target = URL.parse(href);
        if (!target || !['http:', 'https:'].includes(target.protocol)) return {tagName: 'span', attribs: {}};
        return {tagName: 'a', attribs: {href: target.href, target: '_blank', rel: 'noopener noreferrer'}};
      },
      ul: (tagName, attrs) => ({tagName, attribs: attrs['data-type'] === 'taskList' ? {'data-type': 'taskList'} : {}}),
      li: (tagName, attrs) => ({
        tagName,
        attribs: attrs['data-type'] === 'taskItem'
          ? {'data-type': 'taskItem', 'data-checked': String(attrs['data-checked'] === 'true')} : {},
      }),
      div: (tagName, attrs) => ({
        tagName, attribs: panelKinds.has(attrs['data-callout']) ? {'data-callout': attrs['data-callout']} : {},
      }),
      mark(tagName, attribs) {
        if (!safeColor.test(attribs['data-color'] || '')) delete attribs['data-color'];
        return {tagName, attribs};
      },
      td: cleanCell,
      th: cleanCell,
    },
  });
  if (allowMentions) {
    const root = parseDocument(html);
    for (const span of DomUtils.getElementsByTagName('span', root.children)) {
      const id = span.attribs[mentionAttribute];
      if (!id) continue;
      const name = mentionNames.get(id);
      if (!name) {
        delete span.attribs[mentionAttribute];
        continue;
      }
      const safeLabel = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      span.attribs = { [mentionAttribute]: id };
      span.children = [];
      for (const text of [...parseDocument('@' + safeLabel).children]) DomUtils.appendChild(span, text);
    }
    html = DomUtils.getOuterHTML(root, { encodeEntities: 'utf8' });
  }
  const text: string[] = [];
  const mentionIds = new Set<string>();
  let hasStructure = false;
  new Parser({
    ontext(chunk) { text.push(chunk); },
    onopentag(tag, attrs) {
      if (tag === 'br') text.push('\n');
      if (tag === 'span' && attrs[mentionAttribute]) mentionIds.add(attrs[mentionAttribute]);
      if (structuralBlocks.has(tag) || (tag === 'div' && attrs['data-callout'])) hasStructure = true;
    },
    onclosetag(tag) {
      if (textBlocks.has(tag) || (containers.has(tag) && !text.at(-1)?.endsWith('\n'))) text.push('\n');
    },
  }).end(html);
  return {text: text.join('').trim(), html, hasStructure, mentionIds: [...mentionIds]};
}

function cleanCell(tagName: string, attribs: Record<string, string>) {
  for (const attribute of ['colspan', 'rowspan']) {
    if (!boundedSpan.test(attribs[attribute] || '')) delete attribs[attribute];
  }
  return {tagName, attribs};
}
