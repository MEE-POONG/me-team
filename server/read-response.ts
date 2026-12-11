import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gzip as compress } from 'node:zlib';

const gzip = promisify(compress);

export function matchesEntityTag(header: string | undefined, tag: string) {
  if (!header) return false;
  const value = tag.replace(/^W\//, '');
  return header.split(',').some(entry => {
    const candidate = entry.trim();
    return candidate === '*' || candidate.replace(/^W\//, '') === value;
  });
}

function acceptsGzip(value = '') {
  const qualities = new Map<string, number>();
  for (const range of value.split(',')) {
    const [coding, ...parameters] = range.toLowerCase().split(';').map(part => part.trim());
    if (coding !== 'gzip' && coding !== '*') continue;
    const q = parameters.find(parameter => /^q\s*=/.test(parameter));
    const quality = q === undefined ? 1 : Number(q.split('=')[1].trim());
    if (Number.isFinite(quality) && quality >= 0 && quality <= 1) qualities.set(coding, quality);
  }
  return (qualities.get('gzip') ?? qualities.get('*') ?? 0) > 0;
}

export async function readJsonResponse(req: IncomingMessage, res: ServerResponse, data: unknown, revalidate = false) {
  const payload = Buffer.from(JSON.stringify(data));
  const headers: Record<string, string | number> = {
    'Cache-Control': 'private, no-store',
    Vary: 'Accept-Encoding',
  };
  if (revalidate) {
    const tag = `W/"${createHash('sha256').update(payload).digest('base64url')}"`;
    headers.ETag = tag;
    if (matchesEntityTag(req.headers['if-none-match'], tag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }
  let body = payload;
  if (payload.length >= 1024 && acceptsGzip(req.headers['accept-encoding'])) {
    const compressed = await gzip(payload, { level: 4 });
    if (compressed.length < payload.length) {
      body = compressed;
      headers['Content-Encoding'] = 'gzip';
    }
  }
  res.writeHead(200, {
    ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length,
  });
  res.end(body);
}
