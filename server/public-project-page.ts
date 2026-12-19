import type { IncomingMessage, ServerResponse } from 'node:http';
import { escapePublicText, publicProjectDirectoryPath, publicProjectPath } from '../shared/project-publication.ts';
import { readSnapshot, type Store } from './mongo.ts';
import { readPublicProjectWorkspace } from './project-publication.ts';
import { renderPublicProjectWorkspace } from './public-project-view.ts';

export async function sendPublicProjectPage(store:Store, req:IncomingMessage, res:ServerResponse, key:string) {
  const headers = {
    'Cache-Control':'private, no-store, max-age=0',
    'X-Robots-Tag':'noindex, nofollow, noarchive',
    'Referrer-Policy':'no-referrer',
    'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; style-src 'self'; style-src-attr 'unsafe-inline'; script-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405,{...headers,Allow:'GET, HEAD'});
    res.end();
    return;
  }
  const query = new URL(req.url,'http://localhost').searchParams;
  const project = await readSnapshot(store,tx=>readPublicProjectWorkspace(tx,key,query));
  const content = project && renderPublicProjectWorkspace(project,key,query);
  const title = content?.title ?? 'ไม่พบหน้าโปรเจกต์';
  res.writeHead(content ? 200 : 404,headers);
  if (req.method === 'HEAD') return res.end();
  res.end(`<!doctype html><html lang="th" data-accent="blue" data-mode="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escapePublicText(title)} · MeTeam</title>
    ${['styles','views','task','theme-fonts','theme','public-project'].map(file=>`<link rel="stylesheet" href="/${file}.css">`).join('')}
    ${content ? '<script src="/public-project-revalidate.js" defer></script>' : ''}</head><body class="public-project-page">
    <header class="topbar public-project-header"><a href="/">MeTeam</a><a href="${publicProjectDirectoryPath}">เยี่ยมชมโปรเจกต์</a></header>
    <main class="public-project-main">${content ? content.html : project
      ? `<h1>ไม่พบงานที่เผยแพร่</h1><a class="secondary" href="${publicProjectPath(key)}">กลับโปรเจกต์</a>`
      : '<h1>ไม่พบหน้าโปรเจกต์</h1><p>ลิงก์นี้ยังไม่เปิดให้เข้าถึง</p>'}</main>
    </body></html>`);
}
