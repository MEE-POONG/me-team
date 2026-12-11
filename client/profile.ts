import { usernameHint, usernamePattern } from '../shared/account';
import { profileDetailLimit, type ProfileDetail } from '../shared/profile';
import { workspaceRoutePath } from '../shared/routes';
import { bindImagePreviews, imageEditor, saveEntityImage, validateImageSelection } from './entity-image';
import type { Person, User } from './types';
import { api, avatar, entityImageSrc, esc, icon, setButtonLoading } from './ui';

export function memberProfile(person: Person) {
  const details = person.profileDetails?.filter(detail => detail.visible) ?? [];
  return `<div class="account-summary member-profile">${person.hideProfilePhoto ? '' : avatar(person)}<div><b>${esc(person.name)}</b></div></div>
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
  let current = user;

  function values() {
    const data = new FormData(form);
    const username = String(data.get('username') ?? '').trim();
    return {
      name: String(data.get('name')).trim(), bio: String(data.get('bio')).trim(), ...(username ? {username} : {}),
      profileDisplay: {showBio: data.has('showBio'), showPhoto: data.has('showPhoto')},
      profileDetails: Array.from(rows.querySelectorAll('[data-profile-detail]'), row => ({
        label: row.querySelector<HTMLInputElement>('[data-detail-label]').value.trim(),
        value: row.querySelector<HTMLInputElement>('[data-detail-value]').value.trim(),
        visible: row.querySelector<HTMLInputElement>('[data-detail-visible]').checked,
      })),
    };
  }
  let saved = values();
  function updatePreview() {
    const {name,bio,profileDisplay,profileDetails} = values();
    const removed = form.querySelector<HTMLInputElement>('[data-image-remove]')?.checked;
    preview.innerHTML = memberProfile({
      id: current.id, name: name || current.name, imageUrl: removed ? undefined : current.imageUrl,
      bio: profileDisplay.showBio ? bio : undefined, hideProfilePhoto: !profileDisplay.showPhoto,
      profileDetails: profileDetails.filter(detail => detail.label && detail.value),
    });
    const image = form.querySelector<HTMLImageElement>('[data-image-preview]:not([hidden]) img');
    const avatarPreview = preview.querySelector('.avatar');
    if (image && avatarPreview) avatarPreview.replaceChildren(image.cloneNode());
    add.disabled = rows.children.length >= profileDetailLimit;
  }
  bindImagePreviews(form, signal);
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
    if (submit.disabled) return;
    const next = values();
    const changes = Object.fromEntries(Object.entries(next).filter(([key,value]) => JSON.stringify(value) !== JSON.stringify(saved[key])));
    status.textContent = 'กำลังบันทึกโปรไฟล์…';
    error.textContent = '';
    setButtonLoading(submit, true);
    form.querySelectorAll('section').forEach(section => { section.inert = true; });
    try {
      await validateImageSelection(form);
      if (Object.keys(changes).length) {
        await api('/api/profile', 'PATCH', changes);
        saved = next;
      }
      try { await saveEntityImage('users', current.id, form); }
      catch (failure) {
        throw new Error(`${Object.keys(changes).length ? 'บันทึกข้อมูลแล้ว แต่ยังบันทึกรูปไม่ได้ · ' : ''}${failure.message}`);
      }
      const updated = await refreshUser().catch(() => undefined);
      if (signal.aborted) return;
      if (updated?.id === current.id) {
        current = updated;
        form.querySelector('[data-profile-image]').innerHTML = imageEditor('รูปโปรไฟล์', entityImageSrc('users', current.id, current.imageUrl));
        updatePreview();
      }
      status.textContent = updated ? 'บันทึกโปรไฟล์แล้ว' : 'บันทึกโปรไฟล์แล้ว กรุณารีเฟรชเพื่อโหลดรูปและข้อมูลล่าสุด';
    } catch (failure) {
      status.textContent = '';
      error.textContent = failure.message;
    } finally {
      setButtonLoading(submit, false);
      form.querySelectorAll('section').forEach(section => { section.inert = false; });
    }
  }, {signal});
  updatePreview();
  return { element: page, dispose: () => lifetime.abort(), userId: user.id };
}

export const profilePath = workspaceRoutePath('profile');
