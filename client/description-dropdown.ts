import { esc } from './ui';

type Option = readonly [string | number, string];

export function dropdown(name: string, label: string, items: readonly Option[], placeholder?: string) {
  const options: readonly Option[] = placeholder ? [['', placeholder], ...items] : items;
  return `<div class="td-rich-dropdown" data-rich-${name}>
    <button class="td-rich-dropdown-trigger" type="button" aria-label="${esc(label)}" aria-haspopup="listbox"
        aria-expanded="false" aria-controls="td-rich-options-${name}">
      <span>${esc(placeholder || items[0][1])}</span><span class="td-rich-chevron" aria-hidden="true"></span>
    </button>
    <div class="td-rich-dropdown-menu" id="td-rich-options-${name}" role="listbox" aria-label="${esc(label)}" popover="manual">
      ${options.map(([value, text]) => `<button type="button" role="option" tabindex="-1" aria-selected="false" data-value="${esc(value)}">
        ${/^#[\da-f]{6}$/i.test(String(value)) ? `<span class="td-rich-swatch" style="--swatch:${value}" aria-hidden="true"></span>` : ''}${esc(text)}
      </button>`).join('')}
    </div>
  </div>`;
}

export function bindDropdowns(toolbar: Element) {
  const cleanup = new AbortController();
  const {signal} = cleanup;
  let current: {root: HTMLElement; close: () => void; position: () => void} | undefined;

  document.addEventListener('pointerdown', event => {
    if (current && !event.composedPath().includes(current.root)) current.close();
  }, {capture: true, signal});
  document.addEventListener('scroll', event => {
    if (current && !event.composedPath().includes(current.root)) current.position();
  }, {capture: true, signal});
  window.addEventListener('resize', () => current?.close(), {signal});

  return {
    bind(name: string, change: (value: string) => void, actions = false) {
      const root = toolbar.querySelector<HTMLElement>(`[data-rich-${name}]`);
      const trigger = root.querySelector<HTMLButtonElement>('.td-rich-dropdown-trigger');
      const caption = trigger.querySelector<HTMLElement>('span');
      const menu = root.querySelector<HTMLElement>('[role="listbox"]');
      const items = [...menu.querySelectorAll<HTMLButtonElement>('[data-value]')];
      const captionDefault = caption.textContent;
      if (actions) items.find(item => item.dataset.value === '')?.remove();

      function close(focus = false) {
        if (current?.root !== root) return;
        current = undefined;
        trigger.setAttribute('aria-expanded', 'false');
        menu.hidePopover();
        if (focus) trigger.focus({preventScroll: true});
      }

      function position() {
        const rect = trigger.getBoundingClientRect();
        const screen = document.documentElement;
        const above = rect.top - 8;
        const below = screen.clientHeight - rect.bottom - 8;
        menu.style.maxHeight = `${Math.min(258, Math.max(above, below))}px`;
        const dropUp = menu.offsetHeight > below && above > below;
        menu.style.top = `${dropUp ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4}px`;
        menu.style.left = `${Math.max(6, Math.min(rect.left, screen.clientWidth - menu.offsetWidth - 6))}px`;
      }

      function open(last = false) {
        current?.close();
        current = {root, close, position};
        menu.showPopover();
        position();
        trigger.setAttribute('aria-expanded', 'true');
        const enabled = items.filter(item => !item.disabled && item.isConnected);
        const selected = enabled.find(item => item.getAttribute('aria-selected') === 'true');
        (selected || (last ? enabled.at(-1) : enabled[0]))?.focus({preventScroll: true});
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
        const enabled = items.filter(item => !item.disabled && item.isConnected);
        const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
        let next: HTMLButtonElement | undefined;
        if (event.key === 'ArrowDown') next = enabled[(index + 1) % enabled.length];
        if (event.key === 'ArrowUp') next = enabled[(index + enabled.length - 1) % enabled.length];
        if (event.key === 'Home') next = enabled[0];
        if (event.key === 'End') next = enabled.at(-1);
        if (!next) return;
        event.preventDefault();
        next.focus();
      };
      items.forEach(item => {
        item.onclick = () => {
          close(true);
          change(item.dataset.value);
        };
      });

      return {
        update(next: string, editable: boolean, visible = true) {
          root.hidden = !visible;
          trigger.disabled = !editable;
          if (!visible || !editable) close();
          if (!actions) {
            for (const item of items) item.setAttribute('aria-selected', String(item.dataset.value === next));
            caption.textContent = items.find(item => item.dataset.value === next)?.textContent.trim() || captionDefault;
          }
        },
        disableOptions(disabled: (value: string) => boolean) {
          for (const item of items) item.disabled = disabled(item.dataset.value);
        },
      };
    },
    destroy() {
      current?.close();
      cleanup.abort();
    },
  };
}
