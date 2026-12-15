import { expectedAccountHeader } from '../shared/request-account';
import { paths } from './icons';
import type { AppState, Person, Task } from './types';

export { statusLabel } from '../shared/workflow';
export const priorityLabel = { low: 'ต่ำ', normal: 'ปกติ', high: 'สูง' };
export const terminal = new Set(['done', 'cancelled', 'closed', 'mixed']);
const aliases = { 'alert-circle': 'circle-alert', 'check-circle': 'circle-check', 'gantt-chart': 'chart-gantt',
  'bar-chart-3': 'chart-no-axes-column', 'home': 'house', 'more-horizontal': 'ellipsis', 'menu-square': 'list' };
const colors = ['#7c67af', '#3977a4', '#a5684b', '#a35779', '#458567', '#55759a'];
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => escapeMap[c]);

export function loadingPopup() {
  return '<div class="loading-popup" role="status"><span data-loading-message></span></div>';
}

export function contentSkeleton(message: string, layout: 'list' | 'form' | 'detail' | 'text') {
  let placeholder: string;
  if (layout === 'list') {
    const row = '<div class="skeleton-row"><span class="skeleton skeleton-avatar"></span><div class="skeleton-stack"><span class="skeleton skeleton-short"></span><span class="skeleton skeleton-medium"></span></div></div>';
    placeholder = row.repeat(3);
  } else if (layout === 'form') {
    const field = '<div class="skeleton-field"><span class="skeleton skeleton-short"></span><span class="skeleton skeleton-control"></span></div>';
    placeholder = field.repeat(2) + '<span class="skeleton skeleton-control skeleton-medium"></span>';
  } else if (layout === 'text') {
    placeholder = '<span class="skeleton skeleton-medium"></span><span class="skeleton skeleton-short"></span>';
  } else {
    placeholder = '<span class="skeleton skeleton-heading"></span><span class="skeleton skeleton-short"></span><span class="skeleton skeleton-block"></span><span class="skeleton skeleton-medium"></span><span class="skeleton skeleton-block"></span>';
  }
  return `<div class="content-skeleton" role="status"><span class="skeleton-status">${esc(message)}</span><div class="skeleton-stack" aria-hidden="true">${placeholder}</div></div>`;
}

export function setLoadingNotice(host: ParentNode, message = '') {
  const label = host?.querySelector(':scope > [data-loading-message], :scope > .loading-popup > [data-loading-message]');
  if (label) label.textContent = message;
}

export function setButtonLoading(button: HTMLButtonElement, loading: boolean) {
  button.disabled = loading;
  button.toggleAttribute('data-button-loading', loading);
  if (loading) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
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

export function waitingNotice(task: Pick<Task,'waitingFor'>) {
  if (!task.waitingFor?.length) return '';
  return `<p class="form-help task-dependency">${icon('lock-keyhole',14)} รองานก่อนหน้า · ${esc(task.waitingFor.map(item=>item.title).join(', '))}</p>`;
}

export function canMoveAcrossBoardColumns(task: Task) {
  return Boolean((task.canChangeStatus ?? task.canEdit) && !task.boardMoveBlockedByMembership);
}

export function canMoveCardsOnBoard(parent: Task, state: AppState) {
  return parent.canManageBoardCards || (parent.canChangeStatus ?? parent.canEdit) || !parent.shared && state.projects.some(
    project => project.id === parent.projectId && project.memberIds.includes(state.user.id),
  );
}

export function canReorderBoardCard(task: Task) {
  return Boolean((task.canChangeStatus ?? task.canEdit) && (task.canManageStructure ?? task.canEdit));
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

export function assigneeChoices(people: Person[], selected: string[] = []) {
  const selectedIds = new Set(selected);
  return people.map(person => `<label><input type="checkbox" name="assigneeId" value="${esc(person.id)}"${selectedIds.has(person.id) ? ' checked' : ''}><span aria-hidden="true">${avatar(person)}</span><span>${esc(person.name)}</span></label>`).join('');
}

export function creationDestination(name: string, id?: string) {
  return `<p class="creation-destination"${id ? ` id="${esc(id)}" aria-live="polite"` : ''}>พื้นที่บันทึก <strong>${esc(name)}</strong></p>`;
}

export function updateAssigneeCount(group: Element) {
  const count = group.querySelector('[data-assignee-count]');
  if (!count) return;
  const total = group.querySelectorAll('input[name="assigneeId"]').length;
  const selected = group.querySelectorAll('input[name="assigneeId"]:checked').length;
  count.textContent = total ? `เลือก ${selected} จาก ${total} คน` : '';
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
  code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code; }
}

export function createRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function sendApi<T>(path: string, method: string, data?: unknown, accountId?: string): Promise<T> {
  const multipart = data instanceof FormData;
  const headers: Record<string,string> = {};
  if (data !== undefined && !multipart) headers['Content-Type'] = 'application/json';
  if (accountId) headers[expectedAccountHeader] = accountId;
  const response = await fetch(path, {
    method, credentials:'same-origin', headers,
    body: multipart ? data : JSON.stringify(data),
  });
  return apiJson<T>(response);
}

export function api<T = any>(path: string, method = 'GET', data?: unknown): Promise<T> {
  return sendApi<T>(path,method,data);
}

export function apiForAccount(accountId:string): typeof api {
  return <T = any>(path: string, method = 'GET', data?: unknown) => sendApi<T>(path,method,data,accountId);
}

export async function apiJson<T>(response: Response): Promise<T> {
  const result = await response.json();
  if (!response.ok) {
    throw new ApiError(result.error || 'ไม่สามารถบันทึกข้อมูลได้', response.status, result.code);
  }
  return result;
}
