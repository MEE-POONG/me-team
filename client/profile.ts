import { usernameHint, usernamePattern } from '../shared/account';
import { mergeProfileDetailChanges, profileDetailChangesOf, profileDetailConflictCode, profileDetailLimit, profileDetailLimitCode,
  profileDetailValue, profileEditConflictCode, profileEditFields, profileEditorValues, sameProfileValue,
  type ProfileDetailChange, type ProfileDetailRow, type ProfileEditField, type ProfileEditValues, type ProfileEditorValues } from '../shared/profile';
import { workspaceRoutePath } from '../shared/routes';
import { bindImagePreviews, imageEditor, saveEntityImage, validateImageSelection } from './entity-image';
import { profileDraftStore } from './profile-draft';
import type { Person, User } from './types';
import { api, ApiError, avatar, createRequestId, entityImageSrc, esc, icon, setButtonLoading } from './ui';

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

export function memberProfileIdentity(person: Person, loading = false) {
  const photo = loading ? '<span class="avatar skeleton" aria-hidden="true"></span>' : person.hideProfilePhoto ? '' : avatar(person);
  return `<div class="account-summary member-profile">${photo}<div><b>${esc(person.name)}</b></div></div>`;
}

export function memberProfile(person: Person) {
  const details = person.profileDetails?.filter(detail => detail.visible) ?? [];
  return `${memberProfileIdentity(person)}
    ${person.bio ? `<p class="team-description">${esc(person.bio)}</p>` : ''}
    ${details.length ? `<dl class="member-profile-details">${details.map(detail => `<div><dt>${esc(detail.label)}</dt><dd>${esc(detail.value)}</dd></div>`).join('')}</dl>` : ''}
    ${person.bio || details.length ? '' : '<p class="form-help">ยังไม่มีรายละเอียดโปรไฟล์</p>'}`;
}

function detailFields(detail: ProfileDetailRow = {id: createRequestId(), label: '', value: '', visible: true}) {
  return `<fieldset class="profile-detail" data-profile-detail="${esc(detail.id)}"><legend>รายละเอียดเพิ่มเติม</legend>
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
  const cache = profileDraftStore(user.id);
  let photoUrl = entityImageSrc('users', user.id, user.imageUrl);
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
          <div data-profile-image>${imageEditor('รูปโปรไฟล์', photoUrl)}</div>
          <p class="form-help" data-profile-photo-draft role="status" hidden></p>
        </section>
        <section class="profile-card" aria-labelledby="profile-display"><h2 id="profile-display">การแสดงโปรไฟล์สมาชิก</h2>
          <div class="profile-display-options">
            <label><input type="checkbox" name="showPhoto"${user.profileDisplay?.showPhoto !== false ? ' checked' : ''}> แสดงรูปในหน้าโปรไฟล์สมาชิก</label>
            <label><input type="checkbox" name="showBio"${user.profileDisplay?.showBio !== false ? ' checked' : ''}> แสดงข้อความเกี่ยวกับฉัน</label>
          </div>
          <div data-profile-details>${profileEditorValues(user).profileDetails.map(detailFields).join('')}</div>
          <button type="button" class="secondary" data-detail-add>${icon('plus', 16)}เพิ่มรายละเอียด</button>
          <p class="collaboration-error" data-profile-detail-limit role="alert" hidden>ลดรายละเอียดโปรไฟล์ให้เหลือไม่เกิน ${profileDetailLimit} รายการก่อนบันทึก</p>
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
  const sections = form.querySelectorAll<HTMLElement>('section:not([data-profile-conflict])');
  const rows = form.querySelector('[data-profile-details]');
  const detailLimit = form.querySelector<HTMLElement>('[data-profile-detail-limit]');
  const add = form.querySelector<HTMLButtonElement>('[data-detail-add]');
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  const status = form.querySelector('[data-profile-status]');
  const error = form.querySelector('[data-profile-error]');
  const preview = page.querySelector('[data-profile-preview]');
  const photoEditor = form.querySelector<HTMLElement>('[data-profile-image]');
  const photoNote = form.querySelector<HTMLElement>('[data-profile-photo-draft]');
  const conflictPanel = form.querySelector<HTMLElement>('[data-profile-conflict]');
  const useLatest = conflictPanel.querySelector<HTMLButtonElement>('[data-use-latest]');
  const keepDraft = conflictPanel.querySelector<HTMLButtonElement>('[data-keep-draft]');
  let current = user;
  let conflict: User | undefined;
  let legacyConflict = false;
  let reselectPhoto = false;

  function values(trim = true): ProfileEditorValues {
    const data = new FormData(form);
    const value = (text: string) => trim ? text.trim() : text;
    return {
      name: value(String(data.get('name') ?? '')), username: value(String(data.get('username') ?? '')), bio: value(String(data.get('bio') ?? '')),
      showBio:data.has('showBio'), showPhoto:data.has('showPhoto'),
      profileDetails: Array.from(rows.querySelectorAll<HTMLElement>('[data-profile-detail]'), row => ({
        id: row.dataset.profileDetail!,
        label: value(row.querySelector<HTMLInputElement>('[data-detail-label]').value),
        value: value(row.querySelector<HTMLInputElement>('[data-detail-value]').value),
        visible: row.querySelector<HTMLInputElement>('[data-detail-visible]').checked,
      })),
    };
  }
  let saved = profileEditorValues(user);
  const scalarFields = profileEditFields.filter(field => field !== 'profileDetails');
  const pickFields = <T extends ProfileEditValues>(source: T, fields: ProfileEditField[]) =>
    Object.fromEntries(fields.map(field => [field, source[field]])) as Partial<T>;
  const editedFields = (draft: ProfileEditorValues, fields: ProfileEditField[] = profileEditFields.slice()) =>
    fields.filter(field=>!sameProfileValue(saved[field],draft[field]));
  function setValues(next: ProfileEditorValues) {
    for (const field of ['name','username','bio'] as const) form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${field}"]`).value = next[field];
    form.querySelector<HTMLInputElement>('[name="username"]').required = Boolean(current.username);
    for (const field of ['showPhoto','showBio'] as const) form.querySelector<HTMLInputElement>(`[name="${field}"]`).checked = next[field];
    rows.innerHTML = next.profileDetails.map(detailFields).join('');
  }
  function adoptLatest(updated: User, retained: Partial<ProfileEditorValues> = {}) {
    current = updated;
    saved = profileEditorValues(updated);
    setValues({...saved,...retained});
    updateDraft();
  }
  function updatePhoto(updated: User, keepSelection = false) {
    photoUrl = entityImageSrc('users', updated.id, updated.imageUrl);
    const editor = document.createElement('template');
    editor.innerHTML = imageEditor('รูปโปรไฟล์', photoUrl);
    if (keepSelection) {
      const picker = photoEditor.querySelector<HTMLInputElement>('[data-image-file]');
      const nextPicker = editor.content.querySelector('[data-image-file]');
      const label = nextPicker.getAttribute('aria-label');
      picker.setAttribute('aria-label', label);
      picker.closest('label').querySelector('span').textContent = label;
      editor.content.querySelector('.entity-file-field').replaceWith(picker.closest('.entity-file-field'));
      editor.content.querySelector('[data-image-preview]').replaceWith(photoEditor.querySelector('[data-image-preview]'));
    }
    photoEditor.replaceChildren(editor.content);
  }
  function overlappingFields(draft: ProfileEditorValues, latest: ProfileEditorValues) {
    return editedFields(draft, scalarFields).filter(field=>!sameProfileValue(saved[field],latest[field]) && !sameProfileValue(draft[field],latest[field]));
  }
  function showConflict(updated: User, overlaps: ProfileEditField[], detailConflicts: ProfileDetailChange[]) {
    conflict = updated;
    const latest = profileEditorValues(updated);
    const fields = overlaps.map(field => `<div><dt>${profileFieldLabels[field]}</dt><dd>${currentValueMarkup(latest[field])}</dd></div>`);
    const remarks = detailConflicts.map(({id,expected,next}) => {
      const row = latest.profileDetails.find(detail => detail.id === id);
      return `<div><dt>${esc(expected?.label ?? next?.label)}</dt><dd>${row ? currentValueMarkup([row]) : 'รายการนี้ถูกลบแล้ว'}</dd></div>`;
    });
    conflictPanel.querySelector('[data-profile-conflict-values]').innerHTML = [...fields,...remarks].join('');
    conflictPanel.hidden = false;
    sections.forEach(section => { section.inert = true; });
    submit.disabled = true;
  }
  function resolveConflict(preserveOverlap: boolean) {
    if (!conflict) return;
    const updated = conflict;
    const latest = profileEditorValues(updated);
    const draft = values();
    const raw = values(false);
    const overlaps = overlappingFields(draft, latest);
    const retained = editedFields(draft, scalarFields).filter(field=>preserveOverlap || !overlaps.includes(field));
    const changes = profileDetailChangesOf(saved.profileDetails, draft.profileDetails);
    const {conflicts} = mergeProfileDetailChanges(latest.profileDetails, changes);
    const selected = changes.filter(change => preserveOverlap || !conflicts.includes(change)).map(change => {
      const row = raw.profileDetails.find(detail => detail.id === change.id);
      return {...change, next:row ? profileDetailValue(row) : null};
    });
    const merged = legacyConflict ? (preserveOverlap ? raw.profileDetails : latest.profileDetails) :
      mergeProfileDetailChanges(latest.profileDetails, selected).rows;
    const latestIds = new Set(latest.profileDetails.map(row => row.id));
    const details = merged.map(row => row.id.startsWith('legacy-') && !latestIds.has(row.id)
      ? {...row,id:createRequestId()} : row);
    conflict = undefined;
    legacyConflict = false;
    conflictPanel.hidden = true;
    error.textContent = '';
    status.textContent = 'โหลดค่าล่าสุดแล้ว';
    if (!submit.hasAttribute('data-button-loading')) sections.forEach(section => { section.inert = false; });
    adoptLatest(updated, {...pickFields(raw, retained),profileDetails:details});
    if (submit.disabled) rows.querySelector('input')?.focus();
    else submit.focus();
  }
  function updatePreview() {
    const {name,bio,showBio,showPhoto,profileDetails} = values();
    const removed = form.querySelector<HTMLInputElement>('[data-image-remove]')?.checked;
    preview.innerHTML = memberProfile({
      id: current.id, name: name || current.name, imageUrl: removed ? undefined : photoUrl,
      bio: showBio ? bio : undefined, hideProfilePhoto: !showPhoto,
      profileDetails: profileDetails.filter(detail => detail.label && detail.value),
    });
    const image = form.querySelector<HTMLImageElement>('[data-image-preview]:not([hidden]) img');
    const avatarPreview = preview.querySelector('.avatar');
    if (image && avatarPreview) avatarPreview.replaceChildren(image.cloneNode());
    add.disabled = rows.children.length >= profileDetailLimit;
    detailLimit.hidden = rows.children.length <= profileDetailLimit;
    if (!submit.hasAttribute('data-button-loading')) submit.disabled = Boolean(conflict) || !detailLimit.hidden;
  }
  function updateDraft() {
    updatePreview();
    const needsFile = reselectPhoto && !photoEditor.querySelector<HTMLInputElement>('[data-image-file]').files?.length;
    photoNote.textContent = needsFile ? 'เลือกรูปใหม่อีกครั้งหากต้องการบันทึกรูปที่เลือกไว้ก่อนหน้านี้' : '';
    photoNote.hidden = !needsFile;
    const fields = editedFields(values());
    if (!legacyConflict) cache.write(fields.length || reselectPhoto ? {
      base: pickFields(saved, fields), values: pickFields(values(false), fields), reselectPhoto,
    } : undefined);
  }
  bindImagePreviews(form, signal);
  useLatest.addEventListener('click',()=>resolveConflict(false),{signal});
  keepDraft.addEventListener('click',()=>resolveConflict(true),{signal});
  form.addEventListener('input', updateDraft, {signal});
  form.addEventListener('change', event => {
    if (event.target instanceof HTMLInputElement && event.target.matches('[data-image-file], [data-image-remove]')) {
      reselectPhoto = Boolean(photoEditor.querySelector<HTMLInputElement>('[data-image-file]').files?.length);
    }
    updateDraft();
  }, {signal});
  form.addEventListener('click', event => {
    const target = (event.target as Element).closest('button');
    if (target === add) {
      rows.insertAdjacentHTML('beforeend', detailFields());
      rows.lastElementChild.querySelector('input').focus();
    } else if (target?.hasAttribute('data-detail-remove')) {
      const row = target.closest('[data-profile-detail]');
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      updateDraft();
      (next?.querySelector('input') ?? add).focus();
      return;
    }
    updateDraft();
  }, {signal});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || conflict) return;
    const next = values();
    const fields = editedFields(next, scalarFields);
    const profileDetailChanges = profileDetailChangesOf(saved.profileDetails, next.profileDetails);
    const hasProfileChanges = fields.length > 0 || profileDetailChanges.length > 0;
    const expectedProfile = {accountId:current.id,...pickFields(saved, fields), ...(profileDetailChanges.length && {profileDetailChanges:true})};
    const {showPhoto,showBio,...details} = pickFields(next, fields);
    const profileDisplay = showPhoto === undefined && showBio === undefined ? undefined : {showPhoto,showBio};
    status.textContent = 'กำลังบันทึกโปรไฟล์…';
    error.textContent = '';
    setButtonLoading(submit, true);
    sections.forEach(section => { section.inert = true; });
    try {
      await validateImageSelection(form);
      if (hasProfileChanges) {
        await api('/api/profile', 'PATCH', {...details,profileDisplay,expectedProfile,
          ...(profileDetailChanges.length ? {profileDetailChanges} : {})});
        if (signal.aborted) return;
        saved = next;
        updateDraft();
      }
      try {
        const revision = photoUrl ? new URL(photoUrl, location.origin).searchParams.get('v') ?? 'original' : 'none';
        if (await saveEntityImage('users', current.id, form, {expectedPhoto:revision})) reselectPhoto = false;
      }
      catch (failure) {
        if (failure instanceof ApiError && failure.code === 'profile_photo_changed') {
          const updated = await refreshUser().catch(() => undefined);
          if (signal.aborted) return;
          if (updated?.id === current.id) {
            updatePhoto(updated, true);
            adoptLatest(updated);
            throw new Error(`${hasProfileChanges ? 'บันทึกข้อมูลโปรไฟล์แล้ว · ' : ''}รูปโปรไฟล์เปลี่ยนจากอีกแท็บ ตรวจสอบรูปปัจจุบันก่อนบันทึกอีกครั้ง`);
          }
        }
        throw new Error(`${hasProfileChanges ? 'บันทึกข้อมูลแล้ว แต่ยังบันทึกรูปไม่ได้ · ' : ''}${failure.message}`);
      }
      if (signal.aborted) return;
      updateDraft();
      const updated = await refreshUser().catch(() => undefined);
      if (signal.aborted) return;
      if (updated?.id === current.id) {
        updatePhoto(updated);
        adoptLatest(updated);
      }
      status.textContent = updated ? 'บันทึกโปรไฟล์แล้ว' : 'บันทึกโปรไฟล์แล้ว กรุณารีเฟรชเพื่อโหลดรูปและข้อมูลล่าสุด';
    } catch (failure) {
      if (failure instanceof ApiError && [profileEditConflictCode,profileDetailConflictCode,profileDetailLimitCode].includes(failure.code)) {
        const updated = await refreshUser().catch(() => undefined);
        if (signal.aborted) return;
        if (updated?.id === current.id) {
          const latest = profileEditorValues(updated);
          const overlaps = overlappingFields(next,latest);
          const {conflicts} = mergeProfileDetailChanges(latest.profileDetails,profileDetailChanges);
          conflict = updated;
          if (!overlaps.length && !conflicts.length) { resolveConflict(true); return; }
          showConflict(updated, overlaps, conflicts);
        }
      }
      status.textContent = '';
      error.textContent = failure.message;
    } finally {
      setButtonLoading(submit, false);
      sections.forEach(section => { section.inert = Boolean(conflict); });
      submit.disabled = Boolean(conflict) || !detailLimit.hidden;
      if (conflict) useLatest.focus();
    }
  }, {signal});
  const restored = cache.read();
  if (restored) {
    const latest = saved;
    let base: Partial<ProfileEditorValues>;
    let draft: Partial<ProfileEditorValues>;
    if ('legacy' in restored) {
      const {profileDetails:formerBase,...baseFields} = restored.base;
      const {profileDetails:formerDraft,...draftFields} = restored.values;
      legacyConflict = !sameProfileValue(formerBase, latest.profileDetails.map(profileDetailValue));
      const available = [...latest.profileDetails];
      const migrated = formerDraft.map(detail => {
        const normalized = {...detail,label:detail.label.trim(),value:detail.value.trim()};
        const index = available.findIndex(row => sameProfileValue(profileDetailValue(row), normalized));
        return {id:index < 0 ? '' : available.splice(index,1)[0].id,...detail};
      });
      base = {...baseFields,profileDetails:latest.profileDetails};
      const unmatched = migrated.filter(row => !row.id);
      if (!legacyConflict && unmatched.length === 1 && available.length === 1) unmatched[0].id = available[0].id;
      for (const row of unmatched) if (!row.id) row.id = createRequestId();
      draft = {...draftFields,profileDetails:migrated};
    } else ({base,values:draft} = restored);
    setValues({...latest,...draft});
    const restoredValues = values();
    const pending = editedFields(restoredValues);
    const knownBase = {...latest,...base};
    saved = {...latest,...pickFields(knownBase, pending)};
    setValues({...latest,...pickFields(values(false), pending)});
    reselectPhoto = restored.reselectPhoto === true;
    if (pending.length || reselectPhoto) status.textContent = 'คืนฉบับร่างจากแท็บนี้แล้ว';
    const overlaps = overlappingFields(restoredValues, latest);
    const changes = profileDetailChangesOf(saved.profileDetails, values().profileDetails);
    const merged = mergeProfileDetailChanges(latest.profileDetails, changes);
    const {conflicts} = merged;
    const reviewLimit = 2 * profileDetailLimit;
    const canReview = merged.rows.length <= reviewLimit && (!conflicts.length ||
      mergeProfileDetailChanges(latest.profileDetails, changes.filter(change => !conflicts.includes(change))).rows.length <= reviewLimit);
    if (legacyConflict) {
      showConflict(user, [...overlaps,'profileDetails'], []);
    } else if (canReview) {
      if (overlaps.length || conflicts.length) showConflict(user, overlaps, conflicts);
      else if (pending.length) {
        conflict = user;
        resolveConflict(true);
        status.textContent = 'คืนฉบับร่างจากแท็บนี้แล้ว';
      }
    }
    updateDraft();
  } else updatePreview();
  return { element: page, dispose: () => lifetime.abort(), userId: user.id };
}

export const profilePath = workspaceRoutePath('profile');
