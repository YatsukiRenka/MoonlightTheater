import {availableSelection, compatible, labels, optional, validate} from './engine.mjs';
import {t} from './i18n.mjs';

const slots = Object.keys(labels);
const feedbackRatings = ['喜欢', '一般', '不喜欢'];
const settingFields = ['exploration', 'branchAffinityMultiplier', 'accessoryProbability', 'nonhumanProbability',
  'propProbability', 'historySize', 'candidateCount', 'similarityThreshold', 'defaultStyle', 'defaultPresentation'];
const plainRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value ?? {}, key)).map(key => [key, value[key]]));
const shortText = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
const validId = value => shortText(value) && !/[\u0000-\u001f\u007f]/.test(value);
const fail = () => { throw new Error(t('备份中的提示词历史格式无效。')); };

function copyPreset(entry, weightField) {
  const preset = {id: entry.id, zh: entry.zh};
  if (typeof entry.en === 'string') preset.en = entry.en;
  if (weightField) {
    preset.weight = entry.weight;
    preset[weightField] = entry[weightField];
  }
  return preset;
}

function copyProfile(value) {
  const profile = validate(value);
  return {
    schemaVersion: profile.schemaVersion,
    profileVersion: profile.profileVersion,
    branches: profile.branches.map(entry => copyPreset(entry, 'preferredTags')),
    styles: profile.styles.map(entry => copyPreset(entry)),
    presentations: profile.presentations.map(entry => copyPreset(entry)),
    palettes: profile.palettes.map(entry => ({...copyPreset(entry, 'tags'),
      hairColors: entry.hairColors.map(color => pick(color, ['zh', 'en'])),
      eyeColors: entry.eyeColors.map(color => pick(color, ['zh', 'en'])),
    })),
    pools: Object.fromEntries(slots.filter(key => Array.isArray(profile.pools[key]))
      .map(key => [key, profile.pools[key].map(entry => copyPreset(entry, 'tags'))])),
    rules: pick(profile.rules, ['headAccessoryExcludeWhenNonhuman', 'forceLegwearNoneForOutfits',
      'outfitHeadAccessoryExclusion', 'similarityWeights']),
    settings: pick(profile.settings, settingFields),
  };
}

function copySelection(value) {
  if (!plainRecord(value)) fail();
  const selection = pick(value, slots);
  for (const [key, id] of Object.entries(selection)) {
    if (typeof id !== 'string' && !(id === null && Object.hasOwn(optional, key))) fail();
  }
  return selection;
}

function copyFeedback(value, record, target = value?.target === 'image' ? 'image' : 'design') {
  if (!feedbackRatings.includes(value?.rating)) return undefined;
  const feedback = {rating: value.rating, target,
    note: typeof value.note === 'string' ? value.note.slice(0, 500) : '',
    time: Number.isFinite(value.time) ? value.time : record.time,
    selection: copySelection(value.selection ?? record.selection)};
  if (typeof value.imageResultId === 'string' && validId(value.imageResultId)) feedback.imageResultId = value.imageResultId;
  return feedback;
}

function copyParentCast(value) {
  if (!plainRecord(value) || !validId(value.id) || !validId(value.profileId) || typeof value.profileVersion !== 'string'
      || !shortText(value.seed) || !Number.isInteger(value.algorithmVersion ?? 1)
      || typeof value.prompt?.zh !== 'string' || typeof value.prompt?.en !== 'string') fail();
  return {
    id: value.id,
    seed: value.seed,
    algorithmVersion: value.algorithmVersion ?? 1,
    profileId: value.profileId,
    profileVersion: value.profileVersion,
    selection: copySelection(value.selection),
    prompt: pick(value.prompt, ['zh', 'en']),
  };
}

function copyRecord(value) {
  if (!plainRecord(value) || !validId(value.id) || !validId(value.profileId) || !shortText(value.seed)
      || !Number.isFinite(value.time) || Math.abs(value.time) > 8640000000000000
      || typeof value.prompt?.zh !== 'string' || typeof value.prompt?.en !== 'string') fail();
  const entry = {
    id: value.id, profileId: value.profileId, seed: value.seed, time: value.time,
    algorithmVersion: 1, selection: copySelection(value.selection), prompt: pick(value.prompt, ['zh', 'en']),
    edits: Object.fromEntries(['zh', 'en'].filter(key => typeof value.edits?.[key] === 'string').map(key => [key, value.edits[key]])),
  };
  if (value.feedbackByTarget !== undefined && !plainRecord(value.feedbackByTarget)) fail();
  if (value.feedback !== undefined && !plainRecord(value.feedback)) fail();
  const feedbackByTarget = {};
  const documentedFeedback = plainRecord(value.feedback) && !Object.hasOwn(value.feedback, 'rating')
    ? value.feedback : {};
  for (const target of ['design', 'image']) {
    const feedback = copyFeedback(value.feedbackByTarget?.[target] ?? documentedFeedback[target], entry, target);
    if (feedback) feedbackByTarget[target] = feedback;
  }
  const legacyFeedback = Object.hasOwn(value.feedback ?? {}, 'rating') ? copyFeedback(value.feedback, entry) : undefined;
  if (legacyFeedback && !feedbackByTarget[legacyFeedback.target]) feedbackByTarget[legacyFeedback.target] = legacyFeedback;
  const currentFeedback = feedbackByTarget.design ?? feedbackByTarget.image;
  if (currentFeedback) {
    entry.feedback = currentFeedback;
    entry.feedbackByTarget = feedbackByTarget;
  }
  if (value.variant !== undefined) {
    if (!Number.isSafeInteger(value.variant) || value.variant < 1 || !value.parentCast) fail();
    entry.variant = value.variant;
    entry.parentCast = copyParentCast(value.parentCast);
    if (entry.seed !== entry.parentCast.seed) fail();
  }
  if (value.variantCount !== undefined) {
    if (!Number.isSafeInteger(value.variantCount) || value.variantCount < 1) fail();
    entry.variantCount = value.variantCount;
  }
  return entry;
}

function referencedRecords(state) {
  return state.current ? [...state.history, state.current] : state.history;
}

export function matchesRating(record, filter, target) {
  if (filter !== 'none' && !feedbackRatings.includes(filter)) return true;
  const targets = feedbackTargetsForRating(record, filter === 'none' ? '' : filter);
  const rated = target ? targets.includes(target) : targets.length > 0;
  return filter === 'none' ? !rated : rated;
}

function normalizedSearchText(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

export function promptHistorySearchText(record) {
  return [
    record.number,
    `Nº ${record.seed ?? ''}${record.variant ? `·${record.variant}` : ''}`,
    record.seed,
    record.variant,
    ...Object.values(record.selection ?? {}),
    ...Object.values(record.parentCast?.selection ?? {}),
    record.prompt?.zh,
    record.prompt?.en,
    record.edits?.zh,
    record.edits?.en,
  ].filter(value => value !== undefined && value !== null).join(' ');
}

export function filterPromptHistory(records, {
  rating = '',
  target = 'design',
  query = '',
  searchText = promptHistorySearchText,
} = {}) {
  const needle = normalizedSearchText(query);
  return records.filter(record => {
    if (!matchesRating(record, rating, target)) return false;
    return !needle || normalizedSearchText(searchText(record)).includes(needle);
  });
}

export function feedbackTargetsForRating(record, filter) {
  if (filter === 'none') return [];
  const specificRating = feedbackRatings.includes(filter);
  return ['design', 'image'].filter(target => {
    const feedback = feedbackForTarget(record, target);
    return feedback && (!specificRating || feedback.rating === filter);
  });
}

export function feedbackForTarget(record, target, imageResultId) {
  if (target !== 'design' && target !== 'image') return null;
  const documented = plainRecord(record?.feedback) && !Object.hasOwn(record.feedback, 'rating')
    ? record.feedback[target] : undefined;
  const feedback = record?.feedbackByTarget?.[target] ?? documented;
  if (feedbackRatings.includes(feedback?.rating)) {
    if (target === 'image' && imageResultId !== undefined && feedback.imageResultId && feedback.imageResultId !== imageResultId) return null;
    return feedback;
  }
  const legacy = record?.feedback;
  const legacyTarget = legacy?.target === 'image' ? 'image' : 'design';
  if (legacyTarget !== target || !feedbackRatings.includes(legacy?.rating)) return null;
  if (target === 'image' && imageResultId !== undefined && legacy.imageResultId && legacy.imageResultId !== imageResultId) return null;
  return legacy;
}

export function withFeedbackForTarget(record, target, feedback) {
  if (target !== 'design' && target !== 'image') return record;
  const documented = plainRecord(record.feedback) && !Object.hasOwn(record.feedback, 'rating')
    ? record.feedback : {};
  const feedbackByTarget = {...documented, ...record.feedbackByTarget};
  const legacy = Object.hasOwn(record.feedback ?? {}, 'rating') ? record.feedback : undefined;
  const legacyTarget = legacy?.target === 'image' ? 'image' : 'design';
  if (!feedbackByTarget[legacyTarget] && feedbackRatings.includes(legacy?.rating)) {
    feedbackByTarget[legacyTarget] = legacy;
  }
  if (feedback && feedbackRatings.includes(feedback.rating)) {
    feedbackByTarget[target] = {...feedback, target};
  } else delete feedbackByTarget[target];

  const next = {...record};
  if (Object.keys(feedbackByTarget).length) next.feedbackByTarget = feedbackByTarget;
  else delete next.feedbackByTarget;
  const currentFeedback = feedbackByTarget.design ?? feedbackByTarget.image;
  if (currentFeedback) next.feedback = currentFeedback;
  else delete next.feedback;
  return next;
}

export function ratingOwnerRecord(current, history, target, imageResultCastId) {
  if (target !== 'image' || !imageResultCastId || current?.id === imageResultCastId) return current;
  return history.find(record => record.id === imageResultCastId) ?? null;
}

export function trimPromptHistory(state, limit) {
  const history = state.history.slice(Math.max(0, state.history.length - limit));
  const records = referencedRecords({...state, history});
  const usedProfiles = new Set([state.library, ...records.flatMap(record => [record.profileId, record.parentCast?.profileId])]);
  const usedManual = new Set(records.flatMap(record => [
    ...Object.values(record.selection), ...Object.values(record.parentCast?.selection ?? {}),
  ]));
  const profiles = Object.fromEntries(Object.entries(state.profiles).filter(([id]) => usedProfiles.has(id)));
  const archivedManualMaterials = Object.fromEntries(Object.entries(state.archivedManualMaterials ?? {}).filter(([id]) => usedManual.has(id)));
  return {history, profiles, archivedManualMaterials};
}

export function makePromptBackup(state) {
  const records = state.history.map(record => {
    const copy = copyRecord(record);
    if (copy.feedbackByTarget) {
      copy.feedback = copy.feedbackByTarget;
      delete copy.feedbackByTarget;
    }
    return copy;
  });
  const profiles = Object.fromEntries([...new Set(records.flatMap(record => [record.profileId, record.parentCast?.profileId]).filter(Boolean))]
    .map(id => [id, copyProfile(state.profiles[id])]));
  const manualMaterials = {};
  for (const key of slots) {
    const ids = new Set(records.flatMap(record => [record.selection[key], record.parentCast?.selection[key]]));
    const saved = new Map((state.manualMaterials[key] ?? []).map(entry => [entry.id, entry]));
    const entries = [...ids].filter(id => typeof id === 'string' && id.startsWith('manual-')).map(id =>
      saved.get(id) ?? (Object.hasOwn(state.archivedManualMaterials ?? {}, id) ? state.archivedManualMaterials[id] : undefined));
    const used = entries.filter(Boolean).map(entry => ({...pick(entry, ['id', 'zh', 'en']), manual: true}));
    if (used.length) manualMaterials[key] = used;
  }
  return {records, profiles, manualMaterials};
}

export function validatePromptBackup(backup) {
  if (!Array.isArray(backup?.records) || !plainRecord(backup.profiles) || !plainRecord(backup.manualMaterials)) fail();
  const records = backup.records.map(copyRecord);
  const profiles = new Map();
  for (const record of records) {
    for (const profileId of [record.profileId, record.parentCast?.profileId].filter(Boolean)) {
      if (!Object.hasOwn(backup.profiles, profileId)) fail();
      if (!profiles.has(profileId)) profiles.set(profileId, copyProfile(backup.profiles[profileId]));
    }
  }
  const manualMaterials = new Map();
  const manualBySlot = {};
  for (const [slot, entries] of Object.entries(backup.manualMaterials)) {
    if (!Object.hasOwn(labels, slot) || !Array.isArray(entries)) fail();
    for (const entry of entries) {
      if (!validId(entry?.id) || !entry.id.startsWith('manual-') || typeof entry.zh !== 'string' || !entry.zh.trim()
        || typeof entry.en !== 'string' || entry.zh.length > 240 || entry.en.length > 240 || manualMaterials.has(entry.id)) fail();
      const material = {...pick(entry, ['id', 'zh', 'en']), manual: true};
      manualMaterials.set(entry.id, material);
      (manualBySlot[slot] ??= []).push(material);
    }
  }
  for (const record of records) {
    if (!record.parentCast) continue;
    const {parentCast} = record;
    if (slots.some(key => !Object.hasOwn(parentCast.selection, key))) fail();
    const profile = profiles.get(parentCast.profileId);
    const available = availableSelection(profile, parentCast.selection, manualBySlot);
    if (slots.some(key => !Object.hasOwn(available, key) || !Object.is(available[key], parentCast.selection[key]))
      || compatible(profile, parentCast.selection, manualBySlot)) fail();
  }
  return {records, profiles, manualMaterials};
}

export function mergePromptBackup(state, backup, limit) {
  const profiles = {...state.profiles};
  const existing = new Set(state.history.map(record => record.id));
  if (state.current) existing.add(state.current.id);
  const incoming = new Set();
  let duplicates = 0;
  for (const record of backup.records) {
    if (existing.has(record.id)) { duplicates++; continue; }
    existing.add(record.id);
    incoming.add(record);
  }
  const history = [...state.history, ...incoming].sort((a, b) => a.time - b.time);
  const retained = history.slice(Math.max(0, history.length - limit));
  const retainedIncoming = retained.filter(record => incoming.has(record));
  const remapped = new Map();
  for (const record of retainedIncoming) {
    for (const source of new Set([record.profileId, record.parentCast?.profileId].filter(Boolean))) {
      if (remapped.has(source)) continue;
      const profile = backup.profiles.get(source);
      let destination = source;
      if (Object.hasOwn(profiles, source)
        && JSON.stringify(copyProfile(profiles[source])) !== JSON.stringify(profile)) destination = 'profile-' + crypto.randomUUID();
      if (!Object.hasOwn(profiles, destination)) Object.defineProperty(profiles, destination, {value: profile, enumerable: true});
      remapped.set(source, destination);
    }
  }
  const archive = {...state.archivedManualMaterials};
  const localMaterials = new Map([...Object.values(archive), ...Object.values(state.manualMaterials).flat()]
    .map(entry => [entry.id, entry]));
  const usedMaterials = new Set(retainedIncoming.flatMap(record => [
    ...Object.values(record.selection), ...Object.values(record.parentCast?.selection ?? {}),
  ]));
  const remappedMaterials = new Map();
  for (const [id, entry] of backup.manualMaterials) {
    if (!usedMaterials.has(id)) continue;
    const local = localMaterials.get(id);
    if (local?.zh === entry.zh && local.en === entry.en) continue;
    const destination = local ? 'manual-' + crypto.randomUUID() : id;
    archive[destination] = {...entry, id: destination};
    if (local) remappedMaterials.set(id, destination);
  }
  const remapSelection = selection => Object.fromEntries(Object.entries(selection)
    .map(([key, id]) => [key, remappedMaterials.get(id) ?? id]));
  const patchedHistory = retained.map(record => {
    if (!incoming.has(record)) return record;
    const imported = {...record, profileId: remapped.get(record.profileId), selection: remapSelection(record.selection),
      profileVersion: backup.profiles.get(record.profileId).profileVersion};
    if (record.parentCast) imported.parentCast = {...record.parentCast,
      profileId: remapped.get(record.parentCast.profileId),
      profileVersion: backup.profiles.get(record.parentCast.profileId).profileVersion,
      selection: remapSelection(record.parentCast.selection)};
    if (record.feedback) imported.feedback = {...record.feedback, selection: remapSelection(record.feedback.selection)};
    if (record.feedbackByTarget) imported.feedbackByTarget = Object.fromEntries(Object.entries(record.feedbackByTarget)
      .map(([target, feedback]) => [target, {...feedback, selection: remapSelection(feedback.selection)}]));
    return imported;
  });
  const patch = trimPromptHistory({...state, history: patchedHistory, profiles, archivedManualMaterials: archive}, limit);
  return {patch, added: retainedIncoming.length, duplicates, skipped: incoming.size - retainedIncoming.length,
    removed: state.history.length - (retained.length - retainedIncoming.length)};
}
