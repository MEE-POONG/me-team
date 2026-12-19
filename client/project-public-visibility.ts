import type {PublicProjectVisibility} from '../shared/project-publication';
import type {Project} from './types';
import { type api, esc, setButtonLoading } from './ui';

export function mountProjectPublicVisibility(section:HTMLElement,project:Project,request:typeof api,canPublish:boolean,
  onVisibility:(published:boolean)=>void,refresh:()=>Promise<void>) {
  const dialog = section.closest('dialog');
  const endpoint = `/api/projects/${encodeURIComponent(project.id)}/publication/visibility`;
  const controls = section.querySelector<HTMLElement>('[data-public-controls]');
  const status = section.querySelector<HTMLElement>('[role="status"]');
  const error = section.querySelector<HTMLElement>('[role="alert"]');
  let view:PublicProjectVisibility | undefined;
  let busy = false;

  function render(next:PublicProjectVisibility) {
    view = next;
    onVisibility(view.published);
    controls.innerHTML = `${view.path ? `<a class="secondary" href="${esc(view.path)}" target="_blank" rel="noopener noreferrer">เปิดหน้าสาธารณะ</a>
      <button type="button" class="secondary" data-copy-public-link>คัดลอกลิงก์</button>` : ''}
      ${canPublish && !view.listed ? '<button type="button" class="primary" data-change-public="open">เผยแพร่สาธารณะ</button>' : ''}
      ${canPublish && view.listed && !view.copyable ? '<button type="button" class="secondary" data-change-public="copy">เปิดให้คัดลอกโปรเจกต์</button>' : ''}
      ${canPublish && view.published ? '<button type="button" class="secondary" data-change-public="close">ปิดเผยแพร่สาธารณะ</button>' : ''}
      ${!view.published && !canPublish ? '<p class="form-help">ยังไม่ได้เผยแพร่</p>' : ''}`;
  }

  async function load() {
    if (busy) return;
    busy = true;
    error.textContent = '';
    controls.setAttribute('aria-busy','true');
    if (!view) {
      controls.innerHTML = '<span class="skeleton public-action-loading" aria-hidden="true"></span>';
      status.textContent = 'กำลังโหลดสถานะการเผยแพร่';
    }
    try {
      const next = await request<PublicProjectVisibility>(endpoint);
      if (!dialog.open) return;
      render(next);
      status.textContent = '';
    } catch (failure) {
      if (!dialog.open) return;
      view = undefined;
      onVisibility(false);
      status.textContent = '';
      error.textContent = failure.message;
      controls.innerHTML = '<button type="button" class="secondary" data-reload-public>โหลดสถานะล่าสุด</button>';
    } finally { busy = false; controls.removeAttribute('aria-busy'); }
  }

  controls.addEventListener('click',async event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || busy) return;
    if (button.hasAttribute('data-reload-public')) { await load(); return; }
    if (!view) return;
    if (button.hasAttribute('data-copy-public-link') && view.path) {
      const url = new URL(view.path,location.origin).href;
      try { await navigator.clipboard.writeText(url); status.textContent = 'คัดลอกลิงก์แล้ว'; }
      catch { status.textContent = url; }
      return;
    }
    if (!button.hasAttribute('data-change-public') || !canPublish) return;
    const allowCopy = button.dataset.changePublic === 'copy';
    const published = button.dataset.changePublic !== 'close';
    busy = true;
    section.dataset.saving = 'true';
    error.textContent = status.textContent = '';
    setButtonLoading(button,true);
    try {
      const next = await request<PublicProjectVisibility>(endpoint,'PATCH',{published,allowCopy,revision:view.revision,expectedWorkspaceId:project.workspaceId});
      if (!dialog.open) return;
      render(next);
      status.textContent = allowCopy ? 'เปิดให้คัดลอกโปรเจกต์แล้ว' : next.published ? 'เผยแพร่สาธารณะแล้ว' : 'ปิดเผยแพร่สาธารณะแล้ว';
      controls.querySelector<HTMLElement>('[data-change-public]')?.focus({preventScroll:true});
      await refresh().catch(()=>{});
    } catch (failure) {
      if (!dialog.open) return;
      error.textContent = failure.message;
      if (failure.status === 409 && !controls.querySelector('[data-reload-public]')) {
        controls.insertAdjacentHTML('beforeend','<button type="button" class="secondary" data-reload-public>โหลดสถานะล่าสุด</button>');
      }
    } finally {
      busy = false;
      delete section.dataset.saving;
      setButtonLoading(button,false);
    }
  });
  void load();
  return load;
}
