import {createDocumentTranslator, lang, languages, onLanguageChange, setLanguage} from './i18n.mjs';
import {mountTheme} from './theme-transition.mjs';

// Corresponding legal sections have the same heading order, but different line wraps.
export function readingPosition(boundaries, readingLine) {
  if (readingLine < boundaries[0]) return null;
  const index = boundaries.findIndex(boundary => boundary > readingLine) - 1;
  if (index < 0) return {index: boundaries.length - 2, fraction: 1};
  const length = boundaries[index + 1] - boundaries[index];
  return {index, fraction: length ? (readingLine - boundaries[index]) / length : 0};
}

export function readingOffset(boundaries, {index, fraction}) {
  return boundaries[index] + (boundaries[index + 1] - boundaries[index]) * fraction;
}

function legalBoundaries(section) {
  const bounds = section.getBoundingClientRect();
  return [bounds.top, ...[...section.querySelectorAll(':scope > h2')].map(heading => heading.getBoundingClientRect().top), bounds.bottom];
}

function mountPreferences() {
  mountTheme();
  const root = document.documentElement;
  const main = document.getElementById('main');
  const masthead = document.querySelector('.masthead');
  const legal = main?.matches('.legal-page');
  const controls = document.querySelectorAll('[data-ui-lang]');
  const translate = createDocumentTranslator();
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let reink;

  function showLanguage(next, previous) {
    const position = legal && previous
      ? readingPosition(legalBoundaries(document.getElementById(previous)), masthead.getBoundingClientRect().bottom)
      : null;
    const from = reink ? Number(getComputedStyle(main).opacity) : 1;
    reink?.cancel();
    translate(next);
    for (const control of controls) {
      const active = control.dataset.uiLang === next;
      if (control.matches('button')) control.setAttribute('aria-pressed', String(active));
      else if (active) control.setAttribute('aria-current', 'location');
      else control.removeAttribute('aria-current');
    }
    if (legal) {
      for (const language of languages) document.getElementById(language).hidden = language !== next;
      if (previous) history.replaceState(history.state, '', '#' + next);
      if (position) {
        const bounds = legalBoundaries(document.getElementById(next));
        window.scrollBy({top: readingOffset(bounds, position) - masthead.getBoundingClientRect().bottom, behavior: 'instant'});
      }
    }
    if (previous && !reduceMotion.matches && main?.animate) {
      const tokens = getComputedStyle(root);
      const duration = parseFloat(tokens.getPropertyValue('--t2'));
      const easing = tokens.getPropertyValue('--ease').trim();
      const animation = main.animate([{opacity: from}, {opacity: .4}, {opacity: 1}], {duration, easing});
      reink = animation;
      animation.addEventListener('finish', () => {
        if (reink === animation) reink = undefined;
      }, {once: true});
    }
  }

  showLanguage(lang);
  delete root.dataset.legalLanguage;
  onLanguageChange(showLanguage);
  for (const control of controls) {
    control.addEventListener('click', event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setLanguage(control.dataset.uiLang);
      if (legal && location.hash !== '#' + lang) history.replaceState(history.state, '', '#' + lang);
    });
  }
  if (legal) window.addEventListener('hashchange', () => {
    const language = location.hash.slice(1);
    if (languages.includes(language)) setLanguage(language);
  });
  reduceMotion.addEventListener('change', event => {
    if (!event.matches) return;
    reink?.cancel();
    reink = undefined;
  });
  root.classList.remove('i18n-pending');
}

if (typeof document !== 'undefined') mountPreferences();
