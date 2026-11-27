// The masthead on every page: sliding indicators under the current page and language, and the
// sheet menu that carries both in the compact masthead layout.
import {t} from './i18n.mjs';

const activeItem = ':scope > :is([aria-current="page"], [aria-pressed="true"], [aria-selected="true"], [aria-checked="true"])';

// Lay the indicator under the container's active item; with none shown, it collapses. A new
// selection travels; the first placement and layout changes (resize, fonts, breakpoints) land in place.
export function placeIndicator(container, {instant = false} = {}) {
  const indicator = container?.querySelector(':scope > .indicator');
  if (!indicator) return;
  const active = container.querySelector(activeItem);
  if (!active?.offsetWidth) {
    indicator.style.width = '0px';
    return;
  }
  const travel = !instant && indicator.classList.contains('is-placed');
  if (!travel) indicator.classList.remove('is-placed');
  indicator.style.width = `${active.offsetWidth}px`;
  indicator.style.translate = `${active.offsetLeft}px 0`;
  if (travel) return;
  // Commit the new geometry before the transition returns, so it does not animate.
  void indicator.offsetWidth;
  indicator.classList.add('is-placed');
}

// Keep a container's indicator under its active item as the selection, layout or fonts change.
export function watchIndicator(container) {
  if (!container?.querySelector(':scope > .indicator')) return;
  new MutationObserver(() => placeIndicator(container))
    .observe(container, {subtree: true, attributeFilter: ['aria-current', 'aria-pressed', 'aria-selected', 'aria-checked']});
  const resize = new ResizeObserver(() => placeIndicator(container, {instant: true}));
  resize.observe(container);
  for (const item of container.children) if (!item.classList.contains('indicator')) resize.observe(item);
}

const plainClick = event => !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export function focusPageHeading(section) {
  const heading = section.querySelector('h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({preventScroll: true});
}

function pageFragment(hash) {
  if (hash === '#historyBackup') return {key: 'settings', anchor: 'historyBackup'};
  if (hash === '#imageStudio') return {key: 'studio', anchor: 'imageStudio'};
  const key = hash.slice(1);
  return {key: ['library', 'history', 'settings'].includes(key) ? key : 'studio'};
}

export function setupPageNavigation(render, doc = document, win = window) {
  const initialHash = win.location.hash;
  let shownPage;
  let navigated = false;

  function scrollToFragment(anchor, focus) {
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
    target.scrollIntoView({block: 'start', behavior: 'instant'});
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

  function setOpen(open, restoreFocus = true) {
    if (open === !sheet.hidden) return;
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
  win.matchMedia('(min-width: 56.25em)').addEventListener('change', event => {
    if (event.matches) setOpen(false, false);
  });
}

if (typeof document !== 'undefined') {
  for (const container of document.querySelectorAll('.masthead .nav, .langs')) watchIndicator(container);
  document.fonts?.ready.then(() => {
    for (const container of document.querySelectorAll('.masthead .nav, .langs')) placeIndicator(container, {instant: true});
  });
  setupMenu();
}
