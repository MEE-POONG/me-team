import { defaultTheme, sameTheme, themeChoice, themeChoices, themeColor, themePresets, type Theme } from '../shared/theme';
import { bindImagePreviews, imageEditor, validateImageSelection } from './entity-image';
import { paintTheme } from './theme';
import type { User } from './types';
import { api, esc, icon, loadingPopup, setLoadingNotice } from './ui';

type SavedTheme = { theme: Theme; version: string; themeImageUrl?: string };

const shades = [
  ['blue', 'น้ำเงิน'], ['green', 'เขียว'], ['#008b82', 'เขียวอมฟ้า'], ['#db6350', 'พีช'],
  ['#8557c4', 'ม่วง'], ['#c35395', 'ชมพู'], ['#ac6819', 'ทอง'], ['#566272', 'เทา'],
] as const;

export function themeName(theme: Theme = defaultTheme) {
  return themePresets.find(preset => sameTheme(preset.theme, theme))?.name ?? 'ธีมของฉัน';
}

function field<Key extends keyof typeof themeChoices>(name: Key, caption: string, value: Theme[Key], disablePhoto: boolean) {
  return `<label class="field"><span>${caption}</span><select name="${name}">
    ${Object.entries(themeChoices[name]).map(([key, label]) => `<option value="${key}"${key === value ? ' selected' : ''}${key === 'photo' && disablePhoto ? ' disabled' : ''}>${label}</option>`).join('')}
  </select></label>`;
}

export function openThemeEditor(user: User, saved: (result: SavedTheme) => Promise<void>, closed: () => void) {
  const original = user.theme ?? defaultTheme;
  let draft = { ...original };
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog theme-dialog';
  dialog.setAttribute('aria-labelledby', 'theme-title');
  dialog.innerHTML = `<div class="dialog-head theme-head"><div><h2 id="theme-title">ปรับแต่งธีม</h2><p>เลือกหน้าตาพื้นที่ทำงานสำหรับบัญชีของคุณ</p></div>
    <button type="button" class="icon-btn" aria-label="ปิด" data-theme-close>${icon('x', 19)}</button></div>
    <form class="theme-form">
      <div class="theme-layout">
        <div class="theme-controls">
          <fieldset class="theme-fieldset">
            <legend>ธีมสำเร็จรูป</legend>
            <div class="theme-presets">${themePresets.map(preset => `<button type="button" class="theme-preset" data-theme-preset="${preset.id}" aria-pressed="false">
              <span class="theme-thumbnail" data-thumbnail="${preset.id}" aria-hidden="true"><i></i><b></b><span></span></span>
              <span class="theme-preset-label">${preset.name}<i>${icon('check', 14)}</i></span>
            </button>`).join('')}</div>
          </fieldset>
          <fieldset class="theme-fieldset theme-custom">
            <legend>ปรับเอง</legend>
            <div class="theme-colors" role="group" aria-label="สีหลัก">
              ${shades.map(([accent, label]) => `<button type="button" class="theme-swatch" data-theme-accent="${accent}" aria-label="${label}" title="${label}" style="--swatch:${themeColor(accent)}" aria-pressed="false">${icon('check', 16)}</button>`).join('')}
              <label class="theme-color-picker" title="เลือกสีเอง">${icon('palette', 19)}<input type="color" name="accent" aria-label="เลือกสีเอง" value="${themeColor(draft.accent)}"></label>
            </div>
            <div class="theme-fields">
              ${field('mode', 'โหมดหน้าจอ', draft.mode, user.demo)}
              ${field('backdrop', 'พื้นหลัง', draft.backdrop, user.demo)}
              ${field('font', 'แบบอักษร', draft.font, user.demo)}
              ${field('cards', 'มุมการ์ด', draft.cards, user.demo)}
            </div>
            ${user.demo ? '<p class="form-help">เข้าสู่ระบบด้วยบัญชีจริงเพื่อใช้รูปพื้นหลังของคุณ</p>' : `<div class="theme-photo-controls" data-theme-photo-controls hidden>
              ${imageEditor('รูปพื้นหลัง', user.themeImageUrl)}
              ${field('fit', 'การจัดวางรูป', draft.fit, false)}
            </div>`}
          </fieldset>
        </div>
        <aside class="theme-preview-wrap">
          <div class="theme-preview-title"><h3>ตัวอย่างพื้นที่ทำงาน</h3><span data-theme-name></span></div>
          <div class="theme-preview" aria-label="ตัวอย่างธีม">
            <div class="theme-sample-top">
              <span>${icon('layout-dashboard', 16)} <b>MeTeam</b></span>
              <span aria-hidden="true">${icon('bell', 16)} ${icon('user-round', 16)}</span>
            </div>
            <div class="theme-sample-body">
              <div class="theme-sample-nav" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
              <div class="theme-sample-board"><strong>ภาพรวมงาน</strong>
                <div class="theme-sample-card"><span>กำลังทำ</span><b>ออกแบบหน้าการทำงาน</b><small>กำหนดส่งวันนี้</small></div>
                <div class="theme-sample-badge">${icon('plus', 13)} เพิ่มงาน</div>
              </div>
            </div>
          </div>
        </aside>
      </div>
      <div class="theme-footer">
        <button type="button" class="text-btn" data-theme-reset>${icon('rotate-ccw', 16)}คืนค่าเริ่มต้น</button>
        <span class="theme-error" data-theme-error role="alert"></span>
        <div><button type="button" class="secondary" data-theme-close>ยกเลิก</button><button type="submit" class="primary">บันทึกธีม</button></div>
      </div>
    </form>${loadingPopup()}`;

  const form = dialog.querySelector('form')!;
  const preview = dialog.querySelector<HTMLElement>('.theme-preview')!;
  const name = dialog.querySelector<HTMLElement>('[data-theme-name]')!;
  const colorPicker = form.querySelector<HTMLInputElement>('input[name="accent"]')!;
  const picker = form.querySelector<HTMLInputElement>('[data-image-file]');
  const remove = form.querySelector<HTMLInputElement>('[data-image-remove]');
  const photoControls = form.querySelector<HTMLElement>('[data-theme-photo-controls]');
  const error = dialog.querySelector<HTMLElement>('[data-theme-error]')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const presets = [...dialog.querySelectorAll<HTMLButtonElement>('[data-theme-preset]')];
  const swatches = [...dialog.querySelectorAll<HTMLButtonElement>('[data-theme-accent]')];
  let saving = false;
  let syncing = false;

  function selectedPhoto() {
    const chosen = form.querySelector<HTMLImageElement>('[data-image-preview]:not([hidden]) img');
    return remove?.checked ? undefined : chosen?.getAttribute('src') ?? user.themeImageUrl;
  }

  function renderPreview() {
    const photo = selectedPhoto();
    paintTheme(preview, draft, photo);
    name.textContent = themeName(draft);
    for (const [index, preset] of themePresets.entries()) presets[index].setAttribute('aria-pressed', String(sameTheme(preset.theme, draft)));
    for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch.dataset.themeAccent === draft.accent));
    if (photoControls) photoControls.hidden = draft.backdrop !== 'photo' && !remove?.checked;
    if (picker) picker.disabled = saving || Boolean(photoControls?.hidden);
    const hasNewImage = draft.backdrop === 'photo' && Boolean(picker?.files?.length);
    submit.disabled = saving || (draft.backdrop === 'photo' && !photo)
      || (sameTheme(draft, original) && !hasNewImage && !remove?.checked);
  }

  function syncFields() {
    syncing = true;
    colorPicker.value = themeColor(draft.accent);
    for (const select of form.querySelectorAll<HTMLSelectElement>('select')) select.value = draft[select.name];
    for (const select of form.querySelectorAll<HTMLSelectElement>('select')) select.dispatchEvent(new Event('change', { bubbles: true }));
    syncing = false;
    renderPreview();
  }

  bindImagePreviews(dialog);
  dialog.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || saving) return;
    if (button.hasAttribute('data-theme-close')) return dialog.close();
    if (button.hasAttribute('data-theme-reset')) {
      draft = { ...defaultTheme };
      if (picker) {
        picker.value = '';
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (remove) remove.checked = true;
      error.textContent = '';
      syncFields();
      return;
    }
    const preset = themePresets.find(item => item.id === button.dataset.themePreset);
    if (preset) {
      draft = { ...preset.theme };
      error.textContent = '';
      syncFields();
      return;
    }
    if (button.dataset.themeAccent) {
      draft.accent = button.dataset.themeAccent;
      colorPicker.value = themeColor(draft.accent);
      renderPreview();
    }
  });
  colorPicker.addEventListener('input', () => {
    draft.accent = colorPicker.value;
    renderPreview();
  });
  dialog.addEventListener('change', event => {
    const input = event.target;
    if (syncing) return;
    if (input instanceof HTMLSelectElement && Object.hasOwn(themeChoices, input.name)) {
      const key = input.name as keyof typeof themeChoices;
      if (themeChoice(key, input.value)) draft = { ...draft, [key]: input.value };
    }
    if (input === picker && picker?.files?.length && !picker.validationMessage) {
      draft.backdrop = 'photo';
      syncFields();
    } else if (input === remove && remove?.checked && draft.backdrop === 'photo') {
      draft.backdrop = 'plain';
      syncFields();
    } else renderPreview();
  });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    dialog.remove();
    closed();
  }, { once: true });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || submit.disabled) return;
    const file = draft.backdrop === 'photo' ? picker?.files?.[0] : undefined;
    try {
      if (file) await validateImageSelection(form);
      saving = true;
      error.textContent = '';
      const payload = { ...draft, version: user.themeVersion, removeImage: Boolean(remove?.checked) };
      const elements = [...dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')].filter(item => !item.disabled);
      for (const control of elements) control.disabled = true;
      setLoadingNotice(dialog, 'กำลังบันทึกธีม…');
      try {
        let data: typeof payload | FormData = payload;
        if (file) {
          data = new FormData();
          data.set('theme', JSON.stringify(payload));
          data.set('image', file);
        }
        const result = await api<SavedTheme>('/api/theme', 'PUT', data);
        dialog.close();
        await saved(result);
      } finally {
        saving = false;
        for (const control of elements) control.disabled = false;
        setLoadingNotice(dialog);
        if (dialog.open) renderPreview();
      }
    } catch (reason) {
      error.textContent = reason.message;
    }
  });

  document.body.append(dialog);
  for (const [index, preset] of themePresets.entries()) paintTheme(presets[index].querySelector<HTMLElement>('.theme-thumbnail')!, preset.theme);
  renderPreview();
  dialog.showModal();
  return () => { if (dialog.open) dialog.close(); };
}
