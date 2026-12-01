import {archivedManualMaterialKey} from '../engine/manual-materials.mjs';
import {hasPromptHistoryDeletionMarkers, promptHistoryDeletionMaxAgeMs,
  promptHistoryRecordIsDeleted} from './prompt-history.mjs';

const plainRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.hasOwn(value ?? {}, key);
const clone = value => value === undefined ? undefined : structuredClone(value);
const promptEditLanguages = ['zh', 'en', 'ja'];
export const modelDeletionMarkerMaxAgeMs = promptHistoryDeletionMaxAgeMs;
export const modelDeletionMarkerLimit = 2000;

function mergeDeletionMarker(values) {
  const deletedAt = Math.max(0, ...values.map(value => Number.isSafeInteger(value?.deletedAt) ? value.deletedAt
    : Number.isSafeInteger(value) ? value : 0));
  const restoredAt = Math.max(0, ...values.map(value => Number.isSafeInteger(value?.restoredAt) ? value.restoredAt : 0));
  return deletedAt || restoredAt ? {deletedAt, restoredAt} : null;
}

function mergePromptDeletionMaps(...models) {
  const maps = models.map(model => plainRecord(model?.promptHistoryDeletions) ? model.promptHistoryDeletions : {});
  const ids = new Set(maps.flatMap(map => Object.keys(map)));
  const merged = {};
  for (const id of ids) {
    const marker = mergeDeletionMarker(maps.filter(map => has(map, id)).map(map => map[id]));
    if (marker) Object.defineProperty(merged, id, {value: marker, enumerable: true, writable: true, configurable: true});
  }
  return merged;
}

export function compactModelDeletionMarkers(model, now = Date.now()) {
  const source = model?.promptHistoryDeletions;
  if (!hasPromptHistoryDeletionMarkers(model)) return model;
  const cutoff = now - modelDeletionMarkerMaxAgeMs;
  const entries = Object.entries(source).flatMap(([id, value]) => {
    const current = mergeDeletionMarker([value]);
    if (!current) return [];
    const deletedAt = current.deletedAt >= cutoff ? current.deletedAt : 0;
    const restoredAt = current.restoredAt >= cutoff ? current.restoredAt : 0;
    if (!deletedAt && !restoredAt) return [];
    const marker = {...(deletedAt && {deletedAt}), ...(restoredAt && {restoredAt})};
    const time = Math.max(deletedAt, restoredAt);
    return [[id, marker, time]];
  }).sort((left, right) => left[2] - right[2] || left[0].localeCompare(right[0], 'en'));
  const retained = entries.slice(-modelDeletionMarkerLimit).map(([id, marker]) => [id, marker]);
  const markers = Object.fromEntries(retained);
  if (equal(source, markers)) return model;
  const result = {...model};
  if (retained.length) result.promptHistoryDeletions = markers;
  else delete result.promptHistoryDeletions;
  return result;
}

function applyPromptHistoryDeletions(model, now = Date.now()) {
  if (!hasPromptHistoryDeletionMarkers(model)) return model;
  const compacted = compactModelDeletionMarkers(model, now);
  if (!hasPromptHistoryDeletionMarkers(compacted)) return compacted;
  const history = compacted.history;
  if (!Array.isArray(history)) return compacted;
  const retained = history.filter(record => !promptHistoryRecordIsDeleted(compacted, record?.id, now));
  if (retained.length === history.length) return compacted;
  return {...compacted, history: retained};
}

function mergeModelDeletionRegisters(base, local, latest, result) {
  if (![base, local, latest].some(hasPromptHistoryDeletionMarkers)) return result;
  result.promptHistoryDeletions = mergePromptDeletionMaps(base, local, latest);
  return applyPromptHistoryDeletions(result);
}

function equal(left, right) {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((value, index) => equal(value, right[index]));
  }
  if (!plainRecord(left) || !plainRecord(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && equal(left[key], right[key]));
}

function feedbackWins(left, right) {
  if (!plainRecord(left) || !plainRecord(right)) return false;
  return Object.hasOwn(left, 'rating') && Object.hasOwn(right, 'rating')
    && Number.isFinite(left.time) && Number.isFinite(right.time);
}

function newerFeedback(left, right) {
  if (feedbackWins(left, right)) return clone(left.time >= right.time ? left : right);
  if (!plainRecord(left) || !plainRecord(right)) return clone(left);
  const result = {...left};
  for (const [key, value] of Object.entries(right)) {
    result[key] = has(left, key) ? newerFeedback(left[key], value) : clone(value);
  }
  return result;
}

function mergeChangedValue(base, local, latest) {
  if (equal(base, local)) return clone(latest);
  if (equal(base, latest)) return clone(local);
  if (feedbackWins(local, latest)) return clone(local.time >= latest.time ? local : latest);
  if (!plainRecord(local)) return clone(local);
  const result = plainRecord(latest) ? {...latest} : {};
  for (const key of new Set([...Object.keys(base ?? {}), ...Object.keys(local)])) {
    const hadBase = has(base, key), hasLocal = has(local, key);
    if (hadBase === hasLocal && (!hadBase || equal(base[key], local[key]))) continue;
    if (!hasLocal) {
      delete result[key];
      continue;
    }
    result[key] = mergeChangedValue(base?.[key], local[key], latest?.[key]);
  }
  return result;
}

function mergeRecord(base, local, latest) {
  const result = mergeChangedValue(base, local, latest);
  return mergePromptEditFields(base, local, latest, result);
}

function promptEditState(record, language) {
  const edits = record?.edits ?? {};
  const editTimes = record?.editTimes ?? {};
  return {
    hasValue: has(edits, language), value: edits[language],
    hasTime: Number.isSafeInteger(editTimes[language]) && editTimes[language] > 0, time: editTimes[language],
  };
}

function samePromptEditState(left, right) {
  return left.hasValue === right.hasValue && equal(left.value, right.value)
    && left.hasTime === right.hasTime && (!left.hasTime || left.time === right.time);
}

function writePromptEditState(result, language, state) {
  const edits = {...(result.edits ?? {})};
  const editTimes = {...(result.editTimes ?? {})};
  if (state.hasValue) edits[language] = state.value;
  else delete edits[language];
  if (state.hasTime) editTimes[language] = state.time;
  else delete editTimes[language];
  if (Object.keys(edits).length || has(result, 'edits')) result.edits = edits;
  else delete result.edits;
  if (Object.keys(editTimes).length) result.editTimes = editTimes;
  else delete result.editTimes;
}

function mergePromptEditFields(base, local, latest, result) {
  if (!plainRecord(result)) return result;
  const previous = base ?? {};
  for (const language of promptEditLanguages) {
    const before = promptEditState(previous, language);
    const changed = promptEditState(local, language);
    const stored = promptEditState(latest, language);
    if (samePromptEditState(before, changed)) continue;
    if (!changed.hasTime && !stored.hasTime) continue;

    let useLocal;
    if (changed.hasTime && stored.hasTime) useLocal = changed.time > stored.time;
    else if (changed.hasTime) useLocal = true;
    else useLocal = false;

    writePromptEditState(result, language, useLocal ? changed : stored);
  }
  return result;
}

function keyedMap(base = {}, local = {}, latest = {}, mergeValue = mergeChangedValue) {
  const result = {...latest};
  for (const key of Object.keys(base)) {
    if (!has(local, key)) {
      delete result[key];
      continue;
    }
    if (!equal(base[key], local[key])) {
      result[key] = has(latest, key)
        ? mergeValue(base[key], local[key], latest[key])
        : clone(local[key]);
    }
  }
  for (const key of Object.keys(local)) {
    if (!has(base, key)) result[key] = has(latest, key)
      ? mergeValue(undefined, local[key], latest[key])
      : clone(local[key]);
  }
  return result;
}

function mergeHistory(base = [], local = [], latest = [], promptHistoryDeletions) {
  if (hasPromptHistoryDeletionMarkers({promptHistoryDeletions})) {
    const validRecords = records => Array.isArray(records)
      ? records.filter(record => plainRecord(record) && typeof record.id === 'string') : [];
    const merged = mergeHistory(validRecords(base), validRecords(local), validRecords(latest));
    const visible = merged.filter(record => !promptHistoryRecordIsDeleted({promptHistoryDeletions}, record.id));
    const malformed = Array.isArray(latest)
      ? latest.filter(record => !plainRecord(record) || typeof record.id !== 'string') : [];
    return [...visible, ...malformed].sort((left, right) => (left?.time ?? 0) - (right?.time ?? 0));
  }
  const baseById = new Map(base.map(record => [record.id, record]));
  const localById = new Map(local.map(record => [record.id, record]));
  const latestById = new Map(latest.map(record => [record.id, record]));
  for (const [id, previous] of baseById) {
    if (!localById.has(id)) {
      latestById.delete(id);
      continue;
    }
    const changed = localById.get(id);
    if (latestById.has(id) && !equal(previous, changed)) {
      latestById.set(id, mergeRecord(previous, changed, latestById.get(id)));
    } else if (!latestById.has(id) && !equal(previous, changed)) latestById.set(id, clone(changed));
  }
  for (const [id, record] of localById) {
    if (!baseById.has(id)) latestById.set(id, latestById.has(id)
      ? newerFeedback(record, latestById.get(id)) : clone(record));
  }
  return [...latestById.values()].sort((left, right) => (left.time ?? 0) - (right.time ?? 0));
}

function mergeManualMaterials(base = {}, local = {}, latest = {}) {
  const result = {...latest};
  for (const slot of new Set([...Object.keys(base), ...Object.keys(local)])) {
    const oldEntries = base[slot] ?? [];
    const localEntries = local[slot] ?? [];
    const latestEntries = latest[slot] ?? [];
    const merged = keyedMap(
      Object.fromEntries(oldEntries.map(entry => [entry.id, entry])),
      Object.fromEntries(localEntries.map(entry => [entry.id, entry])),
      Object.fromEntries(latestEntries.map(entry => [entry.id, entry])),
    );
    if (Object.keys(merged).length) result[slot] = Object.values(merged);
    else delete result[slot];
  }
  return result;
}

function mergeSetChanges(base = [], local = [], latest = []) {
  const oldValues = new Set(base), localValues = new Set(local), latestValues = new Set(latest);
  for (const value of new Set([...oldValues, ...localValues])) {
    if (oldValues.has(value) === localValues.has(value)) continue;
    if (localValues.has(value)) latestValues.add(value);
    else latestValues.delete(value);
  }
  return [...latestValues];
}

export function mergeModelChanges(base, local, latest) {
  const result = plainRecord(latest) ? clone(latest) : {};
  const previous = plainRecord(base) ? base : {};
  const changed = plainRecord(local) ? local : {};
  const hasDeletionMarkers = [previous, changed, latest].some(hasPromptHistoryDeletionMarkers);
  const promptHistoryDeletions = hasDeletionMarkers
    ? mergePromptDeletionMaps(previous, changed, latest) : undefined;
  for (const key of new Set([...Object.keys(previous), ...Object.keys(changed)])) {
    if (['storageRevision', 'storageWriter'].includes(key)) continue;
    const hadBase = has(previous, key), hasLocal = has(changed, key);
    if (hadBase === hasLocal && (!hadBase || equal(previous[key], changed[key]))) continue;
    if (!hasLocal) {
      delete result[key];
      continue;
    }
    if (key === 'history') result.history = mergeHistory(previous.history, changed.history,
      latest?.history, hasDeletionMarkers ? promptHistoryDeletions : undefined);
    else if (key === 'profiles' || key === 'archivedManualMaterials' || key === 'imageRatingOwners') {
      result[key] = keyedMap(previous[key], changed[key], latest?.[key], mergeRecord);
    } else if (key === 'manualMaterials') {
      result.manualMaterials = mergeManualMaterials(previous.manualMaterials, changed.manualMaterials, latest?.manualMaterials);
    } else if (key === 'locks') {
      result.locks = mergeSetChanges(previous.locks, changed.locks, latest?.locks);
    } else if (key === 'current') {
      if (changed[key]?.id !== previous[key]?.id) result.current = clone(changed[key]);
      else if (latest?.[key]?.id === previous[key]?.id) {
        const record = mergeRecord(previous[key], changed[key], latest[key]);
        const historyRecord = result.history?.find(entry => hasDeletionMarkers
          ? entry?.id === record?.id : entry.id === record?.id);
        result.current = historyRecord ?? record;
      }
    } else {
      result[key] = mergeChangedValue(previous[key], changed[key], latest?.[key]);
    }
  }
  const currentIsInHistory = result.current && result.history?.some(record => hasDeletionMarkers
    ? record?.id === result.current.id : record.id === result.current.id);
  if (currentIsInHistory) {
    result.current = result.history.find(record => hasDeletionMarkers
      ? record?.id === result.current.id : record.id === result.current.id);
  }
  const cleaned = hasDeletionMarkers ? mergeModelDeletionRegisters(previous, changed, latest, result) : result;
  const sources = [previous, changed, latest];
  const missingHistoryProfiles = missingHistoryProfilesAfterMerge(latest, cleaned, changed, previous, hasDeletionMarkers);
  retainReferencedArtifacts(cleaned, sources, missingHistoryProfiles);
  return cleaned;
}

function unionKeyedRecords(primary = {}, secondary = {}, mergeValue = value => clone(value)) {
  const result = {...primary};
  for (const [key, value] of Object.entries(secondary)) {
    result[key] = has(primary, key) ? mergeValue(primary[key], value) : clone(value);
  }
  return result;
}

function preferenceRevisions(model) {
  return plainRecord(model?.prefsRevisionByKey) ? model.prefsRevisionByKey : {};
}

function validPreferenceRevision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// A writer can carry a stale value for a preference that it did not change.
// Use each key's change revision when recovering from a same-revision collision.
function mergePreferences(primary, secondary) {
  const primaryPrefs = plainRecord(primary?.prefs) ? primary.prefs : {};
  const secondaryPrefs = plainRecord(secondary?.prefs) ? secondary.prefs : {};
  const primaryRevisions = preferenceRevisions(primary);
  const secondaryRevisions = preferenceRevisions(secondary);
  const keys = new Set([
    ...Object.keys(primaryPrefs), ...Object.keys(secondaryPrefs),
    ...Object.keys(primaryRevisions), ...Object.keys(secondaryRevisions),
  ]);
  const prefs = {};
  const prefsRevisionByKey = {};

  for (const key of keys) {
    const primaryRevision = validPreferenceRevision(primaryRevisions[key]);
    const secondaryRevision = validPreferenceRevision(secondaryRevisions[key]);
    const secondaryHasNewerValue = secondaryRevision !== null
      && (primaryRevision === null || secondaryRevision > primaryRevision);
    const onlySecondaryHasUnversionedValue = primaryRevision === null && secondaryRevision === null
      && !has(primaryPrefs, key) && has(secondaryPrefs, key);
    const useSecondary = secondaryHasNewerValue || onlySecondaryHasUnversionedValue;

    const sourcePrefs = useSecondary ? secondaryPrefs : primaryPrefs;
    if (has(sourcePrefs, key)) prefs[key] = clone(sourcePrefs[key]);
    const revision = useSecondary ? secondaryRevision : primaryRevision;
    if (revision !== null) prefsRevisionByKey[key] = revision;
  }

  return {prefs, prefsRevisionByKey};
}

function recordPreferenceChanges(model, previous) {
  const basePrefs = plainRecord(previous?.prefs) ? previous.prefs : {};
  const localPrefs = plainRecord(model.prefs) ? model.prefs : {};
  const revisions = {...preferenceRevisions(model)};
  const keys = new Set([...Object.keys(basePrefs), ...Object.keys(localPrefs)]);
  for (const key of keys) {
    if (has(basePrefs, key) === has(localPrefs, key)
      && (!has(basePrefs, key) || equal(basePrefs[key], localPrefs[key]))) continue;
    // A removed preference still needs a revision so it cannot reappear after a collision.
    revisions[key] = model.storageRevision;
  }
  if (Object.keys(revisions).length) model.prefsRevisionByKey = revisions;
  else delete model.prefsRevisionByKey;
}

function unionHistory(primary = [], secondary = [], combineFeedback = false, promptHistoryDeletions) {
  if (hasPromptHistoryDeletionMarkers({promptHistoryDeletions})) {
    const validRecords = records => Array.isArray(records)
      ? records.filter(record => plainRecord(record) && typeof record.id === 'string') : [];
    const merged = unionHistory(validRecords(primary), validRecords(secondary), combineFeedback);
    const visible = merged.filter(record => !promptHistoryRecordIsDeleted({promptHistoryDeletions}, record.id));
    const malformed = Array.isArray(primary)
      ? primary.filter(record => !plainRecord(record) || typeof record.id !== 'string') : [];
    return [...visible, ...malformed].sort((left, right) => (left?.time ?? 0) - (right?.time ?? 0));
  }
  const records = new Map(primary.map(record => [record.id, clone(record)]));
  for (const record of secondary) {
    if (!records.has(record.id)) records.set(record.id, clone(record));
    else if (combineFeedback) records.set(record.id, mergeCommittedRecord(records.get(record.id), record));
  }
  return [...records.values()].sort((left, right) => (left.time ?? 0) - (right.time ?? 0));
}

function unionManualMaterials(primary = {}, secondary = {}) {
  const result = {...primary};
  for (const [slot, entries] of Object.entries(secondary)) {
    const byId = new Map((result[slot] ?? []).map(entry => [entry.id, entry]));
    for (const entry of entries) if (!byId.has(entry.id)) byId.set(entry.id, clone(entry));
    result[slot] = [...byId.values()];
  }
  return result;
}

export function mergeCommittedModels(primary, secondary, {combineConcurrent = false} = {}) {
  const primaryRevision = primary?.storageRevision ?? 0;
  const secondaryRevision = secondary?.storageRevision ?? 0;
  const latest = primaryRevision >= secondaryRevision ? primary : secondary;
  const older = latest === primary ? secondary : primary;
  const mergeConcurrent = combineConcurrent || (primaryRevision === secondaryRevision
    && primary?.storageWriter && secondary?.storageWriter && primary.storageWriter !== secondary.storageWriter);
  const hasDeletionMarkers = [primary, secondary].some(hasPromptHistoryDeletionMarkers);
  const promptHistoryDeletions = hasDeletionMarkers ? mergePromptDeletionMaps(primary, secondary) : undefined;
  const result = {...clone(older ?? {}), ...clone(latest ?? {})};
  if (mergeConcurrent) {
    const mergedPreferences = mergePreferences(latest, older);
    result.prefs = mergedPreferences.prefs;
    if (Object.keys(mergedPreferences.prefsRevisionByKey).length) {
      result.prefsRevisionByKey = mergedPreferences.prefsRevisionByKey;
    } else delete result.prefsRevisionByKey;
  }
  result.history = mergeConcurrent
    ? unionHistory(latest?.history, older?.history, true, promptHistoryDeletions)
    : clone(latest?.history ?? []);
  result.profiles = mergeConcurrent ? unionKeyedRecords(latest?.profiles, older?.profiles) : clone(latest?.profiles ?? {});
  result.archivedManualMaterials = mergeConcurrent
    ? unionKeyedRecords(latest?.archivedManualMaterials, older?.archivedManualMaterials)
    : clone(latest?.archivedManualMaterials ?? {});
  result.imageRatingOwners = mergeConcurrent
    ? unionKeyedRecords(latest?.imageRatingOwners, older?.imageRatingOwners, mergeCommittedRecord)
    : clone(latest?.imageRatingOwners ?? {});
  result.manualMaterials = mergeConcurrent
    ? unionManualMaterials(latest?.manualMaterials, older?.manualMaterials)
    : clone(latest?.manualMaterials ?? {});
  result.storageRevision = latest?.storageRevision ?? 0;
  result.storageWriter = latest?.storageWriter ?? '';
  const currentRecord = result.current && result.history?.find(record => hasDeletionMarkers
    ? record?.id === result.current.id : record.id === result.current.id);
  if (currentRecord) {
    result.current = currentRecord;
  }
  const cleaned = mergeModelDeletionRegisters(older, latest, latest, result);
  const sources = [latest, older];
  const missingHistoryProfiles = missingHistoryProfilesAfterMerge(latest, cleaned,
    mergeConcurrent ? older : null, latest, hasDeletionMarkers);
  retainReferencedArtifacts(cleaned, sources, missingHistoryProfiles);
  return cleaned;
}

function mergeCommittedRecord(primary, secondary) {
  const result = {...clone(secondary), ...clone(primary)};
  for (const key of ['feedback', 'feedbackByTarget', 'imageFeedbackByResult']) {
    if (has(primary, key) && has(secondary, key)) result[key] = newerFeedback(primary[key], secondary[key]);
    else if (has(secondary, key) && !has(primary, key)) result[key] = clone(secondary[key]);
  }
  return mergePromptEditFields({}, secondary, primary, result);
}

function protectedProfileIds(model, tolerateMalformed = false) {
  const used = new Set([model.library, model.active].filter(Boolean));
  if (model.current?.profileId) used.add(model.current.profileId);
  if (model.current?.parentCast?.profileId) used.add(model.current.parentCast.profileId);
  for (const record of model.history ?? []) {
    if (tolerateMalformed && !plainRecord(record)) continue;
    if (record.parentCast?.profileId) used.add(record.parentCast.profileId);
  }
  return used;
}

function missingHistoryProfilesAfterMerge(authoritative, result, local, base, tolerateMalformed = false) {
  // Only genuinely new local records with a copy may bring a pruned profile back.
  const usableHistory = records => tolerateMalformed
    ? (records ?? []).filter(record => plainRecord(record)) : records ?? [];
  const knownRecords = new Set(usableHistory(base?.history).map(record => record.id));
  const localProfiles = new Set(usableHistory(local?.history)
    .filter(record => !knownRecords.has(record.id) && has(local.profiles, record.profileId))
    .map(record => record.profileId));
  const protectedIds = protectedProfileIds(result, tolerateMalformed);
  const missing = new Set();
  for (const record of usableHistory(authoritative?.history)) {
    const id = record.profileId;
    if (!id || has(authoritative.profiles, id) || protectedIds.has(id) || localProfiles.has(id)) continue;
    missing.add(id);
  }
  for (const id of missing) delete result.profiles?.[id];
  return missing;
}

function retainReferencedArtifacts(model, sources, excludedProfileIds = new Set()) {
  const records = [model.current, ...(model.history ?? [])].filter(Boolean);
  const profileIds = new Set([model.library, model.active].filter(Boolean));
  const materialRefs = new Map();
  for (const record of records) {
    for (const cast of [record, record.parentCast].filter(Boolean)) {
      if (cast.profileId) profileIds.add(cast.profileId);
      for (const [key, id] of Object.entries(cast.selection ?? {})) {
        if (typeof id === 'string') materialRefs.set(archivedManualMaterialKey(key, id), {key, id});
      }
    }
  }
  model.profiles ??= {};
  model.archivedManualMaterials ??= {};
  for (const id of profileIds) {
    if (excludedProfileIds.has(id) || has(model.profiles, id)) continue;
    for (const source of sources) if (has(source?.profiles, id)) {
      model.profiles[id] = clone(source.profiles[id]);
      break;
    }
  }
  for (const [archiveKey, {key, id}] of materialRefs) {
    if ((model.manualMaterials?.[key] ?? []).some(entry => entry.id === id)) continue;
    if (has(model.archivedManualMaterials, archiveKey)) continue;
    const legacy = has(model.archivedManualMaterials, id) ? model.archivedManualMaterials[id] : undefined;
    if (legacy && (!legacy.category || legacy.category === key)) continue;
    for (const source of sources) {
      if (has(source?.archivedManualMaterials, archiveKey)) {
        const entry = source.archivedManualMaterials[archiveKey];
        const destination = entry?.archivedFromLibrary ? archiveKey : id;
        model.archivedManualMaterials[destination] = clone(entry);
        break;
      }
      const legacyEntry = has(source?.archivedManualMaterials, id) ? source.archivedManualMaterials[id] : undefined;
      if (legacyEntry && (!legacyEntry.category || legacyEntry.category === key)) {
        model.archivedManualMaterials[id] = clone(legacyEntry);
        break;
      }
      const entry = (source?.manualMaterials?.[key] ?? []).find(item => item.id === id);
      if (entry) {
        model.archivedManualMaterials[id] = clone(entry);
        break;
      }
    }
  }
}

function parseStoredModel(storage, key) {
  const serialized = storage.getItem(key);
  if (serialized === null) return {serialized, model: {}, valid: false};
  try {
    const parsed = JSON.parse(serialized);
    const valid = plainRecord(parsed);
    return {serialized, model: valid ? applyPromptHistoryDeletions(parsed) : {}, valid};
  } catch {
    return {serialized, model: {}, valid: false};
  }
}

function serializeBoundedModel(model, serialize) {
  const bounded = applyPromptHistoryDeletions(model);
  const serialized = serialize(bounded);
  if (typeof serialized !== 'string') throw new TypeError('Model serializer must return a string');
  return {model: bounded, serialized};
}

export function validateModelProfiles(model, validateProfile) {
  if (typeof validateProfile !== 'function') return model;
  if (!plainRecord(model?.profiles)) throw new TypeError('Stored model has no profile collection');
  for (const profile of Object.values(model.profiles)) validateProfile(profile);
  return model;
}

export function readStoredModel(storage, key) {
  try { return parseStoredModel(storage, key).model; }
  catch { return {}; }
}

export function createModelRevisionWriter(initial, save) {
  let committed = initial;
  let pending = null;
  function acknowledge(saved) {
    committed = saved;
    pending = null;
  }
  return {
    get committed() { return committed; },
    rebase(latest) {
      return pending ? mergeModelChanges(committed, pending, latest) : latest;
    },
    acknowledge,
    async write(previous, next) {
      const base = pending ?? committed;
      const desired = previous === base ? next : mergeModelChanges(previous, next, base);
      try {
        const saved = await save(committed, desired);
        acknowledge(saved);
        return saved;
      } catch (error) {
        pending = desired;
        throw error;
      }
    },
  };
}

export async function writeModelRevision({storage, key, base, local, locks, writerId, afterMerge,
  serialize = JSON.stringify, validateProfile, retries = 5}) {
  const write = async () => {
    for (let attempt = 0; attempt < retries; attempt++) {
      const parsed = parseStoredModel(storage, key);
      const latest = parsed.valid ? parsed.model : base?.schemaVersion === 1 ? base : {};
      const concurrent = base?.storageRevision === latest?.storageRevision
        &&base?.storageWriter&&latest?.storageWriter&&base.storageWriter!==latest.storageWriter;
      const current = concurrent ? mergeCommittedModels(latest, base, {combineConcurrent: true}) : latest;
      const merged = mergeModelChanges(base, local, current);
      if (afterMerge) Object.assign(merged, afterMerge(merged));
      validateModelProfiles(merged, validateProfile);
      merged.storageRevision = Math.max(base?.storageRevision ?? 0, local?.storageRevision ?? 0,
        latest?.storageRevision ?? 0) + 1;
      recordPreferenceChanges(merged, current);
      merged.storageWriter = writerId;
      const persisted = serializeBoundedModel(merged, serialize);
      storage.setItem(key, persisted.serialized);
      if (storage.getItem(key) === persisted.serialized) return persisted.model;
    }
    throw new Error('Concurrent storage writes did not settle');
  };
  if (locks?.request) return locks.request(`moonlight-model:${key}`, {mode: 'exclusive'}, write);
  return write();
}

export async function mutateModelRevision({storage, key, locks, writerId, knownModel, afterMerge, mutate,
  serialize = JSON.stringify, validateProfile, retries = 5}) {
  const write = async () => {
    for (let attempt = 0; attempt < retries; attempt++) {
      const parsed = parseStoredModel(storage, key);
      const latest = parsed.valid ? parsed.model : knownModel?.schemaVersion === 1 ? knownModel : {};
      const concurrent = knownModel?.storageRevision === latest?.storageRevision
        &&knownModel?.storageWriter&&latest?.storageWriter&&knownModel.storageWriter!==latest.storageWriter;
      const current = concurrent ? mergeCommittedModels(latest, knownModel, {combineConcurrent: true}) : latest;
      const mutation = mutate(clone(current));
      if (!plainRecord(mutation?.model)) throw new TypeError('Model mutation must return a model');
      if (mutation.skipWrite === true) return {model: latest, result: mutation.result, committed: false};
      const next = mutation.commit === false ? clone(concurrent ? current : latest) : mutation.model;
      if (afterMerge) Object.assign(next, afterMerge(next));
      if (mutation.commit === false && !concurrent && sameStoredModel(next, latest)) {
        return {model: latest, result: mutation.result, committed: false};
      }
      validateModelProfiles(next, validateProfile);
      next.storageRevision = (latest.storageRevision ?? 0) + 1;
      recordPreferenceChanges(next, current);
      next.storageWriter = writerId;
      const persisted = serializeBoundedModel(next, serialize);
      storage.setItem(key, persisted.serialized);
      if (storage.getItem(key) === persisted.serialized) {
        return {model: persisted.model, result: mutation.result, committed: true};
      }
    }
    throw new Error('Concurrent storage writes did not settle');
  };
  if (locks?.request) return locks.request(`moonlight-model:${key}`, {mode: 'exclusive'}, write);
  return write();
}

export function sameStoredModel(left, right) {
  return equal(left, right);
}
