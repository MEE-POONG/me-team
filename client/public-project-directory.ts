import { publicProjectCopyPath, publicProjectDirectoryPath, publicProjectPath, type PublicProjectDirectory } from '../shared/project-publication';
import { workspaceRoutePath } from '../shared/routes';
import { renderWorkspacePortrait, renderWorkspaceProjectCard, renderWorkspaceProjectProgress, renderWorkspaceProjectRoster, workspaceProjectColor } from '../shared/workspace-view-markup';
import { mountPublicProjectCopy } from './public-project-copy';
import { api, apiForAccount, esc, icon, setButtonLoading } from './ui';

export const publicDirectoryTitle = 'เยี่ยมชมงานสาธารณะ';
export const publicDirectoryDescription = 'สำรวจโปรเจกต์ที่ทีมต่าง ๆ เผยแพร่ ดูวิธีวางแผนและจัดงานของแต่ละทีม';

export function publicDirectorySkeleton() {
  const card = `<li class="workspace-project-card">
    <span class="workspace-project-card-head"><span class="skeleton project-symbol"></span>
      <span class="workspace-project-name"><span class="skeleton skeleton-medium"></span><span class="skeleton skeleton-short"></span></span></span>
    <span class="skeleton-stack"><span class="skeleton"></span><span class="skeleton skeleton-medium"></span></span>
    <span class="workspace-project-work"><span class="skeleton skeleton-short"></span><span class="skeleton workspace-project-meter"></span></span>
    <span class="workspace-project-people"><span class="skeleton"></span><span class="skeleton"></span></span>
  </li>`;
  return `<ul class="my-project-list" aria-hidden="true">${card.repeat(3)}</ul>`;
}

export function createPublicProjectDirectory(accountId:string | null,copyKey:string | null = null) {
  const request = accountId ? apiForAccount(accountId) : api;
  const endpoint = accountId ? '/api/public-projects' : `/api${publicProjectDirectoryPath}`;
  const element = document.createElement('section');
  element.className = 'public-directory';
  element.setAttribute('aria-label','โปรเจกต์สาธารณะ');
  element.innerHTML = `${accountId ? `<a class="secondary public-directory-back" href="${workspaceRoutePath('overview')}" data-page="overview">${icon('arrow-left',16)}กลับหน้าหลัก</a>
    <header class="public-directory-hero"><div class="public-directory-hero-copy">
    <h1>${publicDirectoryTitle}</h1><p>${publicDirectoryDescription}</p></div>
    <div class="public-directory-visual" aria-hidden="true"><div class="public-directory-art"></div></div>
  </header>` : ''}${copyKey ? '<section data-public-project-copy></section>' : ''}
  <div class="public-directory-content">
    <form class="public-directory-filters" role="search">
      <label class="public-directory-search">${icon('search',20)}<span class="skeleton-status">ค้นหาโปรเจกต์สาธารณะ</span>
        <input type="search" name="q" maxlength="120" placeholder="ค้นหาชื่อหรือคำอธิบายโปรเจกต์"></label>
      ${accountId ? `<button type="button" class="secondary" data-followed-only aria-pressed="false">${icon('star',17)}ที่ติดตาม</button>` : ''}
    </form>
    <div class="public-directory-results-heading"><h2>โปรเจกต์ที่เผยแพร่</h2><span data-directory-count hidden></span></div>
    <p class="skeleton-status" role="status" data-directory-announcement></p>
    <p class="form-help public-link-status" role="status" data-directory-status></p><p class="collaboration-error" role="alert"></p>
    <div data-public-results></div><nav class="public-directory-pages" aria-label="หน้ารายการโปรเจกต์" hidden></nav>
  </div>`;
  const form = element.querySelector<HTMLFormElement>('form');
  const search = form.querySelector<HTMLInputElement>('input');
  const filter = form.querySelector<HTMLButtonElement>('[data-followed-only]');
  const results = element.querySelector<HTMLElement>('[data-public-results]');
  const pages = element.querySelector<HTMLElement>('.public-directory-pages');
  const status = element.querySelector<HTMLElement>('[data-directory-status]');
  const announcement = element.querySelector<HTMLElement>('[data-directory-announcement]');
  const count = element.querySelector<HTMLElement>('[data-directory-count]');
  const error = element.querySelector<HTMLElement>('[role="alert"]');
  const disposeCopy = copyKey ? mountPublicProjectCopy(element.querySelector('[data-public-project-copy]'),copyKey,request) : undefined;
  let data:PublicProjectDirectory | undefined;
  let resultQuery = '';
  let followedOnly = false;
  let cursor = 1;
  let version = 0;
  let timer:ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let saving = false;
  function draw() {
    const entries = data.projects.length;
    const empty = search.value.trim() ? 'ไม่พบโปรเจกต์ที่ตรงกับคำค้น'
      : followedOnly ? 'ยังไม่มีโปรเจกต์สาธารณะที่ติดตาม' : 'ยังไม่มีโปรเจกต์สาธารณะ';
    count.hidden = !entries;
    count.textContent = `${data.hasNext ? 'แสดง ' : ''}${entries} โปรเจกต์`;
    announcement.textContent = entries ? `แสดง ${entries} โปรเจกต์` : empty;
    results.innerHTML = entries ? `<ul class="my-project-list">${data.projects.map(project=>{
      const path = publicProjectPath(project.key);
      const open = `href="${esc(path)}"${accountId ? ' target="_blank" rel="noopener noreferrer"' : ''}`;
      const timestamp = Date.parse(project.publishedAt ?? '');
      const title = esc(project.title);
      const progress = project.progress;
      return renderWorkspaceProjectCard({
        attributes:` data-public-key="${esc(project.key)}"`,
        symbol:`<span class="project-symbol" style="--project:${workspaceProjectColor(project.color)}" aria-hidden="true">${project.cover ? `<img src="/api${esc(path)}/cover" alt="" loading="lazy" draggable="false">` : icon('folder',18)}</span>`,
        name:`<a class="workspace-project-open" ${open} aria-label="ดูโปรเจกต์ ${title}"><strong>${title}</strong></a>`,
        timestamp:Number.isFinite(timestamp) ? timestamp : undefined,
        excerpt:project.summary ? esc(project.summary) : progress?.featured
          ? `<small>งานหลัก${progress.featuredDoing ? 'ที่กำลังทำ' : ''}</small>${esc(progress.featured)}` : '',
        work:progress ? renderWorkspaceProjectProgress(progress.total,progress.done,progress.doing) : `${project.taskCount} งานและการ์ด`,
        people:renderWorkspaceProjectRoster(`public-project-roster-${project.key}`,`สมาชิกโปรเจกต์ · ${project.title}`,
          project.people ?? [],renderWorkspacePortrait,icon('x',15)),
        actions:`<div class="public-directory-actions">
          ${accountId ? `<button type="button" class="icon-btn public-directory-star" data-follow-public aria-pressed="${project.followed}"
            aria-label="ติดตาม ${title}" title="${project.followed ? 'ติดตามแล้ว' : 'ติดตาม'}">${icon('star',15)}</button>` : ''}
          <button type="button" class="icon-btn" data-copy-public aria-label="คัดลอกลิงก์ ${title}" title="คัดลอกลิงก์">${icon('link',15)}</button>
          ${project.canCopy ? `<a class="icon-btn" href="${esc(publicProjectCopyPath(project.key))}" aria-label="คัดลอกโปรเจกต์ ${title}" title="คัดลอกโปรเจกต์">${icon('copy',15)}</a>` : ''}
          ${project.canDonate ? `<a class="icon-btn" href="${esc(path)}#donate" target="_blank" rel="noopener noreferrer" aria-label="Donate ${title}" title="Donate">${icon('heart',15)}</a>` : ''}
        </div>`,
      });
    }).join('')}</ul>` : `<div class="public-directory-empty"><span>${icon(search.value.trim() ? 'search' : followedOnly ? 'star' : 'folder-open',22)}</span>
      <p>${empty}</p>${search.value.trim() ? '<button type="button" class="secondary" data-clear-public-search>ล้างคำค้น</button>' : ''}</div>`;
    pages.hidden = data.page === 1 && !data.hasNext;
    pages.innerHTML = pages.hidden ? '' : `<button type="button" class="secondary" data-directory-page="${data.page-1}"${data.page === 1 ? ' disabled' : ''}>ก่อนหน้า</button>
      <span>หน้า ${data.page}</span><button type="button" class="secondary" data-directory-page="${data.page+1}"${data.hasNext ? '' : ' disabled'}>ถัดไป</button>`;
  }

  async function load(page = cursor, announce = true) {
    if (disposed || saving) return;
    const ticket = ++version;
    const current = () => !disposed && ticket === version;
    const firstLoad = !data;
    cursor = page;
    results.setAttribute('aria-busy','true');
    error.textContent = '';
    if (firstLoad) {
      announcement.textContent = 'กำลังโหลดโปรเจกต์สาธารณะ';
      results.innerHTML = publicDirectorySkeleton();
    }
    const params = new URLSearchParams({page:String(page),q:search.value.trim(),followed:followedOnly ? '1' : '0'});
    try {
      const next = await request<PublicProjectDirectory>(`${endpoint}?${params}`);
      if (!current()) return;
      if (!next.projects.length && page > 1) { await load(1,announce); return; }
      const focus = (document.activeElement as HTMLElement)?.closest<HTMLElement>('[data-public-key]');
      const focusAction = document.activeElement?.matches('[data-follow-public]') ? '[data-follow-public]'
        : document.activeElement?.matches('[data-copy-public]') ? '[data-copy-public]' : undefined;
      if (params.toString() !== resultQuery || JSON.stringify(next) !== JSON.stringify(data)) {
        data = next;
        resultQuery = params.toString();
        draw();
        if (focus && focusAction) {
          (results.querySelector<HTMLElement>(`[data-public-key="${CSS.escape(focus.dataset.publicKey)}"] ${focusAction}`) ?? filter ?? search)
            .focus({preventScroll:true});
        }
      }
      element.querySelector('[data-public-retry]')?.remove();
      if (announce || firstLoad) status.textContent = '';
    } catch (failure) {
      if (!current()) return;
      error.textContent = failure.message;
      status.textContent = '';
      announcement.textContent = '';
      if (!data) results.replaceChildren();
      if (!element.querySelector('[data-public-retry]')) {
        error.insertAdjacentHTML('afterend','<button type="button" class="secondary" data-public-retry>โหลดรายการใหม่</button>');
      }
    } finally {
      if (current()) results.removeAttribute('aria-busy');
    }
  }

  function submitSearch() {
    clearTimeout(timer);
    cursor = 1;
    void load();
  }
  form.addEventListener('submit',event=>{event.preventDefault(); submitSearch();});
  search.addEventListener('input',()=>{
    ++version;
    clearTimeout(timer);
    timer = setTimeout(submitSearch,200);
  });
  filter?.addEventListener('click',()=>{
    followedOnly = !followedOnly;
    filter.setAttribute('aria-pressed',String(followedOnly));
    submitSearch();
  });
  element.addEventListener('click',async event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.hasAttribute('data-clear-public-search')) {
      search.value = '';
      search.focus();
      submitSearch();
      return;
    }
    if (button.hasAttribute('data-public-retry')) {button.remove(); await load(); return;}
    if (button.dataset.directoryPage) { await load(Number(button.dataset.directoryPage)); return; }
    const key = button.closest<HTMLElement>('[data-public-key]')?.dataset.publicKey;
    if (!key) return;
    if (button.hasAttribute('data-copy-public')) {
      const url = new URL(publicProjectPath(key),location.origin).href;
      try { await navigator.clipboard.writeText(url); status.textContent = 'คัดลอกลิงก์แล้ว'; }
      catch { status.textContent = url; }
    }
    if (!accountId || !button.hasAttribute('data-follow-public') || saving) return;
    saving = true;
    ++version;
    error.textContent = '';
    const followed = button.getAttribute('aria-pressed') !== 'true';
    setButtonLoading(button,true);
    try {
      await request(`/api/public-projects/${encodeURIComponent(key)}/follow`,'PATCH',{followed});
      status.textContent = followed ? 'ติดตามโปรเจกต์แล้ว' : 'เลิกติดตามโปรเจกต์แล้ว';
    } catch (failure) {
      error.textContent = failure.message;
    } finally {
      saving = false;
      setButtonLoading(button,false);
      if (!disposed) {button.focus({preventScroll:true}); await load(cursor,false);}
    }
  });
  return {accountId,copyKey,element,refresh:()=>void load(cursor,false),dispose(){disposed = true; disposeCopy?.(); clearTimeout(timer);}};
}
