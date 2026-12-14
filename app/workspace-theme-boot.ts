import { themeChoices } from '../shared/theme';

// Runs synchronously before first paint on workspace routes so the loading skeleton uses the active theme.
export const workspaceThemeBootScript = `(() => {
  try {
    const raw = localStorage.getItem('meteam-theme');
    if (!raw) return;
    const saved = JSON.parse(raw);
    const theme = saved && typeof saved === 'object' ? saved.theme : null;
    if (!theme || typeof theme !== 'object') return;
    const root = document.documentElement;
    const hex = /^#[0-9a-f]{6}$/i;
    if (theme.accent === 'blue' || theme.accent === 'green') root.dataset.accent = theme.accent;
    else if (typeof theme.accent === 'string' && hex.test(theme.accent)) root.dataset.accent = 'custom';
    if (theme.mode === 'light' || theme.mode === 'dark' || theme.mode === 'system') root.dataset.mode = theme.mode;
    if (theme.backdrop === 'plain' || theme.backdrop === 'aurora' || theme.backdrop === 'grid' || theme.backdrop === 'dots' || theme.backdrop === 'photo') {
      root.dataset.themeBackdrop = theme.backdrop;
    }
    if (${JSON.stringify(Object.keys(themeChoices.font))}.includes(theme.font)) root.dataset.themeFont = theme.font;
    if (theme.cards === 'classic' || theme.cards === 'square' || theme.cards === 'rounded') root.dataset.themeCards = theme.cards;
    if (theme.fit === 'cover' || theme.fit === 'repeat') root.dataset.themeFit = theme.fit;
    if (typeof saved.hue === 'string' && hex.test(saved.hue)) root.style.setProperty('--theme-hue', saved.hue);
    if (typeof saved.readableLight === 'string' && hex.test(saved.readableLight)) root.style.setProperty('--theme-readable-light', saved.readableLight);
    if (typeof saved.readableDark === 'string' && hex.test(saved.readableDark)) root.style.setProperty('--theme-readable-dark', saved.readableDark);
    if (typeof saved.primary === 'string' && hex.test(saved.primary)) root.style.setProperty('--theme-primary', saved.primary);
    if (theme.backdrop === 'photo' && typeof saved.imageUrl === 'string' && /^\\/api\\/theme\\/image\\/[\\da-f-]{36}$/.test(saved.imageUrl)) {
      root.style.setProperty('--theme-photo', 'url(' + JSON.stringify(saved.imageUrl) + ')');
    } else {
      root.style.removeProperty('--theme-photo');
    }
  } catch {}
})();`;
