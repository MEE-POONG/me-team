import { githubRepositoryUrl, normalizeProjectRepositoryUrls, projectDescriptionLimit, projectRepositoryInputLimit, projectRepositoryLimit, type ProjectDetails } from '../shared/project-details';
import { workspaceSnapshotPath } from '../shared/workspace-state';
import type { AppState, Project } from './types';
import { apiForAccount, ApiError, contentSkeleton, entityImageSrc, esc, icon, projectColor, setButtonLoading } from './ui';

export function projectDetailsFields(project?: Project) {
  return `<label class="field">คำอธิบายโปรเจกต์<textarea name="description" rows="3" maxlength="${projectDescriptionLimit}">${esc(project?.description ?? '')}</textarea></label>
    <label class="field">ลิงก์ GitHub<textarea name="repositoryUrls" rows="3" maxlength="${projectRepositoryInputLimit}"
      inputmode="url" spellcheck="false" autocomplete="off" aria-describedby="project-repository-help project-repository-error">${esc(project?.repositoryUrls?.join('\n') ?? '')}</textarea>
      <span class="form-help" id="project-repository-help">วางลิงก์หน้า repository จาก github.com บรรทัดละหนึ่งรายการ สูงสุด ${projectRepositoryLimit} ลิงก์</span>
    </label>
    <p class="form-error" id="project-repository-error" role="alert"></p>`;
}

function repositoryInput(value: FormDataEntryValue | null) {
  return String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export function projectRepositoryValues(text:FormDataEntryValue | null) {
  const input = repositoryInput(text);
  const validated = normalizeProjectRepositoryUrls(input);
  return 'urls' in validated ? validated.urls : input;
}

export function readProjectDetails(data: FormData): ProjectDetails {
  return {name: String(data.get('name') ?? '').trim(), description: String(data.get('description') ?? '').trim(),
    repositoryUrls: projectRepositoryValues(data.get('repositoryUrls'))};
}

export function validateProjectRepositories(form: HTMLFormElement, data: FormData) {
  const field = form.querySelector<HTMLTextAreaElement>('textarea[name="repositoryUrls"]');
  const input = repositoryInput(data.get('repositoryUrls'));
  const result = normalizeProjectRepositoryUrls(input);
  const message = input.length > projectRepositoryLimit ? `ใส่ลิงก์ GitHub ได้สูงสุด ${projectRepositoryLimit} รายการ`
    : 'invalidAt' in result ? `ลิงก์ GitHub รายการที่ ${result.invalidAt + 1} ต้องเป็น https://github.com/เจ้าของ/repository` : '';
  form.querySelector('#project-repository-error').textContent = message;
  if (message) {
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }
  return !message;
}

export function projectDetailsOverview(project: Project) {
  const links = (project.repositoryUrls ?? []).flatMap(value => {
    const url = githubRepositoryUrl(value);
    if (!url) return [];
    const name = url.slice('https://github.com/'.length);
    return `<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="GitHub ${esc(name)} (เปิดแท็บใหม่)">${esc(name)} ${icon('external-link', 13)}</a></li>`;
  }).join('');
  if (!project.description && !links) return '';
  return `<section class="project-details-overview" aria-label="ข้อมูลโปรเจกต์">
    ${project.description ? `<p class="project-description">${esc(project.description)}</p>` : ''}
    ${links ? `<h2>GitHub</h2><ul class="project-repository-list" aria-label="ลิงก์ GitHub">${links}</ul>` : ''}
  </section>`;
}

type ProjectJoinAction = 'request' | 'cancel';

export function projectJoinStatusText(project:Project) {
  const messages = {pending:'คำขอเข้าร่วมรออนุมัติ',rejected:'คำขอเข้าร่วมถูกปฏิเสธ',cancelled:'ยกเลิกคำขอแล้ว'};
  return messages[project.joinRequestStatus] ?? '';
}

export function changeProjectJoinRequest(project:Project,action:ProjectJoinAction,request:ReturnType<typeof apiForAccount>) {
  return request<{status:'pending' | 'cancelled'}>(`/api/projects/${encodeURIComponent(project.id)}/join-requests`,'POST',{
    action,id:action === 'cancel' ? project.joinRequestId : undefined,expectedWorkspaceId:project.workspaceId,
  });
}

export function openProjectDetails(project:Project,accountId:string,changed:()=>Promise<void>,restoreFocus:()=>void) {
  const request = apiForAccount(accountId);
  const scope = workspaceSnapshotPath(`projectId=${encodeURIComponent(project.id)}`);
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog project-details-dialog';
  dialog.setAttribute('aria-labelledby','project-preview-title');
  dialog.innerHTML = `<div class="dialog-head"><div><h2 id="project-preview-title" tabindex="-1">${esc(project.name)}</h2>
    <p class="form-help">ข้อมูลโปรเจกต์</p></div>
    <button type="button" class="icon-btn" aria-label="ปิด" data-project-preview-close>${icon('x',18)}</button></div>
    <div class="dialog-body"><div data-project-preview-content></div>
      <p class="collaboration-error" data-project-preview-error role="alert"></p>
      <button type="button" class="secondary" data-project-preview-reload hidden>โหลดอีกครั้ง</button>
    </div>`;
  const title = dialog.querySelector<HTMLElement>('h2');
  const body = dialog.querySelector<HTMLElement>('[data-project-preview-content]');
  const error = dialog.querySelector<HTMLElement>('[data-project-preview-error]');
  const reload = dialog.querySelector<HTMLButtonElement>('[data-project-preview-reload]');
  let details:Project | undefined;
  let busy = false;

  function render(item:Project) {
    title.textContent = item.name;
    const cover = entityImageSrc('projects',item.id,item.imageUrl);
    const status = projectJoinStatusText(item);
    const pending = item.joinRequestStatus === 'pending';
    const canAct = pending ? Boolean(item.joinRequestId) : item.canRequestJoin;
    body.innerHTML = `${cover ? `<img class="project-preview-cover" src="${esc(cover)}" alt="ภาพปกโปรเจกต์">` :
      `<span aria-hidden="true" class="project-symbol" style="--project:${projectColor(item.color)}">${icon('folder',20)}</span>`}
      ${projectDetailsOverview(item) || '<p class="form-help project-preview-empty">ยังไม่มีคำอธิบายหรือลิงก์โปรเจกต์</p>'}
      ${status ? `<p class="form-help project-preview-status" role="status">${status}</p>` : ''}
      ${canAct ? `<div class="form-footer"><button type="button" class="${pending ? 'secondary' : 'primary'}"
        data-project-preview-join="${pending ? 'cancel' : 'request'}">${pending ? 'ยกเลิกคำขอ' : 'ขอเข้าร่วมโปรเจกต์'}</button></div>` : ''}`;
  }

  async function load(action?:ProjectJoinAction,button?:HTMLButtonElement) {
    if (busy) return;
    busy = true;
    const restoreAfter = Boolean(button) || document.activeElement === reload;
    error.textContent = '';
    reload.hidden = true;
    if (!details) body.innerHTML = contentSkeleton('กำลังโหลดรายละเอียดโปรเจกต์…','form');
    if (button) setButtonLoading(button,true);
    let submitted = false;
    try {
      if (action) {
        const {status} = await changeProjectJoinRequest(details,action,request);
        submitted = true;
        if (dialog.open) {
          details = {...details,joinRequestStatus:status,joinRequestId:undefined};
          render(details);
          body.querySelector<HTMLButtonElement>('[data-project-preview-join]')?.setAttribute('disabled','');
        }
      }
      if (!dialog.open) return;
      const {projects} = await request<AppState>(scope);
      if (!dialog.open) return;
      const latest = projects.find(item=>item.id === project.id && item.workspaceId === project.workspaceId);
      if (!latest || latest.canReadDetails === false) throw new ApiError('คุณไม่มีสิทธิ์อ่านรายละเอียดโปรเจกต์นี้',404);
      details = latest;
      render(latest);
      if (submitted) await changed();
      if (dialog.open && restoreAfter) {
        (body.querySelector<HTMLElement>('[data-project-preview-join]') ?? title).focus({preventScroll:true});
      }
    } catch (failure) {
      if (!dialog.open) return;
      if (!details || failure instanceof ApiError && [401,403,404].includes(failure.status)) {
        details = undefined;
        body.replaceChildren();
      }
      error.textContent = submitted ? 'บันทึกคำขอแล้ว แต่โหลดข้อมูลล่าสุดไม่ได้' : failure.message;
      reload.hidden = false;
    } finally {
      busy = false;
      if (button?.isConnected) setButtonLoading(button,false);
    }
  }

  dialog.querySelector('[data-project-preview-close]').addEventListener('click',()=>dialog.close());
  reload.addEventListener('click',()=>void load());
  body.addEventListener('click',event=>{
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-project-preview-join]');
    if (button) void load(button.dataset.projectPreviewJoin as ProjectJoinAction,button);
  });
  dialog.addEventListener('close',()=>{dialog.remove();restoreFocus();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  void load();
  return ()=>{if (dialog.open) dialog.close();};
}
