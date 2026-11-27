// Page language: Chinese (source text), English, Japanese.
// Strings are keyed by their Chinese source, so untranslated text falls back to Chinese.
import {dictionary} from './i18n-dict.mjs';

export const languages = ['zh', 'en', 'ja'];
const langKey = 'moonlight-lang';
const htmlLang = {zh: 'zh-CN', en: 'en', ja: 'ja'};

export function initialLanguage({saved, legacy, browser, fragment} = {}) {
  if (languages.includes(fragment)) return fragment;
  if (languages.includes(saved)) return saved;
  if (languages.includes(legacy)) return legacy;
  const preferred = String(browser || 'zh').toLowerCase();
  if (preferred.startsWith('zh')) return 'zh';
  if (preferred.startsWith('ja')) return 'ja';
  return 'en';
}

function detectLanguage() {
  if (typeof document === 'undefined') return 'zh';
  const prepaint = languages.find(language => htmlLang[language] === document.documentElement.lang);
  if (prepaint) return prepaint;
  let saved, legacy;
  try {
    saved = localStorage.getItem(langKey);
    if (!languages.includes(saved)) legacy = JSON.parse(localStorage.getItem('yue-atelier-v1'))?.prefs?.lang;
  } catch {}
  return initialLanguage({saved, legacy, browser: navigator.language});
}

export let lang = detectLanguage();
const languageListeners = new Set();
const englishPlurals = new Intl.PluralRules('en');
export const messagePlaceholder = /\{(\w+)(?::([^{}|]+)\|([^{}|]+))?\}/g;

export function t(text, params, language = lang) {
  let result = text;
  if (language !== 'zh' && Object.hasOwn(dictionary, text)) {
    result = dictionary[text][language === 'en' ? 0 : 1] ?? text;
  }
  if (typeof result !== 'string' || !result.includes('{')) return result;
  return result.replace(messagePlaceholder, (match, key, one, other) => {
    const supplied = params && Object.hasOwn(params, key);
    if (one !== undefined) return supplied && englishPlurals.select(Number(params[key])) === 'one' ? one : other;
    return supplied ? String(params[key]) : match;
  });
}

export function materialText(entry, language = lang) {
  if (!entry) return '';
  if (language === 'zh') return entry.zh;
  if (language === 'ja' && typeof entry.ja === 'string' && entry.ja) return entry.ja;
  const translated = t(entry.zh, undefined, language);
  if (translated !== entry.zh && (language === 'ja' || !entry.en || entry.en === entry.zh)) return translated;
  return entry.en || entry.zh;
}

export function onLanguageChange(listener) {
  languageListeners.add(listener);
}

export function translateMixedLabel(element, key, language = lang) {
  const translated = t(key, undefined, language);
  if (language !== 'zh') {
    element.textContent = translated;
    return;
  }
  const parts = translated.split(/([A-Za-z][A-Za-z0-9]*(?:[ -][A-Za-z0-9]+)*)/u);
  element.replaceChildren(...parts.map((part, index) => {
    if (index % 2 === 0) return part;
    const span = element.ownerDocument.createElement('span');
    span.className = 'latin-fragment';
    span.textContent = part;
    return span;
  }));
}

export function setLanguage(next) {
  if (!languages.includes(next)) return;
  try {
    localStorage.setItem(langKey, next);
  } catch {}
  if (next === lang) return;
  const previous = lang;
  lang = next;
  for (const listener of languageListeners) listener(next, previous);
}

const translatedAttributes = ['aria-label', 'title', 'placeholder', 'alt', 'content'];
const attributeSelector = translatedAttributes.map(name => `[${name}]`).join(',');
const fixedLanguage = 'body [lang]';

// Read source keys before startup replaces any text. The same keys work for every later switch.
export function createDocumentTranslator(doc = document) {
  const title = doc.title;
  const explicit = [...doc.querySelectorAll('[data-i18n]')];
  const textNodes = [];
  const walker = doc.createTreeWalker(doc.body, 4); // NodeFilter.SHOW_TEXT
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const original = node.nodeValue;
    const key = original.trim();
    if (Object.hasOwn(dictionary, key) && !node.parentElement?.closest(`[data-i18n], ${fixedLanguage}, script, style, textarea`)) {
      textNodes.push({node, original, key});
    }
  }
  const attributes = [];
  for (const element of doc.querySelectorAll(attributeSelector)) {
    if (element.closest(fixedLanguage)) continue;
    for (const name of translatedAttributes) {
      const key = element.getAttribute(name);
      if (Object.hasOwn(dictionary, key)) attributes.push({element, name, key});
    }
  }
  return (language = lang) => {
    const translate = key => t(key, undefined, language);
    doc.documentElement.lang = htmlLang[language];
    doc.title = translate(title);
    for (const element of explicit) {
      if (!element.isConnected) continue;
      if (element.dataset.i18nLatin !== undefined) {
        translateMixedLabel(element, element.dataset.i18n, language);
        continue;
      }
      const text = t(element.dataset.i18n, undefined, element.dataset.bootLang ?? language);
      if (element.textContent !== text) element.textContent = text;
    }
    for (const {node, original, key} of textNodes) {
      if (node.isConnected) node.nodeValue = original.replace(key, () => translate(key));
    }
    for (const {element, name, key} of attributes) {
      if (element.isConnected) element.setAttribute(name, translate(key));
    }
  };
}
