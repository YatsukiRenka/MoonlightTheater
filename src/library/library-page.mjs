import {localizedText, materialChoices, nativeEntries, rowFor, rowShortName, rowsFor, validate} from '../engine/engine.mjs';
import {manualTextLimit, resolveManualMaterial} from '../engine/manual-materials.mjs';
import {lang, materialText, t} from '../ui/i18n.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {placeIndicator, watchIndicator} from '../ui/moving-indicator.mjs';
import {maximumLibraryWeight} from '../engine/design-library.mjs';
import {COMPACT_QUERY} from '../studio/studio-layout.mjs';

const clone = value => JSON.parse(JSON.stringify(value));
const materialKey = entry => entry.id ?? entry.zh;
const normalizeText = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
const isColorCategory = (profile, category) => rowFor(profile, category)?.kind === 'color';
const branchTagLabels = {
  airy: '轻盈',
  casual: '休闲',
  cool: '清冷',
  doll: '人偶',
  elegant: '优雅',
  gothic: '哥特',
  graphic: '图形感',
  playful: '俏皮',
  pop: '流行',
  soft: '柔和',
  sweet: '甜美',
  tailored: '合身剪裁',
};

const libraryErrors = new WeakMap();

class RequiredLegwearWeightError extends Error {
  constructor(outfits) {
    super('required-legwear-weight');
    this.name = 'RequiredLegwearWeightError';
    this.outfits = outfits;
  }
}

class LocalizedLibraryMessage extends Error {
  constructor(message, parameters) {
    const translate = language => parameters ? t(message, parameters(language), language) : localizedText(message, language);
    super(translate('zh'));
    this.translate = translate;
  }
}

export function containedScrollTop(currentScrollTop, containerTop, containerHeight, elementTop, elementBottom, inset = 8) {
  const visibleTop = containerTop + inset;
  const visibleBottom = containerTop + containerHeight - inset;
  if (visibleBottom <= visibleTop) return currentScrollTop;
  if (elementTop < visibleTop) return Math.max(0, currentScrollTop + elementTop - visibleTop);
  if (elementBottom > visibleBottom) return currentScrollTop + elementBottom - visibleBottom;
  return currentScrollTop;
}

const fixedLibraryRuleDescriptors = [
  {
    key: 'exploration',
    label: '探索度',
    explanation: '探索度提高时，抽取会减少风格分支标签带来的偏好。',
  },
  {
    key: 'similarityThreshold',
    label: '历史相似度阈值',
    explanation: '达到阈值时，抽取会继续寻找与近期角色差异更大的结果。',
  },
];

export function libraryRuleDescriptors(profile) {
  const optionalRows = rowsFor(profile).filter(row => row.probability);
  return [
    fixedLibraryRuleDescriptors[0],
    ...optionalRows.map(row => ({
      key: row.probability,
      label: row.probabilityLabel ?? row.label,
      explanation: row.probabilityExplanation,
    })),
    fixedLibraryRuleDescriptors[1],
  ];
}

function libraryMaterialText(profile, category, entry, language = lang) {
  return (profile.schemaVersion === 2 ? rowShortName(profile, category, entry, language) : '') || materialText(entry, language);
}

export function parseMaterialWeight(raw) {
  const text = String(raw);
  const value = text.trim() === '' ? NaN : Number(text);
  return Number.isFinite(value) && value >= 0 && value <= maximumLibraryWeight ? {valid: true, value} : {valid: false};
}

export function isWeightedCategory(profile, category) {
  return Boolean(rowFor(profile, category)?.weighted);
}

export function materialWeight(entry) {
  return Number.isFinite(entry?.weight) && entry.weight >= 0 ? entry.weight : 1;
}

export function preferredBranchTags(profile) {
  const tags = new Set();
  const includeEntries = entries => {
    for (const entry of entries || []) {
      if (Array.isArray(entry.tags)) {
        for (const tag of entry.tags) tags.add(tag);
      }
    }
  };

  const rows = rowsFor(profile);
  for (const row of rows) {
    if (row.kind === 'branch') {
      for (const branch of nativeEntries(profile, row.id) || []) {
        if (Array.isArray(branch.preferredTags)) {
          for (const tag of branch.preferredTags) tags.add(tag);
        }
      }
    } else if (row.kind === 'color') {
      for (const palette of nativeEntries(profile, row.source) || []) {
        includeEntries(nativeEntries(profile, row.id, {[row.source]: palette.id}));
      }
    } else {
      includeEntries(nativeEntries(profile, row.id));
    }
  }

  return [...tags].sort();
}

function sameTagSelection(left, right) {
  return Array.isArray(left) && Array.isArray(right)
    && left.length === right.length && left.every(tag => right.includes(tag));
}

export function secondaryMaterialText(entry, language = lang, profile, category) {
  if (!entry) return '';
  if (profile?.schemaVersion === 2 && category && entry.name) {
    const primary = rowShortName(profile, category, entry, language);
    const secondary = rowShortName(profile, category, entry, language === 'en' ? 'zh' : 'en');
    return secondary !== primary ? secondary : '';
  }
  const primary = language === 'zh' ? entry.zh : language === 'ja' ? entry.ja || entry.en || entry.zh : entry.en || entry.zh;
  const secondary = language === 'zh' ? entry.en
    : language === 'ja' && entry.ja ? entry.en || entry.zh
      : entry.zh;
  return secondary && secondary !== primary ? secondary : '';
}

function branchTranslation(branch, language) {
  if (!branch) return '';
  const translated = t(branch.zh, undefined, language);
  return translated === branch.zh ? '' : translated;
}

export function libraryEditFields(entry, category, builtIn = entry) {
  const zh = entry?.zh || '';
  const en = typeof entry?.en === 'string' ? entry.en : '';
  const ja = entry?.ja || '';
  if (category !== 'branch' || entry?.manual) return {zh, en, ja};
  const fallbackEn = branchTranslation(builtIn, 'en');
  return {zh, en: en && (en !== zh || !fallbackEn) ? en : fallbackEn, ja: ja || branchTranslation(builtIn, 'ja')};
}

export function libraryMaterialSelection(profile, category, selection = {}, paletteId) {
  const row = rowFor(profile, category);
  if (row?.kind !== 'color') return selection;
  const palettes = nativeEntries(profile, row.source) || [];
  const palette = palettes.find(entry => entry.id === paletteId)
    ?? palettes.find(entry => entry.id === selection[row.source]) ?? palettes[0];
  return {...selection, [row.source]: palette.id};
}

export function materialShares(entries, category, profile) {
  if (!isWeightedCategory(profile, category)) return entries.map(() => null);
  const weights = entries.map(entry => entry.manual ? 0 : materialWeight(entry));
  const scale = weights.reduce((largest, weight) => Math.max(largest, weight), 0);
  if (!scale) return entries.map(() => null);
  const total = weights.reduce((sum, weight) => sum + weight / scale, 0);
  return entries.map((entry, index) => entry.manual ? null : (weights[index] / scale) / total);
}

export function ruleValues(profile, exploration = profile.settings.exploration) {
  return Object.fromEntries(libraryRuleDescriptors(profile).map(({key}) => [
    key,
    key === 'exploration' ? exploration : profile.settings[key],
  ]));
}

export function parseRulePercentage(raw) {
  const text = String(raw);
  const percentage = text.trim() === '' ? NaN : Number(text);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) return {valid: false};
  return {valid: true, value: percentage / 100};
}

export function updateLibraryRule(profile, key, raw) {
  if (!libraryRuleDescriptors(profile).some(rule => rule.key === key) || key === 'exploration') {
    throw new Error(t('此规则由页面偏好保存。'));
  }
  const parsed = parseRulePercentage(raw);
  if (!parsed.valid) throw new Error(t('请输入 0 到 100 之间的有限数值。'));
  const next = clone(profile);
  next.settings[key] = parsed.value;
  return validate(next);
}

function nativeMaterialArray(profile, category, selection) {
  const row = rowFor(profile, category);
  if (!row) return {entries: undefined};
  if (row.kind === 'color') {
    const resolvedSelection = libraryMaterialSelection(profile, category, selection || {});
    return {entries: nativeEntries(profile, category, resolvedSelection), paletteId: resolvedSelection[row.source]};
  }
  const entries = nativeEntries(profile, category, selection);
  if (row.kind === 'palette') {
    const paletteId = entries.find(entry => entry.id === selection?.[row.id])?.id || entries[0]?.id;
    return {entries, paletteId};
  }
  return {entries};
}

function validateLibraryProfile(profile, category, selection, previousProfile) {
  if (profile.schemaVersion === 2) {
    try {
      assertDeclaredRuleChoicesAvailable(profile, previousProfile);
    } catch (error) {
      if (error instanceof LocalizedLibraryMessage) throw error;
      // Let the engine report malformed profiles with its existing validation messages.
    }
  }
  const checked = validate(profile);
  if (isColorCategory(profile, category)) {
    const row = rowFor(profile, category);
    const {entries} = nativeMaterialArray(profile, category, selection);
    if (!row.probability && !entries.some(entry => materialWeight(entry) > 0)) throw new Error(t('至少保留一项正权重素材。'));
  }
  return checked;
}

function ruleAllowsLibraryEntry(rule, id) {
  if (rule.when?.row === rule.row && !rule.when.ids.includes(id)) return true;
  return rule.allow ? rule.allow.includes(id) : !rule.deny.includes(id);
}

function ruleAllowsNull(rule, row) {
  if (!row.probability) return false;
  if (!rule.checkNull) return true;
  return rule.allow ? rule.allow.includes(null) : !rule.deny.includes(null);
}

function hasPositiveAllowedEntry(profile, rule, row, selection) {
  const entries = nativeEntries(profile, row.id, selection) ?? [];
  return entries.some(entry =>
    materialWeight(entry) > 0 && ruleAllowsLibraryEntry(rule, materialKey(entry)));
}

function assertDeclaredRuleChoicesAvailable(profile, previousProfile) {
  for (const [ruleIndex, rule] of (profile.rules?.compatibility ?? []).entries()) {
    const row = rowFor(profile, rule.row);
    if (!row) continue;

    const triggers = rule.when && rule.when.row !== rule.row
      ? rule.when.ids.map(id => ({[rule.when.row]: id}))
      : [{}];
    const palettes = row.kind === 'color' ? nativeEntries(profile, row.source) ?? [] : [null];
    for (const trigger of triggers) {
      for (const palette of palettes) {
        if (palette && Object.hasOwn(trigger, row.source) && trigger[row.source] !== palette.id) continue;
        const selection = palette ? {...trigger, [row.source]: palette.id} : trigger;
        if (hasPositiveAllowedEntry(profile, rule, row, selection)) continue;
        if (ruleAllowsNull(rule, row)) {
          const previousRule = previousProfile?.rules?.compatibility?.[ruleIndex];
          const previousRow = previousProfile && rowFor(previousProfile, rule.row);
          if (!previousRule || !previousRow
            || !hasPositiveAllowedEntry(previousProfile, previousRule, previousRow, selection)) continue;
        }
        throw new LocalizedLibraryMessage(rule.message);
      }
    }
  }
}

function requiredLegwearOutfits(profile, manual, selection, lockedOutfit, candidate) {
  const requiredIds = new Set(profile.rules?.forceLegwearNoneForOutfits || []);
  const candidateIsSelectable = candidate?.category === 'outfit' && candidate.weight > 0;
  return materialChoices(profile, 'outfit', selection, manual).filter(entry => {
    if (!requiredIds.has(entry.id)) return false;
    if (entry.id === lockedOutfit) return true;
    if (entry.id === candidate?.id) return candidateIsSelectable;
    return materialWeight(entry) > 0;
  });
}

function assertRequiredLegwearAvailable(profile, manual, category, id, selection, lockedOutfit, entry, weight) {
  const noSeparateLegwear = profile.pools?.legwear?.find(entry => entry.id === 'none');
  if (!noSeparateLegwear) return;

  const invalidatesRequiredOutfit = category === 'legwear' && id === 'none' && weight === 0;
  const forceRequiredLegwear = profile.rules?.forceLegwearNoneForOutfits?.includes(id);
  const enablesRequiredOutfitWithoutLegwear = category === 'outfit' && forceRequiredLegwear && entry.weight === 0
    && weight > 0 && materialWeight(noSeparateLegwear) === 0;
  if (!invalidatesRequiredOutfit && !enablesRequiredOutfitWithoutLegwear) return;

  const outfits = requiredLegwearOutfits(profile, manual, selection, lockedOutfit,
    category === 'outfit' ? {category, id, weight} : undefined);
  if (outfits.length) throw new RequiredLegwearWeightError(outfits);
}

function assertText(zh, en, ja = '') {
  if (typeof zh !== 'string' || !zh.trim() || typeof en !== 'string') throw new Error(t('请填写素材文字。'));
  if (typeof ja !== 'string' || zh.trim().length > manualTextLimit
    || en.trim().length > manualTextLimit || ja.trim().length > manualTextLimit) {
    throw new Error(t('每种语言最多 240 个字符。'));
  }
}

function listFor(manual, category) {
  return Array.isArray(manual?.[category]) ? manual[category] : [];
}

function hasDuplicateMaterial(profile, manual, category, id, selection, zh, en, ja = '') {
  const submitted = [zh, en, ja].map(normalizeText).filter(Boolean);
  return materialChoices(profile, category, selection, manual).some(entry =>
    materialKey(entry) !== id && [entry.zh, entry.en, entry.ja].some(text => submitted.includes(normalizeText(text))));
}

export function saveManualLibraryMaterial(manual, category, fields) {
  const {zh, en, id} = fields;
  const hasJapanese = Object.hasOwn(fields, 'ja');
  const ja = hasJapanese ? fields.ja : '';
  assertText(zh, en, ja);
  const next = clone(manual || {});
  const current = listFor(next, category);
  const otherEntries = current.filter(entry => entry.id !== id);
  const submitted = [zh, en, ja].map(normalizeText).filter(Boolean);
  const duplicate = otherEntries.find(entry => [entry.zh, entry.en, entry.ja].some(text => submitted.includes(normalizeText(text))));
  if (duplicate) throw new Error(t('该分类中已存在相同素材。'));

  if (id) {
    const index = current.findIndex(entry => entry.id === id);
    if (index < 0) throw new Error(t('找不到要编辑的素材。'));
    const oldEntry = current[index];
    const nextZh = zh.trim();
    const nextEn = en.trim() || nextZh;
    const primaryChanged = oldEntry.zh !== nextZh || oldEntry.en !== nextEn;
    const submittedJa = ja.trim();
    const nextJa = hasJapanese
      ? (primaryChanged && submittedJa === oldEntry.ja ? '' : submittedJa)
      : (primaryChanged ? '' : (oldEntry.ja || ''));
    if (oldEntry.zh === nextZh && oldEntry.en === nextEn && (oldEntry.ja || '') === nextJa) {
      return {manual: next, entry: oldEntry, created: false, removedEntries: []};
    }
    const entry = {
      ...oldEntry,
      id: `manual-${crypto.randomUUID()}`,
      zh: nextZh,
      en: nextEn,
    };
    if (nextJa && !(primaryChanged && nextJa === oldEntry.ja)) entry.ja = nextJa;
    else delete entry.ja;
    current[index] = entry;
    return {
      manual: next,
      entry,
      created: false,
      removedEntries: [{category, entry: oldEntry}],
    };
  }

  const candidate = resolveManualMaterial(current, zh, en);
  if (!candidate.created && !candidate.updated) return {manual: next, entry: candidate.entry, created: false, duplicate: true};
  const originalEntry = candidate.replaced;
  const primaryChanged = originalEntry
    && (originalEntry.zh !== candidate.entry.zh || originalEntry.en !== candidate.entry.en);
  const submittedJa = ja.trim();
  const nextJa = hasJapanese
    ? (primaryChanged && submittedJa === originalEntry?.ja ? '' : submittedJa)
    : (primaryChanged ? '' : (candidate.entry.ja || ''));
  const entry = nextJa ? {...candidate.entry, ja: nextJa} : candidate.entry;
  if (!nextJa && candidate.updated && typeof candidate.entry.ja === 'string') delete entry.ja;
  next[category] = candidate.created
    ? [...current, entry]
    : current.map(item => item.id === originalEntry.id ? entry : item);
  return {manual: next, entry, created: Boolean(candidate.created),
    removedEntries: originalEntry ? [{category, entry: originalEntry}] : []};
}

export function editLibraryMaterial(profile, manual, category, id, selection, fields, builtIn) {
  const {zh, en} = fields;
  const hasJapanese = Object.hasOwn(fields, 'ja');
  const ja = hasJapanese ? fields.ja : '';
  assertText(zh, en, ja);
  const nextProfile = clone(profile);
  const nextManual = clone(manual || {});
  const manualEntries = listFor(nextManual, category);
  const manualIndex = manualEntries.findIndex(entry => entry.id === id);
  const {entries} = nativeMaterialArray(nextProfile, category, selection);
  const entry = manualIndex >= 0 ? manualEntries[manualIndex] : entries.find(item => materialKey(item) === id);
  if (!entry) throw new Error(t('找不到要编辑的素材。'));
  builtIn ??= entry;
  const nextZh = zh.trim();
  let preferredTags;
  if (category === 'branch' && Array.isArray(fields.preferredTags)) {
    const availableTags = new Set(preferredBranchTags(profile));
    const selectedTags = [...new Set(fields.preferredTags.filter(tag => availableTags.has(tag)))];
    preferredTags = sameTagSelection(entry.preferredTags, selectedTags) ? entry.preferredTags : selectedTags;
  }
  const fallbackEn = category === 'branch' && manualIndex < 0 ? branchTranslation(builtIn, 'en') : '';
  const fallbackJa = category === 'branch' && manualIndex < 0 ? branchTranslation(builtIn, 'ja') : '';
  if (fallbackEn && fallbackJa) {
    const current = libraryEditFields(entry, category, builtIn);
    const originalZh = builtIn.zh;
    const nextEn = en.trim() || fallbackEn;
    const nextJa = hasJapanese ? ja.trim() || fallbackJa : current.ja;
    const tagsUnchanged = preferredTags === undefined || sameTagSelection(entry.preferredTags || [], preferredTags);
    if (current.zh === nextZh && current.en === nextEn && current.ja === nextJa && tagsUnchanged) {
      return {profile, manual, unchanged: true, removedEntries: []};
    }
    if (hasDuplicateMaterial(profile, nextManual, category, id, selection, nextZh, nextEn, nextJa)) {
      throw new Error(t('该分类中已存在相同素材。'));
    }
    entry.zh = nextZh;
    if (nextZh === originalZh && nextEn === fallbackEn) delete entry.en;
    else entry.en = nextEn;
    if (nextZh === originalZh && nextJa === fallbackJa) delete entry.ja;
    else entry.ja = nextJa;
    if (preferredTags !== undefined) entry.preferredTags = preferredTags;
    return {profile: validate(nextProfile), manual: nextManual, removedEntries: []};
  }
  if (hasDuplicateMaterial(profile, nextManual, category, id, selection, zh, en, ja)) {
    throw new Error(t('该分类中已存在相同素材。'));
  }
  if (manualIndex >= 0) {
    const nextEn = en.trim() || nextZh;
    const primaryChanged = entry.zh !== nextZh || entry.en !== nextEn;
    const changed = saveManualLibraryMaterial(nextManual, category, {
      id,
      zh,
      en,
      ja: hasJapanese ? ja : primaryChanged ? '' : (entry.ja || ''),
    });
    return {profile: nextProfile, manual: changed.manual, removedEntries: changed.removedEntries};
  }

  const nextEn = en.trim() || nextZh;
  const nextJa = ja.trim();
  const primaryChanged = entry.zh !== nextZh || entry.en !== nextEn;
  entry.zh = nextZh;
  entry.en = nextEn;
  if (hasJapanese) {
    if (nextJa && !(primaryChanged && nextJa === entry.ja)) entry.ja = nextJa;
    else if (typeof entry.ja === 'string') entry.ja = '';
    else delete entry.ja;
  } else if (primaryChanged && typeof entry.ja === 'string') {
    entry.ja = '';
  }
  if (preferredTags !== undefined) entry.preferredTags = preferredTags;
  return {profile: validateLibraryProfile(nextProfile, category, selection, profile), manual: nextManual, removedEntries: []};
}

export function addLibraryMaterial(profile, manual, category, selection, options = {}) {
  const {zh, en, ja = '', weight = 1, preferredTags = []} = options;
  const hasExplicitWeight = Object.hasOwn(options, 'weight');
  assertText(zh, en, ja);
  const parsedWeight = parseMaterialWeight(weight);
  const row = rowFor(profile, category);
  if (isWeightedCategory(profile, category) && !parsedWeight.valid) {
    throw new Error(t('素材权重必须是 0 到 1,000,000 之间的有限数值。'));
  }
  const nextProfile = clone(profile);
  const nextManual = clone(manual || {});
  const existing = materialChoices(profile, category, selection, manual);
  const submitted = [zh, en, ja].map(normalizeText).filter(Boolean);
  if (existing.some(entry => [entry.zh, entry.en, entry.ja].some(text => submitted.includes(normalizeText(text))))) {
    throw new Error(t('该分类中已存在相同素材。'));
  }

  const id = `${category}-${crypto.randomUUID()}`;
  const translated = en.trim() || zh.trim();
  const weightValue = parsedWeight.valid ? parsedWeight.value : weight;
  let branchTags = [];
  if (row?.kind === 'branch' && Array.isArray(preferredTags)) {
    const availableTags = new Set(preferredBranchTags(profile));
    branchTags = [...new Set(preferredTags.filter(tag => availableTags.has(tag)))];
  }
  const {entries, paletteId} = nativeMaterialArray(nextProfile, category, selection);
  let entry;
  if (row.kind === 'branch') {
    entry = {id, zh: zh.trim(), en: translated, ja: ja.trim(), weight: weightValue, preferredTags: branchTags};
  } else if (row.kind === 'palette') {
    entry = {
      id,
      zh: zh.trim(),
      en: translated,
      ja: ja.trim(),
      weight: weightValue,
      tags: [],
    };
    for (const colorRow of rowsFor(profile).filter(item => item.kind === 'color' && item.source === row.id)) {
      entry[colorRow.collection] = clone(nativeEntries(nextProfile, colorRow.id, {[colorRow.source]: paletteId}));
    }
    if (profile.schemaVersion === 2) {
      const selectedPalette = entries.find(item => item.id === paletteId);
      if (selectedPalette?.colors) entry.colors = clone(selectedPalette.colors);
    }
  } else if (row.kind === 'color') {
    entry = {zh: zh.trim(), en: translated, ja: ja.trim()};
    if (hasExplicitWeight) entry.weight = weightValue;
  } else if (!row.weighted) {
    entry = {id, zh: zh.trim(), en: translated, ja: ja.trim()};
  } else {
    entry = {id, zh: zh.trim(), en: translated, ja: ja.trim(), weight: weightValue, tags: []};
  }
  if (!entry.ja) delete entry.ja;
  entries.push(entry);
  return {profile: validateLibraryProfile(nextProfile, category, selection, profile), manual: nextManual, entry, source: 'profile'};
}

export function setLibraryMaterialWeight(profile, manual, category, id, selection, raw, lockedOutfit) {
  const nextProfile = clone(profile);
  const nextManual = clone(manual || {});
  const {entries} = nativeMaterialArray(nextProfile, category, selection);
  const entry = entries.find(item => materialKey(item) === id);
  if (!entry) throw new Error(t('找不到要编辑的素材。'));
  const parsed = parseMaterialWeight(raw);
  if (!parsed.valid) {
    if (Number.isFinite(entry.weight) && entry.weight > maximumLibraryWeight && Number(raw) === entry.weight) {
      return {profile, manual, unchanged: true, weight: entry.weight};
    }
    throw new Error(t('素材权重必须是 0 到 1,000,000 之间的有限数值。'));
  }
  assertRequiredLegwearAvailable(profile, manual, category, id, selection, lockedOutfit, entry, parsed.value);
  entry.weight = parsed.value;
  return {profile: validateLibraryProfile(nextProfile, category, selection, profile), manual: nextManual, weight: parsed.value};
}

export function deleteLibraryMaterial(profile, manual, category, id, selection) {
  const nextProfile = clone(profile);
  const nextManual = clone(manual || {});
  const manualEntries = listFor(nextManual, category);
  const manualIndex = manualEntries.findIndex(entry => entry.id === id);
  if (manualIndex >= 0) {
    const [entry] = manualEntries.splice(manualIndex, 1);
    if (!manualEntries.length) delete nextManual[category];
    return {
      profile: nextProfile,
      manual: nextManual,
      removedEntries: [{category, entry}],
      undo: {source: 'manual', category, entry, index: manualIndex},
    };
  }

  const {entries, paletteId} = nativeMaterialArray(nextProfile, category, selection);
  const index = entries.findIndex(entry => materialKey(entry) === id);
  if (index < 0) throw new Error(t('找不到要删除的素材。'));
  const row = rowFor(profile, category);
  if (entries.length === 1 && !row?.probability) {
    throw new LocalizedLibraryMessage('{label}至少保留一项。请先添加其他选项，再删除此项。',
      language => ({label: localizedText(row.label, language)}));
  }
  // The library has no control for changing the defaults, so point to the edit that is possible.
  if (row?.defaultSetting && profile.settings?.[row.defaultSetting] === id) {
    throw new LocalizedLibraryMessage(row.defaultDeleteMessage);
  }
  const [entry] = entries.splice(index, 1);
  validateLibraryProfile(nextProfile, category, selection, profile);
  return {
    profile: nextProfile,
    manual: nextManual,
    removedEntries: [],
    undo: {source: 'profile', category, entry, index, paletteId},
  };
}

export function undoLibraryDeletion(profile, manual, undo) {
  if (!undo) return {profile, manual};
  const nextProfile = clone(profile);
  const nextManual = clone(manual || {});
  if (undo.source === 'manual') {
    const entries = listFor(nextManual, undo.category);
    if (!entries.some(entry => entry.id === undo.entry.id)) {
      entries.splice(Math.min(undo.index, entries.length), 0, undo.entry);
      nextManual[undo.category] = entries;
    }
    return {profile: nextProfile, manual: nextManual};
  }

  let entries;
  if (undo.paletteId && isColorCategory(nextProfile, undo.category)) {
    const colorRow = rowFor(nextProfile, undo.category);
    entries = nativeEntries(nextProfile, undo.category, {[colorRow.source]: undo.paletteId});
  } else {
    entries = nativeMaterialArray(nextProfile, undo.category, {}).entries;
  }
  if (!entries.some(entry => materialKey(entry) === materialKey(undo.entry))) {
    entries.splice(Math.min(undo.index, entries.length), 0, undo.entry);
  }
  const selection = isColorCategory(nextProfile, undo.category)
    ? {[rowFor(nextProfile, undo.category).source]: undo.paletteId}
    : {};
  return {profile: validateLibraryProfile(nextProfile, undo.category, selection, profile), manual: nextManual};
}

function makeButton(text, className, action, doc) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = className;
  button.dataset.libraryAction = action;
  button.textContent = t(text);
  return button;
}

function preferredBranchTagField(doc, profile, selectedTags = []) {
  const field = doc.createElement('fieldset');
  field.className = 'library-branch-tags';
  field.setAttribute('aria-describedby', 'library-branch-tags-help');

  const legend = doc.createElement('legend');
  legend.className = 'field-label';
  legend.textContent = t('偏好标签（选填）');
  const help = doc.createElement('p');
  help.className = 'library-branch-tag-help';
  help.id = 'library-branch-tags-help';
  help.textContent = t('风格分支会通过所选标签影响抽取倾向。');
  const options = doc.createElement('div');
  options.className = 'library-branch-tag-options';
  const selected = new Set(selectedTags);

  for (const tag of preferredBranchTags(profile)) {
    const label = doc.createElement('label');
    label.className = 'library-branch-tag-option';
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.name = 'preferredTags';
    input.value = tag;
    input.dataset.branchTag = tag;
    input.checked = selected.has(tag);
    const text = doc.createElement('span');
    text.textContent = t(Object.hasOwn(branchTagLabels, tag) ? branchTagLabels[tag] : tag);
    label.append(input, text);
    options.append(label);
  }

  field.append(legend, help, options);
  return field;
}

function materialForm(doc, {entry, category, action, builtIn, paletteId, profile}) {
  const values = libraryEditFields(entry, category, builtIn);
  const form = doc.createElement('form');
  form.className = 'library-material-form';
  form.dataset.libraryForm = action;

  const zhLabel = doc.createElement('label');
  zhLabel.className = 'field library-edit-field';
  const zhTitle = doc.createElement('span');
  zhTitle.className = 'field-label';
  zhTitle.textContent = t('中文素材');
  const zhInput = doc.createElement('input');
  zhInput.name = 'zh';
  zhInput.type = 'text';
  zhInput.maxLength = manualTextLimit;
  zhInput.required = true;
  zhInput.value = values.zh;
  zhLabel.append(zhTitle, zhInput);

  const enLabel = doc.createElement('label');
  enLabel.className = 'field library-edit-field';
  const enTitle = doc.createElement('span');
  enTitle.className = 'field-label';
  enTitle.textContent = t('英文素材（选填）');
  const enInput = doc.createElement('input');
  enInput.name = 'en';
  enInput.type = 'text';
  enInput.maxLength = manualTextLimit;
  enInput.value = values.en;
  enLabel.append(enTitle, enInput);

  const jaLabel = doc.createElement('label');
  jaLabel.className = 'field library-edit-field';
  const jaTitle = doc.createElement('span');
  jaTitle.className = 'field-label';
  jaTitle.textContent = t('日文素材（选填）');
  const jaInput = doc.createElement('input');
  jaInput.name = 'ja';
  jaInput.type = 'text';
  jaInput.maxLength = manualTextLimit;
  jaInput.value = values.ja;
  jaLabel.append(jaTitle, jaInput);

  const error = doc.createElement('span');
  error.className = 'library-inline-error';
  error.dataset.formError = '';
  error.setAttribute('role', 'alert');
  error.setAttribute('aria-live', 'assertive');
  error.hidden = true;

  const actions = doc.createElement('div');
  actions.className = 'library-row-actions';
  const save = doc.createElement('button');
  save.type = 'submit';
  save.className = 'link';
  save.textContent = t('保存');
  const cancel = makeButton('取消', 'link', 'cancel-edit', doc);
  actions.append(save, cancel);
  const branchTags = category === 'branch'
    ? preferredBranchTagField(doc, profile, entry?.preferredTags)
    : null;
  form.append(zhLabel, enLabel, jaLabel);
  if (branchTags) form.append(branchTags);
  form.append(error, actions);
  form.dataset.materialId = entry?.id || entry?.zh || '';
  form.dataset.category = category;
  if (paletteId) form.dataset.paletteId = paletteId;
  return form;
}

function percentText(value, doc) {
  if (value === null) return t('固定');
  return new Intl.NumberFormat(doc.documentElement.lang, {style: 'percent', maximumFractionDigits: 1}).format(value);
}

function errorMessage(error) {
  return typeof error === 'string' ? error : error?.message || '';
}

function localizeLibraryError(error, language) {
  const message = errorMessage(error);
  if (error instanceof LocalizedLibraryMessage) return error.translate(language);
  if (!message.startsWith('词库配置有误：')) return localizeAppError(error, {language});
  if (message.includes('没有正权重候选')) return t('至少保留一项正权重素材。', {}, language);
  if (message.includes('兼容规则引用了不存在的')) {
    return t('此素材仍被兼容规则引用，无法删除。', {}, language);
  }
  if (message.includes('缺少袜装 none')) return t('袜装中的“无”选项必须保留。', {}, language);
  return localizeAppError(error, {language});
}

function showError(element, error, language) {
  const message = errorMessage(error);
  element.dataset.errorMessage = message;
  element.setAttribute('role', 'alert');
  element.setAttribute('aria-live', 'assertive');
  if (error instanceof RequiredLegwearWeightError) {
    libraryErrors.set(element, error);
    const separator = language === 'en' ? ', ' : '、';
    const outfits = error.outfits.map(entry => materialText(entry, language)).join(separator);
    element.textContent = t('「{outfits}」需要这项袜装，权重必须大于 0。', {outfits}, language);
  } else if (error instanceof LocalizedLibraryMessage) {
    libraryErrors.set(element, error);
    element.textContent = error.translate(language);
  } else {
    libraryErrors.delete(element);
    element.textContent = localizeLibraryError(error, language);
  }
  element.hidden = !message;
}

function rowError(row, message, language) {
  showError(row.querySelector('[data-row-error]'), message, language);
}

function setFeedback(element, message, tone = 'success', language = lang) {
  if (tone === 'error') {
    element.dataset.tone = tone;
    showError(element, message, language);
    return;
  }
  element.textContent = message;
  element.dataset.tone = tone;
  element.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  element.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
  element.hidden = !message;
}

export function mountLibraryPage({
  index,
  materials,
  rules,
  recoveryActions,
  getProfile,
  getManual,
  getSelection,
  getLockedOutfit = () => undefined,
  getBuiltInBranch = () => undefined,
  getExploration,
  getLanguage = () => lang,
  getUnreadableLibrary = () => null,
  exportUnreadableLibrary = () => {},
  removeUnreadableLibrary = () => true,
  saveProfile,
  saveManual,
  saveExploration,
}) {
  const doc = index.ownerDocument;
  const compact = doc.defaultView.matchMedia(COMPACT_QUERY);
  let activeCategory;
  let editId = null;
  let adding = false;
  let deleteId = null;
  let deleteRefusal = null;
  let pendingUndo = null;
  let savedMaterialFeedback = null;
  let rulesHeading = null;
  let colorPaletteId;
  let availableCategories = [];
  let indexedRows = '';
  let indexedLabels = new Map();
  const fieldWrites = new WeakMap();
  let recoveryExportButton = null;
  let recoveryRemoveButton = null;

  function refreshRecoveryActions() {
    if (!recoveryActions) return;
    const recoveryCopy = getUnreadableLibrary();
    const hasRecoveryCopy = recoveryCopy !== null && recoveryCopy !== undefined;
    if (!hasRecoveryCopy) {
      const focusedRecoveryAction = [recoveryExportButton, recoveryRemoveButton].includes(doc.activeElement);
      for (const button of [recoveryExportButton, recoveryRemoveButton]) {
        if (button?.parentElement === recoveryActions) recoveryActions.removeChild(button);
      }
      recoveryExportButton = null;
      recoveryRemoveButton = null;
      if (focusedRecoveryAction) {
        (recoveryActions.querySelector('#exportConfig') || recoveryActions.querySelector('button'))?.focus();
      }
      return;
    }

    if (!recoveryExportButton) {
      recoveryExportButton = doc.createElement('button');
      recoveryExportButton.type = 'button';
      recoveryExportButton.className = 'pill';
      recoveryExportButton.dataset.unreadableLibraryAction = 'export';
      recoveryActions.append(recoveryExportButton);
    }
    if (!recoveryRemoveButton) {
      recoveryRemoveButton = doc.createElement('button');
      recoveryRemoveButton.type = 'button';
      recoveryRemoveButton.className = 'pill';
      recoveryRemoveButton.dataset.unreadableLibraryAction = 'remove';
      recoveryActions.append(recoveryRemoveButton);
    }
    recoveryExportButton.textContent = t('导出无法读取的设计库');
    recoveryRemoveButton.textContent = t('移除已保存的设计库备份');
  }

  index.classList.add('library-index');
  index.setAttribute('aria-label', t('设计库分类'));
  index.dataset.indicatorAxis = 'responsive';
  index.replaceChildren();
  const indicator = doc.createElement('span');
  indicator.className = 'indicator';
  indicator.setAttribute('aria-hidden', 'true');
  index.append(indicator);
  watchIndicator(index);
  const updateIndexScrollState = () => {
    const overflows = compact.matches
      ? index.scrollWidth > index.clientWidth
      : index.scrollHeight > index.clientHeight;
    if (overflows) index.dataset.scrollable = 'true';
    else delete index.dataset.scrollable;
  };
  const indexResizeObserver = new ResizeObserver(updateIndexScrollState);
  indexResizeObserver.observe(index);
  updateIndexScrollState();

  function rebuildIndex(profile) {
    const rows = rowsFor(profile, 'library');
    const declaredGroups = profile.schemaVersion === 2 ? profile.groups : [];
    const language = getLanguage();
    const signature = JSON.stringify([rows.map(row => [row.id, row.label, row.group]), declaredGroups, language]);
    if (signature === indexedRows) return {changed: false, activeCategoryRemoved: false, activeCategoryLabelChanged: false};
    const focusedCategory = doc.activeElement?.dataset?.libraryCategory;
    const nextCategories = [...rows.map(row => row.id), 'rules'];
    const activeCategoryRemoved = !nextCategories.includes(activeCategory);
    const nextLabels = new Map(rows.map(row => [row.id, localizedText(row.label, language)]));
    const activeCategoryLabelChanged = activeCategory !== 'rules'
      && !activeCategoryRemoved && indexedLabels.get(activeCategory) !== nextLabels.get(activeCategory);
    for (const item of index.children) if (item !== indicator) indexResizeObserver.unobserve?.(item);
    availableCategories = nextCategories;
    indexedRows = signature;
    indexedLabels = nextLabels;
    const buttons = availableCategories.map(category => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'link library-index-link';
      button.dataset.libraryCategory = category;
      button.setAttribute('aria-pressed', 'false');
      button.textContent = localizedText(category === 'rules' ? '生成规则' : rowFor(profile, category).label, language);
      return button;
    });
    const indexItems = [];
    const groups = new Map(declaredGroups.map(group => [group.id, group]));
    const shownGroups = new Set();
    for (const [rowIndex, row] of rows.entries()) {
      const group = groups.get(row.group);
      if (group && !shownGroups.has(group.id)) {
        const caption = doc.createElement('span');
        caption.className = 'library-index-group';
        caption.textContent = localizedText(group.label, language);
        indexItems.push(caption);
        shownGroups.add(group.id);
      }
      indexItems.push(buttons[rowIndex]);
    }
    indexItems.push(buttons.at(-1));
    index.replaceChildren(...indexItems, indicator);
    for (const item of indexItems) indexResizeObserver.observe(item);
    if (activeCategoryRemoved) {
      activeCategory = rows[0]?.id || 'rules';
      editId = null;
      adding = false;
      deleteId = null;
      deleteRefusal = null;
      savedMaterialFeedback = null;
      if (pendingUndo && !availableCategories.includes(pendingUndo.category)) pendingUndo = null;
    }
    if (focusedCategory) {
      const focusCategory = availableCategories.includes(focusedCategory) ? focusedCategory : activeCategory;
      buttons.find(button => button.dataset.libraryCategory === focusCategory)?.focus();
    }
    updateIndexScrollState();
    return {changed: true, activeCategoryRemoved, activeCategoryLabelChanged};
  }

  function setActive(category) {
    activeCategory = availableCategories.includes(category) ? category : availableCategories[0] || 'rules';
    for (const button of index.querySelectorAll('[data-library-category]')) {
      button.setAttribute('aria-pressed', String(button.dataset.libraryCategory === activeCategory));
    }
    placeIndicator(index);
    materials.hidden = activeCategory === 'rules';
    rules.hidden = activeCategory !== 'rules';
  }

  function scrollSelectedHeadingIntoView() {
    const heading = activeCategory === 'rules'
      ? rulesHeading
      : materials.querySelector('.library-material-section > h2');
    const view = compact.matches ? materials.closest('#library') : materials.parentElement;
    if (!heading || !view?.getBoundingClientRect || !heading.getBoundingClientRect) return;
    const viewRect = view.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    view.scrollTop = containedScrollTop(
      view.scrollTop,
      viewRect.top,
      view.clientHeight,
      headingRect.top,
      headingRect.bottom,
    );
  }

  function findFeedbackHost() {
    return activeCategory === 'rules' ? rules.querySelector('[data-library-status]') : materials.querySelector('[data-library-status]');
  }

  function renderActiveContent(profile) {
    const manual = getManual() || {};
    const category = activeCategory;
    if (category === 'rules') {
      renderRules(profile);
      return;
    }
    renderMaterials(profile, manual, libraryMaterialSelection(profile, category, getSelection() || {}, colorPaletteId), category);
  }

  function buildIndexAndContents() {
    const profile = getProfile();
    rebuildIndex(profile);
    setActive(activeCategory);
    renderActiveContent(profile);
  }

  function refreshIndex() {
    const profile = getProfile();
    const result = rebuildIndex(profile);
    if (!result.changed) return false;
    setActive(activeCategory);
    if (result.activeCategoryRemoved || result.activeCategoryLabelChanged || activeCategory === 'rules') {
      renderActiveContent(profile);
    }
    return true;
  }

  function inputKey(input) {
    if (input.matches('[data-library-weight]')) {
      return JSON.stringify(['weight', input.dataset.category, input.dataset.materialId]);
    }
    if (input.matches('[data-library-rule]')) return JSON.stringify(['rule', input.dataset.libraryRule]);
    const form = input.closest('[data-library-form]');
    if (input.matches('[data-branch-tag]') && form) {
      return JSON.stringify(['tag', form.dataset.libraryForm, form.dataset.category, form.dataset.materialId, input.dataset.branchTag]);
    }
    if (form) return JSON.stringify(['form', form.dataset.libraryForm, form.dataset.category, form.dataset.materialId, input.name]);
    return null;
  }

  function findInput(key) {
    const [kind, ...parts] = JSON.parse(key);
    const escaped = parts.map(value => CSS.escape(value));
    if (kind === 'weight') {
      return materials.querySelector(`tr[data-category="${escaped[0]}"][data-material-id="${escaped[1]}"] [data-library-weight]`);
    }
    if (kind === 'rule') return rules.querySelector(`[data-library-rule="${escaped[0]}"]`);
    if (kind === 'tag') {
      return materials.querySelector(`[data-library-form="${escaped[0]}"][data-category="${escaped[1]}"][data-material-id="${escaped[2]}"] [data-branch-tag="${escaped[3]}"]`);
    }
    const [action, category, id, name] = escaped;
    return materials.querySelector(`[data-library-form="${action}"][data-category="${category}"][data-material-id="${id}"] [name="${name}"]`);
  }

  function inputError(input) {
    if (input.matches('[data-library-weight]')) return input.closest('tr')?.querySelector('[data-weight-error]');
    if (input.matches('[data-library-rule]')) return input.closest('.library-rule-row')?.querySelector('[data-rule-error]');
    return input.closest('[data-library-form]')?.querySelector('[data-form-error]');
  }

  function refreshLanguage() {
    const status = findFeedbackHost();
    const statusError = status?.dataset.tone === 'error' && !status.hidden ? status.dataset.errorMessage : '';
    const fields = [...materials.querySelectorAll('input'), ...rules.querySelectorAll('input')]
      .map(input => ({
        key: inputKey(input),
        value: input.value,
        checked: input.matches('[data-branch-tag]') ? input.checked : undefined,
        invalid: input.getAttribute('aria-invalid'),
        selectionStart: input.type === 'text' ? input.selectionStart : null,
        selectionEnd: input.type === 'text' ? input.selectionEnd : null,
        error: inputError(input),
      }))
      .filter(field => field.key);
    const focused = doc.activeElement;
    const focusKeyValue = [...materials.querySelectorAll('input'), ...rules.querySelectorAll('input')]
      .includes(focused) ? inputKey(focused) : null;
    const errors = new Map(fields.filter(field => field.error && !field.error.hidden && field.error.dataset.errorMessage)
      .map(field => [field.key, libraryErrors.get(field.error) || field.error.dataset.errorMessage]));
    const rowErrors = [...materials.querySelectorAll('[data-row-error]')]
      .filter(error => !error.hidden && error.dataset.errorMessage)
      .map(error => ({row: error.closest('tr'), message: libraryErrors.get(error) || error.dataset.errorMessage}));

    index.setAttribute('aria-label', t('设计库分类'));
    refreshRecoveryActions();
    buildIndexAndContents();

    for (const field of fields) {
      const input = findInput(field.key);
      if (!input) continue;
      input.value = field.value;
      if (field.checked !== undefined) input.checked = field.checked;
      if (field.invalid) input.setAttribute('aria-invalid', field.invalid);
      if (errors.has(field.key)) {
        const error = inputError(input);
        if (error) showError(error, errors.get(field.key), getLanguage());
      }
      if (focusKeyValue === field.key) {
        input.focus({preventScroll: true});
        if (field.selectionStart !== null) input.setSelectionRange(field.selectionStart, field.selectionEnd);
      }
    }
    for (const {row, message} of rowErrors) {
      const escapedCategory = CSS.escape(row.dataset.category);
      const escapedId = CSS.escape(row.dataset.materialId);
      const error = materials.querySelector(`tr[data-category="${escapedCategory}"][data-material-id="${escapedId}"] [data-row-error]`);
      if (error) showError(error, message, getLanguage());
    }
    if (statusError) setFeedback(findFeedbackHost(), statusError, 'error', getLanguage());
    placeIndicator(index, {instant: true});
  }

  function renderMaterials(profile, manual, selection, category) {
    const language = getLanguage();
    const row = rowFor(profile, category);
    const section = doc.createElement('section');
    section.className = 'library-material-section';
    const heading = doc.createElement('h2');
    heading.id = 'libraryMaterialHeading';
    heading.textContent = localizedText(row.label, getLanguage());
    section.append(heading);
    const paletteId = row.kind === 'color' ? selection[row.source] : undefined;
    if (paletteId) {
      const label = doc.createElement('label');
      label.className = 'settinglabel library-palette';
      label.textContent = localizedText(rowFor(profile, row.source).label, language);
      const select = doc.createElement('select');
      select.dataset.libraryPalette = '';
      for (const palette of nativeEntries(profile, row.source)) {
        const option = doc.createElement('option');
        option.value = palette.id;
        option.textContent = libraryMaterialText(profile, row.source, palette, language);
        select.append(option);
      }
      select.value = paletteId;
      label.append(select);
      section.append(label);
    }

    const entries = materialChoices(profile, category, selection, manual);
    const shares = materialShares(entries, category, profile);
    const table = doc.createElement('table');
    table.className = 'library-table';
    table.setAttribute('role', 'table');
    table.setAttribute('aria-labelledby', heading.id);
    const thead = doc.createElement('thead');
    thead.setAttribute('role', 'rowgroup');
    const headingRow = doc.createElement('tr');
    headingRow.setAttribute('role', 'row');
    for (const label of ['素材', '权重', '占比', '操作']) {
      const cell = doc.createElement('th');
      cell.scope = 'col';
      cell.setAttribute('role', 'columnheader');
      cell.textContent = t(label);
      headingRow.append(cell);
    }
    thead.append(headingRow);
    const tbody = doc.createElement('tbody');
    tbody.setAttribute('role', 'rowgroup');

    for (const [indexInList, entry] of entries.entries()) {
      const id = materialKey(entry);
      const row = doc.createElement('tr');
      row.setAttribute('role', 'row');
      row.dataset.materialId = id;
      row.dataset.category = category;
      if (paletteId) row.dataset.paletteId = paletteId;
      if (editId === id) {
        row.dataset.editing = 'true';
        const editCell = doc.createElement('td');
        editCell.colSpan = 4;
        editCell.setAttribute('role', 'cell');
        editCell.append(materialForm(doc, {entry, category, action: 'edit', builtIn: getBuiltInBranch(id), paletteId, profile}));
        row.append(editCell);
        tbody.append(row);
        continue;
      }

      const materialCell = doc.createElement('th');
      materialCell.scope = 'row';
      materialCell.setAttribute('role', 'rowheader');
      materialCell.className = 'library-material-name';
      const name = doc.createElement('span');
      name.textContent = libraryMaterialText(profile, category, entry, language);
      materialCell.append(name);
      const secondaryText = secondaryMaterialText(entry, language, profile, category);
      if (secondaryText && secondaryText !== name.textContent) {
        const secondary = doc.createElement('small');
        secondary.className = 'library-material-secondary';
        secondary.lang = language === 'zh' ? 'en' : language === 'ja' && entry.ja ? 'en' : 'zh-CN';
        secondary.textContent = secondaryText;
        materialCell.append(secondary);
      }
      if (entry.manual) {
        const tag = doc.createElement('small');
        tag.className = 'library-manual-tag';
        tag.textContent = t('手动');
        materialCell.append(tag);
      }

      const weightCell = doc.createElement('td');
      weightCell.setAttribute('role', 'cell');
      weightCell.className = 'library-weight-cell';
      weightCell.dataset.label = t('权重');
      if (isWeightedCategory(profile, category) && !entry.manual) {
        const input = doc.createElement('input');
        input.className = 'library-weight-input';
        input.type = 'text';
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = String(materialWeight(entry));
        input.dataset.libraryWeight = '';
        input.dataset.materialId = id;
        input.dataset.category = category;
        input.setAttribute('aria-label', t('{name}权重', {name: libraryMaterialText(profile, category, entry, language)}));
        const error = doc.createElement('span');
        error.className = 'library-inline-error';
        error.dataset.weightError = '';
        error.setAttribute('role', 'alert');
        error.setAttribute('aria-live', 'assertive');
        error.hidden = true;
        weightCell.append(input, error);
      } else {
        weightCell.textContent = t('固定');
      }

      const share = doc.createElement('td');
      share.setAttribute('role', 'cell');
      share.dataset.label = t('占比');
      share.dataset.materialShare = '';
      const saved = savedMaterialFeedback?.category === category && savedMaterialFeedback.id === id
        && savedMaterialFeedback.paletteId === paletteId;
      share.textContent = saved ? t('已保存')
        : isWeightedCategory(profile, category) ? percentText(shares[indexInList], doc) : '';
      if (saved) share.setAttribute('aria-live', 'polite');

      const actionsCell = doc.createElement('td');
      actionsCell.setAttribute('role', 'cell');
      actionsCell.className = 'library-actions-cell';
      actionsCell.dataset.label = t('操作');
      const actions = doc.createElement('div');
      actions.className = 'library-row-actions';
      if (deleteId === id) {
        if (deleteRefusal?.id === id) {
          actions.append(makeButton('取消', 'link', 'cancel-delete', doc));
        } else {
          actions.append(
            makeButton('确认删除', 'link', 'confirm-delete', doc),
            makeButton('取消', 'link', 'cancel-delete', doc),
          );
        }
      } else {
        actions.append(
          makeButton('编辑', 'link', 'edit', doc),
          makeButton('删除', 'link', 'delete', doc),
        );
      }
      const rowErrorElement = doc.createElement('span');
      rowErrorElement.className = 'library-inline-error';
      rowErrorElement.dataset.rowError = '';
      rowErrorElement.setAttribute('role', 'alert');
      rowErrorElement.setAttribute('aria-live', 'assertive');
      rowErrorElement.hidden = true;
      actions.append(rowErrorElement);
      if (deleteRefusal?.id === id) showError(rowErrorElement, deleteRefusal.error, language);
      actionsCell.append(actions);
      row.append(materialCell, weightCell, share, actionsCell);
      tbody.append(row);

    }

    const foot = doc.createElement('tfoot');
    foot.setAttribute('role', 'rowgroup');
    const footRow = doc.createElement('tr');
    footRow.setAttribute('role', 'row');
    const footCell = doc.createElement('td');
    footCell.colSpan = 4;
    footCell.setAttribute('role', 'cell');
    if (adding) footCell.append(materialForm(doc, {category, action: 'add', paletteId, profile}));
    else {
      const add = makeButton('添加素材', 'link', 'add', doc);
      footCell.append(add);
    }
    footRow.append(footCell);
    foot.append(footRow);
    table.append(thead, tbody, foot);
    section.append(table);

    const status = doc.createElement('p');
    status.className = 'library-status';
    status.dataset.libraryStatus = '';
    status.setAttribute('role', 'status');
    status.hidden = true;
    if (pendingUndo?.category === category) {
      const text = doc.createElement('span');
      text.textContent = t('素材已删除。');
      const undoButton = makeButton('撤销', 'link', 'undo-delete', doc);
      status.append(text, undoButton);
      status.hidden = false;
    }
    section.append(status);
    materials.replaceChildren(section);
  }

  function renderRules(profile) {
    rules.replaceChildren();
    const section = doc.createElement('section');
    section.className = 'library-rule-section';
    const heading = doc.createElement('h2');
    heading.id = 'libraryRulesHeading';
    heading.tabIndex = -1;
    heading.textContent = t('生成规则');
    rulesHeading = heading;
    section.append(heading);
    const values = ruleValues(profile, getExploration());
    const status = doc.createElement('p');
    status.className = 'library-status';
    status.dataset.libraryStatus = '';
    status.setAttribute('role', 'status');
    status.hidden = true;

    for (const descriptor of libraryRuleDescriptors(profile)) {
      const row = doc.createElement('div');
      row.className = 'library-rule-row';
      const label = doc.createElement('label');
      label.className = 'field library-rule-field';
      const labelText = doc.createElement('span');
      labelText.className = 'field-label';
      labelText.textContent = t('{label}（%）', {label: localizedText(descriptor.label, getLanguage())});
      const input = doc.createElement('input');
      input.type = 'text';
      input.inputMode = 'decimal';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.value = String(Math.round(values[descriptor.key] * 1e4) / 100);
      input.dataset.libraryRule = descriptor.key;
      input.id = `library-rule-${descriptor.key}`;
      input.setAttribute('aria-describedby', `library-help-${descriptor.key}`);
      label.append(labelText, input);

      const explanation = doc.createElement('p');
      explanation.className = 'library-rule-explanation';
      explanation.id = `library-help-${descriptor.key}`;
      explanation.textContent = localizedText(descriptor.explanation, getLanguage());
      const feedback = doc.createElement('span');
      feedback.className = 'library-field-feedback';
      feedback.dataset.ruleFeedback = '';
      feedback.setAttribute('role', 'status');
      feedback.hidden = true;
      const error = doc.createElement('span');
      error.className = 'library-inline-error';
      error.dataset.ruleError = '';
      error.setAttribute('role', 'alert');
      error.setAttribute('aria-live', 'assertive');
      error.hidden = true;
      row.append(label, explanation, feedback, error);
      section.append(row);
    }
    section.append(status);
    rules.append(section);
  }

  async function updateWeight(input) {
    const row = input.closest('tr');
    const error = row.querySelector('[data-weight-error]');
    const {materialId: id, category, paletteId} = row.dataset;
    const token = {};
    fieldWrites.set(input, token);
    savedMaterialFeedback = null;
    updateShares();
    try {
      const current = getProfile();
      const selection = libraryMaterialSelection(current, category, getSelection(), paletteId);
      const {profile, unchanged} = setLibraryMaterialWeight(
        current, getManual(), category, id, selection, input.value, getLockedOutfit(),
      );
      if (!unchanged && await saveProfile(profile) === false) throw new Error(t('保存失败，请重试。'));
      if (fieldWrites.get(input) !== token || input.isConnected === false) return;
      input.removeAttribute('aria-invalid');
      error.hidden = true;
      delete error.dataset.errorMessage;
      libraryErrors.delete(error);
      if (!unchanged) savedMaterialFeedback = {category, id, paletteId};
      updateShares();
    } catch (errorValue) {
      if (fieldWrites.get(input) !== token || input.isConnected === false) return;
      input.setAttribute('aria-invalid', 'true');
      showError(error, errorMessage(errorValue) ? errorValue : '保存失败，请重试。', getLanguage());
      savedMaterialFeedback = null;
      updateShares();
    }
  }

  function updateShares() {
    if (activeCategory === 'rules') return;
    const profile = getProfile();
    const selection = libraryMaterialSelection(profile, activeCategory, getSelection(), colorPaletteId);
    const entries = materialChoices(profile, activeCategory, selection, getManual());
    const shares = materialShares(entries, activeCategory, profile);
    const rows = [...materials.querySelectorAll('tbody tr[data-material-id]')];
    rows.forEach((row, rowIndex) => {
      const cell = row.querySelector('[data-material-share]');
      if (!cell) return;
      if (savedMaterialFeedback?.category === activeCategory && savedMaterialFeedback.id === row.dataset.materialId
        && savedMaterialFeedback.paletteId === row.dataset.paletteId) {
        cell.textContent = t('已保存');
        cell.setAttribute('aria-live', 'polite');
      } else {
        cell.textContent = isWeightedCategory(profile, activeCategory) ? percentText(shares[rowIndex], doc) : '';
        cell.removeAttribute('aria-live');
      }
    });
  }

  async function handleAddOrEdit(event, form) {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    const formData = new FormData(form);
    const {category, materialId: id, paletteId} = form.dataset;
    const fields = {
      zh: String(formData.get('zh') || ''),
      en: String(formData.get('en') || ''),
      ja: String(formData.get('ja') || ''),
    };
    if (category === 'branch') {
      fields.preferredTags = Array.from(form.querySelectorAll('[data-branch-tag]'))
        .filter(input => input.checked)
        .map(input => input.value);
    }
    const formError = form.querySelector('[data-form-error]');
    const current = getProfile();
    const selection = libraryMaterialSelection(current, category, getSelection(), paletteId);
    let focusId = id || fields.zh;
    let unchanged = false;
    let saved = false;
    try {
      if (form.dataset.libraryForm === 'add') {
        const changed = addLibraryMaterial(current, getManual(), category, selection, fields);
        saved = await saveProfile(changed.profile) !== false;
        if (form.isConnected === false) return;
        focusId = materialKey(changed.entry);
        adding = false;
      } else {
        const changed = editLibraryMaterial(current, getManual(), category, id, selection, fields, getBuiltInBranch(id));
        const {profile, manual, removedEntries} = changed;
        const isManual = (getManual()?.[category] || []).some(entry => entry.id === id);
        unchanged = changed.unchanged;
        if (!unchanged) saved = await (isManual ? saveManual(manual, removedEntries) : saveProfile(profile)) !== false;
        if (form.isConnected === false) return;
        if (isManual) focusId = (manual[category] || []).find(entry => normalizeText(entry.zh) === normalizeText(fields.zh))?.id || id;
        else if (isColorCategory(current, category)) focusId = fields.zh.trim();
        editId = null;
      }
      deleteId = null;
      pendingUndo = null;
      savedMaterialFeedback = saved ? {category, id: focusId, paletteId} : null;
      buildIndexAndContents();
      const focusTarget = materials.querySelector(`[data-material-id="${CSS.escape(focusId)}"] [data-library-action="edit"]`);
      focusTarget?.focus();
    } catch (error) {
      showError(formError, error.message || '保存失败，请重试。', getLanguage());
    } finally {
      submit.disabled = false;
    }
  }

  async function handleUndo() {
    if (!pendingUndo) return;
    try {
      const undo = pendingUndo.undo;
      const focusId = materialKey(undo.entry);
      const changed = undoLibraryDeletion(getProfile(), getManual(), undo);
      await (undo.source === 'manual'
        ? saveManual(changed.manual)
        : saveProfile(changed.profile));
      if (pendingUndo?.undo !== undo) return;
      pendingUndo = null;
      buildIndexAndContents();
      materials.querySelector(`[data-material-id="${CSS.escape(focusId)}"] [data-library-action="edit"]`)?.focus();
    } catch (error) {
      setFeedback(findFeedbackHost(), error.message || '保存失败，请重试。', 'error', getLanguage());
    }
  }

  async function handleDelete(id, category, row) {
    try {
      const profile = getProfile();
      const selection = libraryMaterialSelection(profile, category, getSelection(), row.dataset.paletteId);
      const changed = deleteLibraryMaterial(profile, getManual(), category, id, selection);
      const isManual = Boolean(changed.removedEntries.length);
      const saved = await (isManual
        ? saveManual(changed.manual, changed.removedEntries)
        : saveProfile(changed.profile));
      if (saved === false) throw new Error('保存失败，请重试。');
      if (deleteId !== id || activeCategory !== category) return;
      deleteRefusal = null;
      pendingUndo = {category, undo: changed.undo};
      deleteId = null;
      buildIndexAndContents();
      materials.querySelector('[data-library-action="undo-delete"]')?.focus();
    } catch (error) {
      if (deleteId !== id || activeCategory !== category) return;
      deleteRefusal = {id, error: error.message ? error : new Error('保存失败，请重试。')};
      buildIndexAndContents();
      materials.querySelector(`[data-material-id="${CSS.escape(id)}"] [data-library-action="cancel-delete"]`)?.focus();
    }
  }

  index.addEventListener('click', event => {
    const button = event.target.closest('[data-library-category]');
    if (!button) return;
    editId = null;
    adding = false;
    deleteId = null;
    deleteRefusal = null;
    savedMaterialFeedback = null;
    setActive(button.dataset.libraryCategory);
    buildIndexAndContents();
    scrollSelectedHeadingIntoView();
  });
  recoveryActions?.addEventListener('click', event => {
    const button = event.target.closest('[data-unreadable-library-action]');
    if (!button) return;
    if (button.dataset.unreadableLibraryAction === 'export') {
      exportUnreadableLibrary();
      return;
    }
    if (button.dataset.unreadableLibraryAction !== 'remove') return;
    if (removeUnreadableLibrary() === false) return;
    refreshRecoveryActions();
  });
  materials.addEventListener('change', event => {
    if (event.target.matches('[data-library-weight]')) void updateWeight(event.target);
    if (!event.target.matches('[data-library-palette]')) return;
    colorPaletteId = event.target.value;
    editId = null;
    adding = false;
    deleteId = null;
    deleteRefusal = null;
    savedMaterialFeedback = null;
    buildIndexAndContents();
    const select = materials.querySelector('[data-library-palette]');
    queueMicrotask(() => (select.nextElementSibling?.matches('.fs-trigger') ? select.nextElementSibling : select).focus());
  });
  materials.addEventListener('click', event => {
    const button = event.target.closest('[data-library-action]');
    if (!button) return;
    const row = button.closest('tr');
    const form = button.closest('[data-library-form]');
    const id = row?.dataset.materialId || form?.dataset.materialId;
    const category = row?.dataset.category || activeCategory;
    switch (button.dataset.libraryAction) {
      case 'add':
        adding = true;
        editId = null;
        deleteId = null;
        deleteRefusal = null;
        savedMaterialFeedback = null;
        buildIndexAndContents();
        materials.querySelector('[data-library-form="add"] [name="zh"]')?.focus();
        break;
      case 'edit':
        editId = id;
        adding = false;
        deleteId = null;
        deleteRefusal = null;
        savedMaterialFeedback = null;
        buildIndexAndContents();
        materials.querySelector(`[data-material-id="${CSS.escape(id)}"] [name="zh"]`)?.focus();
        break;
      case 'delete':
        deleteId = id;
        deleteRefusal = null;
        editId = null;
        adding = false;
        buildIndexAndContents();
        materials.querySelector(`[data-material-id="${CSS.escape(id)}"] [data-library-action="confirm-delete"]`)?.focus();
        break;
      case 'cancel-edit':
        {
        const wasAdding = form?.dataset.libraryForm === 'add';
        editId = null;
        adding = false;
        buildIndexAndContents();
        if (wasAdding) materials.querySelector('[data-library-action="add"]')?.focus();
        else materials.querySelector(`[data-material-id="${CSS.escape(id)}"] [data-library-action="edit"]`)?.focus();
        break;
        }
      case 'cancel-delete':
        deleteId = null;
        deleteRefusal = null;
        buildIndexAndContents();
        materials.querySelector(`[data-material-id="${CSS.escape(id)}"] [data-library-action="delete"]`)?.focus();
        break;
      case 'confirm-delete':
        handleDelete(id, category, row);
        break;
      case 'undo-delete':
        handleUndo();
        break;
      default:
        break;
    }
  });
  materials.addEventListener('submit', event => {
    const form = event.target.closest('[data-library-form]');
    if (form) handleAddOrEdit(event, form);
  });
  rules.addEventListener('change', async event => {
    const input = event.target.closest('[data-library-rule]');
    if (!input) return;
    const parsed = parseRulePercentage(input.value);
    const error = input.closest('.library-rule-row').querySelector('[data-rule-error]');
    const saved = input.closest('.library-rule-row').querySelector('[data-rule-feedback]');
    const token = {};
    fieldWrites.set(input, token);
    saved.hidden = true;
    if (!parsed.valid) {
      input.setAttribute('aria-invalid', 'true');
      showError(error, '请输入 0 到 100 之间的有限数值。', getLanguage());
      saved.hidden = true;
      return;
    }
    try {
      const result = await (input.dataset.libraryRule === 'exploration'
        ? saveExploration(parsed.value)
        : saveProfile(updateLibraryRule(getProfile(), input.dataset.libraryRule, input.value)));
      if (fieldWrites.get(input) !== token || input.isConnected === false) return;
      if (result === false) throw new Error(t('保存失败，请重试。'));
      input.removeAttribute('aria-invalid');
      error.hidden = true;
      delete error.dataset.errorMessage;
      saved.textContent = t('已保存');
      saved.hidden = false;
    } catch (errorValue) {
      if (fieldWrites.get(input) !== token || input.isConnected === false) return;
      input.setAttribute('aria-invalid', 'true');
      showError(error, errorValue.message || '保存失败，请重试。', getLanguage());
      saved.hidden = true;
    }
  });

  buildIndexAndContents();
  refreshRecoveryActions();

  function show(category = 'branch', {focus = false} = {}) {
    editId = null;
    adding = false;
    deleteId = null;
    deleteRefusal = null;
    rebuildIndex(getProfile());
    setActive(category);
    buildIndexAndContents();
    if (activeCategory === 'rules' && focus) rulesHeading?.focus();
  }

  return {
    show,
    refreshIndex,
    refreshLanguage,
    refreshRecoveryActions,
    refresh({clearUndo = false} = {}) {
      if (clearUndo) pendingUndo = null;
      editId = null;
      adding = false;
      deleteId = null;
      deleteRefusal = null;
      buildIndexAndContents();
      placeIndicator(index, {instant: true});
    },
  };
}
