import {dictionary} from './ui/i18n-dict.mjs';
import {lang, messagePlaceholder, t} from './ui/i18n.mjs';
import {localizedText, rowFor, rowsFor} from './engine/engine.mjs';

const messageCache = new Map();
const atomCache = new Map();

function translatedTemplates(language) {
  if (messageCache.has(language)) return messageCache.get(language);
  const index = language === 'en' ? 0 : 1;
  const templates = Object.entries(dictionary).flatMap(([source, translations]) => {
    const message = language === 'zh' ? source : translations?.[index];
    return typeof message === 'string' && message.length > 0 ? [{source, message}] : [];
  });
  messageCache.set(language, templates);
  return templates;
}

function translatedAtoms(language) {
  if (atomCache.has(language)) return atomCache.get(language);
  const atoms = new Set(translatedTemplates(language)
    .filter(entry => !entry.message.includes('{'))
    .map(entry => entry.message));
  atomCache.set(language, atoms);
  return atoms;
}

function matchTemplate(template, message) {
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = [];
  let pattern = '', offset = 0;
  for (const match of template.matchAll(messagePlaceholder)) {
    const [placeholder, name, one, other] = match;
    const {index} = match;
    pattern += escape(template.slice(offset, index));
    if (one === undefined) {
      names.push(name);
      pattern += '([\\s\\S]*?)';
    } else {
      pattern += `(?:${escape(one)}|${escape(other)})`;
    }
    offset = index + placeholder.length;
  }
  pattern += escape(template.slice(offset));
  const result = new RegExp(`^${pattern}$`, 'u').exec(message);
  return result ? {names, values: result.slice(1)} : null;
}

function numberLike(value) {
  return /^[+-]?\d[\d,.]*(?:\s?(?:%|px|rem|ms|s|B|KB|MB|GB|字|条|项|次|个))?$/iu.test(value);
}

function localizedValue(value, language) {
  return translatedAtoms(language).has(value);
}

function safeParameter(name, value, context, depth) {
  if (['message', 'error', 'detail'].includes(name)) return localizedMessage(value, context, depth + 1);
  if (localizedValue(value, context.language)) return value;
  if (name === 'label' && context.profile?.schemaVersion === 2) {
    const row = rowsFor(context.profile).find(candidate =>
      ['zh', 'en', 'ja'].some(language => localizedText(candidate.label, language) === value));
    if (row) return localizedText(row.label, context.language);
  }
  if (name === 'labels' && value.split(/[,，、/]+/u).every(label => localizedValue(label.trim(), context.language))) return value;
  if (['n', 'count', 'prompts', 'images', 'size', 'status', 'limit', 'length', 'index', 'percent', 'min', 'max', 'step'].includes(name)
      && numberLike(value)) return value;
  if (name === 'seed' && /^[\da-z]{1,128}$/iu.test(value)) return value;
  return null;
}

function dictionaryMessage(message, context, depth) {
  for (const {source, message: template} of translatedTemplates(context.language)) {
    const match = matchTemplate(template, message);
    if (!match) continue;
    const parameters = {};
    let safe = true;
    for (let index = 0; index < match.names.length; index++) {
      const name = match.names[index], value = match.values[index];
      if (Object.hasOwn(parameters, name) && parameters[name] !== value) {
        safe = false;
        break;
      }
      const localized = safeParameter(name, value, context, depth);
      if (localized === null) {
        safe = false;
        break;
      }
      parameters[name] = localized;
    }
    if (safe) return context.translate(source, parameters);
  }
  return null;
}

function engineMessage(message, context) {
  const {translate} = context;
  if (context.libraryImport && message.startsWith('词库配置有误：')) {
    return translate('设计库配置无效，请检查导入内容。');
  }

  if (message === '没有可选风格') return translate('设计库没有可用的风格分支。');

  if (message.includes('没有兼容的其他候选')
      || message.includes('暂无兼容候选')
      || message.includes('请调整或解锁相关项。')) {
    return translate('当前设计库与角色设定不兼容，请调整设定或检查素材。');
  }

  return null;
}

function singleCandidateMessage(message, context) {
  let rows;
  try {
    rows = rowsFor(context.profile);
  } catch {
    return null;
  }
  const row = rows.find(candidate => message === `${localizedText(candidate.label, 'zh')}仅有一个候选`);
  if (!row) return null;
  return context.translate('{label}只有一个候选。', {
    label: localizedText(row.label, context.language),
  });
}

function schemaTwoProfileMessage(message, context) {
  const profile = context.profile;
  if (profile?.schemaVersion !== 2) return null;

  for (const rule of profile.rules?.compatibility ?? []) {
    const translations = ['zh', 'en', 'ja'].map(language => localizedText(rule.message, language));
    if (translations.includes(message)) {
      return localizedText(rule.message, context.language);
    }
    if (message === `${localizedText(rule.message, 'zh')}，请调整或解锁相关项。`) {
      return context.translate('{message}，请调整或解锁相关项。', {
        message: localizedText(rule.message, context.language),
      });
    }
  }

  return null;
}

function localizedMessage(message, context, depth) {
  const fallback = context.translate('操作失败，请重试。');
  if (depth > 4 || typeof message !== 'string' || !message.trim()) return fallback;

  const profileMessage = schemaTwoProfileMessage(message, context);
  if (profileMessage !== null) return profileMessage;

  const singleCandidate = singleCandidateMessage(message, context);
  if (singleCandidate !== null) return singleCandidate;

  const engine = engineMessage(message, context);
  if (engine) return engine;
  return dictionaryMessage(message, context, depth) ?? fallback;
}

/** Convert caught errors to localized text before placing them in the UI. */
export function localizeAppError(error, options = {}) {
  const language = options.language ?? lang;
  const context = {
    translate: options.translate ?? ((text, params) => t(text, params, language)),
    language,
    libraryImport: options.libraryImport === true,
    profile: options.profile,
  };
  if (error?.castEditIssue) {
    const {messages, message} = error.castEditIssue;
    return context.translate('{message}，请调整或解锁相关项。', {
      message: messages?.[language] || message,
    });
  }
  if (options.describeDrawFailure && error?.aiFill?.kind === 'missing-candidate' && context.profile) {
    const row = rowFor(context.profile, error.aiFill.row);
    if (row) return context.translate('{label}没有兼容的其他候选，请调整或解锁相关项。', {
      label: localizedText(row.label, language),
    });
  }
  return localizedMessage(typeof error === 'string' ? error : error?.message, context, 0);
}
