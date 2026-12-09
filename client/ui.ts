import { paths } from './icons';

export { statusLabel } from '../shared/workflow';
export const priorityLabel = { low: 'ต่ำ', normal: 'ปกติ', high: 'สูง' };
export const terminal = new Set(['done', 'cancelled', 'closed', 'mixed']);
const aliases = { 'alert-circle': 'circle-alert', 'check-circle': 'circle-check', 'gantt-chart': 'chart-gantt',
  'bar-chart-3': 'chart-no-axes-column', 'home': 'house', 'more-horizontal': 'ellipsis', 'menu-square': 'list' };
const colors = ['#7c67af', '#3977a4', '#a5684b', '#a35779', '#458567', '#55759a'];
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => escapeMap[c]);

export function loadingNotice(message = '', popup = false) {
  return `<div class="loading-notice${popup ? ' loading-popup' : ''}" role="status"><span class="loading-spinner" aria-hidden="true"></span><span data-loading-message>${esc(message)}</span></div>`;
}

export function setLoadingNotice(host: ParentNode, message = '') {
  const label = host?.querySelector(':scope > [data-loading-message], :scope > .loading-popup > [data-loading-message]');
  if (label) label.textContent = message;
}

export type ImageEntity = 'users' | 'workspaces' | 'projects' | 'tasks';
export function imagePath(kind: ImageEntity, id: string) { return `/api/${kind}/${encodeURIComponent(id)}/image`; }
export function entityImageSrc(kind: ImageEntity, id: string, url?: string) {
  const path = imagePath(kind, id);
  return typeof url === 'string' && (url === path || url.startsWith(path + '?')) ? url : '';
}

export function icon(name, size = 18) {
  const body = paths[name] || paths[aliases[name]] || paths.circle;
  return '<svg class="icon" aria-hidden="true" width="' + Number(size) + '" height="' + Number(size) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
}

export function avatar(person) {
  if (!person) return '';
  const name = String(person.name ?? '').trim();
  const photo = entityImageSrc('users', person.id, person.imageUrl);
  if (photo) return `<span class="avatar" title="${esc(name)}"><img alt="${esc(name)}" src="${esc(photo)}"></span>`;
  let hash = 0;
  for (const c of name) hash = ((hash * 31) + c.codePointAt(0)) >>> 0;
  const initials = name.split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  return '<span class="avatar" title="' + esc(name) + '" aria-label="' + esc(name) + '" style="--avatar:' + colors[hash % colors.length] + '">' + esc(initials) + '</span>';
}

export function dateLabel(value) {
  if (!value) return 'ไม่ระบุ';
  const date = new Date(String(value).slice(0, 10) + 'T12:00:00');
  return Number.isNaN(date.getTime()) ? 'ไม่ระบุ' : date.toLocaleDateString('th-TH', {day:'numeric', month:'short'});
}

const bangkokDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Bangkok', year:'numeric', month:'2-digit', day:'2-digit'});
export function todayKey() { return bangkokDate.format(new Date()); }
export function shiftDate(value, days) {
  const date = new Date(value + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function projectColor(value) {
  return /^#[\da-f]{6}$/i.test(value || '') ? value : '#438d7e';
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export async function api<T = any>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const multipart = data instanceof FormData;
  const response = await fetch(path, {
    method, credentials:'same-origin', headers: data === undefined || multipart ? {} : {'Content-Type':'application/json'},
    body: multipart ? data : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new ApiError(result.error || 'ไม่สามารถบันทึกข้อมูลได้', response.status);
  }
  return result;
}
