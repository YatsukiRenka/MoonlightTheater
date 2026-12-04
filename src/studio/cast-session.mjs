import {appendGeneratedCast, feedbackForTarget, hasGeneratedPrompt, hasPromptHistoryDeletionMarkers,
  promptHistoryRecordIsDeleted, withFeedbackForTarget} from '../history/prompt-history.mjs';
import {compatible, generate, localizedText, materialChoices, pool, reconcileRowEdit, renderPrompt, rerollCastRow, rowFor, rowsFor} from '../engine/engine.mjs';
import {deriveCast, isFixedCastPreset} from '../engine/ephemeris.mjs';
import {lang, t} from '../ui/i18n.mjs';
import {archivedManualMaterialKey} from '../engine/manual-materials.mjs';
import {carrySelectionWithOrigins, migrateChibiSelection} from '../engine/selection-migration.mjs';

const castChanges = new Set(['roll', 'reroll', 'edit', 'ai-fill', 'unlock-all', 'history-restore']);
export const castUndoLimit = 32;
const drawHistoryLimit = 50;
const designRatings = new Set(['喜欢', '一般', '不喜欢']);

export function castChange(state, cast, editing = false) {
  const availableHistory = hasPromptHistoryDeletionMarkers(state)
    ? state.history.filter(record => !promptHistoryRecordIsDeleted(state, record?.id)) : state.history;
  const generated = editing && hasGeneratedPrompt(state.current);
  const lineage = generated ? deriveCast(state.current, availableHistory) : {};
  const current = {...cast, generated, ...lineage};
  const history = generated ? appendGeneratedCast(availableHistory, state.current, state.promptHistoryDeletions) : availableHistory;
  return {current, history: appendGeneratedCast(history, current, state.promptHistoryDeletions)};
}

export function markCurrentCastGenerated(state, prompt, time) {
  const current = {...state.current, time, prompt, generated: true};
  return {
    current,
    history: appendGeneratedCast(state.history, current, state.promptHistoryDeletions),
  };
}

export function prepareLockedPrompt(state, locked, generate, time) {
  if (!locked || !state.current || hasGeneratedPrompt(state.current)) return null;
  return markCurrentCastGenerated(state, generate(state.current), time);
}

export function saveCastDesignFeedback(state, record, feedback) {
  const updated = withFeedbackForTarget(record, 'design', feedback);
  const deleted = promptHistoryRecordIsDeleted(state, record.id);
  const availableHistory = hasPromptHistoryDeletionMarkers(state)
    ? state.history.filter(entry => !promptHistoryRecordIsDeleted(state, entry?.id)) : state.history;
  if (availableHistory.length !== state.history.length) state.history = availableHistory;
  const index = deleted ? -1 : state.history.findIndex(entry => entry.id === record.id);
  if (index >= 0) state.history[index] = updated;
  if (state.current?.id === record.id) {
    state.current = updated;
    state.history = appendGeneratedCast(state.history, updated, state.promptHistoryDeletions);
  } else if (index < 0) return false;
  return true;
}

export function ratePromptHistorySelection(state, ids, rating, now = Date.now()) {
  if (rating != null && !designRatings.has(rating)) return false;
  const selected = new Set(ids);
  let changed = false;
  for (const id of selected) {
    const saved = state.history.find(entry => entry?.id === id
      && !promptHistoryRecordIsDeleted(state, entry.id));
    if (!saved) continue;
    const record = state.current?.id === id ? state.current : saved;
    const previous = feedbackForTarget(record, 'design');
    if ((previous?.rating ?? null) === rating) continue;
    const feedback = rating == null ? null : {
      rating, target: 'design', note: previous?.note ?? '', time: now,
      selection: {...(record.selection ?? {})},
    };
    changed = saveCastDesignFeedback(state, record, feedback) || changed;
  }
  return changed;
}

export function castRowsDiffer(source, target, {ignoreNewFixedPresets = false} = {}) {
  const sourceRows = rowsFor(source, 'studio');
  let targetRows = rowsFor(target, 'studio');
  if (ignoreNewFixedPresets) {
    targetRows = targetRows.filter(row => !isFixedCastPreset(row) || sourceRows.some(previous => previous.id === row.id));
  }
  return sourceRows.length !== targetRows.length || sourceRows.some((row, index) => {
    const other = targetRows[index];
    return row.id !== other.id || row.kind !== other.kind || row.source !== other.source;
  });
}

export function castEditAdjustment(profile, redrawn, language = lang) {
  if (!redrawn.length) return '';
  const labels = redrawn.map(key => localizedText(rowFor(profile, key).label, language));
  return t('{labels}已随之调整。', {
    count: labels.length,
    labels: new Intl.ListFormat(language).format(labels),
  }, language);
}

function requireCompatibleEdit(edit) {
  if (edit?.issue) {
    throw Object.assign(Error(t('{message}，请调整或解锁相关项。', {message: edit.issue.message}, 'zh')), {
      castEditIssue: edit.issue,
    });
  }
  return edit?.selection ? edit : null;
}

export function prepareCastRowEdit(profile, selection, {random, ...options}) {
  const {rowId, value, manual} = options;
  if (!random) {
    const row = rowFor(profile, rowId);
    if (!(value === null && row?.probability)
        && !materialChoices(profile, rowId, selection, manual).some(entry => entry.id === value)) return null;
  }
  const edit = random ? rerollCastRow(profile, selection, options) : reconcileRowEdit(profile, selection, options);
  return requireCompatibleEdit(edit);
}

export function carryCastSlots(state, source, target, manual = state.manualMaterials, selection = state.current.selection, edit) {
  const archive = state.archivedManualMaterials;
  const keys = rowsFor(target, 'draw').map(row => row.id).filter(key => isCastSlotLocked(state, key)
    || !findArchivedMaterial(archive, key, selection[key])?.archivedFromLibrary);
  const effectiveManual = withArchivedManualMaterials(manual, archive, selection, keys, target);
  const migratedSelection = migrateChibiSelection(source, target, selection);
  let {selection: carried, origins} = carrySelectionWithOrigins(migratedSelection, source, target, effectiveManual);
  if (migratedSelection !== selection) {
    carried.style = migratedSelection.style;
    carried.proportion = migratedSelection.proportion;
    origins.set('proportion', 'style');
  } else if (!Object.hasOwn(selection, 'proportion')) {
    const proportion = availableStandardProportion(target, carried);
    if (proportion !== undefined) carried.proportion = proportion;
  }
  // When editing Proportions, check the requested value against the existing locks.
  if (typeof edit?.proportion === 'string') carried.proportion = edit.proportion;
  carried = withFixedCastPresets(state, target, carried);
  const isCarriedLock = id => isFixedCastPreset(rowFor(target, id))
    || (origins.has(id) && isCastSlotLocked(state, origins.get(id)));
  let adjusted = [];
  if (edit?.origin !== undefined) {
    const editedRows = [...origins].filter(([, origin]) => origin === edit.origin).map(([id]) => id);
    const [rowId, ...otherEditedRows] = editedRows;
    if (rowId !== undefined) {
      const lockedRows = [...otherEditedRows, ...Object.keys(carried).filter(isCarriedLock)];
      const result = requireCompatibleEdit(reconcileRowEdit(target, carried, {
        rowId, value: carried[rowId], lockedRows, manual: effectiveManual, seed: edit.seed, exploration: edit.exploration,
      }));
      carried = result.selection;
      adjusted = result.redrawn;
    }
  }
  const selectionForTarget = Object.create(null);
  const locks = [];
  const kept = new Set();
  const rejected = new Set();
  const carryPriority = id => isFixedCastPreset(rowFor(target, id)) ? 2
    : origins.has(id) && isCastSlotLocked(state, origins.get(id)) ? 1 : 0;
  // A newer rule may reject a combination that was valid in the old library. Keep locks first,
  // then the other compatible values in draw order, so only the rejected rows are redrawn.
  const ordered = rowsFor(target, 'draw').filter(row => Object.hasOwn(carried, row.id));
  ordered.sort((a, b) => carryPriority(b.id) - carryPriority(a.id));
  for (const {id} of ordered) {
    const origin = origins.get(id);
    if (compatible(target, {...selectionForTarget, [id]: carried[id]}, effectiveManual)) {
      if (origin !== undefined) rejected.add(origin);
      origins.delete(id);
      continue;
    }
    selectionForTarget[id] = carried[id];
    if (origin !== undefined) kept.add(origin);
    if (isCarriedLock(id)) locks.push(id);
  }
  const redrawn = rowsFor(source, 'studio')
    .filter(({id}) => Object.hasOwn(selection, id) && (!kept.has(id) || rejected.has(id))).map(({id}) => id);
  const conflictingLocks = [...rejected].filter(id => isCastSlotLocked(state, id, source));
  return {selection: {...selectionForTarget}, origins, locks, conflictingLocks, redrawn, adjusted, manual: effectiveManual};
}

export function applyCarriedLocks(state, locks, selection, profile = state.profiles?.[state.library]) {
  const presetIds = new Set(profile ? rowsFor(profile, 'draw').filter(isFixedCastPreset).map(row => row.id) : []);
  state.locks = locks.filter(key => key !== 'branch' && key !== 'style' && !presetIds.has(key));
  state.prefs.branch = locks.includes('branch') ? selection.branch : '';
  if (Object.hasOwn(selection, 'style')) state.prefs.style = selection.style;
  if (locks.includes('style')) delete state.prefs.styleAuto;
  else state.prefs.styleAuto = true;
  for (const id of presetIds) {
    if (Object.hasOwn(selection, id)) state.prefs[id] = selection[id];
  }
}

export function editCastRecord(profile, profileId, selection, manual, {id, seed, language, time}) {
  const prompt = Object.fromEntries(['zh', 'en', 'ja'].map(lang => [lang, renderPrompt(profile, selection, lang, manual)]));
  return {id, time, seed, algorithmVersion: 1, profileVersion: profile.profileVersion, profileId,
    selection: {...selection}, prompt, edits: {}, language};
}

export function migrateCurrentCast(state, source, target, profileId, manual, {preserveChibiLocks = false, ...metadata}) {
  const previous = state.current;
  const carried = carryCastSlots(state, source, target, manual);
  if (preserveChibiLocks && carried.conflictingLocks.length
      && migrateChibiSelection(source, target, previous.selection) !== previous.selection) return null;
  const {selection} = generate(target, previous.seed, {fixed: carried.selection, manual: carried.manual, exploration: state.prefs.exploration});
  const current = editCastRecord(target, profileId, selection, carried.manual, {...metadata, seed: previous.seed});
  // A library-only change gets its own record ID but does not advance the catalogue number.
  current.generated = hasGeneratedPrompt(previous);
  for (const key of ['variant', 'variantCount', 'parentCast']) {
    if (Object.hasOwn(previous, key)) current[key] = previous[key];
  }
  const locks = carried.locks.filter(key => !isFixedCastPreset(rowFor(target, key)));
  return {current, locks, redrawn: carried.redrawn};
}

export function createPromptGeneration({getState, generate, onGenerated, onOpen, onBusy, onError, now = Date.now}) {
  let busy = false;
  return async function generateCurrentPrompt() {
    if (busy) return;
    const cast = getState().current;
    if (!cast) return;
    onError(null);
    if (hasGeneratedPrompt(cast)) {
      onOpen();
      return;
    }
    busy = true;
    onBusy(true);
    try {
      const prompt = await generate(cast);
      const state = getState();
      if (state.current?.id !== cast.id) return;
      if (!hasGeneratedPrompt(state.current)) {
        onGenerated(markCurrentCastGenerated(state, prompt, now()));
      }
      onOpen();
    } catch (error) {
      if (getState().current?.id === cast.id) onError(error);
    } finally {
      busy = false;
      onBusy(false);
    }
  };
}

export function undoShortcut(platform) {
  return /Mac/i.test(platform) ? 'Command+Z' : 'Ctrl+Z';
}

export function canRollCast(keys, isLocked) {
  return keys.some(key => !isLocked(key));
}

function castProfile(state) {
  return state.profiles?.[state.current?.profileId] ?? state.profiles?.[state.library];
}

export function isCastSlotLocked(state, key, profile = castProfile(state)) {
  if (key === 'branch') return Boolean(state.prefs.branch);
  if (key === 'style') return !state.prefs.styleAuto;
  if (profile && isFixedCastPreset(rowFor(profile, key))) return true;
  return state.locks.includes(key);
}

export function castLocksChanged(keys, previous, next) {
  return keys.some(key => isCastSlotLocked(previous, key) !== isCastSlotLocked(next, key));
}

export function setCastLock(state, key, locked, selection = state.current?.selection) {
  if (key === 'branch') {
    state.prefs.branch = locked ? selection.branch : '';
  } else if (key === 'style') {
    if (locked) {
      state.prefs.style = selection.style;
      delete state.prefs.styleAuto;
    } else state.prefs.styleAuto = true;
  } else {
    const profile = castProfile(state);
    if (profile && isFixedCastPreset(rowFor(profile, key))) {
      if (locked && selection && Object.hasOwn(selection, key)) state.prefs[key] = selection[key];
      return;
    }
    state.locks = locked ? [...new Set([...state.locks, key])] : state.locks.filter(item => item !== key);
  }
}

export function archivedMaterialKey(key, id) {
  return archivedManualMaterialKey(key, id);
}

export function findArchivedMaterial(archive, key, id) {
  if (!archive) return undefined;
  const scopedKey = archivedMaterialKey(key, id);
  const scoped = Object.hasOwn(archive, scopedKey) ? archive[scopedKey] : undefined;
  if (scoped) return scoped;
  const legacy = Object.hasOwn(archive, id) ? archive[id] : undefined;
  return legacy && (!legacy.category || legacy.category === key) ? legacy : undefined;
}

export function withArchivedManualMaterials(manual, archive, selection, keys, profile) {
  if (!archive) return manual;
  const selected = {...manual};
  for (const key of keys) {
    if (!Object.hasOwn(selection ?? {}, key)) continue;
    const id = selection[key];
    if (id == null) continue;
    const entries = Object.hasOwn(manual ?? {}, key) && Array.isArray(manual[key]) ? manual[key] : [];
    if (!Object.hasOwn(selected, key) && key in selected) {
      Object.defineProperty(selected, key, {value: entries, enumerable: true, writable: true, configurable: true});
    }
    const entry = findArchivedMaterial(archive, key, id);
    if (entry?.archivedFromLibrary && profile
      && pool(profile, key, selection, selected)?.some(item => item.id === id)) continue;
    if (entry && !entries.some(item => item.id === entry.id)) {
      Object.defineProperty(selected, key, {
        value: [...entries, entry], enumerable: true, writable: true, configurable: true,
      });
    }
  }
  return selected;
}

export function archiveLockedLibraryValues(state, nextProfile, sourceProfiles, keys) {
  const selection = state.current?.selection;
  if (!selection || !nextProfile) return;

  const manual = state.manualMaterials ?? {};
  const archived = state.archivedManualMaterials ??= Object.create(null);
  for (const key of keys) {
    if (!isCastSlotLocked(state, key)) continue;
    const id = selection[key];
    if (id == null) continue;
    const archiveKey = archivedMaterialKey(key, id);
    if (materialChoices(nextProfile, key, selection, manual).some(entry => entry.id === id)) {
      delete archived[archiveKey];
      continue;
    }

    for (const profile of sourceProfiles) {
      const entry = profile && materialChoices(profile, key, selection, manual).find(item => item.id === id);
      if (!entry) continue;
      if (!Object.hasOwn(archived, archiveKey)) {
        archived[archiveKey] = {...structuredClone(entry), archivedFromLibrary: true};
      }
      break;
    }
  }
}

export function restoreHistoricalStyle(state, record, sourceProfile, libraryProfile) {
  const selection = record?.selection;
  const id = selection?.style;
  if (id == null) return false;

  const migrated = migrateChibiSelection(sourceProfile, libraryProfile, selection);
  if (migrated !== selection) {
    state.prefs.style = migrated.style;
    state.prefs.proportion = migrated.proportion;
    delete state.prefs.styleAuto;
    return false;
  }

  state.prefs.style = id;
  if (materialChoices(libraryProfile, 'style', selection, state.manualMaterials)
    .some(entry => entry.id === id)) return false;

  delete state.prefs.styleAuto;

  const entry = findArchivedMaterial(state.archivedManualMaterials, 'style', id)
    ?? (sourceProfile && materialChoices(sourceProfile, 'style', selection).find(item => item.id === id));
  if (entry) {
    const archive = state.archivedManualMaterials ??= Object.create(null);
    const archiveKey = archivedMaterialKey('style', id);
    archive[archiveKey] ??= {...structuredClone(entry), archivedFromLibrary: true};
  }
  return true;
}

export function withFixedCastPresets(state, profile, selection) {
  const defaults = Object.fromEntries(rowsFor(profile, 'draw')
    .filter(row => isFixedCastPreset(row) && !Object.hasOwn(selection, row.id))
    .map(row => {
      const preference = state.prefs?.[row.id];
      const available = materialChoices(profile, row.id, selection, state.manualMaterials)
        .some(entry => entry.id === preference);
      return [row.id, available ? preference : profile.settings[row.defaultSetting]];
    }));
  return Object.keys(defaults).length ? {...selection, ...defaults} : selection;
}

function availableStandardProportion(profile, selection) {
  const row = rowFor(profile, 'proportion');
  if (!isFixedCastPreset(row)) return undefined;
  const hasNormal = materialChoices(profile, row.id, selection).some(entry => entry.id === 'normal');
  return hasNormal ? 'normal' : profile.settings[row.defaultSetting];
}

export function studioCastSelection(state, profile) {
  const {current} = state;
  const stored = Object.hasOwn(state.profiles, current.profileId) ? state.profiles[current.profileId] : undefined;
  const original = current.selection;
  const chibi = migrateChibiSelection(stored, profile, original) !== original;
  const historicalStandard = !chibi && !Object.hasOwn(original, 'proportion')
    && isFixedCastPreset(rowFor(profile, 'proportion'));
  if (stored && !chibi) {
    return withFixedCastPresets(state, profile, historicalStandard ? {...original, proportion: 'normal'} : original);
  }

  // Keep the original record for its prompt, rating, and backup. Only the studio view
  // uses migrated IDs from the available library.
  let {selection} = carryCastSlots(state, stored ?? profile, profile);
  const defaults = Object.fromEntries(rowsFor(profile, 'draw')
    .filter(row => row.defaultSetting && !Object.hasOwn(selection, row.id))
    .map(row => [row.id, profile.settings[row.defaultSetting]]));
  if (Object.keys(defaults).length) {
    selection = carryCastSlots(state, profile, profile, state.manualMaterials, {...selection, ...defaults}).selection;
  }
  return historicalStandard ? {...selection, proportion: 'normal'} : selection;
}

export function castPresentation(state, profile) {
  if (!state.current) return undefined;
  const row = rowsFor(profile, 'studio').find(row => row.kind === 'presentation');
  if (!row) return undefined;
  const selection = studioCastSelection(state, profile);
  const id = selection[row.id];
  const manual = withArchivedManualMaterials(state.manualMaterials, state.archivedManualMaterials, selection, [row.id], profile);
  const entry = materialChoices(profile, row.id, selection, manual).find(entry => entry.id === id);
  return {row: row.id, id, aspect: profile.schemaVersion === 2 ? entry?.aspect : undefined};
}

export function changedCastPresentationAspect(previous, next) {
  if (!next?.aspect) return undefined;
  if (previous?.row === next.row && previous.id === next.id && previous.aspect === next.aspect) return undefined;
  return next.aspect;
}

export function restoreCastWithPresentation(currentPresentation, matchChangedPresentation, restore) {
  const previousPresentation = currentPresentation();
  const result = restore();
  if (result !== false) matchChangedPresentation(previousPresentation);
  return result;
}

export function restoreHistoryCast(state, record, libraryProfile) {
  if (promptHistoryRecordIsDeleted(state, record.id)) return false;
  const source = Object.hasOwn(state.profiles, record.profileId) ? state.profiles[record.profileId] : undefined;
  state.current = structuredClone(record);
  state.active = source ? record.profileId : state.library;
  state.prefs.branch = '';
  state.locks = [];
  const selection = source ? record.selection : studioCastSelection(state, libraryProfile);
  if (source) restoreHistoricalStyle(state, record, source, libraryProfile);
  else if (selection.style !== undefined) state.prefs.style = selection.style;
  for (const row of rowsFor(source ?? libraryProfile).filter(isFixedCastPreset)) {
    setCastLock(state, row.id, true, selection);
  }
  if (source && !Object.hasOwn(selection, 'proportion')) {
    const {proportion} = studioCastSelection(state, libraryProfile);
    if (proportion !== undefined) state.prefs.proportion = proportion;
  }
  return true;
}

function sameManualMaterialText(left, right) {
  return left?.zh === right?.zh && left?.en === right?.en && left?.ja === right?.ja;
}

export function importSharedCast(state, payload, libraryProfile, {id = crypto.randomUUID(), now = Date.now()} = {}) {
  const shared = payload.cast;
  const selection = {...shared.selection};
  const archive = {...(state.archivedManualMaterials ?? {})};
  const knownMaterials = [
    ...Object.values(archive),
    ...Object.values(state.manualMaterials ?? {}).flatMap(entries => Array.isArray(entries) ? entries : []),
  ];
  for (const [row, entries] of Object.entries(payload.materials ?? {})) {
    for (const entry of entries) {
      if (!Object.hasOwn(selection, row) || selection[row] !== entry.id) continue;
      const collisions = knownMaterials.filter(material => material?.id === entry.id);
      let materialId = entry.id;
      if (collisions.some(material => !sameManualMaterialText(material, entry))) {
        do { materialId = 'manual-' + crypto.randomUUID(); }
        while (knownMaterials.some(material => material?.id === materialId));
        selection[row] = materialId;
      }
      if (Object.hasOwn(archive, materialId)) continue;
      const imported = {...entry, id: materialId, manual: true};
      archive[materialId] = imported;
      knownMaterials.push(imported);
    }
  }
  const manual = withArchivedManualMaterials(state.manualMaterials, archive, selection,
    Object.keys(selection), libraryProfile);
  const existingIds = new Set([
    state.current?.id,
    ...(state.history ?? []).map(record => record?.id),
    ...Object.keys(state.promptHistoryDeletions ?? {}),
  ]);
  let recordId = id;
  while (existingIds.has(recordId)) recordId = crypto.randomUUID();
  const record = editCastRecord(libraryProfile, state.library, selection, manual, {
    id: recordId,
    seed: shared.seed,
    language: shared.language,
    time: now,
  });
  record.algorithmVersion = shared.algorithmVersion;
  record.profileVersion = shared.profileVersion;
  record.generated = true;
  record.prompt[shared.language] = shared.prompt;

  const next = {...state, archivedManualMaterials: archive,
    prefs: {...state.prefs}, locks: [...state.locks]};
  restoreHistoryCast(next, record, libraryProfile);
  next.history = appendGeneratedCast(next.history, record, next.promptHistoryDeletions);
  state.archivedManualMaterials = next.archivedManualMaterials;
  state.current = next.current;
  state.active = next.active;
  for (const key of Object.keys(state.prefs)) {
    if (!Object.hasOwn(next.prefs, key)) delete state.prefs[key];
  }
  for (const [key, value] of Object.entries(next.prefs)) {
    Object.defineProperty(state.prefs, key, {value, enumerable: true, writable: true, configurable: true});
  }
  state.locks.splice(0, state.locks.length, ...next.locks);
  state.history = next.history;
  return record;
}

export function isArchivedLockedValue(state, key) {
  const id = state.current?.selection?.[key];
  return id != null && isCastSlotLocked(state, key)
    && Boolean(findArchivedMaterial(state.archivedManualMaterials, key, id));
}

export function missingLockedValues(state, selected, available, profile, migration) {
  if (migration) {
    return [...new Set([...migration.conflictingLocks,
      ...migration.locks.filter(key => !Object.hasOwn(available ?? {}, key))])];
  }
  return Object.keys(selected ?? {}).filter(key => (!profile || rowFor(profile, key))
    && isCastSlotLocked(state, key) && !Object.hasOwn(available ?? {}, key));
}

function lockPreferenceFields(...profiles) {
  const rows = profiles.flatMap(profile => rowsFor(profile));
  return new Set([...rows.filter(row => row.preferenceLock).map(row => row.id), 'styleAuto']);
}

export function captureCast(state) {
  const record = structuredClone(state.current);
  const records = [record, record.parentCast].filter(Boolean);
  // A session cast can outlive the profile and material references in saved history.
  const profiles = Object.create(null);
  const materials = Object.create(null);
  for (const {profileId, selection} of records) {
    const hasStoredProfile = Object.hasOwn(state.profiles ?? {}, profileId);
    const stored = hasStoredProfile ? state.profiles[profileId] : undefined;
    const profile = stored ?? (Object.hasOwn(state.profiles ?? {}, state.library)
      ? state.profiles[state.library] : undefined);
    if (hasStoredProfile) profiles[profileId] = stored;
    for (const [key, id] of Object.entries(selection ?? {})) {
      if (!rowFor(profile, key)) continue;
      const manual = Object.hasOwn(state.manualMaterials ?? {}, key) && Array.isArray(state.manualMaterials[key])
        ? state.manualMaterials[key] : [];
      const entry = manual.find(item => item.id === id)
        ?? findArchivedMaterial(state.archivedManualMaterials, key, id);
      if (entry) (materials[key] ??= new Map()).set(id, {...entry});
    }
  }
  const preferenceFields = [...lockPreferenceFields(profiles[record.profileId], state.profiles[state.library])];
  const preferences = Object.fromEntries(preferenceFields.filter(key => Object.hasOwn(state.prefs, key))
    .map(key => [key, state.prefs[key]]));
  return {record, profiles, materials, preferenceFields, preferences, locks: [...state.locks]};
}

export function restoreCapturedCast(state, snapshot) {
  let record = structuredClone(snapshot.record);
  const availableHistory = hasPromptHistoryDeletionMarkers(state)
    ? state.history.filter(entry => !promptHistoryRecordIsDeleted(state, entry?.id)) : state.history;
  if (availableHistory.length !== state.history.length) state.history = availableHistory;
  const saved = promptHistoryRecordIsDeleted(state, record.id) ? undefined
    : state.history.find(entry => entry.id === record.id);
  const rated = state.current?.id === record.id && (hasGeneratedPrompt(state.current) || !saved)
    ? state.current : saved;
  // A lock change can capture a draft and keep the same cast ID through generation.
  if (!hasGeneratedPrompt(record) && hasGeneratedPrompt(rated)) record = structuredClone(rated);
  const archivedOwner = Object.hasOwn(state.imageRatingOwners ?? {}, record.id)
    ? state.imageRatingOwners[record.id] : null;
  if (rated) {
    for (const key of ['feedback', 'feedbackByTarget', 'imageFeedbackByResult']) {
      if (Object.hasOwn(rated, key)) record[key] = structuredClone(rated[key]);
      else delete record[key];
    }
  } else if (archivedOwner) {
    record = withFeedbackForTarget(record, 'image', structuredClone(archivedOwner.legacyImageFeedback));
    delete record.legacyImageFeedback;
    if (archivedOwner.imageFeedbackByResult) record.imageFeedbackByResult = structuredClone(archivedOwner.imageFeedbackByResult);
    else delete record.imageFeedbackByResult;
  }
  state.current = record;
  state.profiles = {...snapshot.profiles, ...state.profiles};
  state.active = Object.hasOwn(state.profiles, record.profileId) ? record.profileId : state.library;
  state.locks = [...snapshot.locks];
  for (const key of snapshot.preferenceFields) {
    if (Object.hasOwn(snapshot.preferences, key)) state.prefs[key] = snapshot.preferences[key];
    else delete state.prefs[key];
  }
  for (const [key, entries] of Object.entries(snapshot.materials)) {
    const library = Object.hasOwn(state.manualMaterials ?? {}, key) && Array.isArray(state.manualMaterials[key])
      ? state.manualMaterials[key] : [];
    for (const [id, entry] of entries) {
      if (!library.some(item => item.id === id)) {
        const archived = state.archivedManualMaterials ??= Object.create(null);
        const archiveKey = entry.archivedFromLibrary ? archivedMaterialKey(key, id) : id;
        archived[archiveKey] ??= entry;
      }
    }
  }
  return record;
}

export function createCastSession(limit = castUndoLimit) {
  const previous = [];
  const draws = [];
  return {
    rememberDraw(selection) {
      draws.push({...selection});
      if (draws.length > drawHistoryLimit) draws.shift();
    },
    drawHistory() {
      return draws.slice();
    },
    remember(change, snapshot) {
      if (!snapshot || !castChanges.has(change)) return;
      previous.push(snapshot);
      if (previous.length > limit) previous.shift();
    },
    profileIds() {
      return new Set(previous.flatMap(snapshot => Object.keys(snapshot.profiles)));
    },
    restore(index = previous.length - 1) {
      if (!Number.isInteger(index) || index < 0 || index >= previous.length) return null;
      return previous.splice(index)[0];
    },
    recent(current) {
      const entries = [{record: current, current: true}];
      const seen = new Set([current.id]);
      for (let index = previous.length - 1; index >= 0 && entries.length < 7; index--) {
        const {record} = previous[index];
        if (seen.has(record.id)) continue;
        seen.add(record.id);
        entries.push({record, index, snapshot: previous[index]});
      }
      return entries.length > 1 ? entries.reverse() : [];
    },
  };
}
