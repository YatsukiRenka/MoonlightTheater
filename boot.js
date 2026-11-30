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

  if (isStudio) {
    const startupCopy = {
      zh: {message: '页面启动失败。', reload: '重新加载'},
      en: {message: 'The app could not start.', reload: 'Reload'},
      ja: {message: 'アプリを起動できませんでした。', reload: '再読み込み'},
    };
    let appReady = false;
    let failureShown = false;

    function clearStartupListeners() {
      window.removeEventListener('moonlightappready', onAppReady);
      window.removeEventListener('error', onError, true);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    }

    function onAppReady() {
      appReady = true;
      clearStartupListeners();
    }

    function presentFailure() {
      const copy = startupCopy[lang] ?? startupCopy.en;
      const dialog = document.createElement('dialog');
      dialog.id = 'bootError';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-labelledby', 'bootErrorMessage');

      const message = document.createElement('p');
      message.id = 'bootErrorMessage';
      message.textContent = copy.message;

      const reload = document.createElement('button');
      reload.type = 'button';
      reload.autofocus = true;
      reload.className = 'pill primary';
      reload.textContent = copy.reload;
      reload.addEventListener('click', () => window.location.reload());

      const actions = document.createElement('div');
      actions.className = 'boot-error-actions';
      actions.append(reload);
      dialog.append(message, actions);
      (document.body ?? root).append(dialog);
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }

      function focusReload() {
        if (dialog.open && document.activeElement !== reload) reload.focus({preventScroll: true});
      }

      focusReload();
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', focusReload, {once: true});
      }
      window.requestAnimationFrame?.(focusReload);

      void import('./local-recovery.mjs').then(({mountBootRecovery}) => {
        mountBootRecovery(dialog, actions, {language: lang, browser: window, getStorage: () => localStorage});
      }).catch(() => {});
    }

    function onBootFailure() {
      if (failureShown || appReady) return;
      failureShown = true;
      clearStartupListeners();
      const failure = new Event('moonlightbootfailure', {cancelable: true});
      window.dispatchEvent(failure);
      if (!failure.defaultPrevented) window.moonlightBootCurtain?.hide?.();
      root.dataset.bootState = 'done';
      if (document.body) presentFailure();
      else document.addEventListener('DOMContentLoaded', presentFailure, {once: true});
    }

    function onError(event) {
      if (appReady || failureShown) return;
      const target = event.target;
      const moduleScriptFailed = target?.localName === 'script' && target.type === 'module';
      const uncaughtBeforeReady = target === window && event.error != null;
      if (moduleScriptFailed || uncaughtBeforeReady) onBootFailure();
    }

    function onUnhandledRejection() {
      if (!appReady && !failureShown) onBootFailure();
    }

    window.addEventListener('moonlightappready', onAppReady, {once: true});
    window.addEventListener('error', onError, true);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
  }
})();
