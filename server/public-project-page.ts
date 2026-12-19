import type { IncomingMessage, ServerResponse } from 'node:http';
import { escapePublicText, publicProjectCopyPath, renderPublicProject } from '../shared/project-publication.ts';
import { readSnapshot, type Store } from './mongo.ts';
import { readPublicProject } from './project-publication.ts';

export async function sendPublicProjectPage(store:Store, req:IncomingMessage, res:ServerResponse, key:string) {
  const headers = {
    'Cache-Control':'private, no-store, max-age=0',
    'X-Robots-Tag':'noindex, nofollow, noarchive',
    'Referrer-Policy':'no-referrer',
    'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405,{...headers,Allow:'GET, HEAD'});
    res.end();
    return;
  }
  const content = await readSnapshot(store,tx=>readPublicProject(tx,key));
  const title = content?.title ?? 'ไม่พบหน้าโปรเจกต์';
  res.writeHead(content ? 200 : 404,headers);
  if (req.method === 'HEAD') return res.end();
  res.end(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escapePublicText(title)} · MeTeam</title><link rel="stylesheet" href="/public-project.css">
    ${content ? '<script src="/public-project-revalidate.js" defer></script>' : ''}</head><body class="public-project-page">
    <header class="public-project-header"><a href="/">MeTeam</a><span>โปรเจกต์สาธารณะ</span></header>
    <main class="public-project-main">${content ? renderPublicProject(content,false,content.copyable ? publicProjectCopyPath(key) : undefined)
      : '<h1>ไม่พบหน้าโปรเจกต์</h1><p>ลิงก์นี้ยังไม่เปิดให้เข้าถึง</p>'}</main>
    </body></html>`);
}
