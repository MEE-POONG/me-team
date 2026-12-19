import { paths } from '../client/icons.ts';
import { escapePublicText as esc, publicProjectCopyPath, publicProjectPath, renderPublicDonate } from '../shared/project-publication.ts';
import { statusLabel, statusOrder } from '../shared/workflow.ts';
import type { PublicProjectWork, PublicProjectWorkspace } from './project-publication.ts';

function icon(name:keyof typeof paths,size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

function statusPill(item:PublicProjectWork) {
  return item.status ? `<span class="mt-status mt-s-${item.status}"><i></i>${statusLabel[item.status]}</span>` : '';
}

export function renderPublicProjectWorkspace(project:PublicProjectWorkspace,key:string,query:URLSearchParams) {
  const path = publicProjectPath(key);
  const workByNumber = new Map(project.work.map(item=>[String(item.number),item]));
  const boardNumber = query.get('board');
  const cardNumber = query.get('card');
  const board = workByNumber.get(boardNumber);
  const card = workByNumber.get(cardNumber);
  if ((boardNumber !== null && !board) || (cardNumber !== null && (!board || !card || card.parent !== board.number))) return null;

  const list = query.get('view') === 'list';
  const rootPath = list ? `${path}?view=list` : path;
  const children = new Map<number | undefined,PublicProjectWork[]>();
  for (const item of project.work) {
    const siblings = children.get(item.parent);
    if (siblings) siblings.push(item);
    else children.set(item.parent,[item]);
  }
  function boardPath(number:number,card?:number) {
    const params = new URLSearchParams({board:String(number)});
    if (card !== undefined) params.set('card',String(card));
    if (list) params.set('view','list');
    return esc(`${path}?${params}`);
  }
  function checklist(item:PublicProjectWork,subtasks:PublicProjectWork[] = []) {
    const linked = new Set(item.checklist.map(entry=>entry.work));
    const entries = [...item.checklist,...subtasks.filter(task=>!linked.has(task.number)).map(task=>({title:task.title,work:task.number}))];
    if (!entries.length) return '';
    return `<section class="public-work-checklist"><h3>เช็กลิสต์</h3><ul>${entries.map(entry=>
      `<li>${entry.work === undefined ? esc(entry.title) : `<a href="${boardPath(entry.work)}">${esc(entry.title)}</a>`}</li>`,
    ).join('')}</ul></section>`;
  }
  function taskTile(item:PublicProjectWork) {
    const count = children.get(item.number)?.length ?? 0;
    return `<a class="mt-card mt-list-card public-work-tile ${item.status ? `mt-s-${item.status}` : 'public-work-neutral'}" aria-labelledby="work-${item.number}" href="${boardPath(item.number)}">
      <div class="mt-list-card-title"><div class="mt-title-line">${icon('clipboard-list')}<strong id="work-${item.number}">${esc(item.title)}</strong></div></div>
      <div class="public-work-card-foot">${statusPill(item)}<span>${count} การ์ด ${icon('chevron-right',15)}</span></div>
    </a>`;
  }
  function lane(title:string,items:PublicProjectWork[],current:PublicProjectWork,knownStatus?:string) {
    return `<section class="mt-column ${knownStatus ? `mt-s-${knownStatus}` : 'public-work-neutral'}">
      <header class="mt-column-head"><h3 class="mt-status">${knownStatus ? '<i></i>' : ''}${title}</h3><span class="mt-group-count">${items.length}</span></header>
      <div class="mt-card-list">${items.map(item=>`<article class="mt-card mt-board-card">
        <a class="mt-board-open" href="${boardPath(current.number,item.number)}"><strong>${esc(item.title)}</strong></a>
      </article>`).join('')}</div>
    </section>`;
  }

  const title = card?.title ?? board?.title ?? project.title;
  const headingIcon = board ? 'clipboard-list' : 'folder';
  const parent = board?.parent === undefined ? undefined : workByNumber.get(String(board.parent));
  const returnLink = card ? `<a class="secondary" href="${boardPath(board.number)}">${icon('arrow-left',16)}กลับบอร์ด</a>`
    : parent ? `<a class="secondary" href="${parent.parent === undefined ? boardPath(parent.number) : boardPath(parent.parent,parent.number)}">${icon('arrow-left',16)}${esc(parent.title)}</a>` : '';
  const header = `<header class="project-heading team-project-heading"><div class="project-identity">
    <span class="project-symbol">${icon(headingIcon,22)}</span><div><h1>${esc(title)}</h1>
    ${card || board ? statusPill(card ?? board) : '<p>โปรเจกต์สาธารณะ</p>'}</div></div>
    <div class="heading-actions">${returnLink}${board ? `<a class="secondary" href="${esc(rootPath)}">กลับโปรเจกต์</a>` : ''}
    ${!board && project.copyable ? `<a class="primary" href="${esc(publicProjectCopyPath(key))}">คัดลอกโปรเจกต์</a>` : ''}</div>
    </header>`;

  let section:string;
  if (card) {
    section = `<section class="tasks-section project-tasks task-list-page public-card-details"><h2>รายละเอียดการ์ด</h2>
      ${checklist(card,children.get(card.number)) || '<p class="form-help">ยังไม่มีเช็กลิสต์หรืองานย่อยที่เผยแพร่</p>'}</section>`;
  } else if (board) {
    const items = children.get(board.number) ?? [];
    const byStatus = statusOrder.map(status=>({status,items:items.filter(item=>item.status === status)})).filter(group=>group.items.length);
    const neutral = items.filter(item=>!item.status);
    section = `<section class="tasks-section project-tasks task-list-page"><div class="section-title"><h2>บอร์ดงาน</h2></div>
      ${checklist(board)}
      ${items.length ? `<div class="mt-view"><div class="mt-board mt-subtask-board${byStatus.length ? '' : ' public-board-single'}" ${byStatus.length > 1 ? 'role="region" aria-label="คอลัมน์บอร์ดงาน" tabindex="0"' : ''}>
        ${byStatus.map(group=>lane(statusLabel[group.status],group.items,board,group.status)).join('')}
        ${neutral.length ? lane('การ์ดในบอร์ด',neutral,board) : ''}</div></div>` : '<p class="form-help">ยังไม่มีการ์ดที่เผยแพร่ในบอร์ดนี้</p>'}</section>`;
  } else {
    const roots = children.get(undefined) ?? [];
    section = `${project.summary ? `<p class="project-description">${esc(project.summary)}</p>` : ''}
      ${project.donate ? renderPublicDonate(project.donate) : ''}
      <section class="tasks-section project-tasks task-list-page"><div class="section-title"><h2>รายการงาน</h2><span class="task-total">${roots.length} งาน</span>
      ${roots.length ? `<nav class="list-mode public-list-mode" aria-label="รูปแบบรายการ">
        <a href="${path}"${list ? '' : ' aria-current="page"'}>${icon('layout-grid',15)}การ์ด</a>
        <a href="${path}?view=list"${list ? ' aria-current="page"' : ''}>${icon('list',15)}ลิสต์</a></nav>` : ''}
      </div>${roots.length ? `<div class="mt-view ${list ? 'public-work-list' : 'mt-task-grid'}">${roots.map(taskTile).join('')}</div>`
        : '<p class="form-help">ยังไม่มีงานที่เผยแพร่</p>'}</section>`;
  }
  return {title,html:header+section};
}
