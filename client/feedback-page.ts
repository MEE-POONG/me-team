import {
  feedbackCategories, feedbackContextFields, feedbackPages, feedbackReplyLimit, feedbackStatusLabels, feedbackThreadIdPattern,
  feedbackThreadPath, type FeedbackList, type FeedbackReply, type FeedbackSummary, type FeedbackThread,
} from '../shared/feedback';
import { workspaceRoutePath } from '../shared/routes';
import { apiForAccount, contentSkeleton, createRequestId, esc, icon } from './ui';

const time = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
const stamp = (date:string) => `<time datetime="${esc(date)}">${esc(time.format(new Date(date)))}</time>`;
const status = (item:FeedbackSummary) =>
  `<span class="feedback-status-badge" data-status="${esc(item.status)}">${feedbackStatusLabels[item.status]}</span>`;
const retry = (error:Error) =>
  `<div class="feedback-page-error"><p role="alert">${esc(error.message)}</p><button type="button" class="secondary" data-feedback-retry>ลองอีกครั้ง</button></div>`;

function post(reply:FeedbackReply, original = false) {
  return `<li class="feedback-post" data-author="${reply.author}">
    <div class="feedback-post-meta"><strong>${reply.author === 'support' ? 'ทีมงาน MeTeam' : 'คุณ'}</strong>
      ${stamp(reply.createdAt)}
      ${reply.status ? `<span class="feedback-status-badge" data-status="${esc(reply.status)}">${feedbackStatusLabels[reply.status]}</span>` : ''}
    </div>
    <p>${esc(reply.message)}</p>${original ? '<div data-feedback-context></div>' : ''}
  </li>`;
}

function contextMarkup(context:FeedbackThread['context']) {
  if (!context) return '';
  return `<dl class="feedback-context-details">
    ${context.page ? `<dt>หน้าที่พบ</dt><dd>${esc(feedbackPages[context.page])}</dd>` : ''}
    ${Object.entries(feedbackContextFields).map(([key,label])=>context[key]
      ? `<dt>${label}</dt><dd>${esc(context[key])}</dd>` : '').join('')}
  </dl>`;
}

export function readFeedbackThreadLocation() {
  const id = new URLSearchParams(location.search).get('thread');
  return id && feedbackThreadIdPattern.test(id) ? id : null;
}

export function createFeedbackPage(accountId:string, threadId:string | null) {
  const element = document.createElement('section');
  const api = apiForAccount(accountId);
  const threadPath = `/api/feedback/threads/${encodeURIComponent(threadId ?? '')}`;
  const pages = [''];
  let list:FeedbackList | undefined;
  let thread:FeedbackThread | undefined;
  let disposed = false;
  let loading = false;
  let queued = false;
  let busy = false;
  let lastRead: string | undefined;
  let replyAttempt:{id:string; message:string} | undefined;
  element.className = 'feedback-page';
  element.innerHTML = `<div class="heading basic inbox-heading"><div>
    <a class="feedback-back" href="${threadId ? feedbackThreadPath() : workspaceRoutePath('inbox')}" data-page="${threadId ? 'feedback' : 'inbox'}">
      ${icon('chevron-left',16)}${threadId ? 'ข้อเสนอแนะของฉัน' : 'การแจ้งเตือน'}
    </a><h1>${threadId ? 'บทสนทนาข้อเสนอแนะ' : 'ข้อเสนอแนะของฉัน'}</h1>
    ${threadId ? '' : '<p>เฉพาะคุณและทีมงาน MeTeam ที่เห็นบทสนทนาของคุณ</p>'}</div>
    <div class="heading-actions"><button type="button" class="primary" data-action="feedback" data-new-feedback aria-haspopup="dialog">
      ${icon('plus',17)}เขียนข้อเสนอแนะ</button></div></div>
    <div data-feedback-load-error></div><div data-feedback-content>${contentSkeleton('กำลังโหลดข้อเสนอแนะ…',threadId ? 'detail' : 'list')}</div>`;
  const content = element.querySelector<HTMLElement>('[data-feedback-content]');
  const errorArea = element.querySelector<HTMLElement>('[data-feedback-load-error]');

  function showList(next:FeedbackList) {
    if (JSON.stringify(next) === JSON.stringify(list)) return;
    list = next;
    content.innerHTML = `${list.items.length ? `<ul class="utility-list feedback-thread-list">${list.items.map(item=>
      `<li><a class="utility-row feedback-thread-link" href="${esc(feedbackThreadPath(item.id))}">
        <span class="utility-icon">${icon('message-square',19)}</span><span class="feedback-thread-heading">
          <strong>${esc(item.subject)}</strong><small>${item.category ? `${esc(feedbackCategories[item.category])} · ` : ''}${stamp(item.lastActivityAt)}</small>
        </span><span class="feedback-list-status">${status(item)}${item.unread ? '<span class="unread-dot" aria-label="มีคำตอบใหม่"></span>' : ''}</span>
      </a></li>`).join('')}</ul>` : `<div class="utility-list"><div class="empty-panel"><span>${icon('message-square',25)}</span>
        <h2>ยังไม่มีข้อเสนอแนะ</h2></div></div>`}
      ${pages.length > 1 || list.next ? `<nav class="feedback-pagination" aria-label="หน้าข้อเสนอแนะ">
        <button type="button" class="secondary" data-feedback-prev ${pages.length > 1 ? '' : 'disabled'}>ก่อนหน้า</button>
        <span>หน้า ${pages.length}</span><button type="button" class="secondary" data-feedback-next ${list.next ? '' : 'disabled'}>ถัดไป</button>
      </nav>` : ''}`;
  }

  function showThread(next:FeedbackThread) {
    const changed = JSON.stringify(next) !== JSON.stringify(thread);
    if (!thread) {
      content.innerHTML = `<article class="feedback-thread"><header data-feedback-summary></header>
        <ol class="feedback-conversation" data-feedback-posts aria-label="บทสนทนา" aria-live="polite"></ol>
        <form class="feedback-reply-form" data-feedback-reply>
          <label class="field">ตอบกลับทีมงาน<textarea name="message" rows="3" required maxlength="${feedbackReplyLimit}"></textarea></label>
          <p class="form-help" role="alert" data-feedback-reply-error></p>
          <button type="submit" class="primary">${icon('send',16)}ส่งข้อความ</button>
        </form></article>`;
    }
    const previous = thread;
    thread = next;
    if (!changed) return;
    content.querySelector('[data-feedback-summary]').innerHTML = `<div><h2>${esc(next.subject)}</h2>
      <small>${next.category ? `${esc(feedbackCategories[next.category])} · ` : ''}เลขอ้างอิง <code>${esc(next.id)}</code></small>
      </div>${status(next)}`;
    const posts = content.querySelector<HTMLOListElement>('[data-feedback-posts]');
    if (!previous) {
      posts.innerHTML = post({id:next.id,author:'owner',message:next.message,createdAt:next.createdAt},true);
      posts.querySelector('[data-feedback-context]').innerHTML = contextMarkup(next.context);
    }
    posts.insertAdjacentHTML('beforeend',next.replies.slice(previous?.replies.length ?? 0).map(reply=>post(reply)).join(''));
  }

  async function markViewed() {
    const id = thread?.lastSupportReplyId;
    if (!id || !thread.unread || lastRead === id || document.hidden || !element.isConnected) return;
    lastRead = id;
    try { await api(threadPath,'PATCH',{through:id}); }
    catch { if (lastRead === id) lastRead = undefined; }
  }

  async function refresh() {
    if (disposed) return;
    if (loading || busy) { queued = true; return; }
    loading = true;
    try {
      if (threadId) {
        const next = await api<FeedbackThread>(threadPath);
        if (!disposed) { showThread(next); void markViewed(); }
      } else {
        const after = pages.at(-1);
        const next = await api<FeedbackList>('/api/feedback' + (after ? '?' + new URLSearchParams({after}) : ''));
        if (!disposed) showList(next);
      }
      errorArea.innerHTML = '';
    } catch (error) {
      if (disposed) return;
      if (!list && !thread) content.innerHTML = '';
      errorArea.innerHTML = retry(error);
    } finally {
      loading = false;
      if (queued) { queued = false; void refresh(); }
    }
  }

  element.addEventListener('click',event=>{
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (button?.hasAttribute('data-feedback-retry')) void refresh();
    if (loading || !list) return;
    if (button?.hasAttribute('data-feedback-next') && list.next) pages.push(list.next);
    else if (button?.hasAttribute('data-feedback-prev') && pages.length > 1) pages.pop();
    else return;
    list = undefined;
    content.innerHTML = contentSkeleton('กำลังโหลดข้อเสนอแนะ…','list');
    void refresh();
  });
  element.addEventListener('submit',async event=>{
    if (!(event.target instanceof HTMLFormElement) || !event.target.hasAttribute('data-feedback-reply')) return;
    event.preventDefault();
    if (busy) return;
    const form = event.target;
    const field = form.elements.namedItem('message') as HTMLTextAreaElement;
    const button = form.querySelector<HTMLButtonElement>('button');
    const notice = form.querySelector<HTMLElement>('[data-feedback-reply-error]');
    const message = field.value.trim();
    if (!message) { notice.textContent = 'กรุณาระบุข้อความ'; field.focus(); return; }
    if (replyAttempt?.message !== message) replyAttempt = {id:createRequestId(),message};
    busy = button.disabled = field.readOnly = true;
    button.textContent = 'กำลังส่ง…';
    notice.textContent = '';
    try {
      const next = await api<FeedbackThread>(threadPath + '/replies','POST',{message,requestId:replyAttempt.id});
      if (!disposed) {
        field.value = '';
        replyAttempt = undefined;
        // A refresh that began before the reply could return an older snapshot.
        if (!loading) showThread(next);
        queued = true;
      }
    } catch (error) {
      if (!disposed) notice.textContent = error.message;
    } finally {
      busy = button.disabled = field.readOnly = false;
      button.innerHTML = `${icon('send',16)}ส่งข้อความ`;
      if (queued) { queued = false; void refresh(); }
    }
  });
  return {element,accountId,threadId,refresh,dispose:()=>{ disposed = true; }};
}
