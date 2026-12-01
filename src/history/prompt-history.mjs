import {availableSelection, compatible, profileRuleFields, rowFor, rowsFor, validate} from '../engine/engine.mjs';
import {validateLibraryWeights} from '../engine/design-library.mjs';
import {archivedManualMaterialKey} from '../engine/manual-materials.mjs';
import {migrateImageJobResultId} from '../images/image-jobs.mjs';
import {t} from '../ui/i18n.mjs';

const feedbackRatings = ['喜欢', '一般', '不喜欢'];
const leadingSettingFields = ['exploration', 'branchAffinityMultiplier'];
const trailingSettingFields = ['historySize', 'candidateCount', 'similarityThreshold'];
const plainRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value ?? {}, key)).map(key => [key, value[key]]));
const promptLanguages = ['zh', 'en', 'ja'];
export const promptHistoryDeletionMaxAgeMs = 90 * 24 * 60 * 60 * 1000;
const shortText = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
const validId = value => shortText(value) && !/[\u0000-\u001f\u007f]/.test(value);
const validRatingId = value => validId(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const validSelectionRow = id => validRatingId(id) && /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.-]*$/u.test(id);
const fail = () => { throw new Error(t('备份中的提示词历史格式无效。')); };

function deletionTimes(value) {
  if (Number.isSafeInteger(value) && value > 0) return {deletedAt: value, restoredAt: 0};
  if (!plainRecord(value)) return {deletedAt: 0, restoredAt: 0};
  return {
    deletedAt: Number.isSafeInteger(value.deletedAt) && value.deletedAt > 0 ? value.deletedAt : 0,
    restoredAt: Number.isSafeInteger(value.restoredAt) && value.restoredAt > 0 ? value.restoredAt : 0,
  };
}

export function hasPromptHistoryDeletionMarkers(state) {
  return plainRecord(state?.promptHistoryDeletions) && Object.keys(state.promptHistoryDeletions).length > 0;
}

export function promptHistoryRecordIsDeleted(state, id, now = Date.now()) {
  const markers = state?.promptHistoryDeletions;
  if (typeof id !== 'string' || !plainRecord(markers) || !Object.hasOwn(markers, id)) return false;
  const {deletedAt, restoredAt} = deletionTimes(markers[id]);
  return deletedAt > restoredAt && deletedAt >= now - promptHistoryDeletionMaxAgeMs;
}

export function markPromptHistoryDeleted(deletions, id, now = Date.now()) {
  const previous = plainRecord(deletions) && Object.hasOwn(deletions, id)
    ? deletionTimes(deletions[id]) : {deletedAt: 0, restoredAt: 0};
  const deletedAt = Math.max(Number.isSafeInteger(now) ? now : Date.now(), previous.deletedAt + 1, previous.restoredAt + 1);
  const result = {...deletions};
  Object.defineProperty(result, id, {value: {...previous, deletedAt}, enumerable: true, writable: true, configurable: true});
  return result;
}

export function markPromptHistoryRestored(deletions, id, now = Date.now()) {
  if (!plainRecord(deletions) || !Object.hasOwn(deletions, id)) return deletions ?? {};
  const previous = deletionTimes(deletions[id]);
  const restoredAt = Math.max(Number.isSafeInteger(now) ? now : Date.now(), previous.deletedAt + 1, previous.restoredAt + 1);
  const result = {...deletions};
  Object.defineProperty(result, id, {value: {...previous, restoredAt}, enumerable: true, writable: true, configurable: true});
  return result;
}

function samePromptText(left, right) {
  if (!plainRecord(left) || !plainRecord(right)) return Object.is(left, right);
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key]);
}

function effectivePromptText(record) {
  if (!plainRecord(record?.prompt)) return record?.prompt;
  const edits = plainRecord(record.edits) ? record.edits : {};
  const languages = new Set([...Object.keys(record.prompt), ...Object.keys(edits)]);
  return Object.fromEntries([...languages].sort()
    .map(language => [language, Object.hasOwn(edits, language) ? edits[language] : record.prompt[language]]));
}

function samePromptSnapshot(captured, stored) {
  return plainRecord(stored) && stored.id === captured.id
    && Object.is(stored.time, captured.time)
    && samePromptText(effectivePromptText(stored), effectivePromptText(captured));
}

function historyRecord(history, id) {
  return Array.isArray(history)
    ? history.find(record => plainRecord(record) && record.id === id)
    : undefined;
}

export function removePromptHistorySelection(request, latest, now = Date.now(), stored = latest) {
  if (!request.records.length) return {model: latest, result: null, skipWrite: true};
  const refreshed = [];
  const selectedIds = new Set();
  let changed = false;
  for (const captured of request.records) {
    const persisted = historyRecord(stored?.history, captured.id);
    const candidate = historyRecord(latest?.history, captured.id);
    const persistedMatches = samePromptSnapshot(captured, persisted);
    const candidateMatches = samePromptSnapshot(captured, candidate);
    if (!persistedMatches || !candidateMatches) {
      changed = true;
      const replacement = persistedMatches && candidate ? candidate : persisted;
      if (replacement) refreshed.push(replacement);
      continue;
    }
    selectedIds.add(captured.id);
    refreshed.push(candidate);
  }

  if (changed) {
    return {model: latest, result: {...request, records: refreshed}, skipWrite: true};
  }

  if (!Array.isArray(latest?.history) || latest.history.some(record => !plainRecord(record))) {
    throw new Error('Stored prompt history contains an invalid record');
  }
  const selected = latest.history.filter(record => selectedIds.has(record.id));
  const remaining = latest.history.filter(record => !selectedIds.has(record.id));
  const trimmed = trimPromptHistory({...latest, history: [...selected, ...remaining]}, remaining.length);
  let promptHistoryDeletions = latest.promptHistoryDeletions;
  for (const id of selectedIds) promptHistoryDeletions = markPromptHistoryDeleted(promptHistoryDeletions, id, now);
  return {model: {...latest, ...trimmed, promptHistoryDeletions}, commit: true, result: null};
}

function selectionEntries(selection, profile) {
  if (!profile) {
    return Object.entries(selection ?? {}).filter(([id]) => validSelectionRow(id));
  }
  const rowIds = new Set(rowsFor(profile).map(row => row.id));
  return Object.entries(selection ?? {}).filter(([id]) => rowIds.has(id));
}

function recordHasSelectionRow(record, key, profiles) {
  const profile = profileForRecord(record, profiles);
  return profile ? Boolean(rowFor(profile, key)) : Object.hasOwn(record?.selection ?? {}, key);
}

function selectionValues(selection, profile) {
  return selectionEntries(selection, profile).map(([, value]) => value);
}

function profileForRecord(record, profiles) {
  if (typeof record?.profileId !== 'string' || !profiles) return undefined;
  return profiles instanceof Map ? profiles.get(record.profileId)
    : Object.hasOwn(profiles, record.profileId) ? profiles[record.profileId] : undefined;
}

export function profilesByCastId(records, profiles) {
  const byId = new Map();
  for (const record of records) {
    const parent = record.parentCast;
    const parentProfile = profileForRecord(parent, profiles);
    if (parentProfile && !byId.has(parent.id)) byId.set(parent.id, parentProfile);
    const profile = profileForRecord(record, profiles);
    if (profile) byId.set(record.id, profile);
  }
  return byId;
}

function profilesForRecords(records, profiles) {
  return records.flatMap(record => [profileForRecord(record, profiles), profileForRecord(record.parentCast, profiles)]);
}

function profileRows(records, profiles) {
  const rows = new Map();
  for (const profile of profilesForRecords(records, profiles)) {
    for (const row of rowsFor(profile)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

function backupRows(profiles) {
  const rows = new Map();
  for (const profile of [undefined, ...profiles.values()]) {
    for (const row of rowsFor(profile)) {
      const existing = rows.get(row.id);
      if (!existing || (!existing.probability && row.probability)) rows.set(row.id, row);
    }
  }
  return [...rows.values()];
}

export function hasGeneratedPrompt(cast) {
  return Boolean(cast && cast.generated !== false);
}

export function appendGeneratedCast(history, cast, deletions) {
  if (!hasGeneratedPrompt(cast) || promptHistoryRecordIsDeleted({promptHistoryDeletions: deletions}, cast.id)
      || history.some(record => record.id === cast.id)) return history;
  return [...history, cast];
}

function migrateFeedbackResultId(feedback) {
  if (!feedback || typeof feedback.imageResultId !== 'string') return feedback;
  const imageResultId = migrateImageJobResultId(feedback.imageResultId);
  return imageResultId === feedback.imageResultId ? feedback : {...feedback, imageResultId};
}

function migrateImageFeedbackByResult(value) {
  const batches = new Map();
  for (const [savedResultId, ratings] of Object.entries(value ?? {})) {
    const resultId = migrateImageJobResultId(savedResultId);
    const existing = batches.get(resultId);
    const migratedRatings = Object.fromEntries(Object.entries(ratings ?? {})
      .map(([imageIndex, feedback]) => [imageIndex, {
        ...migrateFeedbackResultId(feedback), imageResultId: resultId,
        ...(Number.isSafeInteger(Number(imageIndex)) && {imageIndex: Number(imageIndex)}),
      }]));
    batches.set(resultId, existing
      ? savedResultId === resultId ? {...existing, ...migratedRatings} : {...migratedRatings, ...existing}
      : migratedRatings);
  }
  return Object.fromEntries(batches);
}

function mergeImageFeedbackByResult(local, incoming) {
  const batches = new Map(Object.entries(migrateImageFeedbackByResult(incoming)));
  for (const [resultId, ratings] of Object.entries(migrateImageFeedbackByResult(local))) {
    batches.set(resultId, {...batches.get(resultId), ...ratings});
  }
  return Object.fromEntries(batches);
}

function copyPreset(entry, weightField) {
  const preset = {id: entry.id, zh: entry.zh};
  if (typeof entry.en === 'string') preset.en = entry.en;
  if (typeof entry.ja === 'string') preset.ja = entry.ja;
  if (weightField) {
    preset.weight = entry.weight;
    preset[weightField] = entry[weightField];
  }
  return preset;
}

function copyProfile(value) {
  const profile = validate(validateLibraryWeights(value, {archived: true}));
  if (profile.schemaVersion === 2) return structuredClone(profile);
  const rows = rowsFor(profile);
  const directRows = rowsFor(profile, 'draw').filter(row => row.kind !== 'pool' && row.kind !== 'color');
  const colorRows = rows.filter(row => row.kind === 'color');
  const optionalSettings = rows.map(row => row.probability).filter(Boolean);
  const result = {
    schemaVersion: profile.schemaVersion,
    profileVersion: profile.profileVersion,
  };
  for (const row of directRows) {
    result[row.collection] = profile[row.collection].map(entry => {
      const copied = copyPreset(entry, row.kind === 'branch' ? 'preferredTags' : row.weighted ? 'tags' : undefined);
      if (row.kind === 'palette') {
        for (const colorRow of colorRows) {
          copied[colorRow.collection] = entry[colorRow.collection]
            .map(color => pick(color, [...promptLanguages, 'weight']));
        }
      }
      return copied;
    });
  }
  result.pools = Object.fromEntries(rows.filter(row => row.kind === 'pool' && Array.isArray(profile.pools[row.collection]))
    .map(row => [row.collection, profile.pools[row.collection].map(entry => copyPreset(entry, 'tags'))]));
  result.rules = pick(profile.rules, profileRuleFields(profile).map(({key}) => key));
  result.settings = pick(profile.settings, [...leadingSettingFields, ...optionalSettings, ...trailingSettingFields,
    ...rows.filter(row => row.defaultSetting).map(row => row.defaultSetting)]);
  return result;
}

export function copyStoredSelection(value, profile) {
  if (!plainRecord(value)) fail();
  if (!profile) {
    return Object.fromEntries(Object.entries(value).filter(([key, id]) =>
      validSelectionRow(key) && (id === null || validId(id))));
  }
  const rows = rowsFor(profile);
  const rowsById = new Map(rows.map(row => [row.id, row]));
  const selection = pick(value, [...rowsById.keys()]);
  for (const [key, id] of Object.entries(selection)) {
    if (typeof id !== 'string' && !(id === null && rowsById.get(key)?.probability)) fail();
  }
  return selection;
}

function copyPrompt(value) {
  if (!plainRecord(value) || typeof value.zh !== 'string' || typeof value.en !== 'string'
    || (Object.hasOwn(value, 'ja') && typeof value.ja !== 'string')) fail();
  return pick(value, promptLanguages);
}

function copyPromptEdits(value) {
  return Object.fromEntries(promptLanguages.filter(key => typeof value?.[key] === 'string')
    .map(key => [key, value[key]]));
}

function copyPromptEditTimes(value) {
  return Object.fromEntries(promptLanguages.filter(key => Number.isSafeInteger(value?.[key]) && value[key] > 0)
    .map(key => [key, value[key]]));
}

function copyLanguage(value) {
  if (value !== undefined && !promptLanguages.includes(value)) fail();
  return value;
}

function copyFeedback(value, record, target = value?.target === 'image' ? 'image' : 'design', profile) {
  if (!feedbackRatings.includes(value?.rating)) return undefined;
  const feedback = {rating: value.rating, target,
    note: typeof value.note === 'string' ? value.note.slice(0, 500) : '',
    time: Number.isFinite(value.time) ? value.time : record.time,
    selection: copyStoredSelection(value.selection ?? record.selection, profile)};
  if (typeof value.imageResultId === 'string' && validId(value.imageResultId)) {
    feedback.imageResultId = migrateImageJobResultId(value.imageResultId);
  }
  if (Number.isSafeInteger(value.imageIndex) && value.imageIndex >= 0) feedback.imageIndex = value.imageIndex;
  return feedback;
}

function copyImageFeedbackByResult(value, record, profile) {
  if (value === undefined) return undefined;
  if (!plainRecord(value)) fail();
  const batches = new Map();
  for (const [savedResultId, imageRatings] of Object.entries(value)) {
    const resultId = migrateImageJobResultId(savedResultId);
    if (!validRatingId(savedResultId) || !validRatingId(resultId) || !plainRecord(imageRatings)) fail();
    const copied = {};
    for (const [indexText, value] of Object.entries(imageRatings)) {
      const imageIndex = Number(indexText);
      if (!/^(0|[1-9]\d*)$/.test(indexText) || !Number.isSafeInteger(imageIndex)) fail();
      const feedback = copyFeedback(value, record, 'image', profile);
      if (!feedback) continue;
      copied[indexText] = {...feedback, imageResultId: resultId, imageIndex};
    }
    if (!Object.keys(copied).length) continue;
    const existing = batches.get(resultId);
    batches.set(resultId, existing
      ? savedResultId === resultId ? {...existing, ...copied} : {...copied, ...existing}
      : copied);
  }
  return batches.size ? Object.fromEntries(batches) : undefined;
}

function copyImageRatingOwner(value, profile) {
  if (!plainRecord(value) || !validRatingId(value.id) || !shortText(value.seed) || !Number.isFinite(value.time)) fail();
  const owner = {id: value.id, seed: value.seed, time: value.time,
    selection: copyStoredSelection(value.selection, profile)};
  if (value.language !== undefined) owner.language = copyLanguage(value.language);
  const imageFeedbackByResult = copyImageFeedbackByResult(value.imageFeedbackByResult, owner, profile);
  if (imageFeedbackByResult) owner.imageFeedbackByResult = imageFeedbackByResult;
  const legacyImageFeedback = copyFeedback(value.legacyImageFeedback, owner, 'image', profile);
  if (legacyImageFeedback) {
    owner.legacyImageFeedback = legacyImageFeedback;
    if (!legacyImageFeedback.imageResultId) {
      owner.prompt = copyPrompt(value.prompt);
      owner.edits = copyPromptEdits(value.edits);
    }
  }
  return owner;
}

function storedImageFeedback(record, profile) {
  const documented = plainRecord(record?.feedback) && !Object.hasOwn(record.feedback, 'rating') ? record.feedback : {};
  const targets = {...documented, ...record?.feedbackByTarget};
  if (feedbackRatings.includes(targets.image?.rating)) return copyFeedback(targets.image, record, 'image', profile);
  const legacy = record?.feedback;
  return legacy?.target === 'image' ? copyFeedback(legacy, record, 'image', profile) : undefined;
}

function imageFeedbackByResultForRecord(record, profile) {
  const legacy = storedImageFeedback(record, profile) ?? copyFeedback(record?.legacyImageFeedback, record, 'image', profile);
  if (!legacy?.imageResultId || !Number.isSafeInteger(legacy.imageIndex) || legacy.imageIndex < 0) {
    return migrateImageFeedbackByResult(record?.imageFeedbackByResult);
  }
  const resultId = migrateImageJobResultId(legacy.imageResultId);
  if (!validRatingId(resultId)) return migrateImageFeedbackByResult(record?.imageFeedbackByResult);
  const indexedLegacy = {[resultId]: {[legacy.imageIndex]: legacy}};
  return mergeImageFeedbackByResult(record?.imageFeedbackByResult, indexedLegacy);
}

export function feedbacksForImageResult(record, resultId) {
  const batches = migrateImageFeedbackByResult(record?.imageFeedbackByResult);
  resultId = resultId === undefined ? undefined : migrateImageJobResultId(resultId);
  if (!plainRecord(batches)) return [];
  const selected = resultId === undefined ? Object.values(batches) : Object.hasOwn(batches, resultId) ? [batches[resultId]] : [];
  return selected.flatMap(batch => plainRecord(batch) ? Object.values(batch) : [])
    .filter(feedback => feedbackRatings.includes(feedback?.rating))
    .map(migrateFeedbackResultId);
}

function latestFeedback(feedbacks) {
  return feedbacks.reduce((latest, feedback) => !latest || feedback.time > latest.time ? feedback : latest, null);
}

function copyParentCast(value, profile) {
  if (!plainRecord(value) || !validId(value.id) || !validId(value.profileId) || typeof value.profileVersion !== 'string'
      || !shortText(value.seed) || !Number.isInteger(value.algorithmVersion ?? 1)
      || !plainRecord(value.prompt) || typeof value.prompt.zh !== 'string' || typeof value.prompt.en !== 'string') fail();
  const parent = {
    id: value.id,
    seed: value.seed,
    algorithmVersion: value.algorithmVersion ?? 1,
    profileId: value.profileId,
    profileVersion: value.profileVersion,
    selection: copyStoredSelection(value.selection, profile),
    prompt: copyPrompt(value.prompt),
  };
  if (value.language !== undefined) parent.language = copyLanguage(value.language);
  return parent;
}

function copyRecord(value, profile, parentProfile) {
  if (!plainRecord(value) || !validId(value.id) || !validId(value.profileId) || !shortText(value.seed)
      || !Number.isFinite(value.time) || Math.abs(value.time) > 8640000000000000
      || (!profile && value.profileVersion !== undefined && typeof value.profileVersion !== 'string')
      || !plainRecord(value.prompt) || typeof value.prompt.zh !== 'string' || typeof value.prompt.en !== 'string') fail();
  const entry = {
    id: value.id, profileId: value.profileId, seed: value.seed, time: value.time,
    algorithmVersion: 1, selection: copyStoredSelection(value.selection, profile), prompt: copyPrompt(value.prompt),
    edits: copyPromptEdits(value.edits),
  };
  if (!profile && value.profileVersion !== undefined) entry.profileVersion = value.profileVersion;
  const editTimes = copyPromptEditTimes(value.editTimes);
  if (Object.keys(editTimes).length) entry.editTimes = editTimes;
  if (value.language !== undefined) entry.language = copyLanguage(value.language);
  if (value.feedbackByTarget !== undefined && !plainRecord(value.feedbackByTarget)) fail();
  if (value.feedback !== undefined && !plainRecord(value.feedback)) fail();
  const feedbackByTarget = {};
  const documentedFeedback = plainRecord(value.feedback) && !Object.hasOwn(value.feedback, 'rating')
    ? value.feedback : {};
  for (const target of ['design', 'image']) {
    const feedback = copyFeedback(value.feedbackByTarget?.[target] ?? documentedFeedback[target], entry, target, profile);
    if (feedback) feedbackByTarget[target] = feedback;
  }
  const legacyFeedback = Object.hasOwn(value.feedback ?? {}, 'rating') ? copyFeedback(value.feedback, entry, undefined, profile) : undefined;
  if (legacyFeedback && !feedbackByTarget[legacyFeedback.target]) feedbackByTarget[legacyFeedback.target] = legacyFeedback;
  const currentFeedback = feedbackByTarget.design ?? feedbackByTarget.image;
  const imageFeedbackByResult = copyImageFeedbackByResult(value.imageFeedbackByResult, entry, profile);
  if (currentFeedback) {
    entry.feedback = currentFeedback;
    entry.feedbackByTarget = feedbackByTarget;
  }
  if (imageFeedbackByResult) entry.imageFeedbackByResult = imageFeedbackByResult;
  if (value.variant !== undefined) {
    if (!Number.isSafeInteger(value.variant) || value.variant < 1 || !value.parentCast) fail();
    entry.variant = value.variant;
    entry.parentCast = copyParentCast(value.parentCast, parentProfile);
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

export function promptHistorySearchText(record, profiles) {
  const profile = profileForRecord(record, profiles);
  const parentProfile = profileForRecord(record.parentCast, profiles);
  return [
    record.number,
    `Nº ${record.seed ?? ''}${record.variant ? `·${record.variant}` : ''}`,
    record.seed,
    record.variant,
    ...selectionValues(record.selection, profile),
    ...selectionValues(record.parentCast?.selection, parentProfile),
    record.prompt?.zh,
    record.prompt?.en,
    record.prompt?.ja,
    record.language,
    record.edits?.zh,
    record.edits?.en,
    record.edits?.ja,
  ].filter(value => value !== undefined && value !== null).join(' ');
}

export function filterPromptHistory(records, {
  rating = '',
  target = 'design',
  query = '',
  searchText = promptHistorySearchText,
  profiles,
} = {}) {
  const needle = normalizedSearchText(query);
  return records.filter(record => {
    if (!matchesRating(record, rating, target)) return false;
    return !needle || normalizedSearchText(searchText(record, profiles)).includes(needle);
  });
}

export function feedbackTargetsForRating(record, filter) {
  if (filter === 'none') return [];
  const specificRating = feedbackRatings.includes(filter);
  return ['design', 'image'].filter(target => {
    const feedbacks = target === 'image'
      ? [...feedbacksForImageResult(record), feedbackForTarget(record, 'image')]
      : [feedbackForTarget(record, target)];
    return feedbacks.some(feedback => feedback && (!specificRating || feedback.rating === filter));
  });
}

export function feedbackForTarget(record, target, imageResultId) {
  if (target !== 'design' && target !== 'image') return null;
  imageResultId = imageResultId === undefined ? undefined : migrateImageJobResultId(imageResultId);
  const resultFeedback = target === 'image' ? latestFeedback(feedbacksForImageResult(record, imageResultId)) : null;
  if (resultFeedback) return resultFeedback;
  const documented = plainRecord(record?.feedback) && !Object.hasOwn(record.feedback, 'rating')
    ? record.feedback[target] : undefined;
  const feedback = record?.feedbackByTarget?.[target] ?? documented;
  if (feedbackRatings.includes(feedback?.rating)) {
    if (target === 'image' && imageResultId !== undefined && feedback.imageResultId
      && migrateImageJobResultId(feedback.imageResultId) !== imageResultId) return null;
    return target === 'image' ? migrateFeedbackResultId(feedback) : feedback;
  }
  if (target === 'image' && feedbackRatings.includes(record?.legacyImageFeedback?.rating)) {
    const legacy = migrateFeedbackResultId(record.legacyImageFeedback);
    if (imageResultId === undefined || !legacy.imageResultId || legacy.imageResultId === imageResultId) return legacy;
  }
  const legacy = record?.feedback;
  const legacyTarget = legacy?.target === 'image' ? 'image' : 'design';
  if (legacyTarget !== target || !feedbackRatings.includes(legacy?.rating)) return null;
  if (target === 'image' && imageResultId !== undefined && legacy.imageResultId
    && migrateImageJobResultId(legacy.imageResultId) !== imageResultId) return null;
  return target === 'image' ? migrateFeedbackResultId(legacy) : legacy;
}

export function feedbackForImageResult(record, imageResultId, imageIndex) {
  imageResultId = typeof imageResultId === 'string' ? migrateImageJobResultId(imageResultId) : imageResultId;
  if (!validRatingId(imageResultId) || !Number.isSafeInteger(imageIndex) || imageIndex < 0) return null;
  const batches = migrateImageFeedbackByResult(record?.imageFeedbackByResult);
  const resultFeedback = batches[imageResultId]?.[String(imageIndex)];
  if (feedbackRatings.includes(resultFeedback?.rating)) return migrateFeedbackResultId(resultFeedback);
  const legacy = feedbackForTarget(record, 'image', imageResultId);
  return legacy && migrateImageJobResultId(legacy.imageResultId) === imageResultId
    && (legacy.imageIndex === undefined || legacy.imageIndex === imageIndex) ? legacy : null;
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
    feedbackByTarget[target] = {...migrateFeedbackResultId(feedback), target};
  } else delete feedbackByTarget[target];

  const next = {...record};
  if (Object.keys(feedbackByTarget).length) next.feedbackByTarget = feedbackByTarget;
  else delete next.feedbackByTarget;
  const currentFeedback = feedbackByTarget.design ?? feedbackByTarget.image;
  if (currentFeedback) next.feedback = currentFeedback;
  else delete next.feedback;
  return next;
}

export function withFeedbackForImageResult(record, imageResultId, imageIndex, feedback, {allowUnboundLegacy = false} = {}) {
  imageResultId = typeof imageResultId === 'string' ? migrateImageJobResultId(imageResultId) : imageResultId;
  if (!validRatingId(imageResultId) || !Number.isSafeInteger(imageIndex) || imageIndex < 0) return record;
  const batches = migrateImageFeedbackByResult(record.imageFeedbackByResult);
  const images = {...batches[imageResultId]};
  if (feedback && feedbackRatings.includes(feedback.rating)) {
    images[imageIndex] = {...feedback, target: 'image', imageResultId, imageIndex};
  } else delete images[imageIndex];
  if (Object.keys(images).length) batches[imageResultId] = images;
  else delete batches[imageResultId];
  const matchesLegacy = entry => entry && (migrateImageJobResultId(entry.imageResultId) === imageResultId
    || (allowUnboundLegacy && !entry.imageResultId))
    && (entry.imageIndex === undefined || entry.imageIndex === imageIndex);
  const next = matchesLegacy(storedImageFeedback(record)) ? withFeedbackForTarget(record, 'image', null) : {...record};
  if (matchesLegacy(next.legacyImageFeedback)) delete next.legacyImageFeedback;
  if (Object.keys(batches).length) next.imageFeedbackByResult = batches;
  else delete next.imageFeedbackByResult;
  return next;
}

export function ratingOwnerRecord(current, history, target, imageResultCastId) {
  if (target !== 'image' || !imageResultCastId || current?.id === imageResultCastId) return current;
  return history.find(record => record.id === imageResultCastId) ?? null;
}

export function imageRatingOwner(state, image) {
  const owners = state.imageRatingOwners ?? {};
  let id = image.castId;
  if (!id) {
    const exact = new Set(), matchingPrompts = new Set();
    const canMatchPrompt = image.seed && image.prompt && promptLanguages.includes(image.language) && Number.isFinite(image.time);
    for (const record of [state.current, ...state.history, ...Object.values(owners)]) {
      if (!record) continue;
      if (image.id && feedbackForTarget(record, 'image', image.id)?.imageResultId === migrateImageJobResultId(image.id)) exact.add(record.id);
      if (canMatchPrompt && matchesLegacyImagePrompt(record, image)) matchingPrompts.add(record.id);
    }
    const candidates = exact.size ? exact : matchingPrompts;
    if (candidates.size !== 1) return null;
    [id] = candidates;
  }

  const cast = ratingOwnerRecord(state.current, state.history, 'image', id);
  const archived = Object.hasOwn(owners, id) ? owners[id] : null;
  if (cast && archived) {
    const profile = profileForRecord(cast, state.profiles);
    const imageFeedbackByResult = mergeImageFeedbackByResult(
      imageFeedbackByResultForRecord(cast, profile), imageFeedbackByResultForRecord(archived, profile));
    return {...archived, ...cast, imageFeedbackByResult};
  }
  if (cast || archived) return cast ?? archived;

  const snapshot = image.castSnapshot;
  if (snapshot?.id !== id || typeof snapshot.seed !== 'string' || !plainRecord(snapshot.selection)) return null;
  const time = Number.isFinite(snapshot.time) ? snapshot.time : Number.isFinite(image.time) ? image.time : Date.now();
  return {id, seed: snapshot.seed, time, selection: {...snapshot.selection}};
}

function archiveImageRatingOwner(record, profile) {
  const legacy = storedImageFeedback(record, profile)
    ?? copyFeedback(record.legacyImageFeedback, record, 'image', profile);
  const imageFeedbackByResult = imageFeedbackByResultForRecord(record, profile);
  return {id: record.id, seed: record.seed, time: record.time, selection: record.selection,
    ...(record.language !== undefined && {language: record.language}),
    ...(Object.keys(imageFeedbackByResult).length && {imageFeedbackByResult}),
    ...(legacy && {legacyImageFeedback: legacy}),
    ...(legacy && !legacy.imageResultId && {prompt: record.prompt, edits: record.edits})};
}

export function saveImageResultFeedback(state, owner, imageRecord, imageIndex, feedback) {
  if (!validRatingId(owner?.id)) return false;
  const saved = feedback && {...feedback, time: feedback.time ?? Date.now(), selection: {...owner.selection}};
  const options = {allowUnboundLegacy: !imageRecord.castId};
  const updated = withFeedbackForImageResult(owner, imageRecord.id, imageIndex, saved, options);
  if (updated === owner) return false;

  const index = state.history.findIndex(record => record.id === owner.id);
  const owners = state.imageRatingOwners ??= {};
  if (index < 0) {
    const archived = archiveImageRatingOwner(updated, profileForRecord(owner, state.profiles));
    if (!imageRecord.castId && owner.prompt) {
      archived.prompt = owner.prompt;
      archived.edits = owner.edits;
    }
    owners[owner.id] = archived;
  } else {
    state.history[index] = updated;
    if (Object.hasOwn(owners, owner.id)) {
      owners[owner.id] = withFeedbackForImageResult(owners[owner.id], imageRecord.id, imageIndex, null, options);
    }
  }
  if (state.current?.id === owner.id) state.current = updated;
  return true;
}

export function trimPromptHistory(state, limit) {
  const history = state.history.slice(Math.max(0, state.history.length - limit));
  const retainedIds = new Set(history.map(record => record.id));
  const imageRatingOwners = {...state.imageRatingOwners};
  for (const record of state.history) {
    if (retainedIds.has(record.id) || !validRatingId(record.id)) continue;
    const profile = profileForRecord(record, state.profiles);
    const owner = archiveImageRatingOwner(record, profile);
    if (!owner.imageFeedbackByResult && !owner.legacyImageFeedback) continue;
    const existing = imageRatingOwners[record.id];
    if (!existing) imageRatingOwners[record.id] = owner;
    else {
      const batches = mergeImageFeedbackByResult(
        imageFeedbackByResultForRecord(owner, profile), imageFeedbackByResultForRecord(existing, profile));
      imageRatingOwners[record.id] = {...owner, ...existing,
        ...(Object.keys(batches).length ? {imageFeedbackByResult: batches} : {})};
    }
  }
  const records = referencedRecords({...state, history});
  const usedProfiles = new Set([state.library, ...records.flatMap(record => [record.profileId, record.parentCast?.profileId])]);
  const storedSelectionEntries = records.flatMap(record => [record, record.parentCast].filter(Boolean)
    .flatMap(cast => Object.entries(cast.selection ?? {})));
  const usedManual = new Set(storedSelectionEntries.map(([, id]) => id));
  const usedScopedManual = new Set(storedSelectionEntries
    .filter(([, id]) => typeof id === 'string')
    .map(([key, id]) => archivedManualMaterialKey(key, id)));
  const profiles = Object.fromEntries(Object.entries(state.profiles).filter(([id]) => usedProfiles.has(id)));
  const archivedManualMaterials = Object.fromEntries(Object.entries(state.archivedManualMaterials ?? {}).filter(([id, entry]) =>
    entry?.archivedFromLibrary ? usedScopedManual.has(id) : usedManual.has(id)));
  return {history, profiles, archivedManualMaterials, imageRatingOwners};
}

export function matchesLegacyImagePrompt(owner, image) {
  return !image.castId && image.seed === owner.seed && Boolean(image.prompt)
    && image.prompt === (owner.edits?.[image.language] ?? owner.prompt?.[image.language]) && owner.time <= image.time;
}

export function retainImageRatingOwners(state, images, evicted) {
  const casts = new Set(referencedRecords(state).map(record => record.id));
  const byId = new Map(images.map(image => [image.id, image]));
  const expired = evicted ? new Set(evicted.map(image => image.id)) : null;
  const owners = {};
  for (const [id, owner] of Object.entries(state.imageRatingOwners ?? {})) {
    if (casts.has(id)) {
      owners[id] = owner;
      continue;
    }
    const retained = resultId => {
      if (expired && !expired.has(resultId)) return true;
      const image = byId.get(resultId);
      return image && (!image.castId || image.castId === id);
    };
    const batches = Object.fromEntries(Object.entries(imageFeedbackByResultForRecord(owner))
      .filter(([resultId]) => retained(resultId)));
    const legacy = migrateFeedbackResultId(owner.legacyImageFeedback);
    const keepLegacy = legacy && (legacy.imageResultId
      ? retained(migrateImageJobResultId(legacy.imageResultId)) : images.some(image => matchesLegacyImagePrompt(owner, image))
        || (evicted && !evicted.some(image => matchesLegacyImagePrompt(owner, image))));
    if (!keepLegacy && !Object.keys(batches).length) continue;
    const next = {...owner};
    if (Object.keys(batches).length) next.imageFeedbackByResult = batches;
    else delete next.imageFeedbackByResult;
    if (keepLegacy) next.legacyImageFeedback = legacy;
    if (!keepLegacy) {
      delete next.legacyImageFeedback;
      delete next.prompt;
      delete next.edits;
    }
    owners[id] = next;
  }
  return owners;
}

export function makePromptBackup(state, images) {
  const records = state.history.map(record => {
    const copy = copyRecord(record, profileForRecord(record, state.profiles),
      profileForRecord(record.parentCast, state.profiles));
    if (copy.feedbackByTarget) {
      copy.feedback = copy.feedbackByTarget;
      delete copy.feedbackByTarget;
    }
    return copy;
  });
  const profiles = Object.fromEntries([...new Set(records.flatMap(record => [record.profileId, record.parentCast?.profileId]).filter(Boolean))]
    .filter(id => profileForRecord({profileId: id}, state.profiles))
    .map(id => [id, copyProfile(state.profiles[id])]));
  const manualMaterials = {};
  const archivedMaterials = {};
  const knownRows = new Set(profileRows(records, state.profiles).map(row => row.id));
  const unavailableRows = records.flatMap(record => [record, record.parentCast].filter(Boolean)
    .filter(cast => !profileForRecord(cast, state.profiles))
    .flatMap(cast => Object.keys(cast.selection ?? {})));
  for (const key of new Set([...knownRows, ...unavailableRows])) {
    const ids = new Set(records.flatMap(record => [
      ...(recordHasSelectionRow(record, key, state.profiles) ? [record.selection[key]] : []),
      ...(recordHasSelectionRow(record.parentCast, key, state.profiles) ? [record.parentCast.selection[key]] : []),
    ]));
    const saved = new Map((state.manualMaterials[key] ?? []).map(entry => [entry.id, entry]));
    const entries = [...ids].filter(id => typeof id === 'string' && id.startsWith('manual-')).map(id =>
      saved.get(id) ?? (Object.hasOwn(state.archivedManualMaterials ?? {}, id) ? state.archivedManualMaterials[id] : undefined));
    const used = entries.filter(Boolean).map(entry => ({...pick(entry, ['id', ...promptLanguages]), manual: true}));
    if (used.length) manualMaterials[key] = used;

    const archived = [...ids].filter(id => typeof id === 'string').map(id => {
      const archiveKey = archivedManualMaterialKey(key, id);
      const entry = Object.hasOwn(state.archivedManualMaterials ?? {}, archiveKey)
        ? state.archivedManualMaterials[archiveKey] : undefined;
      return entry?.archivedFromLibrary ? pick(entry, ['id', ...promptLanguages]) : undefined;
    }).filter(Boolean);
    if (archived.length) archivedMaterials[key] = archived;
  }
  const owners = images ? retainImageRatingOwners(state, images) : state.imageRatingOwners;
  const ownerProfiles = profilesByCastId(records, profiles);
  const imageRatingOwners = Object.fromEntries(Object.entries(owners ?? {})
    .map(([id, owner]) => [id, copyImageRatingOwner(owner, ownerProfiles.get(id))]));
  return {records, profiles, manualMaterials, archivedMaterials, imageRatingOwners};
}

export function validatePromptBackup(backup) {
  if (!Array.isArray(backup?.records) || !plainRecord(backup.profiles) || !plainRecord(backup.manualMaterials)
    || (backup.archivedMaterials !== undefined && !plainRecord(backup.archivedMaterials))
    || (backup.imageRatingOwners !== undefined && !plainRecord(backup.imageRatingOwners))) fail();
  const profiles = new Map();
  for (const record of backup.records) {
    if (!plainRecord(record) || !validId(record.profileId)) fail();
    const referencedProfileIds = record.variant === undefined
      ? [record.profileId] : [record.profileId, record.parentCast?.profileId];
    for (const profileId of referencedProfileIds.filter(Boolean)) {
      if (!validId(profileId)) fail();
      if (Object.hasOwn(backup.profiles, profileId) && !profiles.has(profileId)) {
        profiles.set(profileId, copyProfile(backup.profiles[profileId]));
      }
    }
  }
  const records = backup.records.map(record => copyRecord(record, profileForRecord(record, profiles),
    profileForRecord(record.parentCast, profiles)));
  const knownRows = backupRows(profiles);
  const rowsById = new Map(knownRows.map(row => [row.id, row]));
  const unavailableRows = new Set(records.flatMap(record => [record, record.parentCast].filter(Boolean)
    .filter(cast => !profiles.has(cast.profileId))
    .flatMap(cast => Object.keys(cast.selection))));
  const manualMaterials = new Map();
  const manualBySlot = {};
  for (const [slot, entries] of Object.entries(backup.manualMaterials)) {
    if ((!rowsById.has(slot) && !unavailableRows.has(slot)) || !Array.isArray(entries)) fail();
    for (const entry of entries) {
      if (!validId(entry?.id) || !entry.id.startsWith('manual-') || typeof entry.zh !== 'string' || !entry.zh.trim()
        || typeof entry.en !== 'string' || entry.zh.length > 240 || entry.en.length > 240
        || (Object.hasOwn(entry, 'ja') && (typeof entry.ja !== 'string' || entry.ja.length > 240))
        || manualMaterials.has(entry.id)) fail();
      const material = {...pick(entry, ['id', ...promptLanguages]), manual: true};
      manualMaterials.set(entry.id, material);
      (manualBySlot[slot] ??= []).push(material);
    }
  }
  const archivedMaterials = new Map();
  const archivedBySlot = {};
  for (const [slot, entries] of Object.entries(backup.archivedMaterials ?? {})) {
    if ((!rowsById.has(slot) && !unavailableRows.has(slot)) || !Array.isArray(entries)) fail();
    for (const entry of entries) {
      const englishRequired = rowsById.has(slot) && rowsById.get(slot).kind !== 'branch';
      if (!validId(entry?.id) || typeof entry.zh !== 'string' || !entry.zh.trim()
        || (englishRequired && (typeof entry.en !== 'string' || !entry.en.trim()))
        || (!englishRequired && entry.en !== undefined && typeof entry.en !== 'string')
        || (Object.hasOwn(entry, 'ja') && typeof entry.ja !== 'string')) fail();
      const key = archivedManualMaterialKey(slot, entry.id);
      if (archivedMaterials.has(key)) fail();
      const material = {...pick(entry, ['id', ...promptLanguages]), manual: true, archivedFromLibrary: true};
      archivedMaterials.set(key, {slot, id: entry.id, material});
      (archivedBySlot[slot] ??= []).push(material);
    }
  }
  for (const [slot, entries] of Object.entries(archivedBySlot)) {
    const materials = manualBySlot[slot] ??= [];
    for (const entry of entries) if (!materials.some(material => material.id === entry.id)) materials.push(entry);
  }
  for (const record of records) {
    for (const cast of [record, record.parentCast].filter(Boolean)) {
      const {selection} = cast;
      const profile = profiles.get(cast.profileId);
      if (!profile) continue;
      const rows = rowsFor(profile);
      if (rows.some(row => !Object.hasOwn(selection, row.id))) fail();
      const available = availableSelection(profile, selection, manualBySlot);
      if (rows.some(row => !Object.hasOwn(available, row.id) || !Object.is(available[row.id], selection[row.id]))
        || compatible(profile, selection, manualBySlot)) fail();
    }
  }
  const ownerProfiles = profilesByCastId(records, profiles);
  const imageRatingOwners = Object.fromEntries(Object.entries(backup.imageRatingOwners ?? {})
    .map(([id, owner]) => {
      const copied = copyImageRatingOwner(owner, ownerProfiles.get(id));
      if (id !== copied.id) fail();
      return [id, copied];
    }));
  return {records, profiles, manualMaterials, archivedMaterials, imageRatingOwners};
}

export function mergePromptBackup(state, backup, limit) {
  const profiles = {...state.profiles};
  const hasDeletionMarkers = hasPromptHistoryDeletionMarkers(state);
  const localHistory = hasDeletionMarkers
    ? state.history.filter(record => !promptHistoryRecordIsDeleted(state, record.id))
    : state.history;
  const existing = new Set(localHistory.map(record => record.id));
  if (state.current && (!hasDeletionMarkers || !promptHistoryRecordIsDeleted(state, state.current.id))) {
    existing.add(state.current.id);
  }
  const localRecords = new Map(localHistory.map(record => [record.id, record]));
  if (state.current && (!hasDeletionMarkers || !promptHistoryRecordIsDeleted(state, state.current.id))) {
    localRecords.set(state.current.id, state.current);
  }
  const incoming = new Set();
  const duplicateImageFeedback = new Map();
  let duplicates = 0;
  for (const record of backup.records) {
    if (existing.has(record.id)) {
      duplicates++;
      if (localRecords.has(record.id)) {
        const feedback = imageFeedbackByResultForRecord(record);
        if (Object.keys(feedback).length) {
          duplicateImageFeedback.set(record.id, mergeImageFeedbackByResult(
            duplicateImageFeedback.get(record.id), feedback));
        }
      }
      continue;
    }
    existing.add(record.id);
    incoming.add(record);
  }
  const history = [...localHistory, ...incoming].sort((a, b) => a.time - b.time);
  const retained = history.slice(Math.max(0, history.length - limit));
  const retainedIncoming = retained.filter(record => incoming.has(record));
  let promptHistoryDeletions = state.promptHistoryDeletions;
  if (hasDeletionMarkers) {
    for (const record of retainedIncoming) {
      if (promptHistoryRecordIsDeleted(state, record.id)) {
        promptHistoryDeletions = markPromptHistoryRestored(promptHistoryDeletions, record.id);
      }
    }
  }
  const remapped = new Map();
  for (const record of retainedIncoming) {
    for (const source of new Set([record.profileId, record.parentCast?.profileId].filter(Boolean))) {
      if (remapped.has(source)) continue;
      const profile = backup.profiles.get(source);
      let destination = source;
      if (!profile) {
        if (Object.hasOwn(profiles, source)) {
          do { destination = 'unavailable-' + crypto.randomUUID(); } while (Object.hasOwn(profiles, destination));
          remapped.set(source, destination);
        }
        continue;
      }
      if (Object.hasOwn(profiles, source)
        && JSON.stringify(copyProfile(profiles[source])) !== JSON.stringify(profile)) destination = 'profile-' + crypto.randomUUID();
      if (!Object.hasOwn(profiles, destination)) Object.defineProperty(profiles, destination, {value: profile, enumerable: true});
      remapped.set(source, destination);
    }
  }
  const archive = {...state.archivedManualMaterials};
  const imageRatingOwners = {...state.imageRatingOwners};
  for (const [id, incoming] of Object.entries(backup.imageRatingOwners ?? {})) {
    const local = imageRatingOwners[id];
    if (!local) {
      imageRatingOwners[id] = incoming;
      continue;
    }
    const batches = mergeImageFeedbackByResult(
      imageFeedbackByResultForRecord(local), imageFeedbackByResultForRecord(incoming));
    imageRatingOwners[id] = {...incoming, ...local,
      ...(Object.keys(batches).length ? {imageFeedbackByResult: batches} : {})};
  }
  for (const [id, incomingFeedback] of duplicateImageFeedback) {
    const owner = imageRatingOwners[id];
    if (!owner) continue;
    const localFeedback = mergeImageFeedbackByResult(imageFeedbackByResultForRecord(localRecords.get(id)),
      imageFeedbackByResultForRecord(owner));
    const batches = mergeImageFeedbackByResult(localFeedback, incomingFeedback);
    imageRatingOwners[id] = {...owner,
      ...(Object.keys(batches).length ? {imageFeedbackByResult: batches} : {})};
  }
  const localMaterials = new Map([...Object.values(archive), ...Object.values(state.manualMaterials).flat()]
    .map(entry => [entry.id, entry]));
  const usedMaterials = new Set(retainedIncoming.flatMap(record => [
    ...selectionValues(record.selection, backup.profiles.get(record.profileId)),
    ...selectionValues(record.parentCast?.selection, backup.profiles.get(record.parentCast?.profileId)),
  ]));
  const remappedMaterials = new Map();
  for (const [id, entry] of backup.manualMaterials) {
    if (!usedMaterials.has(id)) continue;
    const local = localMaterials.get(id);
    if (local?.zh === entry.zh && local.en === entry.en && local.ja === entry.ja) continue;
    const destination = local ? 'manual-' + crypto.randomUUID() : id;
    archive[destination] = {...entry, id: destination};
    if (local) remappedMaterials.set(id, destination);
  }
  const retainedArchivedRefs = new Set(retainedIncoming.flatMap(record => [record, record.parentCast].filter(Boolean)
    .flatMap(cast => selectionEntries(cast.selection, backup.profiles.get(cast.profileId))
      .filter(([, id]) => typeof id === 'string')
      .map(([key, id]) => archivedManualMaterialKey(key, id)))));
  const remappedArchivedMaterials = new Map();
  for (const [sourceKey, archived] of backup.archivedMaterials ?? []) {
    if (!retainedArchivedRefs.has(sourceKey)) continue;
    const {slot, id, material} = archived;
    const local = state.manualMaterials?.[slot]?.find(entry => entry.id === id)
      ?? (Object.hasOwn(archive, sourceKey) ? archive[sourceKey] : undefined)
      ?? (Object.hasOwn(archive, id) && (!archive[id].category || archive[id].category === slot) ? archive[id] : undefined);
    if (local?.zh === material.zh && local.en === material.en && local.ja === material.ja) continue;
    const destination = local ? 'manual-' + crypto.randomUUID() : id;
    const destinationKey = archivedManualMaterialKey(slot, destination);
    archive[destinationKey] = {...material, id: destination, manual: true, archivedFromLibrary: true};
    if (local) remappedArchivedMaterials.set(sourceKey, destination);
  }
  const remapSelection = (selection, profile) => Object.fromEntries(selectionEntries(selection, profile)
    .map(([key, id]) => [key, remappedMaterials.get(id)
      ?? remappedArchivedMaterials.get(archivedManualMaterialKey(key, id)) ?? id]));
  const localImageFeedback = (record, importedFeedback = record.imageFeedbackByResult) => {
    const localRecord = localRecords.get(record.id);
    const ownerFeedback = imageFeedbackByResultForRecord(imageRatingOwners[record.id]);
    return localRecord
      ? mergeImageFeedbackByResult(imageFeedbackByResultForRecord(localRecord), ownerFeedback)
      : mergeImageFeedbackByResult(ownerFeedback, importedFeedback);
  };
  const patchLocalFeedback = record => {
    const importedFeedback = duplicateImageFeedback.get(record.id);
    if (!importedFeedback) return record;
    const batches = mergeImageFeedbackByResult(localImageFeedback(record), importedFeedback);
    return Object.keys(batches).length ? {...record, imageFeedbackByResult: batches} : record;
  };
  const patchedHistory = history.map(record => {
    if (!incoming.has(record)) return patchLocalFeedback(record);
    const sourceProfile = backup.profiles.get(record.profileId);
    const imported = {...record, selection: remapSelection(record.selection, sourceProfile)};
    const profileId = remapped.get(record.profileId);
    if (profileId) {
      imported.profileId = profileId;
      if (sourceProfile) imported.profileVersion = sourceProfile.profileVersion;
    }
    if (record.parentCast) {
      const parentProfileId = remapped.get(record.parentCast.profileId);
      const parentProfile = backup.profiles.get(record.parentCast.profileId);
      imported.parentCast = {...record.parentCast, selection: remapSelection(record.parentCast.selection, parentProfile)};
      if (parentProfileId) {
        imported.parentCast.profileId = parentProfileId;
        if (parentProfile) imported.parentCast.profileVersion = parentProfile.profileVersion;
      }
    }
    if (record.feedback) imported.feedback = {...record.feedback,
      selection: remapSelection(record.feedback.selection, sourceProfile)};
    if (record.feedbackByTarget) imported.feedbackByTarget = Object.fromEntries(Object.entries(record.feedbackByTarget)
      .map(([target, feedback]) => [target, {...feedback, selection: remapSelection(feedback.selection, sourceProfile)}]));
    const importedFeedback = (record.imageFeedbackByResult || record.feedback || record.feedbackByTarget)
      ? Object.fromEntries(Object.entries(imageFeedbackByResultForRecord(imported))
        .map(([resultId, ratings]) => [resultId, Object.fromEntries(Object.entries(ratings)
          .map(([imageIndex, feedback]) => [imageIndex,
            {...feedback, selection: remapSelection(feedback.selection, sourceProfile)}]))]))
      : undefined;
    const batches = localImageFeedback(record, importedFeedback);
    if (Object.keys(batches).length) imported.imageFeedbackByResult = batches;
    return imported;
  });
  const patchedCurrent = state.current ? patchLocalFeedback(state.current) : state.current;
  const patch = trimPromptHistory({...state, current: patchedCurrent, history: patchedHistory,
    profiles, archivedManualMaterials: archive, imageRatingOwners,
    ...(promptHistoryDeletions && {promptHistoryDeletions})}, limit);
  if (hasDeletionMarkers) patch.promptHistoryDeletions = promptHistoryDeletions;
  if (patchedCurrent !== state.current) patch.current = patchedCurrent;
  return {patch, added: retainedIncoming.length, duplicates, skipped: incoming.size - retainedIncoming.length,
    removed: state.history.length - (retained.length - retainedIncoming.length)};
}
