import { defaultTheme, normalizeThemeCustomization, sameTheme, themeChoice, themeChoices, themeColor, themeColors, themeDetails, themePresetGroups, themePresets, themeRanges, type Theme, type ThemeCustomization } from '../shared/theme';
import { bindImagePreviews, imageEditor, validateImageSelection } from './entity-image';
import { paintTheme } from './theme';
import type { User } from './types';
import { api, esc, icon, loadingPopup, setLoadingNotice } from './ui';

type SavedTheme = { theme: Theme; version: string; themeImageUrl?: string };
type PresetGroup = keyof typeof themePresetGroups;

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

function resetControl(key: keyof ThemeCustomization, label: string) {
  return `<button type="button" class="icon-btn theme-reset-control" data-reset-detail="${key}" aria-label="คืนค่า${label}" title="คืนค่า${label}">${icon('rotate-ccw', 15)}</button>`;
}

function rangeControl(key: keyof typeof themeRanges) {
  const { label, min, max } = themeRanges[key];
  return `<div class="theme-range"><div class="theme-control-heading"><label for="theme-${key}">${label}</label>
    <output for="theme-${key}" data-theme-value="${key}"></output>${resetControl(key, label)}</div>
    <input type="range" id="theme-${key}" data-theme-detail="${key}" min="${min}" max="${max}"></div>`;
}

function detailChoice(key: keyof typeof themeDetails, label: string) {
  return `<label class="field"><span>${label}</span><select data-theme-detail="${key}"><option value="">ตามธีม</option>
    ${Object.entries(themeDetails[key]).map(([value, caption]) => `<option value="${value}">${caption}</option>`).join('')}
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
            <div class="theme-preset-groups" role="group" aria-label="หมวดธีมสำเร็จรูป">
              ${Object.entries(themePresetGroups).map(([group, label]) => `<button type="button" data-theme-group="${group}" aria-controls="theme-preset-grid" aria-pressed="false">${label}</button>`).join('')}
            </div>
            <div class="theme-presets" id="theme-preset-grid"></div>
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
              ${field('cards', 'มุมการ์ด', draft.cards, user.demo)}
            </div>
            ${user.demo ? '<p class="form-help">เข้าสู่ระบบด้วยบัญชีจริงเพื่อใช้รูปพื้นหลังของคุณ</p>' : ''}
          </fieldset>
          <fieldset class="theme-fieldset theme-section">
            <legend>สีและพื้นผิว</legend>
            <div class="theme-color-grid">
              ${Object.entries(themeColors).map(([key, { label }]) => `<div class="theme-color-row">
                <label for="theme-${key}">${label}</label>
                <div class="theme-color-controls"><input type="color" id="theme-${key}" data-theme-detail="${key}">
                <output for="theme-${key}" data-theme-value="${key}"></output>${resetControl(key as keyof typeof themeColors, label)}</div>
              </div>`).join('')}
            </div>
            <p class="form-help">ระบบปรับเฉดตามโหมดสว่างหรือมืดเพื่อให้อ่านง่าย</p>
          </fieldset>
          <fieldset class="theme-fieldset theme-section">
            <legend>ตัวอักษรและการ์ด</legend>
            ${field('font', 'ฟอนต์', draft.font, user.demo)}
            <div class="theme-fields">${detailChoice('density', 'ระยะห่างของรายการ')}${detailChoice('shadow', 'เงาการ์ด')}</div>
            <div class="theme-detail-ranges">${rangeControl('textScale')}${rangeControl('radius')}</div>
          </fieldset>
          ${user.demo ? '' : `<fieldset class="theme-fieldset theme-section" data-theme-photo-section>
            <legend>รูปพื้นหลัง</legend>
            <div class="theme-photo-controls" data-theme-photo-controls>
              ${imageEditor('รูปพื้นหลัง', user.themeImageUrl)}
              <div class="theme-fields">${field('fit', 'การจัดวางรูป', draft.fit, false)}${detailChoice('photoPosition', 'ตำแหน่งรูป')}</div>
              ${rangeControl('photoVeil')}
            </div>
          </fieldset>`}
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
  const photoSection = form.querySelector<HTMLElement>('[data-theme-photo-section]');
  const error = dialog.querySelector<HTMLElement>('[data-theme-error]')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const presetGrid = dialog.querySelector<HTMLElement>('#theme-preset-grid')!;
  const groups = [...dialog.querySelectorAll<HTMLButtonElement>('[data-theme-group]')];
  const swatches = [...dialog.querySelectorAll<HTMLButtonElement>('[data-theme-accent]')];
  const customControls = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-theme-detail]')];
  const customValues = new Map([...form.querySelectorAll<HTMLOutputElement>('[data-theme-value]')]
    .map(output => [output.dataset.themeValue, output]));
  const customResets = new Map([...form.querySelectorAll<HTMLButtonElement>('[data-reset-detail]')]
    .map(button => [button.dataset.resetDetail, button]));
  let saving = false;
  let syncing = false;

  function showPresetGroup(group: PresetGroup) {
    for (const button of groups) button.setAttribute('aria-pressed', String(button.dataset.themeGroup === group));
    const visible = themePresets.filter(preset => preset.group === group);
    presetGrid.innerHTML = visible.map(preset => `<button type="button" class="theme-preset" data-theme-preset="${preset.id}" aria-pressed="${sameTheme(preset.theme, draft)}">
      <span class="theme-thumbnail" aria-hidden="true"><i></i><b></b><span></span></span>
      <span class="theme-preset-label">${preset.name}<i aria-hidden="true">${icon('check', 14)}</i></span>
    </button>`).join('');
    for (const [index, thumbnail] of [...presetGrid.querySelectorAll<HTMLElement>('.theme-thumbnail')].entries()) {
      paintTheme(thumbnail, visible[index].theme);
    }
  }

  function selectedPhoto() {
    const chosen = form.querySelector<HTMLImageElement>('[data-image-preview]:not([hidden]) img');
    return remove?.checked ? undefined : chosen?.getAttribute('src') ?? user.themeImageUrl;
  }

  function renderPreview() {
    const photo = selectedPhoto();
    paintTheme(preview, draft, photo);
    name.textContent = themeName(draft);
    const chosenPreset = themePresets.find(preset => sameTheme(preset.theme, draft));
    for (const button of presetGrid.querySelectorAll<HTMLButtonElement>('[data-theme-preset]')) {
      button.setAttribute('aria-pressed', String(button.dataset.themePreset === chosenPreset?.id));
    }
    for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch.dataset.themeAccent === draft.accent));
    if (photoControls) photoControls.hidden = draft.backdrop !== 'photo' && !remove?.checked;
    if (photoSection) photoSection.hidden = Boolean(photoControls?.hidden);
    if (picker) picker.disabled = saving || Boolean(photoControls?.hidden);
    syncCustomization();
    const hasNewImage = draft.backdrop === 'photo' && Boolean(picker?.files?.length);
    submit.disabled = saving || (draft.backdrop === 'photo' && !photo)
      || (sameTheme(draft, original) && !hasNewImage && !remove?.checked);
  }

  function syncCustomization() {
    const dark = draft.mode === 'dark' || (draft.mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    for (const control of customControls) {
      const key = control.dataset.themeDetail as keyof ThemeCustomization;
      const value = draft.custom?.[key];
      const output = customValues.get(key);
      const reset = customResets.get(key);
      if (reset) reset.disabled = saving || value === undefined;
      if (control instanceof HTMLSelectElement) {
        const selected = String(value ?? '');
        if (control.value !== selected) {
          control.value = selected;
          const wasSyncing = syncing;
          syncing = true;
          control.dispatchEvent(new Event('change', { bubbles: true }));
          syncing = wasSyncing;
        }
      } else if (control.type === 'color') {
        const colors = themeColors[key as keyof typeof themeColors];
        control.value = String(value ?? colors[dark ? 'dark' : 'light']);
        if (output) output.value = value === undefined ? 'ตามธีม' : String(value).toUpperCase();
      } else {
        const range = themeRanges[key as keyof typeof themeRanges];
        const base = key === 'radius' ? { classic: 12, square: 4, rounded: 21 }[draft.cards]
          : key === 'photoVeil' ? (dark ? 82 : 75) : range.value;
        control.value = String(value ?? base);
        if (output) output.value = `${control.value}${range.unit}`;
      }
    }
  }

  function setDetail(key: string, value?: string | number) {
    const entries = { ...draft.custom, [key]: value };
    if (value === undefined || value === '') delete entries[key];
    const custom = normalizeThemeCustomization(entries);
    if (!custom) return;
    draft = { ...draft, custom };
    renderPreview();
  }

  function syncFields() {
    syncing = true;
    colorPicker.value = themeColor(draft.accent);
    for (const select of form.querySelectorAll<HTMLSelectElement>('select[name]')) {
      select.value = draft[select.name];
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    syncing = false;
    renderPreview();
  }

  bindImagePreviews(dialog);
  dialog.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || saving) return;
    if (button.hasAttribute('data-theme-close')) return dialog.close();
    const group = button.dataset.themeGroup;
    if (group && Object.hasOwn(themePresetGroups, group)) return showPresetGroup(group as PresetGroup);
    if (button.dataset.resetDetail) return setDetail(button.dataset.resetDetail);
    if (button.hasAttribute('data-theme-reset')) {
      draft = { ...defaultTheme };
      showPresetGroup('everyday');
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
  form.addEventListener('input', event => {
    const control = event.target;
    if (control instanceof HTMLInputElement && control.dataset.themeDetail && !saving) {
      setDetail(control.dataset.themeDetail, control.type === 'range' ? control.valueAsNumber : control.value);
    }
  });
  dialog.addEventListener('change', event => {
    const input = event.target;
    if (syncing) return;
    if (input instanceof HTMLSelectElement && input.dataset.themeDetail) return setDetail(input.dataset.themeDetail, input.value);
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
      const payload = { ...draft, custom: draft.custom ?? {}, version: user.themeVersion, removeImage: Boolean(remove?.checked) };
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
  showPresetGroup(themePresets.find(preset => sameTheme(preset.theme, original))?.group ?? 'everyday');
  renderPreview();
  dialog.showModal();
  return () => { if (dialog.open) dialog.close(); };
}
