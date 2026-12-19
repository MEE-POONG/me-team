import { publicProjectPath, type PublicProject } from '../shared/project-publication';
import { workspaceRoutePath } from '../shared/routes';
import { creationRequest } from './creation-request';
import { apiForAccount, contentSkeleton, esc, setButtonLoading } from './ui';

export function mountPublicProjectCopy(host:HTMLElement,key:string,request:ReturnType<typeof apiForAccount>) {
  const attempt = creationRequest('สำเนาโปรเจกต์',request);
  const escapeKey = encodeURIComponent(key);
  const copyEndpoint = `/api/public-projects/${escapeKey}/copy`;
  let busy = false;
  let disposed = false;
  host.className = 'public-project-copy-panel';
  host.setAttribute('aria-label','คัดลอกโปรเจกต์สาธารณะ');
  const cancel = `<a class="secondary" href="${workspaceRoutePath('public-projects')}">ยกเลิก</a>`;

  async function load() {
    host.innerHTML = contentSkeleton('กำลังโหลดข้อมูลสำหรับคัดลอกโปรเจกต์…','detail');
    try {
      const project = await request<PublicProject>('/api'+publicProjectPath(key));
      if (disposed) return;
      host.innerHTML = `<h2>${esc(project.title)}</h2>
        ${project.copyable ? `<p>สร้างสำเนาในพื้นที่ส่วนตัว งานและการ์ดเริ่มที่รอดำเนินการ เช็กลิสต์เริ่มแบบยังไม่ติ๊ก</p>
          <div class="dialog-actions"><button type="button" class="primary" data-copy-template>คัดลอกโปรเจกต์</button>${cancel}</div>
          <p class="form-help" role="status"></p><p class="collaboration-error" role="alert"></p>`
          : `<p>โปรเจกต์นี้ยังไม่ได้เปิดให้คัดลอก</p>${cancel}`}`;
    } catch (failure) {
      if (disposed) return;
      host.innerHTML = `<p class="collaboration-error" role="alert">${esc(failure.message)}</p>
        <div class="dialog-actions"><button type="button" class="secondary" data-retry-template>ลองโหลดอีกครั้ง</button>${cancel}</div>`;
    }
  }

  host.addEventListener('click',async event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (busy || !button) return;
    if (button.hasAttribute('data-retry-template')) {await load(); return;}
    if (!button.hasAttribute('data-copy-template')) return;
    busy = true;
    const status = host.querySelector<HTMLElement>('[role="status"]');
    const error = host.querySelector<HTMLElement>('[role="alert"]');
    error.textContent = '';
    status.textContent = 'กำลังคัดลอกโปรเจกต์ไปยังพื้นที่ส่วนตัว';
    setButtonLoading(button,true);
    try {
      const result = await attempt.send(copyEndpoint,{});
      if (!disposed) location.assign(workspaceRoutePath('project',result.id));
    } catch (failure) {
      if (disposed) return;
      status.textContent = '';
      error.textContent = failure.message;
    } finally {
      busy = false;
      setButtonLoading(button,false);
    }
  });
  void load();
  return ()=>{disposed = true;};
}
