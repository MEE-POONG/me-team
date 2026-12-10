import { Parser } from 'htmlparser2';
import sanitizeHtml from 'sanitize-html';

const textBlocks = new Set(['p', 'h2', 'h3', 'pre']);
const containers = new Set(['li', 'blockquote']);

export function cleanTaskDescription(source: string) {
  const html = sanitizeHtml(source, {
    allowedTags: ['p', 'h2', 'h3', 'br', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'a'],
    allowedAttributes: { a: ['href', 'target', 'rel'], ol: ['start'] },
    allowedSchemes: ['http', 'https'],
    allowProtocolRelative: false,
    nestingLimit: 24,
    transformTags: {
      a(_tag, { href = '' }) {
        const target = URL.parse(href);
        if (!target || !['http:', 'https:'].includes(target.protocol)) return { tagName: 'span', attribs: {} };
        return { tagName: 'a', attribs: { href: target.href, target: '_blank', rel: 'noopener noreferrer' } };
      },
    },
  });
  const text: string[] = [];
  new Parser({
    ontext(chunk) { text.push(chunk); },
    onopentag(tag) { if (tag === 'br') text.push('\n'); },
    onclosetag(tag) {
      if (textBlocks.has(tag) || (containers.has(tag) && !text.at(-1)?.endsWith('\n'))) text.push('\n');
    },
  }).end(html);
  return { text: text.join('').trim(), html };
}
