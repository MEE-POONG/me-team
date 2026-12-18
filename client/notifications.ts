import { activityPreference, notificationPreferences, publicationResultLabel } from '../shared/notifications';
import { collaborationQuery, type CollaborationEntry } from '../shared/collaboration';
import type { InboxNotification, NotificationFeed, NotificationPreference } from '../shared/notifications';
import { workspaceRoutePath } from '../shared/routes';
import { feedbackThreadPath } from '../shared/feedback';
import { roleLabel } from './collaboration';
import { dateLabel, esc, icon, statusLabel } from './ui';

const timeFormat = new Intl.DateTimeFormat('th-TH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok',
});
const batchSize = 25;

export const notificationCategories = {
  due: { label: 'กำหนดส่ง', help: 'งานที่มอบหมายให้คุณ ภายใน 3 วันและงานเลยกำหนด' },
  assignments: { label: 'การมอบหมายและหน้าที่', help: 'เมื่อมีคนมอบหมายงานหรือบันทึกหน้าที่ให้คุณ' },
  comments: { label: 'ความคิดเห็นและการตอบกลับ', help: 'ความคิดเห็นในงานของคุณ การตอบกลับ และเมื่อมีคนแท็กคุณ' },
  changes: { label: 'การเปลี่ยนแปลงงาน', help: 'การเปลี่ยนสถานะและกำหนดส่งในงานที่คุณสร้างหรือรับผิดชอบ' },
  publication: { label: 'เผยแพร่โปรเจกต์', help: 'คำขอเผยแพร่หน้าสาธารณะและผลการพิจารณา' },
  access: { label: 'สิทธิ์และคำเชิญ', help: 'คำเชิญใหม่ ผลอนุมัติ และสิทธิ์โปรเจกต์ที่เพิ่มให้คุณ' },
} satisfies Record<NotificationPreference, { label: string; help: string }>;

export type InboxFilters = {
  unreadOnly: boolean; category: 'all' | 'feedback' | NotificationPreference; limit: number;
};

export const initialInboxFilters: InboxFilters = { unreadOnly: false, category: 'all', limit: batchSize };

function categoryFor(item: InboxNotification) {
  if (item.kind === 'feedback-replied') return 'feedback';
  if (item.kind === 'access-invited' || item.kind === 'access-approved' || item.kind === 'access-granted') return 'access';
  if ('projectId' in item) return 'publication';
  return 'createdAt' in item ? activityPreference[item.kind] : 'due';
}

function itemLabel(item: InboxNotification): [string, string] {
  switch (item.kind) {
    case 'upcoming': return ['ใกล้ครบกำหนด', 'calendar-days'];
    case 'overdue': return ['เลยกำหนดส่ง', 'alarm-clock'];
    case 'assigned': return ['มอบหมายงานให้คุณ', 'user-round-plus'];
    case 'duty': return ['ระบุหน้าที่ให้คุณ', 'pencil'];
    case 'access-invited': return ['มีคำเชิญใหม่สำหรับคุณ', 'user-round-plus'];
    case 'access-approved': return ['คำเชิญสำหรับคุณได้รับอนุมัติแล้ว', 'circle-check'];
    case 'access-granted': return ['เพิ่มสิทธิ์ให้คุณแล้ว', 'user-round-plus'];
    case 'comment': return ['แสดงความคิดเห็น', 'message-square'];
    case 'reply': return ['ตอบกลับความคิดเห็นของคุณ', 'message-circle'];
    case 'feedback-replied': return ['ทีมงานตอบกลับข้อเสนอแนะ', 'message-square'];
    case 'mention': return ['แท็กคุณในความคิดเห็น', 'at-sign'];
    case 'publication-request': return ['ส่งคำขอเผยแพร่', 'globe'];
    case 'publication-approved': return [publicationResultLabel[item.kind], 'circle-check'];
    case 'publication-rejected':
    case 'publication-cancelled': return [publicationResultLabel[item.kind], 'circle-alert'];
    case 'changed':
      if (item.status && item.deadline) return ['เปลี่ยนสถานะและกำหนดส่ง', 'history'];
      return item.status ? ['เปลี่ยนสถานะ', 'arrow-left-right'] : ['เปลี่ยนกำหนดส่ง', 'calendar-days'];
  }
}

function row(item: InboxNotification) {
  const [label, glyph] = itemLabel(item);
  const toggle = item.alreadyRead ? 'ทำเครื่องหมายว่ายังไม่อ่าน' : 'ทำเครื่องหมายว่าอ่านแล้ว';
  const actor = 'actorName' in item ? item.actorName : '';
  const meta = [
    item.workspaceName,
    'dueDate' in item ? dateLabel(item.dueDate) : '',
    item.kind === 'changed' && item.status ? `${statusLabel[item.status.from]} → ${statusLabel[item.status.to]}` : '',
    item.kind === 'changed' && item.deadline ? `${dateLabel(item.deadline.from)} → ${dateLabel(item.deadline.to)}` : '',
  ].filter(Boolean).map(esc).join(' · ');
  const target = item.kind === 'feedback-replied'
    ? `a class="inbox-open" href="${esc(feedbackThreadPath(item.threadId))}"`
    : `button class="inbox-open" type="button" data-notification-open="${esc(item.id)}"`;
  const closeTarget = item.kind === 'feedback-replied' ? 'a' : 'button';
  return `<li class="inbox-row" data-unread="${!item.alreadyRead}">
    <${target}>
      <span class="utility-icon inbox-icon ${item.kind}">${icon(glyph, 19)}</span>
      <span class="inbox-description">
        <span class="inbox-event">${actor ? `<b>${esc(actor)}</b> ` : ''}${label}</span>
        <span class="inbox-task">${esc(item.title)}</span>
        ${meta ? `<span class="inbox-meta">${meta}</span>` : ''}
        ${'createdAt' in item ? `<time class="inbox-time" datetime="${esc(item.createdAt)}">${esc(timeFormat.format(new Date(item.createdAt)))}</time>` : ''}
      </span>
      ${item.alreadyRead ? '' : '<i class="unread-dot" aria-label="ยังไม่อ่าน"></i>'}
    </${closeTarget}>
    <button type="button" class="icon-btn inbox-toggle" data-notification-toggle="${esc(item.id)}" title="${toggle}" aria-label="${toggle} · ${esc(item.title)}">
      ${icon(item.alreadyRead ? 'bell' : 'check', 18)}
    </button>
  </li>`;
}

export function notificationItems(feed: NotificationFeed, filters: InboxFilters) {
  const matching = feed.items.filter(item => (!filters.unreadOnly || !item.alreadyRead)
    && (filters.category === 'all' || categoryFor(item) === filters.category));
  if (!matching.length) {
    const allDisabled = Object.values(feed.preferences).every(enabled => !enabled);
    const title = allDisabled ? 'ปิดการแจ้งเตือนในเว็บอยู่' : filters.unreadOnly ? 'ไม่มีการแจ้งเตือนที่ยังไม่อ่าน' : 'ยังไม่มีการแจ้งเตือน';
    return `<div class="utility-list"><div class="empty-panel"><span>${icon(allDisabled ? 'settings' : 'bell', 25)}</span><h2>${title}</h2>
      ${allDisabled ? '<p>เลือกประเภทการแจ้งเตือนได้ในหน้าตั้งค่า</p>' : ''}</div></div>`;
  }
  const groups = [
    { title: 'กำหนดส่ง', items: matching.filter(item => categoryFor(item) === 'due') },
    { title: 'กิจกรรมล่าสุด', items: matching.filter(item => categoryFor(item) !== 'due') },
  ];
  const more = groups.reduce((count, group) => count + Math.max(0, group.items.length - filters.limit), 0);
  return groups.filter(group => group.items.length).map(group =>
    `<section class="inbox-group"><h2>${group.title}</h2><ul class="utility-list inbox-list">${group.items.slice(0, filters.limit).map(row).join('')}</ul></section>`
  ).join('') + (more
    ? `<button type="button" class="secondary inbox-more" data-action="inbox-more">ดูเพิ่มเติม <span>(${more})</span></button>`
    : '');
}

export function projectInvitationNotifications(invites: CollaborationEntry[]) {
  if (!invites.length) return '';
  return `<section class="inbox-group"><h2>คำเชิญโปรเจกต์ที่รอตอบรับ</h2><ul class="utility-list inbox-list">${invites.map(invite => {
    const href = workspaceRoutePath('shared') + '?' + new URLSearchParams({ [collaborationQuery]: invite.id });
    return `<li class="inbox-row"><a class="inbox-open" href="${esc(href)}">
      <span class="utility-icon inbox-icon">${icon('user-round-plus', 19)}</span>
      <span class="inbox-description"><span class="inbox-task">${esc(invite.title)}</span>
        <span class="inbox-meta">${esc(roleLabel(invite.role, 'project'))}${invite.inviterName ? ` · จาก ${esc(invite.inviterName)}` : ''}</span></span>
      ${icon('chevron-right', 16)}
    </a></li>`;
  }).join('')}</ul></section>`;
}

export function notificationsPage(filters: InboxFilters, unread: number, items: string, invitations: string, canSendFeedback:boolean) {
  const options = [
    '<option value="all">ทุกประเภท</option>',
    ...notificationPreferences.map(key => `<option value="${key}"${filters.category === key ? ' selected' : ''}>${notificationCategories[key].label}</option>`),
    ...(canSendFeedback ? [`<option value="feedback"${filters.category === 'feedback' ? ' selected' : ''}>ข้อเสนอแนะ</option>`] : []),
  ];
  return `<div class="inbox-page">
    <div class="heading basic inbox-heading"><div><h1>การแจ้งเตือน</h1></div>
      <div class="heading-actions">
        ${canSendFeedback ? `<a class="secondary" href="${feedbackThreadPath()}" data-page="feedback">${icon('message-square',17)}ข้อเสนอแนะของฉัน</a>` : ''}
        <button type="button" class="secondary" data-action="read-all"${unread ? '' : ' disabled'}>${icon('check-check', 17)}อ่านทั้งหมด</button>
        <button type="button" class="secondary" data-action="settings" aria-haspopup="dialog">${icon('settings', 17)}ตั้งค่า</button>
      </div>
    </div>
    <div data-inbox-invitations>${invitations}</div>
    <div class="inbox-filters">
      <div class="inbox-tabs" role="group" aria-label="สถานะการอ่าน">
        <button type="button" data-inbox-read="all" aria-pressed="${!filters.unreadOnly}">ทั้งหมด</button>
        <button type="button" data-inbox-read="unread" aria-pressed="${filters.unreadOnly}">ยังไม่อ่าน <span data-notification-count${unread ? '' : ' hidden'}>${unread}</span></button>
      </div>
      <select class="inbox-category" data-notification-category aria-label="ประเภทการแจ้งเตือน">${options.join('')}</select>
    </div>
    <div data-inbox-items>${items}</div>
  </div>`;
}
