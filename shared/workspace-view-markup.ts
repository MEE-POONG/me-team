import { escapePublicText as esc } from './project-publication.ts';

const projectDate = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'});

export function workspaceProjectColor(value?:string) {
  return /^#[\da-f]{6}$/i.test(value ?? '') ? value : '#438d7e';
}

export function renderWorkspaceProjectCard({attributes = '',symbol,name,timestamp,settings = '',excerpt = '',work,people = '',actions = ''}:{
  attributes?:string; symbol:string; name:string; timestamp?:number; settings?:string;
  excerpt?:string; work:string; people?:string; actions?:string;
}) {
  return `<li class="workspace-project-card"${attributes}>
    <span class="workspace-project-card-head">${symbol}
      <span class="workspace-project-name">${name}${timestamp === undefined ? '' : `<time datetime="${new Date(timestamp).toISOString()}">${projectDate.format(timestamp)}</time>`}</span>
      ${settings}
    </span>
    ${excerpt ? `<span class="workspace-project-excerpt">${excerpt}</span>` : ''}
    <span class="workspace-project-work">${work}</span>
    ${people}${actions}
  </li>`;
}

export function renderWorkspaceProjectProgress(total:number,done:number,doing:number) {
  return total ? `<span class="workspace-project-work-count"><span>เสร็จ <strong>${done}/${total}</strong> งาน</span>${doing ? `<span>กำลังทำ <strong>${doing}</strong></span>` : ''}</span>
    <progress class="workspace-project-meter" aria-label="งานในโปรเจกต์ที่เสร็จแล้ว" value="${done}" max="${total}"></progress>` : 'ยังไม่มีงาน';
}

export function renderWorkspaceProjectRoster<T extends {name:string}>(
  rosterId:string,title:string,people:T[],portrait:(person:T)=>string,closeIcon:string,
) {
  if (!people.length) return '';
  const visible = people.slice(0,3);
  const remaining = people.length - visible.length;
  return `<button type="button" class="workspace-project-people" data-project-roster="${esc(rosterId)}" popovertarget="${esc(rosterId)}"
      aria-haspopup="dialog" aria-label="ดูรายชื่อ${esc(title)} (${people.length} คน)">
      <span class="workspace-project-avatars" aria-hidden="true">${visible.map(portrait).join('')}${remaining ? `<span class="avatar workspace-project-people-more">+${remaining}</span>` : ''}</span>
    </button>
    <div class="workspace-project-roster" id="${esc(rosterId)}" popover="auto" role="dialog" aria-labelledby="${esc(rosterId)}-title">
      <header><strong id="${esc(rosterId)}-title">${esc(title)}</strong>
        <button type="button" class="icon-btn" popovertarget="${esc(rosterId)}" popovertargetaction="hide" aria-label="ปิดรายชื่อ" autofocus>${closeIcon}</button></header>
      <ul>${people.map(person => `<li><span aria-hidden="true">${portrait(person)}</span><span>${esc(person.name)}</span></li>`).join('')}</ul>
    </div>`;
}

export function renderWorkspacePortrait(person:{name:string;imageUrl?:string}) {
  return person.imageUrl ? `<span class="avatar" title="${esc(person.name)}"><img alt="${esc(person.name)}" src="${esc(person.imageUrl)}" loading="lazy" draggable="false"></span>`
    : renderWorkspaceInitials(person.name);
}

export function linkedWorkspaceText(body:string) {
  return String(body || '').split(/(https?:\/\/[^\s<>"']+)/igu).map((part,index)=>{
    if (index % 2 === 0) return esc(part);
    try {
      const url = new URL(part);
      return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(part)}</a>`;
    } catch {
      return esc(part);
    }
  }).join('');
}

const avatarColors = ['#7c67af','#3977a4','#a5684b','#a35779','#458567','#55759a'];

export function renderWorkspaceInitials(name:string,colored = true) {
  const initials = name.trim().split(/\s+/u).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase();
  let hash = 0;
  if (colored) for (const c of name) hash = ((hash * 31) + c.codePointAt(0)) >>> 0;
  return `<span class="avatar" title="${esc(name)}" aria-label="${esc(name)}"${colored ? ` style="--avatar:${avatarColors[hash % avatarColors.length]}"` : ''}>${esc(initials)}</span>`;
}

export function renderWorkspaceAvatars<T extends {name:string}>(people:T[],preview:boolean,avatar:(person:T)=>string) {
  const emptyLabel = preview ? 'ยังไม่มีรายชื่อในบอร์ด' : 'ยังไม่ได้มอบหมาย';
  if (!people.length) return `<span class="mt-dash" aria-label="${emptyLabel}">—</span>`;
  const visible = people.slice(0,3);
  const remaining = people.length - visible.length;
  const names = (preview ? visible : people).map(person=>person.name);
  if (preview && remaining) names.push(`และอีก ${remaining} คน`);
  const label = esc((preview ? 'รายชื่อในบอร์ด · ' : '') + names.join(', '));
  return `<span class="mt-avatars" role="img" title="${label}" aria-label="${label}">${visible.map(avatar).join('')}${remaining ? `<span class="mt-overflow">+${remaining}</span>` : ''}</span>`;
}

export function renderWorkspaceBoardRoster<T extends {name:string}>({key,title,people,portrait,closeIcon,deferList = false}:{
  key:string; title:string; people:{person:T;label:string;tag?:string}[];
  portrait:(person:T)=>string; closeIcon:string; deferList?:boolean;
}) {
  if (!people.length) return '';
  const id = `mt-board-roster-${esc(key)}`;
  const count = `${people.length} คน`;
  const list = `<ul>${people.map(({person,label,tag})=>`<li class="mt-board-person"${tag ? ` data-participation-tag="${esc(tag)}"` : ''}>
    <span class="mt-board-person-avatar" aria-hidden="true">${portrait(person)}</span>
    <span><strong>${esc(person.name)}</strong><small>${esc(label)}</small></span>
  </li>`).join('')}</ul>`;
  return `<div class="mt-board-people">
    <button type="button" class="mt-board-roster-trigger" popovertarget="${id}" aria-haspopup="dialog"
      aria-label="ดูรายชื่อ ${count} · ${esc(title)}" title="ดูรายชื่อ ${count}">
      <span aria-hidden="true">${renderWorkspaceAvatars(people.map(({person})=>person),true,portrait)}</span>
    </button>
    <div class="mt-board-roster" id="${id}" popover="auto" role="dialog" aria-labelledby="${id}-title">
      <header><strong id="${id}-title">รายชื่อในการ์ด · ${count}</strong>
        <button type="button" class="mt-icon-button" popovertarget="${id}" popovertargetaction="hide"
          aria-label="ปิดรายชื่อ" autofocus>${closeIcon}</button></header>
      ${deferList ? `<template>${list}</template>` : list}
    </div>
  </div>`;
}

type CardParts = {
  tone:string; finished?:boolean; attributes?:string; cover?:string; heading?:string; name:string; actions?:string;
  description?:string; progress?:string; checklist?:string; metadata?:string; people?:string; children?:string;
};

export function renderWorkspaceTaskCard({tone,finished,attributes = '',cover = '',heading = '',name,actions = '',description = '',
  progress = '',checklist = '',metadata = '',people = '',children = ''}:CardParts) {
  return `<article class="mt-card mt-list-card ${esc(tone)}${finished ? ' mt-finished-card' : ''}"${attributes}>
    ${cover}
    <div class="mt-list-card-title">
      ${heading ? `<div class="mt-list-card-head">${heading}</div>` : ''}
      ${name}${actions ? `<div class="mt-list-card-project">${actions}</div>` : ''}
    </div>
    ${description ? `<p class="mt-list-card-description">${esc(description)}</p>` : ''}
    ${progress}${checklist}
    ${metadata || people ? `<div class="mt-list-card-foot"><div class="mt-list-card-meta">${metadata}</div>${people}</div>` : ''}
    ${children}
  </article>`;
}

export function renderWorkspaceTaskRow({attributes = '',name,cells}:{
  attributes?:string; name:string; cells:string;
}) {
  return `<tr class="mt-task-row"${attributes}><td class="mt-task-cell">${name}</td>${cells}</tr>`;
}

export function renderWorkspaceChecklistProgress(progress?:{done:number;total:number}) {
  if (!progress?.total) return '';
  const {done,total} = progress;
  const percent = Math.floor(100*done/total);
  return `<span class="mt-checklist-progress">
    <span class="mt-checklist-progress-label"><span>เช็กลิสต์ · ${done}/${total}</span><strong>${percent}%</strong></span>
    <progress aria-label="เช็กลิสต์ที่ทำเสร็จ" value="${done}" max="${total}"></progress>
  </span>`;
}

export function renderWorkspaceBoardCard({attributes = '',open,foot = '',notice = '',reference,children = ''}:{
  attributes?:string; open:string; foot?:string; notice?:string; reference:string; children?:string;
}) {
  return `<article class="mt-card mt-board-card"${attributes}>
    ${open}${foot ? `<div class="mt-card-foot">${foot}</div>` : ''}
    ${notice}<div class="mt-board-reference">${reference}</div>${children}
  </article>`;
}

export function renderWorkspaceBoardColumn({tone,attributes = '',title,count,actions = '',beforeCards = '',cards}:{
  tone:string; attributes?:string; title:string; count:number; actions?:string; beforeCards?:string; cards:string;
}) {
  return `<section class="mt-column ${esc(tone)}"${attributes}>
    <header class="mt-column-head">${title}<span class="mt-group-count">${count}</span>${actions}</header>
    ${beforeCards}<div class="mt-card-list">${cards}</div>
  </section>`;
}

export function renderWorkspaceProjectHeader({symbol,identity,actions = ''}:{symbol:string; identity:string; actions?:string}) {
  return `<header class="project-heading team-project-heading"><div class="project-identity">${symbol}<div>${identity}</div></div>
    ${actions ? `<div class="heading-actions">${actions}</div>` : ''}
  </header>`;
}

export function renderWorkspaceTaskDocument({cover = '',intro,sections}:{
  cover?:string; intro:string; sections:string;
}) {
  return `<article class="td-document" aria-labelledby="td-title">${cover}${intro}${sections}</article>`;
}
