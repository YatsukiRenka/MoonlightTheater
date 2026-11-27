// Theme preferences and the terminator reveal shared by every page.
const THEME_KEY = 'moonlight-theme';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function safeTime(property, fallback) {
  const value = property.trim();
  const match = value.match(/^([\d.]+)(ms|s)$/);
  if (!match) return fallback;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) return fallback;
  return amount * (match[2] === 's' ? 1000 : 1);
}

// Return ellipse radii that reach every viewport corner when progress reaches 1.
export function terminatorGeometry(width, height, progress = 1) {
  const viewportWidth = Number.isFinite(width) && width > 0 ? width : 1;
  const viewportHeight = Number.isFinite(height) && height > 0 ? height : 1;
  const amount = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;
  const coverage = Math.SQRT2 * 1.01 * amount;
  return {
    rx: viewportWidth * coverage,
    ry: viewportHeight / 2 * coverage,
    cx: viewportWidth,
    cy: viewportHeight / 2,
  };
}

function setTerminatorGeometry(root, win) {
  const geometry = terminatorGeometry(win.innerWidth, win.innerHeight);
  root.style.setProperty('--theme-terminator-rx', `${geometry.rx}px`);
  root.style.setProperty('--theme-terminator-ry', `${geometry.ry}px`);
}

// Mount once from prefs.mjs. Theme application emits a synchronous event so the instrument can
// repaint its WebGL surface before the browser presents the new theme.
export function mountTheme({
  root = typeof document === 'undefined' ? null : document.documentElement,
  toggle = typeof document === 'undefined' ? null : document.getElementById('themeToggle'),
  themeColor = typeof document === 'undefined' ? null : document.querySelector('meta[name="theme-color"]'),
  doc = typeof document === 'undefined' ? null : document,
  win = typeof window === 'undefined' ? null : window,
} = {}) {
  if (!root || !doc || !win) return null;

  const reduced = win.matchMedia?.(REDUCED_MOTION) ?? {matches: false};
  const prefersLight = win.matchMedia?.('(prefers-color-scheme: light)') ?? {matches: false};
  let fallbackTimer = null;
  let transitionVersion = 0;
  let requestedTheme = root.dataset.theme === 'light' ? 'light' : 'dark';

  function savedTheme() {
    try {
      const theme = win.localStorage.getItem(THEME_KEY);
      return theme === 'light' || theme === 'dark' ? theme : null;
    } catch {
      return null;
    }
  }

  function applyTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    const changed = root.dataset.theme !== theme;
    root.dataset.theme = theme;
    requestedTheme = theme;
    toggle?.setAttribute('aria-pressed', String(theme === 'light'));
    themeColor?.setAttribute('content', win.getComputedStyle(root).getPropertyValue('--paper').trim());
    if (!changed) return;
    const ThemeEvent = win.CustomEvent;
    if (typeof ThemeEvent === 'function') {
      doc.dispatchEvent(new ThemeEvent('moonlight:themechange', {detail: {theme}}));
    }
  }

  function clearTransition() {
    root.classList.remove('theme-switching', 'theme-crossfade-out', 'theme-crossfade-in');
    root.style.removeProperty('--theme-terminator-rx');
    root.style.removeProperty('--theme-terminator-ry');
  }

  function finishTransition(version) {
    if (version !== transitionVersion) return;
    clearTransition();
    fallbackTimer = null;
  }

  function clearTimer() {
    if (fallbackTimer === null) return;
    win.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }

  function switchTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    requestedTheme = theme;
    const version = ++transitionVersion;
    clearTimer();
    clearTransition();

    if (reduced.matches) {
      applyTheme(theme);
      return;
    }

    if (typeof doc.startViewTransition === 'function') {
      setTerminatorGeometry(root, win);
      root.classList.add('theme-switching');
      try {
        const transition = doc.startViewTransition(() => {
          if (version === transitionVersion) applyTheme(theme);
        });
        transition.finished.then(() => finishTransition(version), () => finishTransition(version));
        return;
      } catch {
        finishTransition(version);
      }
    }

    root.classList.add('theme-crossfade-out');
    void root.offsetWidth;
    const duration = safeTime(win.getComputedStyle(root).getPropertyValue('--t2'), 280);
    const halfDuration = duration / 2;
    fallbackTimer = win.setTimeout(() => {
      if (version !== transitionVersion) return;
      applyTheme(theme);
      root.classList.remove('theme-crossfade-out');
      root.classList.add('theme-crossfade-in');
      void root.offsetWidth;
      fallbackTimer = win.setTimeout(() => finishTransition(version), halfDuration);
    }, halfDuration);
  }

  applyTheme(root.dataset.theme === 'light' ? 'light' : 'dark');

  toggle?.addEventListener('click', () => {
    const next = requestedTheme === 'light' ? 'dark' : 'light';
    try {
      win.localStorage.setItem(THEME_KEY, next);
    } catch {}
    switchTheme(next);
  });

  const onPreferenceChange = event => {
    if (!savedTheme()) switchTheme(event.matches ? 'light' : 'dark');
  };
  if (typeof prefersLight.addEventListener === 'function') prefersLight.addEventListener('change', onPreferenceChange);
  else prefersLight.addListener?.(onPreferenceChange);

  const onReducedMotionChange = event => {
    if (!event.matches) return;
    transitionVersion++;
    clearTimer();
    clearTransition();
    applyTheme(requestedTheme);
  };
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', onReducedMotionChange);
  else reduced.addListener?.(onReducedMotionChange);

  return {switchTheme, applyTheme};
}
