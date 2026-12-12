import { billingPlans, type ProjectCreationQuota } from '../shared/billing-plans';
import { ApiError, api } from './ui';
import { retryingProjectCreation } from './project-creation';

export const projectCreationQuotaMarkup = `<section class="billing-account project-creation-quota" aria-label="โควตาสร้างโปรเจกต์">
  <div role="status" data-creation-quota-status tabindex="-1">
    <h3 data-creation-quota-name>โควตาสร้างโปรเจกต์</h3>
    <p class="form-help" data-creation-quota-count>เลือกพื้นที่ทำงานเพื่อดูโควตา</p>
    <p class="form-help" data-creation-quota-help hidden></p>
  </div>
  <div class="skeleton-stack" data-creation-quota-loading aria-hidden="true" hidden>
    <span class="skeleton skeleton-medium"></span>
    <span class="skeleton skeleton-short"></span>
  </div>
  <div class="project-creation-quota-actions">
    <button type="button" class="text-btn" data-creation-quota-retry hidden>ตรวจโควตาอีกครั้ง</button>
    <a href="/guide#faq" target="_blank" rel="noopener noreferrer" hidden>ดูวิธีนับโควตา (เปิดแท็บใหม่)</a>
  </div>
</section>`;

const activeRequests = new WeakMap<HTMLFormElement, symbol>();
const selectWorkspace = (form: HTMLFormElement) => form.querySelector<HTMLSelectElement>('select[name="workspaceId"]');

export function projectQuotaBlocksSubmit(form:HTMLFormElement, retrying:boolean) {
  const status = form.dataset.quotaBlocked;
  return !form.dataset.createdId && Boolean(status) && !(retrying && ['full','pending'].includes(status));
}

export function syncProjectCreationSubmit(form: HTMLFormElement) {
  const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const retrying = !form.dataset.createdId && retryingProjectCreation(form);
  button.disabled = form.inert || projectQuotaBlocksSubmit(form,retrying);
  if (!form.dataset.createdId) {
    button.textContent = retrying ? 'ตรวจผลและลองอีกครั้ง' : 'สร้างโปรเจกต์';
  }
}

export async function refreshProjectCreationQuota(form: HTMLFormElement, failedSave?: ApiError) {
  const workspace = selectWorkspace(form);
  const workspaceId = workspace.value;
  const previousId = form.dataset.quotaWorkspace;
  const request = Symbol();
  activeRequests.set(form, request);
  form.dataset.quotaWorkspace = workspaceId;
  const name = form.querySelector<HTMLElement>('[data-creation-quota-name]');
  const count = form.querySelector<HTMLElement>('[data-creation-quota-count]');
  const loading = form.querySelector<HTMLElement>('[data-creation-quota-loading]');
  const help = form.querySelector<HTMLElement>('[data-creation-quota-help]');
  const retry = form.querySelector<HTMLButtonElement>('[data-creation-quota-retry]');
  const guide = form.querySelector<HTMLAnchorElement>('.project-creation-quota-actions a');
  const current = () => form.isConnected && !form.dataset.createdId && activeRequests.get(form) === request;
  const hasOtherDestinations = workspace.options.length > 2;
  const nextStep = 'demo' in form.dataset ? 'จัดการโปรเจกต์ทดลองที่ใช้อยู่ หรือเข้าสู่ระบบด้วยบัญชีจริง'
    : hasOtherDestinations ? 'เลือกพื้นที่อื่นที่มีโควตาว่าง หรือเปิดเมนูบัญชีเพื่อดูแพ็กเกจ'
    : 'เปิดเมนูบัญชีเพื่อดูแพ็กเกจ หรือจัดการโปรเจกต์ที่ใช้อยู่แล้วตรวจอีกครั้ง';
  const canRetry = () => { retry.hidden = false; guide.hidden = false; };
  const showHelp = (message: string) => { help.textContent = message; help.hidden = !message; };

  if (workspaceId !== previousId) {
    delete form.dataset.quotaBlocked;
    name.textContent = workspaceId ? workspace.selectedOptions[0].textContent : 'โควตาสร้างโปรเจกต์';
    count.textContent = workspaceId ? 'กำลังตรวจโควตา…' : 'เลือกพื้นที่ทำงานเพื่อดูโควตา';
    loading.hidden = !workspaceId;
    showHelp('');
    retry.hidden = guide.hidden = true;
  }
  if (!workspaceId) {
    form.dataset.quotaBlocked = 'empty';
    syncProjectCreationSubmit(form);
    return;
  }
  if (failedSave) {
    form.dataset.quotaBlocked = 'rejected';
    count.textContent = failedSave.message;
    showHelp(`ข้อมูลที่กรอกยังอยู่ ${nextStep}`);
    canRetry();
  }
  if (!form.dataset.quotaBlocked) form.dataset.quotaBlocked = 'pending';
  retry.disabled = true;
  syncProjectCreationSubmit(form);
  try {
    const quota = await api<ProjectCreationQuota>(`/api/workspaces/${encodeURIComponent(workspaceId)}/project-quota`);
    if (!current()) return;
    const { plan, projectLimit, createdProjects, lifetime } = quota;
    const planLabel = plan === 'team' ? (lifetime ? 'โควตาทีม Pro ถาวร' : 'โควตาทีม') : `โควตาบัญชี · ${billingPlans[plan].label}`;
    name.textContent = `${quota.workspaceName} · ${planLabel}`;
    const remaining = projectLimit === null ? null : Math.max(0, projectLimit - createdProjects);
    const projectLabel = billingPlans[plan].excludesCompleted ? 'โปรเจกต์ที่ยังไม่เสร็จ' : 'โปรเจกต์';
    count.textContent = remaining === null
      ? `สร้างแล้ว ${createdProjects} โปรเจกต์ · สร้างเพิ่มได้ไม่จำกัด`
      : `ใช้ ${createdProjects}/${projectLimit} ${projectLabel} · ${remaining ? `สร้างได้อีก ${remaining}` : 'โควตาเต็ม'}`;
    if (remaining === 0) {
      form.dataset.quotaBlocked = 'full';
      const recovery = billingPlans[plan].excludesCompleted
        ? `เมื่อโปรเจกต์ที่นับในโควตาเสร็จ 100% โควตาจะว่างเพิ่ม ${hasOtherDestinations ? 'เลือกพื้นที่อื่นได้ระหว่างนี้' : 'กดตรวจอีกครั้งเมื่อพร้อม'}`
        : nextStep;
      showHelp(`${failedSave ? 'ข้อมูลที่กรอกยังอยู่ ' : ''}${recovery}`);
      canRetry();
    } else {
      delete form.dataset.quotaBlocked;
      showHelp(failedSave ? 'ตรวจโควตาล่าสุดแล้ว ข้อมูลที่กรอกยังอยู่ ลองสร้างอีกครั้งได้' : '');
      retry.hidden = guide.hidden = true;
    }
  } catch (error) {
    if (!current()) return;
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      form.dataset.quotaBlocked = 'denied';
      count.textContent = error.status === 401 ? 'กรุณาเข้าสู่ระบบอีกครั้ง' : 'คุณไม่มีสิทธิ์สร้างโปรเจกต์ในพื้นที่นี้';
      showHelp('ข้อมูลที่กรอกยังอยู่ เลือกพื้นที่ที่มีสิทธิ์ หรือกดตรวจอีกครั้งหลังได้รับสิทธิ์');
    } else if (!form.dataset.quotaBlocked || form.dataset.quotaBlocked === 'pending') {
      count.textContent = 'ตรวจโควตาไม่สำเร็จ';
      showHelp('ลองตรวจอีกครั้ง หรือให้ระบบตรวจโควตาเมื่อกดสร้างโปรเจกต์');
      delete form.dataset.quotaBlocked;
    } else {
      showHelp(`ตรวจโควตาล่าสุดไม่สำเร็จ ข้อมูลที่กรอกยังอยู่ ${nextStep}`);
    }
    canRetry();
  } finally {
    if (current()) {
      loading.hidden = true;
      retry.disabled = false;
      syncProjectCreationSubmit(form);
    }
  }
}
