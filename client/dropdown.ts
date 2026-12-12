import { esc, icon } from './ui';

export type DropdownOption = readonly [value: string | number, label: string, disabled?: boolean, visual?: {image?: string; icon: string}];

export type FieldViewportBounds = { left:number; top:number; width:number; height:number };

export function fieldViewportBounds(useVisibleViewport = false): FieldViewportBounds {
  const viewport = useVisibleViewport ? window.visualViewport : null;
  if (viewport) return {left:viewport.offsetLeft,top:viewport.offsetTop,width:viewport.width,height:viewport.height};
  const screen = document.documentElement;
  return {left:0,top:0,width:screen.clientWidth,height:screen.clientHeight};
}

function fitOffset(desired:number, start:number, space:number, size:number) {
  const margin = Math.min(8,Math.max(0,(space - size) / 2));
  return Math.max(start + margin, Math.min(desired,start + space - size - margin));
}

export function positionFieldPopover(trigger: HTMLElement, popup: HTMLElement, minWidth: number, maxHeight: number,
  bounds?: FieldViewportBounds) {
  const rect = trigger.getBoundingClientRect();
  const viewport = bounds ?? fieldViewportBounds();
  const above = rect.top - viewport.top - 10;
  const below = viewport.top + viewport.height - rect.bottom - 10;
  const availableWidth = Math.max(0,viewport.width - 16);
  popup.style.minWidth = `${Math.min(availableWidth, Math.max(0,rect.width,minWidth))}px`;
  popup.style.maxHeight = `${Math.max(0,Math.min(maxHeight,viewport.height - 16,Math.max(above,below)))}px`;
  if (bounds) {
    popup.style.boxSizing = 'border-box';
    popup.style.maxWidth = `${availableWidth}px`;
  }
  const size = bounds ? popup.getBoundingClientRect() : {width:popup.offsetWidth,height:popup.offsetHeight};
  const dropUp = size.height > below && above > below;
  const top = dropUp ? rect.top - size.height - 5 : rect.bottom + 5;
  popup.style.top = `${fitOffset(top,viewport.top,viewport.height,size.height)}px`;
  popup.style.left = `${fitOffset(rect.left,viewport.left,viewport.width,size.width)}px`;
}

function optionMarkup(items: readonly DropdownOption[]) {
  return items.map(([value, text, disabled, visual]) => {
    const swatch = /^#[\da-f]{6}$/i.test(String(value))
      ? `<span class="mt-dropdown-swatch" style="--swatch:${value}" aria-hidden="true"></span>` : '';
    return `<button type="button" role="option" tabindex="-1" aria-selected="false" data-value="${esc(value)}"${disabled ? ' disabled' : ''}>
      ${visual ? `<span class="mt-dropdown-option-visual" aria-hidden="true">${visual.image
        ? `<img class="space-logo" src="${esc(visual.image)}" alt="">` : icon(visual.icon, 16)}</span>` : swatch}<span class="mt-dropdown-option-label">${esc(text)}</span><span class="mt-dropdown-check">${icon('check', 15)}</span>
    </button>`;
  }).join('');
}

export function dropdown(name: string, label: string, items: readonly DropdownOption[], placeholder?: string, field = false) {
  const id = `mt-dropdown-${name}`;
  const choices = placeholder ? [['', placeholder] as const, ...items] : items;
  return `<span class="mt-dropdown${field ? ' mt-dropdown-field' : ''}" data-dropdown="${esc(name)}">
    <button class="mt-dropdown-trigger" type="button" aria-label="${esc(label)}" aria-haspopup="listbox"
        aria-expanded="false" aria-controls="${esc(id)}"${field ? ` aria-describedby="${esc(id)}-value"` : ''}>
      <span class="mt-dropdown-option-visual" aria-hidden="true" hidden></span>
      <span class="mt-dropdown-value" id="${esc(id)}-value">${esc(placeholder ?? items[0]?.[1] ?? label)}</span>
      ${icon('chevron-down', 15)}
    </button>
    <span class="mt-dropdown-menu" id="${esc(id)}" role="listbox" aria-label="${esc(label)}" popover="manual">
      ${optionMarkup(choices)}
    </span>
  </span>`;
}

export function bindDropdowns() {
  const cleanup = new AbortController();
  const {signal} = cleanup;
  let current: {root: HTMLElement; menu: HTMLElement; close: () => void; position: () => void} | undefined;

  document.addEventListener('pointerdown', event => {
    const path = event.composedPath();
    if (current && !path.includes(current.root) && !path.includes(current.menu)) current.close();
  }, {capture: true, signal});
  document.addEventListener('scroll', event => {
    if (current && !event.composedPath().includes(current.menu)) current.position();
  }, {capture: true, signal});
  window.addEventListener('resize', () => current?.close(), {signal});

  return {
    bind(root: HTMLElement, change: (value: string) => void, {actions = false, beforeOpen}: {
      actions?: boolean;
      beforeOpen?: () => void;
    } = {}) {
      const trigger = root.querySelector<HTMLButtonElement>('.mt-dropdown-trigger');
      const caption = root.querySelector<HTMLElement>('.mt-dropdown-value');
      const captionVisual = trigger.querySelector<HTMLElement>('.mt-dropdown-option-visual');
      const menu = root.querySelector<HTMLElement>('[role="listbox"]');
      const items = () => [...menu.querySelectorAll<HTMLButtonElement>('[data-value]')];
      const enabledItems = () => items().filter(item => !item.disabled);
      const defaultCaption = caption.textContent;
      let previousOptions = menu.innerHTML;
      let typed = '';
      let lastKeyTime = 0;
      if (actions) menu.querySelector('[data-value=""]')?.remove();

      function close(focus = false) {
        if (current?.root !== root) return;
        current = undefined;
        trigger.setAttribute('aria-expanded', 'false');
        if (menu.isConnected && menu.matches(':popover-open')) menu.hidePopover();
        if (focus) trigger.focus({preventScroll: true});
      }

      function position() {
        // A dialog can replace its entire body while a field is open.
        if (!root.isConnected || !trigger.getClientRects().length) { close(); return; }
        positionFieldPopover(trigger, menu, 156, 290);
      }

      function open(last = false) {
        beforeOpen?.();
        if (trigger.disabled || !enabledItems().length) return;
        current?.close();
        current = {root, menu, close, position};
        typed = '';
        menu.showPopover();
        position();
        trigger.setAttribute('aria-expanded', 'true');
        const enabled = enabledItems();
        const selected = enabled.find(item => item.getAttribute('aria-selected') === 'true');
        (selected ?? (last ? enabled.at(-1) : enabled[0]))?.focus();
      }

      trigger.onclick = () => current?.root === root ? close(true) : open();
      trigger.onkeydown = event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        open(event.key === 'ArrowUp');
      };
      menu.onkeydown = event => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault();
          event.stopPropagation();
          close(true);
          return;
        }
        const enabled = enabledItems();
        const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
        let next: HTMLButtonElement | undefined;
        if (event.key === 'ArrowDown') next = enabled[(index + 1) % enabled.length];
        if (event.key === 'ArrowUp') next = enabled[(index + enabled.length - 1) % enabled.length];
        if (event.key === 'Home') next = enabled[0];
        if (event.key === 'End') next = enabled.at(-1);
        if (event.key.length === 1 && event.key !== ' ' && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const now = performance.now();
          typed = (now - lastKeyTime > 600 ? '' : typed) + event.key.toLocaleLowerCase();
          lastKeyTime = now;
          next = enabled.find(item => labelFor(item).toLocaleLowerCase().startsWith(typed));
        }
        if (!next) return;
        event.preventDefault();
        next.focus();
      };
      menu.onclick = event => {
        const item = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-value]');
        if (!item || item.disabled) return;
        close(true);
        change(item.dataset.value);
      };

      function labelFor(item: HTMLElement) {
        return item.querySelector<HTMLElement>('.mt-dropdown-option-label').textContent;
      }

      return {
        trigger,
        update(next: string, editable: boolean, visible = true) {
          root.hidden = !visible;
          trigger.disabled = !editable;
          if (!visible || !editable) close();
          if (!actions) {
            for (const item of items()) item.setAttribute('aria-selected', String(item.dataset.value === next));
            const selected = items().find(item => item.dataset.value === next);
            const text = selected ? labelFor(selected) : defaultCaption;
            if (caption.textContent !== text) caption.textContent = text;
            const visual = selected?.querySelector('.mt-dropdown-option-visual')?.innerHTML ?? '';
            if (captionVisual.innerHTML !== visual) captionVisual.innerHTML = visual;
            captionVisual.hidden = !visual;
          }
        },
        replaceOptions(options: readonly DropdownOption[]) {
          const html = optionMarkup(options);
          if (html === previousOptions) return;
          previousOptions = html;
          close();
          menu.innerHTML = html;
        },
        disableOptions(disabled: (value: string) => boolean) {
          for (const item of items()) item.disabled = disabled(item.dataset.value);
        },
      };
    },
    destroy() {
      current?.close();
      cleanup.abort();
    },
  };
}
