// The masthead on every page: sliding indicators under the current page and language, and the
// sheet menu that carries both in the compact masthead layout.
import {onLanguageChange, t} from './i18n.mjs';
import {watchIndicator} from './moving-indicator.mjs';

const plainClick = event => !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export function focusPageHeading(section) {
  const heading = section.querySelector('h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({preventScroll: true});
}

function pageFragment(hash) {
  if (hash === '#historyBackup') return {key: 'history', anchor: 'historyBackup'};
  if (hash === '#libraryRules') return {key: 'library', anchor: 'libraryRules'};
  if (hash === '#imageStudio') return {key: 'studio', anchor: 'imageStudio'};
  const key = hash.slice(1);
  return {key: ['library', 'history', 'settings'].includes(key) ? key : 'studio'};
}

export function navigationBreakpointEm(labelWidths, {gap = 0, fontSize = 16} = {}) {
  const textWidth = labelWidths.reduce((total, width) => total + width, 0);
  const gapsWidth = Math.max(0, labelWidths.length - 1) * gap;
  return (textWidth + gapsWidth) / fontSize;
}

export function navigationNeedsMenu(availableWidth, labelWidths, options = {}) {
  const fontSize = options.fontSize || 16;
  return availableWidth / fontSize < navigationBreakpointEm(labelWidths, {...options, fontSize});
}

export function setupResponsiveNavigation(doc = document, win = window, closeMenu = () => {}) {
  const masthead = doc.querySelector('.masthead');
  const nav = masthead?.querySelector('.nav');
  if (!masthead || !nav) return;
  const compact = win.matchMedia('(max-width: 56.249em)');

  function update() {
    if (compact.matches) {
      masthead.removeAttribute('data-nav-overflow');
      return;
    }
    const links = [...nav.querySelectorAll('a')];
    const style = win.getComputedStyle(nav);
    const fontSize = parseFloat(style.fontSize) || 16;
    const gap = parseFloat(style.columnGap) || 0;
    const widths = links.map(link => {
      const range = doc.createRange();
      range.selectNodeContents(link);
      return range.getBoundingClientRect().width;
    });
    const overflows = navigationNeedsMenu(nav.clientWidth, widths, {gap, fontSize});
    masthead.toggleAttribute('data-nav-overflow', overflows);
    if (!overflows) closeMenu();
  }

  win.addEventListener('resize', update, {passive: true});
  compact.addEventListener('change', update);
  onLanguageChange(update);
  doc.fonts?.ready.then(update);
  update();
}

export function setupPageNavigation(render, doc = document, win = window, onFragment = () => false) {
  const initialHash = win.location.hash;
  let shownPage;
  let navigated = false;

  function scrollToFragment(anchor, focus) {
    if (onFragment(anchor, {focus})) return;
    if (!anchor) {
      win.scrollTo({top: 0, left: 0, behavior: 'instant'});
      return;
    }
    const target = doc.getElementById(anchor);
    if (anchor === 'imageStudio' && target.hidden) {
      const toggle = doc.getElementById('toggleImageStudio');
      toggle.scrollIntoView({block: 'start', behavior: 'instant'});
      if (focus) toggle.focus({preventScroll: true});
      return;
    }
    target?.scrollIntoView({block: 'start', behavior: 'instant'});
  }

  function show({key, anchor}, focus = false) {
    if (key !== shownPage) {
      shownPage = key;
      render(key);
      if (focus && !anchor) focusPageHeading(doc.getElementById(key));
    }
    scrollToFragment(anchor, focus);
  }

  function navigate() {
    navigated = true;
    const route = pageFragment(win.location.hash);
    if (route.key !== shownPage && typeof doc.startViewTransition === 'function'
        && !win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      doc.startViewTransition(() => show(pageFragment(win.location.hash), true));
    } else show(route, true);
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
      if (!navigated && win.location.hash === initialHash) scrollToFragment(pageFragment(initialHash).anchor, false);
    });
  }, {once: true});
  show(pageFragment(initialHash));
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
    if (event.key !== 'Escape' || sheet.hidden) return;
    event.preventDefault();
    setOpen(false);
  });
  win.addEventListener('hashchange', () => setOpen(false, sheet.contains(doc.activeElement)));
  return () => {
    if (sheet.hidden) return;
    setOpen(false, false);
    doc.querySelector('.masthead .nav [aria-current="page"]')?.focus({preventScroll: true});
  };
}

if (typeof document !== 'undefined') {
  for (const container of document.querySelectorAll('.masthead .nav, .langs')) watchIndicator(container);
  const closeMenu = setupMenu();
  setupResponsiveNavigation(document, window, closeMenu);
}
