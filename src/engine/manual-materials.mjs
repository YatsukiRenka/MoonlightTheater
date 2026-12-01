import {localizedText, rowsFor} from './engine.mjs';
import {lang, t} from '../ui/i18n.mjs';

export const manualTextLimit = 240;
export const archivedManualMaterialKey = (key, id) => JSON.stringify([key, id]);
const normalized = text => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function resolveManualMaterial(choices, text, translation = '', language = 'zh') {
  const value = text.trim();
  const english = translation.trim();
  if (!value) throw new Error(t('请输入要使用的文字。'));
  if (value.length > manualTextLimit || english.length > manualTextLimit) throw new Error(t('每种语言最多 240 字符。'));

  const key = normalized(value);
  const matches = candidate => typeof candidate === 'string' && normalized(candidate) === key;
  const existing = choices.find(entry => matches(entry[language])) ?? choices.find(entry => {
    if (language === 'zh') return matches(entry.en);
    return language === 'ja' && !entry.ja && matches(entry.en || entry.zh);
  });
  if (existing) {
    const sameSource = matches(existing[language]) || (language === 'ja' && !existing.ja);
    if (existing.manual && language !== 'en' && sameSource && english && existing.en !== english) {
      return {entry: {...existing, id: 'manual-' + crypto.randomUUID(), en: english}, updated: true, replaced: existing};
    }
    return {entry: existing};
  }
  // Keep both required legacy fields populated when only one language was entered.
  const entry = {id: 'manual-' + crypto.randomUUID(), zh: value, en: language === 'en' ? value : english || value, manual: true};
  if (language === 'ja') entry.ja = value;
  return {entry, created: true};
}

export function importManualMaterials(
  current,
  imported,
  profile = undefined,
  knownProfiles = profile ? [profile] : [],
  {preserveIds = false} = {},
) {
  if (imported === undefined) return current;
  if (!imported || typeof imported !== 'object' || Array.isArray(imported)) throw new Error(t('导入的手动条目格式无效。'));
  const result = {...current};
  const usedIds = new Set(Object.values(result).flat().map(entry => entry?.id).filter(Boolean));
  const knownRows = new Map();
  for (const row of rowsFor()) knownRows.set(row.id, row);
  for (const knownProfile of knownProfiles) {
    for (const row of rowsFor(knownProfile)) knownRows.set(row.id, row);
  }
  if (profile) {
    for (const row of rowsFor(profile)) knownRows.set(row.id, row);
  }
  for (const [key, {label}] of knownRows) {
    if (!Object.hasOwn(imported, key)) continue;
    if (!Array.isArray(imported[key])) throw new Error(t('{label}的手动条目格式无效。', {label: localizedText(label, lang)}));
    const list = [...(current[key] || [])];
    for (const item of imported[key]) {
      if (typeof item?.zh !== 'string' || typeof item.en !== 'string') {
        throw new Error(t('{label}的手动条目文字无效。', {label: localizedText(label, lang)}));
      }
      const candidate = resolveManualMaterial(list, item.zh, item.en);
      if (candidate.created) {
        const entry = typeof item.ja === 'string' ? {...candidate.entry, ja: item.ja} : candidate.entry;
        const importedId = item.id;
        if (preserveIds && typeof importedId === 'string' && importedId.startsWith('manual-')
          && importedId.length > 7 && importedId.length <= 256 && importedId.trim() === importedId
          && !/[\u0000-\u001f\u007f]/u.test(importedId) && !usedIds.has(importedId)) {
          entry.id = importedId;
        }
        usedIds.add(entry.id);
        list.push(entry);
      } else if (!candidate.updated && typeof item.ja === 'string' && typeof candidate.entry.ja !== 'string') {
        const index = list.indexOf(candidate.entry);
        if (index >= 0) list[index] = {...candidate.entry, ja: item.ja};
      }
    }
    if (list.length) result[key] = list;
  }
  return result;
}
