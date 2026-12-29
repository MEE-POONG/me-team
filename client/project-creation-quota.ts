import { billingPlans, projectCreationUsage, remainingProjectSlots, type ProjectCreationQuota } from '../shared/billing-plans';
import { workspacePath } from '../shared/routes';
import { projectCreationDenied } from '../shared/workspace-permissions';
import { ApiError, api } from './ui';
import { retryingProjectCreation } from './project-creation';

export const projectCreationQuotaMarkup = `<section class="billing-account project-creation-quota" aria-label="โควตาสร้างโปรเจกต์">
  <div role="status" data-creation-quota-status tabindex="-1">
    <h3 data-creation-quota-name>โควตาสร้างโปรเจกต์</h3>
    <p class="form-help" data-creation-quota-count>เลือกพื้นที่ทำงานเพื่อดูโควตา</p>
    <p class="form-help" data-creation-quota-permission hidden></p>
    <p class="form-help" data-creation-quota-help hidden></p>
  </div>
  <div class="skeleton-stack" data-creation-quota-loading aria-hidden="true" hidden>
    <span class="skeleton skeleton-medium"></span>
    <span class="skeleton skeleton-short"></span>
  </div>
  <div class="project-creation-quota-actions">
    <button type="button" class="text-btn" data-creation-quota-retry hidden>ตรวจโควตาอีกครั้ง</button>
    <a href="${workspacePath}" target="_blank" rel="noopener noreferrer" data-creation-quota-workspace hidden>เปิดพื้นที่ทำงานในแท็บใหม่</a>
    <a href="/guide#project-quota" target="_blank" rel="noopener noreferrer">ดูวิธีนับโควตา (เปิดแท็บใหม่)</a>
  </div>
</section>`;

const activeRequests = new WeakMap<HTMLFormElement, symbol>();
const selectWorkspace = (form: HTMLFormElement) => form.querySelector<HTMLSelectElement>('select[name="workspaceId"]');

export function projectQuotaBlocksSubmit(form:HTMLFormElement, retrying:boolean) {
  const status = form.dataset.quotaBlocked;
  return !form.dataset.createdId && Boolean(status) && !(retrying && ['full','pending','unavailable'].includes(status));
}

export function syncProjectCreationSubmit(form: HTMLFormElement) {
  const button = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const retrying = !form.dataset.createdId && retryingProjectCreation(form);
  button.disabled = form.inert || projectQuotaBlocksSubmit(form,retrying);
  form.querySelector<HTMLElement>('[data-project-creation-fields]').inert = Boolean(form.dataset.quotaBlocked || form.dataset.createdId);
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
  const permission = form.querySelector<HTMLElement>('[data-creation-quota-permission]');
  const loading = form.querySelector<HTMLElement>('[data-creation-quota-loading]');
  const help = form.querySelector<HTMLElement>('[data-creation-quota-help]');
  const retry = form.querySelector<HTMLButtonElement>('[data-creation-quota-retry]');
  const openWorkspace = form.querySelector<HTMLAnchorElement>('[data-creation-quota-workspace]');
  const retryHadFocus = document.activeElement === retry;
  const current = () => form.isConnected && !form.dataset.createdId && activeRequests.get(form) === request;
  const hasOtherDestinations = Array.from(workspace.options).some(option => option.value && !option.disabled && option.value !== workspaceId);
  const nextStep = 'demo' in form.dataset ? 'จัดการโปรเจกต์ทดลองที่ใช้อยู่ หรือเข้าสู่ระบบด้วยบัญชีจริง'
    : `${hasOtherDestinations ? 'เลือกพื้นที่ที่ใช้โควตาทีมและยังมีที่ว่าง หรือ' : ''}เปิด MeTeam อีกแท็บเพื่อจัดการโปรเจกต์ที่ใช้โควตาหรือดูแพ็กเกจในเมนูบัญชี แล้วกลับมากดตรวจโควตาอีกครั้ง`;
  const showHelp = (message: string) => { help.textContent = message; help.hidden = !message; };
  const showPermission = (message: string) => { permission.textContent = message; permission.hidden = !message; };

  if (workspaceId !== previousId) {
    delete form.dataset.quotaBlocked;
    name.textContent = workspaceId ? workspace.selectedOptions[0].textContent : 'โควตาสร้างโปรเจกต์';
    count.textContent = workspaceId ? 'กำลังตรวจโควตา…' : 'เลือกพื้นที่ทำงานเพื่อดูโควตา';
    loading.hidden = !workspaceId;
    showPermission('');
    showHelp('');
    retry.hidden = true;
    openWorkspace.hidden = true;
  }
  if (!workspaceId) {
    form.dataset.quotaBlocked = 'empty';
    syncProjectCreationSubmit(form);
    return;
  }
  if (failedSave) {
    form.dataset.quotaBlocked = 'rejected';
    count.textContent = failedSave.message;
    if (failedSave.status !== 409) showPermission('');
    showHelp(`ข้อมูลที่กรอกยังอยู่ ${nextStep}`);
    retry.hidden = false;
    openWorkspace.hidden = false;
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
    const remaining = remainingProjectSlots(createdProjects, projectLimit);
    count.textContent = projectCreationUsage(plan, createdProjects, projectLimit);
    showPermission('คุณมีสิทธิ์สร้างโปรเจกต์ในพื้นที่นี้');
    if (remaining === 0) {
      form.dataset.quotaBlocked = 'full';
      const recovery = billingPlans[plan].excludesCompleted
        ? `เมื่อโปรเจกต์ที่นับในโควตาเสร็จ 100% ให้กลับมากดตรวจโควตาอีกครั้ง${hasOtherDestinations ? ' หรือเลือกพื้นที่ปลายทางที่ยังมีโควตาว่าง' : ''}`
        : nextStep;
      showHelp(`ร่างในฟอร์มนี้ยังอยู่ ${recovery}`);
      retry.hidden = false;
      openWorkspace.hidden = false;
    } else {
      delete form.dataset.quotaBlocked;
      showHelp(failedSave ? 'ตรวจโควตาล่าสุดแล้ว ข้อมูลที่กรอกยังอยู่ ลองสร้างอีกครั้งได้' : '');
      retry.hidden = true;
      openWorkspace.hidden = true;
    }
  } catch (error) {
    if (!current()) return;
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      form.dataset.quotaBlocked = 'denied';
      count.textContent = error.status === 401 ? 'กรุณาเข้าสู่ระบบอีกครั้ง' : projectCreationDenied;
      showPermission('');
      showHelp(error.status === 401 ? 'เข้าสู่ระบบด้วยบัญชีเดิมในอีกแท็บ แล้วกลับมากดตรวจโควตาอีกครั้ง'
        : 'ข้อมูลที่กรอกยังอยู่ เลือกพื้นที่ที่มีสิทธิ์ หรือกดตรวจอีกครั้งหลังได้รับสิทธิ์');
    } else if (!form.dataset.quotaBlocked || form.dataset.quotaBlocked === 'pending') {
      count.textContent = 'ตรวจโควตาไม่สำเร็จ';
      showHelp('กดตรวจโควตาอีกครั้งเพื่อยืนยันสิทธิ์และจำนวนที่สร้างได้');
      form.dataset.quotaBlocked = 'unavailable';
      showPermission('');
    } else {
      showHelp(`ตรวจโควตาล่าสุดไม่สำเร็จ ข้อมูลที่กรอกยังอยู่ ${nextStep}`);
    }
    retry.hidden = false;
  } finally {
    if (current()) {
      loading.hidden = true;
      retry.disabled = false;
      syncProjectCreationSubmit(form);
      if (retryHadFocus && document.activeElement === document.body) {
        (retry.hidden ? form.querySelector<HTMLElement>('[data-creation-quota-status]') : retry).focus();
      }
    }
  }
}
