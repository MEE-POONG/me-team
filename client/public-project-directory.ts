import { publicProjectCopyPath, publicProjectPath, type PublicProjectDirectory } from '../shared/project-publication';
import { mountPublicProjectCopy } from './public-project-copy';
import { apiForAccount, esc, icon, setButtonLoading } from './ui';

export function createPublicProjectDirectory(accountId:string,copyKey:string | null) {
  const request = apiForAccount(accountId);
  const element = document.createElement('section');
  element.className = 'public-directory';
  element.setAttribute('aria-label','โปรเจกต์สาธารณะ');
  element.innerHTML = `${copyKey ? '<section data-public-project-copy></section>' : ''}<form class="public-directory-filters" role="search">
    <label class="field">ค้นหาโปรเจกต์สาธารณะ<input type="search" name="q" maxlength="120" placeholder="ชื่อหรือคำอธิบายโปรเจกต์"></label>
    <button type="button" class="secondary" data-followed-only aria-pressed="false">${icon('star',16)}ที่ติดตาม</button>
  </form>
  <p class="form-help public-link-status" role="status"></p><p class="collaboration-error" role="alert"></p>
  <div data-public-results></div><nav class="public-directory-pages" aria-label="หน้ารายการโปรเจกต์" hidden></nav>`;
  const form = element.querySelector<HTMLFormElement>('form');
  const search = form.querySelector<HTMLInputElement>('input');
  const filter = form.querySelector<HTMLButtonElement>('[data-followed-only]');
  const results = element.querySelector<HTMLElement>('[data-public-results]');
  const pages = element.querySelector<HTMLElement>('.public-directory-pages');
  const status = element.querySelector<HTMLElement>('[role="status"]');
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
    results.innerHTML = data.projects.length ? `<ul class="my-project-list workspace-projects-list">${data.projects.map(project=>{
      const path = publicProjectPath(project.key);
      return `<li class="workspace-project-card" data-public-key="${esc(project.key)}">
        <div class="workspace-project-card-head"><span class="project-symbol" aria-hidden="true">${icon('folder',18)}</span>
        <div class="workspace-project-name"><a class="workspace-project-open" href="${esc(path)}" target="_blank" rel="noopener noreferrer"><strong>${esc(project.title)}</strong></a></div></div>
        ${project.summary ? `<p class="workspace-project-excerpt">${esc(project.summary)}</p>` : ''}
        <div class="public-directory-actions">
          <button type="button" class="secondary" data-follow-public aria-pressed="${project.followed}" aria-label="ติดตาม ${esc(project.title)}">
            ${icon('star',16)}${project.followed ? 'ติดตามแล้ว' : 'ติดตาม'}</button>
          <button type="button" class="secondary" data-copy-public>คัดลอกลิงก์</button>
          ${project.canCopy ? `<a class="secondary" href="${esc(publicProjectCopyPath(project.key))}">คัดลอกโปรเจกต์</a>` : ''}
          ${project.canDonate ? `<a class="secondary" href="${esc(path)}#donate" target="_blank" rel="noopener noreferrer">Donate</a>` : ''}
        </div></li>`;
    }).join('')}</ul>` : `<p class="form-help">${search.value.trim() ? 'ไม่พบโปรเจกต์ที่ตรงกับคำค้น' : followedOnly ? 'ยังไม่มีโปรเจกต์สาธารณะที่ติดตาม' : 'ยังไม่มีโปรเจกต์สาธารณะ'}</p>`;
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
      status.textContent = 'กำลังโหลดโปรเจกต์สาธารณะ';
      const card = `<li class="workspace-project-card"><div class="workspace-project-card-head"><span class="project-symbol skeleton"></span>
        <div class="workspace-project-name"><span class="skeleton skeleton-medium"></span></div></div>
        <div class="public-directory-actions">${'<span class="skeleton public-action-loading"></span>'.repeat(2)}</div></li>`;
      results.innerHTML = `<ul class="my-project-list workspace-projects-list" aria-hidden="true">${card.repeat(3)}</ul>`;
    }
    const params = new URLSearchParams({page:String(page),q:search.value.trim(),followed:followedOnly ? '1' : '0'});
    try {
      const next = await request<PublicProjectDirectory>(`/api/public-projects?${params}`);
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
          (results.querySelector<HTMLElement>(`[data-public-key="${CSS.escape(focus.dataset.publicKey)}"] ${focusAction}`) ?? filter)
            .focus({preventScroll:true});
        }
      }
      element.querySelector('[data-public-retry]')?.remove();
      if (announce || firstLoad) status.textContent = '';
    } catch (failure) {
      if (!current()) return;
      error.textContent = failure.message;
      status.textContent = '';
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
  filter.addEventListener('click',()=>{
    followedOnly = !followedOnly;
    filter.setAttribute('aria-pressed',String(followedOnly));
    submitSearch();
  });
  element.addEventListener('click',async event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.hasAttribute('data-public-retry')) {button.remove(); await load(); return;}
    if (button.dataset.directoryPage) { await load(Number(button.dataset.directoryPage)); return; }
    const key = button.closest<HTMLElement>('[data-public-key]')?.dataset.publicKey;
    if (!key) return;
    if (button.hasAttribute('data-copy-public')) {
      const url = new URL(publicProjectPath(key),location.origin).href;
      try { await navigator.clipboard.writeText(url); status.textContent = 'คัดลอกลิงก์แล้ว'; }
      catch { status.textContent = url; }
    }
    if (!button.hasAttribute('data-follow-public') || saving) return;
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
