import { usernameHint, usernamePattern } from '../shared/account';
import { profileDetailLimit, profileEditConflictCode, profileEditFields, profileEditValues, sameProfileValue,
  type ProfileDetail, type ProfileEditField, type ProfileEditValues } from '../shared/profile';
import { workspaceRoutePath } from '../shared/routes';
import { bindImagePreviews, imageEditor, saveEntityImage, validateImageSelection } from './entity-image';
import type { Person, User } from './types';
import { api, ApiError, avatar, entityImageSrc, esc, icon, setButtonLoading } from './ui';

const profileFieldLabels: Record<ProfileEditField,string> = {
  name:'ชื่อที่แสดง', username:'ชื่อผู้ใช้', bio:'เกี่ยวกับฉัน', showPhoto:'รูปในหน้าโปรไฟล์สมาชิก',
  showBio:'ข้อความเกี่ยวกับฉัน', profileDetails:'รายละเอียดเพิ่มเติม',
};

function currentValueMarkup(value: ProfileEditValues[ProfileEditField]) {
  if (Array.isArray(value)) return value.length ? `<ul>${value.map(detail =>
    `<li><b>${esc(detail.label)}</b> ${esc(detail.value)} · ${detail.visible ? 'แสดง' : 'ซ่อน'}</li>`).join('')}</ul>` : 'ไม่มีรายละเอียด';
  if (typeof value === 'boolean') return value ? 'แสดง' : 'ซ่อน';
  return esc(value) || 'ยังไม่ได้ระบุ';
}

export function memberProfileIdentity(person: Person) {
  return `<div class="account-summary member-profile">${person.hideProfilePhoto ? '' : avatar(person)}<div><b>${esc(person.name)}</b></div></div>`;
}

export function memberProfile(person: Person) {
  const details = person.profileDetails?.filter(detail => detail.visible) ?? [];
  return `${memberProfileIdentity(person)}
    ${person.bio ? `<p class="team-description">${esc(person.bio)}</p>` : ''}
    ${details.length ? `<dl class="member-profile-details">${details.map(detail => `<div><dt>${esc(detail.label)}</dt><dd>${esc(detail.value)}</dd></div>`).join('')}</dl>` : ''}
    ${person.bio || details.length ? '' : '<p class="form-help">ยังไม่มีรายละเอียดโปรไฟล์</p>'}`;
}

function detailFields(detail: ProfileDetail = {label: '', value: '', visible: true}) {
  return `<fieldset class="profile-detail" data-profile-detail><legend>รายละเอียดเพิ่มเติม</legend>
    <label class="field">หัวข้อ<input data-detail-label maxlength="40" placeholder="เช่น ตำแหน่ง" value="${esc(detail.label)}" required></label>
    <label class="field">รายละเอียด<input data-detail-value maxlength="200" value="${esc(detail.value)}" required></label>
    <div class="profile-display-options"><label><input type="checkbox" data-detail-visible${detail.visible ? ' checked' : ''}> แสดงให้สมาชิกเห็น</label>
      <button type="button" class="text-btn danger" data-detail-remove>ลบรายการ</button></div>
  </fieldset>`;
}

export function createProfilePage(user: User, refreshUser: () => Promise<User | undefined>, returnPath: string) {
  const lifetime = new AbortController();
  const {signal} = lifetime;
  const page = document.createElement('section');
  page.className = 'profile-page';
  page.setAttribute('aria-labelledby', 'task-page-title');
  page.innerHTML = `<div class="heading"><div><h1 id="task-page-title" tabindex="-1">แก้ไขโปรไฟล์</h1>
    <p>อีเมลบัญชี · ${esc(user.email)}</p></div>
    <a class="secondary" href="${esc(returnPath)}" data-profile-back>${icon('arrow-left', 16)}กลับพื้นที่ทำงาน</a></div>
    <div class="profile-layout">
      <form class="profile-editor">
        <section class="profile-card" aria-labelledby="profile-account"><h2 id="profile-account">ข้อมูลบัญชี</h2>
          <label class="field">ชื่อที่แสดง<input name="name" required maxlength="100" autocomplete="name" value="${esc(user.name)}"></label>
          <label class="field">ชื่อผู้ใช้<input name="username" ${user.username ? 'required' : ''} minlength="3" maxlength="30" autocomplete="username"
            autocapitalize="none" spellcheck="false" pattern="${usernamePattern}" aria-describedby="profile-username-hint" value="${esc(user.username ?? '')}"></label>
          <p class="form-help" id="profile-username-hint">ใช้เข้าสู่ระบบแทนอีเมลได้ ${usernameHint}</p>
          <label class="field">เกี่ยวกับฉัน<textarea name="bio" rows="4" maxlength="500">${esc(user.bio)}</textarea></label>
          <div data-profile-image>${imageEditor('รูปโปรไฟล์', entityImageSrc('users', user.id, user.imageUrl))}</div>
        </section>
        <section class="profile-card" aria-labelledby="profile-display"><h2 id="profile-display">การแสดงโปรไฟล์สมาชิก</h2>
          <div class="profile-display-options">
            <label><input type="checkbox" name="showPhoto"${user.profileDisplay?.showPhoto !== false ? ' checked' : ''}> แสดงรูปในหน้าโปรไฟล์สมาชิก</label>
            <label><input type="checkbox" name="showBio"${user.profileDisplay?.showBio !== false ? ' checked' : ''}> แสดงข้อความเกี่ยวกับฉัน</label>
          </div>
          <div data-profile-details>${(user.profileDetails ?? []).map(detailFields).join('')}</div>
          <button type="button" class="secondary" data-detail-add>${icon('plus', 16)}เพิ่มรายละเอียด</button>
        </section>
        <section class="profile-card" aria-labelledby="profile-conflict-title" data-profile-conflict hidden>
          <h2 id="profile-conflict-title">ค่าที่บันทึกล่าสุด</h2>
          <dl class="member-profile-details" data-profile-conflict-values></dl>
          <div class="dialog-actions"><button type="button" class="secondary" data-use-latest>ใช้ค่าล่าสุดในช่องที่ชนกัน</button>
            <button type="button" class="secondary" data-keep-draft>เก็บค่าที่ฉันแก้</button></div>
        </section>
        <div class="profile-save"><button type="submit" class="primary">บันทึกโปรไฟล์</button><p class="form-help" data-profile-status role="status"></p>
          <p class="collaboration-error" data-profile-error role="alert"></p></div>
      </form>
      <aside class="profile-card profile-preview" aria-labelledby="member-preview"><h2 id="member-preview">ตัวอย่างที่สมาชิกเห็น</h2><div data-profile-preview></div></aside>
    </div>`;

  const form = page.querySelector('form');
  const rows = form.querySelector('[data-profile-details]');
  const add = form.querySelector<HTMLButtonElement>('[data-detail-add]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const status = form.querySelector('[data-profile-status]');
  const error = form.querySelector('[data-profile-error]');
  const preview = page.querySelector('[data-profile-preview]');
  const conflictPanel = form.querySelector<HTMLElement>('[data-profile-conflict]');
  const useLatest = conflictPanel.querySelector<HTMLButtonElement>('[data-use-latest]');
  const keepDraft = conflictPanel.querySelector<HTMLButtonElement>('[data-keep-draft]');
  let current = user;
  let conflict: User | undefined;

  function values(): ProfileEditValues {
    const data = new FormData(form);
    return {
      name: String(data.get('name') ?? '').trim(), username: String(data.get('username') ?? '').trim(), bio: String(data.get('bio') ?? '').trim(),
      showBio:data.has('showBio'), showPhoto:data.has('showPhoto'),
      profileDetails: Array.from(rows.querySelectorAll('[data-profile-detail]'), row => ({
        label: row.querySelector<HTMLInputElement>('[data-detail-label]').value.trim(),
        value: row.querySelector<HTMLInputElement>('[data-detail-value]').value.trim(),
        visible: row.querySelector<HTMLInputElement>('[data-detail-visible]').checked,
      })),
    };
  }
  let saved = values();
  const editedFields = (draft: ProfileEditValues) => profileEditFields.filter(field=>!sameProfileValue(saved[field],draft[field]));
  function adoptLatest(updated: User, retained: Partial<ProfileEditValues> = {}) {
    current = updated;
    saved = profileEditValues(updated);
    const next = {...saved,...retained};
    for (const field of ['name','username','bio'] as const) form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${field}"]`).value = next[field];
    form.querySelector<HTMLInputElement>('[name="username"]').required = Boolean(saved.username);
    for (const field of ['showPhoto','showBio'] as const) form.querySelector<HTMLInputElement>(`[name="${field}"]`).checked = next[field];
    rows.innerHTML = next.profileDetails.map(detailFields).join('');
    updatePreview();
  }
  function overlappingFields(draft: ProfileEditValues, latest: ProfileEditValues) {
    return editedFields(draft).filter(field=>!sameProfileValue(saved[field],latest[field]) && !sameProfileValue(draft[field],latest[field]));
  }
  function resolveConflict(preserveOverlap: boolean) {
    if (!conflict) return;
    const draft = values();
    const overlaps = overlappingFields(draft,profileEditValues(conflict));
    const retained = editedFields(draft).filter(field=>preserveOverlap || !overlaps.includes(field));
    adoptLatest(conflict,Object.fromEntries(retained.map(field=>[field,draft[field]])));
    conflict = undefined;
    conflictPanel.hidden = true;
    error.textContent = '';
    status.textContent = 'โหลดค่าล่าสุดแล้ว';
    submit.disabled = false;
    submit.focus();
  }
  function updatePreview() {
    const {name,bio,showBio,showPhoto,profileDetails} = values();
    const removed = form.querySelector<HTMLInputElement>('[data-image-remove]')?.checked;
    preview.innerHTML = memberProfile({
      id: current.id, name: name || current.name, imageUrl: removed ? undefined : current.imageUrl,
      bio: showBio ? bio : undefined, hideProfilePhoto: !showPhoto,
      profileDetails: profileDetails.filter(detail => detail.label && detail.value),
    });
    const image = form.querySelector<HTMLImageElement>('[data-image-preview]:not([hidden]) img');
    const avatarPreview = preview.querySelector('.avatar');
    if (image && avatarPreview) avatarPreview.replaceChildren(image.cloneNode());
    add.disabled = rows.children.length >= profileDetailLimit;
  }
  bindImagePreviews(form, signal);
  useLatest.addEventListener('click',()=>resolveConflict(false),{signal});
  keepDraft.addEventListener('click',()=>resolveConflict(true),{signal});
  form.addEventListener('input', updatePreview, {signal});
  form.addEventListener('change', updatePreview, {signal});
  form.addEventListener('click', event => {
    const target = (event.target as Element).closest('button');
    if (target === add) {
      rows.insertAdjacentHTML('beforeend', detailFields());
      rows.lastElementChild.querySelector('input').focus();
    } else if (target?.hasAttribute('data-detail-remove')) {
      const row = target.closest('[data-profile-detail]');
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      updatePreview();
      (next?.querySelector('input') ?? add).focus();
      return;
    }
    updatePreview();
  }, {signal});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || conflict) return;
    const next = values();
    const fields = editedFields(next);
    const expectedProfile = Object.fromEntries(fields.map(field=>[field,saved[field]]));
    const {showPhoto,showBio,...details} = Object.fromEntries(fields.map(field=>[field,next[field]])) as Partial<ProfileEditValues>;
    const profileDisplay = showPhoto === undefined && showBio === undefined ? undefined : {showPhoto,showBio};
    status.textContent = 'กำลังบันทึกโปรไฟล์…';
    error.textContent = '';
    setButtonLoading(submit, true);
    form.querySelectorAll('section').forEach(section => { section.inert = true; });
    try {
      await validateImageSelection(form);
      if (fields.length) {
        await api('/api/profile', 'PATCH', {...details,profileDisplay,expectedProfile});
        saved = next;
      }
      try { await saveEntityImage('users', current.id, form); }
      catch (failure) {
        throw new Error(`${fields.length ? 'บันทึกข้อมูลแล้ว แต่ยังบันทึกรูปไม่ได้ · ' : ''}${failure.message}`);
      }
      const updated = await refreshUser().catch(() => undefined);
      if (signal.aborted) return;
      if (updated?.id === current.id) {
        form.querySelector('[data-profile-image]').innerHTML = imageEditor('รูปโปรไฟล์', entityImageSrc('users', updated.id, updated.imageUrl));
        adoptLatest(updated);
      }
      status.textContent = updated ? 'บันทึกโปรไฟล์แล้ว' : 'บันทึกโปรไฟล์แล้ว กรุณารีเฟรชเพื่อโหลดรูปและข้อมูลล่าสุด';
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === profileEditConflictCode) {
        const updated = await refreshUser().catch(() => undefined);
        if (signal.aborted) return;
        if (updated?.id === current.id) {
          const latest = profileEditValues(updated);
          const overlaps = overlappingFields(next,latest);
          conflict = updated;
          if (!overlaps.length) { resolveConflict(true); return; }
          conflictPanel.querySelector('[data-profile-conflict-values]').innerHTML = overlaps.map(field=>
            `<div><dt>${profileFieldLabels[field]}</dt><dd>${currentValueMarkup(latest[field])}</dd></div>`).join('');
          conflictPanel.hidden = false;
        }
      }
      status.textContent = '';
      error.textContent = failure.message;
    } finally {
      setButtonLoading(submit, false);
      form.querySelectorAll('section').forEach(section => { section.inert = false; });
      if (conflict) { submit.disabled = true; useLatest.focus(); }
    }
  }, {signal});
  updatePreview();
  return { element: page, dispose: () => lifetime.abort(), userId: user.id };
}

export const profilePath = workspaceRoutePath('profile');
