import { createDatePicker } from './date-picker';
import { bindDropdowns, dropdown, type DropdownOption } from './dropdown';

type Field = HTMLSelectElement | HTMLInputElement;
type Enhanced = {trigger: HTMLButtonElement; sync: () => void; restore: () => void};
const selector = 'select, input[type="date"]';
const controls = new WeakMap<Field, Enhanced>();
let nextId = 0;

function isField(node: Node): node is Field {
  return node instanceof HTMLSelectElement || (node instanceof HTMLInputElement && node.type === 'date');
}

function fieldLabel(field: Field) {
  const references = field.getAttribute('aria-labelledby')?.split(/\s+/)
    .map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean);
  const label = field.labels?.[0];
  return references?.join(' ') || field.getAttribute('aria-label') || (label && [...label.childNodes]
    .filter(child => child !== field && !(child instanceof HTMLElement && child.contains(field)))
    .map(child => child.textContent.trim()).join(' ').trim()) || field.title || 'เลือกตัวเลือก';
}

function choices(select: HTMLSelectElement): DropdownOption[] {
  return [...select.options].map((option, index) => [
    index, option.label, option.disabled || (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled),
    option.dataset.optionIcon ? {image: option.dataset.optionImage, icon: option.dataset.optionIcon} : undefined,
  ]);
}

export function visibleFormControl(field: Field) {
  return controls.get(field)?.trigger ?? field;
}

function mountControl(field: Field, root: HTMLElement, trigger: HTMLButtonElement, sync: () => void, close?: () => void) {
  const focused = document.activeElement === field;
  const autofocus = field.autofocus;
  const label = field.parentElement instanceof HTMLLabelElement ? field.parentElement : null;
  const originalFor = label?.getAttribute('for');
  const popup = root.querySelector<HTMLElement>('[popover]');
  field.before(root);
  field.hidden = true;
  field.autofocus = false;
  field.setAttribute('data-form-control-source', '');
  trigger.autofocus = autofocus;
  if (label) {
    // Keep only the trigger as a labelable control inside the original label.
    trigger.id = `${popup.id}-trigger`;
    label.htmlFor = trigger.id;
    label.after(field, popup);
  } else {
    root.prepend(field);
  }
  if (focused) trigger.focus({preventScroll: true});
  controls.set(field, {trigger, sync, restore() {
    close?.();
    controls.delete(field);
    field.hidden = false;
    field.autofocus = autofocus;
    field.removeAttribute('data-form-control-source');
    if (label) {
      if (originalFor === null) label.removeAttribute('for');
      else label.htmlFor = originalFor;
    }
    root.replaceWith(field);
    popup.remove();
  }});
  sync();
}

export function enhanceFormControls() {
  if (typeof HTMLElement.prototype.showPopover !== 'function') return;
  const group = bindDropdowns();
  const lifetime = new AbortController();
  const {signal} = lifetime;

  function mount(field: Field) {
    if (!field.isConnected) return;
    const existing = controls.get(field);
    if (existing) { existing.sync(); return; }
    if (field.hidden || field.hasAttribute('data-native-date')) return;
    const label = fieldLabel(field);
    const id = `field-${++nextId}`;
    if (field instanceof HTMLInputElement) {
      const picker = createDatePicker(field, `mt-date-${id}`, label);
      mountControl(field, picker.root, picker.trigger, picker.sync, picker.close);
      return;
    }
    if (field.multiple || field.size > 1 || field.querySelector('optgroup')) return;
    const template = document.createElement('template');
    template.innerHTML = dropdown(id, label, choices(field), undefined, true);
    const root = template.content.firstElementChild as HTMLElement;
    const menu = group.bind(root, value => {
      const index = Number(value);
      if (field.selectedIndex === index) return;
      field.selectedIndex = index;
      field.dispatchEvent(new Event('input', {bubbles: true}));
      field.dispatchEvent(new Event('change', {bubbles: true}));
    }, {beforeOpen: sync});

    function sync() {
      const select = field as HTMLSelectElement;
      menu.replaceOptions(choices(select));
      menu.update(String(select.selectedIndex), !select.matches(':disabled') && select.options.length > 0);
      if (select.validity.valid) menu.trigger.removeAttribute('aria-invalid');
    }

    mountControl(field, root, menu.trigger, sync);
  }

  const observer = new MutationObserver(records => {
    const updated = new Set<Field>();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const parent = target?.closest(selector);
      if (parent && isField(parent)) updated.add(parent);
      if (record.type === 'attributes' && target instanceof HTMLFieldSetElement) {
        for (const field of target.querySelectorAll<Field>(selector)) updated.add(field);
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (isField(node)) updated.add(node);
        else if (!node.closest('.mt-dropdown, .mt-dropdown-menu, .mt-date-picker, .mt-date-popup')) {
          for (const field of node.querySelectorAll<Field>(selector)) updated.add(field);
        }
      }
    }
    updated.forEach(mount);
  });
  observer.observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['disabled', 'selected', 'value', 'label', 'required', 'min', 'max', 'readonly', 'data-option-image', 'data-option-icon'],
  });
  document.querySelectorAll<Field>(selector).forEach(mount);

  document.addEventListener('change', event => {
    if (!(event.target instanceof Node) || !isField(event.target)) return;
    const scope = event.target.closest('dialog, form');
    if (scope) scope.querySelectorAll<Field>(selector).forEach(mount);
    else mount(event.target);
  }, {signal});
  document.addEventListener('reset', event => {
    if (event.target instanceof HTMLFormElement) {
      const form = event.target;
      queueMicrotask(() => { if (!signal.aborted) form.querySelectorAll<Field>(selector).forEach(mount); });
    }
  }, {signal});

  return () => {
    observer.disconnect();
    lifetime.abort();
    group.destroy();
    for (const field of document.querySelectorAll<Field>('[data-form-control-source]')) controls.get(field)?.restore();
  };
}
