import { projectDescriptionLimit, projectDetailFields, projectRepositoryInputLimit, projectRepositoryLimit, sameProjectDetail,
  type ProjectDetails } from '../shared/project-details';
import { planSummary, workflowNames, type Plan } from '../shared/workflow';
import { imageEditor, saveEntityImage } from './entity-image';
import { projectRepositoryValues } from './project-details';
import { updatePlanFields } from './plan-fields';
import type { Project } from './types';
import { ApiError, esc, entityImageSrc, projectColor, type api } from './ui';

type Settings = ProjectDetails & Plan & {color:string | null};
type FormValues = Omit<Settings,'repositoryUrls'|'color'> & {repositoryUrls:string;color:string};
type CoverDraft = {action:'select'|'remove';revision:string};
type ProjectDraft = {base:Settings; values:FormValues; cover?:CoverDraft; explicitColor?:boolean};
const groups = [...projectDetailFields,'color','workflow'] as const;
type Group = typeof groups[number];
const labels:Record<Group,string> = {name:'ชื่อโปรเจกต์',description:'คำอธิบายโปรเจกต์',repositoryUrls:'ลิงก์ GitHub',color:'สีโปรเจกต์',workflow:'ขั้นตอนสำหรับงานใหม่'};
const lifetime = 24 * 60 * 60 * 1000;
const accountKey = (accountId:string) => `meteam-project-settings:${JSON.stringify(accountId)}:`;
const revisionPattern = /^[\w-]{1,100}$/;

function textWithin(value:unknown,limit:number) { return typeof value === 'string' && value.length <= limit; }
function isRecord(value:unknown): value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validFields(value:unknown): value is Record<string,unknown> {
  return isRecord(value) && textWithin(value.name,100) && textWithin(value.description,projectDescriptionLimit)
    && typeof value.workflow === 'string' && Object.hasOwn(workflowNames,value.workflow) && typeof value.requiresTest === 'boolean'
    && (value.workflow !== 'easy' || !value.requiresTest);
}
function validDraft(value:unknown): value is ProjectDraft {
  if (!isRecord(value) || !validFields(value.base) || !validFields(value.values)) return false;
  const {base,values,cover,explicitColor} = value;
  return (base.color === null || textWithin(base.color,30)) && Array.isArray(base.repositoryUrls)
    && base.repositoryUrls.length <= projectRepositoryLimit && base.repositoryUrls.every(url=>textWithin(url,150))
    && typeof values.color === 'string' && /^#[0-9a-f]{6}$/i.test(values.color) && textWithin(values.repositoryUrls,projectRepositoryInputLimit)
    && (explicitColor === undefined || typeof explicitColor === 'boolean')
    && (cover === undefined || isRecord(cover) && (cover.action === 'select' || cover.action === 'remove')
      && typeof cover.revision === 'string' && revisionPattern.test(cover.revision));
}

export function clearProjectSettingsDrafts(accountId:string) {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(accountKey(accountId))) sessionStorage.removeItem(key);
  } catch { /* The editor remains usable without tab storage. */ }
}

function draftStorage(accountId:string,project:Project) {
  const key = accountKey(accountId) + JSON.stringify([project.workspaceId,project.id]);
  return {
    read() {
      try {
        const raw = sessionStorage.getItem(key);
        if (raw === null) return;
        const saved = JSON.parse(raw);
        const age = Date.now() - saved?.updatedAt;
        if (saved?.version === 1 && Number.isFinite(age) && age >= 0 && age < lifetime && validDraft(saved.draft)) return saved.draft;
        sessionStorage.removeItem(key);
      } catch { /* An inaccessible or invalid draft does not block editing. */ }
    },
    write(draft?:ProjectDraft) {
      try {
        if (!draft) sessionStorage.removeItem(key);
        else if (validDraft(draft)) sessionStorage.setItem(key,JSON.stringify({version:1,updatedAt:Date.now(),draft}));
      } catch { /* Keep the input in the current form when tab storage is unavailable. */ }
    },
  };
}

function settings(project:Project):Settings {
  return {name:project.name,description:project.description ?? '',repositoryUrls:project.repositoryUrls ?? [],color:project.color ?? null,
    workflow:project.workflow ?? 'normal',requiresTest:Boolean(project.requiresTest)};
}
const displayColor = (base:Settings) => projectColor(base.color).toLowerCase();
function shown(base:Settings):FormValues {
  return {...base,color:displayColor(base),repositoryUrls:base.repositoryUrls.join('\n')};
}
function normalized(raw:FormValues):Settings {
  return {...raw,name:raw.name.trim(),description:raw.description.trim(),repositoryUrls:projectRepositoryValues(raw.repositoryUrls)};
}
function equalGroup(group:Group, left:Settings, right:Settings) {
  if (group === 'workflow') return left.workflow === right.workflow && left.requiresTest === right.requiresTest;
  if (group === 'color') return left.color?.toLowerCase() === right.color?.toLowerCase();
  return sameProjectDetail(left[group],right[group]);
}
function setGroup(target:Partial<Settings>, source:Settings, group:Group) {
  if (group === 'workflow') { target.workflow = source.workflow; target.requiresTest = source.requiresTest; }
  else if (group === 'repositoryUrls') target.repositoryUrls = source.repositoryUrls;
  else target[group] = source[group];
}
function editedGroups(raw:FormValues, base:Settings, explicitColor = false) {
  const intended = normalized(raw);
  const display = {...base,color:explicitColor ? base.color : displayColor(base)};
  return groups.filter(group=>!equalGroup(group,intended,display));
}
function coverRevision(project:Project) {
  const url = entityImageSrc('projects',project.id,project.imageUrl);
  return url ? new URL(url,location.origin).searchParams.get('v') ?? 'original' : 'none';
}

export function mountProjectSettingsDraft(form:HTMLFormElement, project:Project, accountId:string, syncColor:(picker:HTMLInputElement)=>void, isCurrent:()=>boolean) {
  const store = draftStorage(accountId,project);
  const field = (name:Group) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const picker = form.querySelector<HTMLInputElement>('[data-image-file]');
  const selectedRemoval = () => form.querySelector<HTMLInputElement>('[data-image-remove]');
  const photoNote = form.querySelector<HTMLElement>('[data-project-cover-note]');
  const status = form.querySelector<HTMLElement>('[data-project-draft-status]');
  const discard = form.querySelector<HTMLButtonElement>('[data-discard-project-draft]');
  const conflict = form.querySelector<HTMLElement>('[data-project-conflict]');
  let base = settings(project);
  let photo = coverRevision(project);
  let cover:CoverDraft | undefined;
  let explicitColor = false;

  function formValues():FormValues {
    return {name:field('name').value,description:field('description').value,repositoryUrls:field('repositoryUrls').value,
      color:field('color').value,workflow:field('workflow').value as Plan['workflow'],
      requiresTest:(form.elements.namedItem('requiresTest') as HTMLInputElement).value === 'true'};
  }
  function setField(group:Group, raw:FormValues) {
    if (group === 'workflow') updatePlanFields(field(group).closest('.plan-fields'),raw.workflow,raw.requiresTest);
    else {
      const input = field(group);
      input.value = raw[group];
      if (group === 'color') syncColor(input as HTMLInputElement);
    }
  }
  function missingCover() { return cover?.action === 'select' && !picker?.files?.length; }
  function persist(opening = false) {
    const values = formValues();
    const active = Boolean(editedGroups(values,base,explicitColor).length || cover);
    if (opening || isCurrent()) store.write(active ? {base,values,cover,explicitColor} : undefined);
    discard.hidden = !active;
    photoNote.hidden = !missingCover();
  }
  function changeCover() {
    cover = picker?.files?.length ? {action:'select',revision:cover?.revision ?? photo}
      : selectedRemoval()?.checked ? {action:'remove',revision:cover?.revision ?? photo} : undefined;
    persist();
  }
  function showConflict(message:string) {
    form.dataset.projectConflict = '1';
    conflict.hidden = false;
    conflict.querySelector('dl').hidden = true;
    conflict.querySelector('[data-project-conflict-message]').textContent = message;
    form.querySelector<HTMLButtonElement>('[type="submit"]').disabled = true;
  }

  const saved = store.read();
  if (saved) {
    let changed = false;
    const savedIntent = normalized(saved.values);
    for (const group of editedGroups(saved.values,saved.base,saved.explicitColor)) {
      if (equalGroup(group,savedIntent,base)) continue;
      changed ||= !equalGroup(group,saved.base,base);
      if (group === 'color') explicitColor = true;
      setField(group,saved.values);
      setGroup(base,saved.base,group);
    }
    if (picker && saved.cover && !(saved.cover.action === 'remove' && photo === 'none')) {
      cover = saved.cover;
      if (cover.action === 'remove' && selectedRemoval()) selectedRemoval().checked = true;
      changed ||= cover.revision !== photo;
    }
    if (changed) showConflict('คืนฉบับร่างแล้ว · ข้อมูลโปรเจกต์เปลี่ยนไป กรุณาดูข้อมูลล่าสุดก่อนบันทึก');
    else status.textContent = 'คืนฉบับร่างการตั้งค่าโปรเจกต์แล้ว';
    persist(true);
  }

  function review(latest:Project) {
    const values = settings(latest);
    const edited = new Set(editedGroups(formValues(),base,explicitColor));
    const changed = groups.filter(group=>!equalGroup(group,values,base));
    for (const group of groups) if (!edited.has(group)) setField(group,shown(values));
    const latestPhoto = coverRevision(latest);
    const coverChanged = Boolean(cover && cover.revision !== latestPhoto);
    if (picker && latestPhoto !== photo) {
      const editor = picker.closest('fieldset');
      const markup = document.createElement('template');
      markup.innerHTML = imageEditor('ภาพปกโปรเจกต์',entityImageSrc('projects',latest.id,latest.imageUrl));
      for (const selector of ['[data-image-current]','.entity-image-remove']) {
        editor.querySelector(selector)?.remove();
        const next = markup.content.querySelector(selector);
        if (next) {
          if (selector === '[data-image-current]') editor.querySelector('legend').after(next);
          else editor.append(next);
        }
      }
    }
    photo = latestPhoto;
    if (cover?.action === 'remove') {
      if (photo === 'none') cover = undefined;
      else if (selectedRemoval()) selectedRemoval().checked = true;
    }
    if (cover) cover.revision = photo;
    base = values;
    const display = (group:Group) => group === 'workflow'
      ? `${workflowNames[values.workflow]} · ${planSummary(values.workflow,values.requiresTest)}`
      : Array.isArray(values[group]) ? values[group].join('\n') : values[group];
    const list = conflict.querySelector('dl');
    list.innerHTML = changed.map(group=>`<dt>${labels[group]}</dt><dd>${esc(display(group) || 'ไม่ได้ระบุ')}</dd>`).join('')
      + (coverChanged ? `<dt>ภาพปกโปรเจกต์</dt><dd>${photo === 'none' ? 'ไม่มีรูปปก' : 'รูปปกปัจจุบันแสดงอยู่ในฟอร์ม'}</dd>` : '');
    list.hidden = !list.innerHTML;
    conflict.querySelector('[data-project-conflict-message]').textContent = 'โหลดข้อมูลล่าสุดแล้ว ตรวจเทียบก่อนกดบันทึก';
    delete form.dataset.projectConflict;
    form.querySelector<HTMLButtonElement>('[type="submit"]').disabled = false;
    persist();
  }

  async function save(request:typeof api) {
    if (!isCurrent()) return false;
    const raw = formValues();
    const intended = normalized(raw);
    const changed = editedGroups(raw,base,explicitColor);
    let metadataSaved = false;
    if (changed.length) {
      const updates:Partial<Settings> = {};
      const expected:Partial<Settings> = {};
      for (const group of changed) {
        setGroup(updates,intended,group);
        setGroup(expected,base,group);
      }
      await request(`/api/projects/${encodeURIComponent(project.id)}`,'PATCH',{
        ...updates,expectedDetails:expected,expectedWorkspaceId:project.workspaceId,
      });
      if (!isCurrent()) return false;
      Object.assign(base,updates);
      persist();
      metadataSaved = true;
    }
    try {
      await saveEntityImage('projects',project.id,form,{request,isCurrent,expectedPhoto:cover?.revision ?? photo,expectedWorkspaceId:project.workspaceId});
    } catch (error) {
      if (metadataSaved && !(error instanceof ApiError && (error.status === 409 || error.status === 401))) {
        throw new Error(`บันทึกข้อมูลโปรเจกต์แล้ว แต่ยังบันทึกรูปไม่ได้ · ${error.message}`);
      }
      throw error;
    }
    if (!isCurrent()) return false;
    cover = undefined;
    store.write();
    return true;
  }

  return {persist,changeCover,missingCover,showConflict,review,save,
    changeColor() { explicitColor = true; persist(); },
    skipCover() { cover = undefined; persist(); },
    discard() { store.write(); },
  };
}
