// The masthead on every page: sliding indicators under the current page and language, and the
// sheet menu that carries both in the compact masthead layout.
import {onLanguageChange, t} from './i18n.mjs';
import {watchIndicator} from './moving-indicator.mjs';

const plainClick = event => !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
const compactQuery = '(max-width: 59.999em)';
const sharePrefix = '#share=';
const touchEnabledDocuments = new WeakSet();

// WebKit needs a touch listener to apply :active to taps.
export function enableTouchActive(doc = document) {
  if (touchEnabledDocuments.has(doc)) return;
  doc.addEventListener('touchstart', () => {}, {passive: true});
  touchEnabledDocuments.add(doc);
}

export function focusPageHeading(section) {
  const heading = section.querySelector('h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({preventScroll: true});
}

function pageFragment(hash) {
  if (hash.startsWith(sharePrefix)) return null;
  if (hash === '#historyBackup') return {key: 'settings', anchor: 'historyBackup'};
  if (hash === '#libraryRules') return {key: 'library', anchor: 'libraryRules'};
  if (hash === '#imageStudio') return {key: 'studio', anchor: 'imageStudio'};
  const key = hash.slice(1);
  return {key: ['library', 'history', 'tools', 'settings'].includes(key) ? key : 'studio'};
}

export function watchShareFragments(receive, win = window) {
  function consume() {
    const fragment = win.location.hash;
    if (!fragment.startsWith(sharePrefix)) return;
    win.history.replaceState(win.history.state, '', '#studio');
    receive(fragment);
  }
  win.addEventListener('hashchange', consume);
  consume();
}

export function navigationNeedsMenu(nav) {
  return nav.scrollWidth > nav.clientWidth;
}

function visibleOpener(element, win) {
  if (!element || element.isConnected === false || element.closest('[hidden], [inert]')) return false;
  if (element.getClientRects().length === 0) return false;
  return win.getComputedStyle(element).visibility !== 'hidden';
}

export function setupAboutDialog(dialog, doc = document, win = window) {
  const openers = [...doc.querySelectorAll('[data-open-about]')];
  let lastOpener = null;

  for (const opener of openers) {
    opener.addEventListener('click', () => {
      lastOpener = opener;
      dialog.showModal();
    });
  }

  dialog.addEventListener('close', () => {
    const target = visibleOpener(lastOpener, win)
      ? lastOpener
      : openers.find(opener => visibleOpener(opener, win)) ?? doc.getElementById('menuToggle');
    lastOpener = null;
    if (visibleOpener(target, win)) target.focus({preventScroll: true});
  });
}

const pageEntranceEndings = new WeakMap();

function cancelPageEntrance(section) {
  const finish = pageEntranceEndings.get(section);
  if (finish) {
    section.removeEventListener('animationend', finish);
    pageEntranceEndings.delete(section);
  }
  section.classList.remove('page-entering');
}

function animatePageEntrance(section, win) {
  if (!section || win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;

  cancelPageEntrance(section);
  void section.offsetWidth;

  const finish = event => {
    if (event.target !== section || event.animationName !== 'page-enter') return;
    section.classList.remove('page-entering');
    section.removeEventListener('animationend', finish);
    pageEntranceEndings.delete(section);
  };
  pageEntranceEndings.set(section, finish);
  section.addEventListener('animationend', finish);
  section.classList.add('page-entering');
  return section;
}

export function setupResponsiveNavigation(doc = document, win = window, closeMenu = () => {}) {
  const masthead = doc.querySelector('.masthead');
  const nav = masthead?.querySelector('.nav');
  if (!masthead || !nav) return;
  const controls = masthead.querySelector('.utils');
  const languages = controls.querySelector('.langs');
  const theme = controls.querySelector('.theme-btn');
  const compact = win.matchMedia(compactQuery);

  function update() {
    doc.documentElement.style.setProperty('--masthead-height', `${masthead.offsetHeight}px`);
    if (compact.matches) {
      masthead.removeAttribute('data-nav-overflow');
      return;
    }
    const gap = parseFloat(win.getComputedStyle(controls).columnGap) || 0;
    const width = languages.getBoundingClientRect().width + theme.getBoundingClientRect().width + gap;
    if (masthead.style.getPropertyValue('--masthead-controls-width') !== `${width}px`) {
      masthead.style.setProperty('--masthead-controls-width', `${width}px`);
    }
    const overflows = navigationNeedsMenu(nav);
    masthead.toggleAttribute('data-nav-overflow', overflows);
    if (!overflows) closeMenu();
  }

  const observer = new win.ResizeObserver(update);
  for (const element of [masthead, nav, languages, theme, ...nav.querySelectorAll('a')]) observer.observe(element);
  compact.addEventListener('change', event => {
    update();
    if (!event.matches) closeMenu();
  });
  onLanguageChange(update);
  doc.fonts?.ready.then(update);
  update();
}

export function setupPageNavigation(render, doc = document, win = window, onFragment = () => false) {
  const initialHash = win.location.hash;
  const initialRoute = pageFragment(initialHash) ?? pageFragment('#studio');
  let shownPage;
  let enteringSection = null;
  let entrancePending = false;
  let pageReady;
  let routeVersion = 0;
  let navigated = false;
  const reducedMotion = win.matchMedia?.('(prefers-reduced-motion: reduce)');

  function clearEntranceForReducedMotion(event) {
    if (!event.matches || !enteringSection) return;
    cancelPageEntrance(enteringSection);
    enteringSection = null;
  }

  if (typeof reducedMotion?.addEventListener === 'function') reducedMotion.addEventListener('change', clearEntranceForReducedMotion);
  else reducedMotion?.addListener?.(clearEntranceForReducedMotion);

  function scrollToFragment(anchor, focus) {
    if (onFragment(anchor, {focus})) return;
    if (!anchor) {
      win.scrollTo({top: 0, left: 0, behavior: 'instant'});
      return;
    }
    doc.getElementById(anchor)?.scrollIntoView({block: 'start', behavior: 'instant'});
  }

  function show({key, anchor}, focus = false) {
    const version = ++routeVersion;
    const changed = key !== shownPage;
    if (changed) {
      entrancePending = shownPage !== undefined;
      if (enteringSection) cancelPageEntrance(enteringSection);
      enteringSection = null;
      shownPage = key;
      pageReady = render(key);
    }
    function finish() {
      if (version !== routeVersion) return;
      pageReady = undefined;
      const shouldFocus = changed || entrancePending;
      if (entrancePending) {
        enteringSection = animatePageEntrance(doc.getElementById(key), win);
        entrancePending = false;
      }
      if (focus && !anchor && shouldFocus) focusPageHeading(doc.getElementById(key));
      scrollToFragment(anchor, focus);
    }
    if (pageReady?.then) pageReady.then(finish);
    else finish();
  }

  function navigate(event) {
    navigated = true;
    // Share handling has already replaced the URL. Keep the visible page until import is accepted.
    if (event?.newURL && new URL(event.newURL).hash.startsWith(sharePrefix)) return;
    const route = pageFragment(win.location.hash);
    if (route) show(route, true);
  }

  win.history.scrollRestoration = 'manual';
  win.addEventListener('hashchange', navigate);
  doc.addEventListener('click', event => {
    if (!plainClick(event) || event.button !== 0) return;
    const link = event.target.closest('a[href^="#"]');
    const hash = win.location.hash;
    // Re-activating a fragment never emits hashchange.
    if (!hash || link?.getAttribute('href') !== hash) return;
    event.preventDefault();
    navigate();
  });
  // The browser can apply its initial fragment scroll after the app finishes rendering.
  win.addEventListener('pageshow', event => {
    if (event.persisted || navigated) return;
    win.requestAnimationFrame(() => {
      if (!navigated && win.location.hash === initialHash) scrollToFragment(initialRoute.anchor, false);
    });
  }, {once: true});
  show(initialRoute, initialHash === '#historyBackup');
  return navigate;
}

export function setupMenu(doc = document, win = window) {
  const toggle = doc.getElementById('menuToggle');
  const sheet = doc.getElementById('siteMenu');
  if (!toggle || !sheet) return;
  const main = doc.getElementById('main');

  function setOpen(open, restoreFocus = true, refreshLabel = false) {
    if (open === !sheet.hidden && !refreshLabel) return;
    sheet.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    const label = t(open ? '关闭菜单' : '菜单');
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    // The sheet covers the page, so the page behind it leaves the tab order.
    for (const element of doc.querySelectorAll('main, body > footer')) element.inert = open;
    if (!open && restoreFocus) toggle.focus();
  }

  toggle.addEventListener('click', () => setOpen(sheet.hidden));
  onLanguageChange(() => setOpen(!sheet.hidden, false, true));
  sheet.addEventListener('click', event => {
    if (!plainClick(event)) return;
    const link = event.target.closest('a[href]');
    if (!link) return;
    setOpen(false);
  });
  if (main) doc.querySelector('.skip[href="#main"]')?.addEventListener('click', event => {
    if (!plainClick(event)) return;
    event.preventDefault();
    setOpen(false, false);
    main.focus();
  });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || sheet.hidden || doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    setOpen(false);
  });
  win.addEventListener('hashchange', () => setOpen(false, sheet.contains(doc.activeElement)));
  return () => {
    if (sheet.hidden) return;
    setOpen(false, false);
    const currentLink = doc.querySelector('.masthead .nav [aria-current="page"]');
    const target = visibleOpener(currentLink, win) ? currentLink : toggle;
    target?.focus({preventScroll: true});
  };
}

if (typeof document !== 'undefined') {
  enableTouchActive(document);
  for (const container of document.querySelectorAll('.masthead .nav, .langs')) watchIndicator(container);
  const closeMenu = setupMenu();
  setupResponsiveNavigation(document, window, closeMenu);
}
