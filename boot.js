// Runs before the first paint so the page never flashes the wrong theme.
(() => {
  const root = document.documentElement;
  const isStudio = root.hasAttribute('data-boot-page');
  if (isStudio) {
    let mode = 'first';
    try {
      if (sessionStorage.getItem('moonlight-boot-skip') === '1') mode = 'skip';
      else {
        mode = sessionStorage.getItem('moonlight-boot-seen') === '1' ? 'repeat' : 'first';
        sessionStorage.setItem('moonlight-boot-seen', '1');
      }
    } catch {}
    root.dataset.bootMode = mode;
    root.dataset.bootState = {first: 'visible', repeat: 'pending', skip: 'done'}[mode];
    root.dataset.bootStartedAt = String(performance.now());
  }

  let theme = null;
  try {
    theme = localStorage.getItem('moonlight-theme');
  } catch {}
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  root.dataset.theme = theme;

  // Hide the Chinese source text until prefs.mjs has translated the page.
  let lang = null;
  const fragment = isStudio ? '' : location.hash.slice(1);
  try {
    lang = localStorage.getItem('moonlight-lang');
    if (!['zh', 'en', 'ja'].includes(lang) && !['zh', 'en', 'ja'].includes(fragment)) {
      const legacy = JSON.parse(localStorage.getItem('yue-atelier-v1'))?.prefs?.lang;
      if (['zh', 'en', 'ja'].includes(legacy)) {
        lang = legacy;
        localStorage.setItem('moonlight-lang', legacy);
      }
    }
  } catch {}
  if (['zh', 'en', 'ja'].includes(fragment)) lang = fragment;
  if (!['zh', 'en', 'ja'].includes(lang)) {
    const preferred = String(navigator.language || 'zh').toLowerCase();
    lang = preferred.startsWith('zh') ? 'zh' : preferred.startsWith('ja') ? 'ja' : 'en';
  }
  root.lang = lang === 'zh' ? 'zh-CN' : lang;
  if (!isStudio) root.dataset.legalLanguage = lang;
  if (lang !== 'zh') root.classList.add('i18n-pending');
})();
