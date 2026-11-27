// Theme preferences and the terminator reveal shared by every page.
const THEME_KEY = 'moonlight-theme';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

// Return the radius from an origin that reaches the farthest viewport corner.
export function themeRevealGeometry(width, height, originX, originY) {
  const viewportWidth = Number.isFinite(width) && width > 0 ? width : 1;
  const viewportHeight = Number.isFinite(height) && height > 0 ? height : 1;
  const x = Number.isFinite(originX) ? originX : viewportWidth / 2;
  const y = Number.isFinite(originY) ? originY : viewportHeight / 2;
  return {
    x,
    y,
    radius: Math.max(
      Math.hypot(x, y),
      Math.hypot(viewportWidth - x, y),
      Math.hypot(x, viewportHeight - y),
      Math.hypot(viewportWidth - x, viewportHeight - y),
    ),
  };
}

function setRevealGeometry(root, win, toggle) {
  const rect = toggle?.getBoundingClientRect?.();
  const originX = rect ? rect.left + rect.width / 2 : win.innerWidth / 2;
  const originY = rect ? rect.top + rect.height / 2 : win.innerHeight / 2;
  const geometry = themeRevealGeometry(win.innerWidth, win.innerHeight, originX, originY);
  root.style.setProperty('--theme-reveal-x', `${geometry.x}px`);
  root.style.setProperty('--theme-reveal-y', `${geometry.y}px`);
  root.style.setProperty('--theme-reveal-radius', `${geometry.radius}px`);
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
    root.classList.remove('theme-switching');
    root.style.removeProperty('--theme-reveal-x');
    root.style.removeProperty('--theme-reveal-y');
    root.style.removeProperty('--theme-reveal-radius');
  }

  function finishTransition(version) {
    if (version !== transitionVersion) return;
    clearTransition();
  }

  function switchTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    requestedTheme = theme;
    const version = ++transitionVersion;
    clearTransition();

    if (reduced.matches || typeof doc.startViewTransition !== 'function') {
      applyTheme(theme);
      return;
    }

    setRevealGeometry(root, win, toggle);
    root.classList.add('theme-switching');
    try {
      const transition = doc.startViewTransition(() => {
        if (version === transitionVersion) applyTheme(theme);
      });
      if (transition.ready) {
        void transition.ready.catch(() => finishTransition(version));
      }
      void transition.finished.then(
        () => finishTransition(version),
        () => finishTransition(version),
      );
    } catch {
      applyTheme(theme);
      finishTransition(version);
    }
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
    clearTransition();
    applyTheme(requestedTheme);
  };
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', onReducedMotionChange);
  else reduced.addListener?.(onReducedMotionChange);

  return {switchTheme, applyTheme};
}
