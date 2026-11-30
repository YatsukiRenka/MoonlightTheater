import {appendGeneratedCast, hasGeneratedPrompt, withFeedbackForTarget} from './prompt-history.mjs';
import {availableSelection, compatible, compatibilityIssue, generate, materialChoices, pool, renderPrompt, rowFor, rowsFor} from './engine.mjs';
import {deriveCast, hasRerollCandidate} from './ephemeris.mjs';
import {archivedManualMaterialKey} from './manual-materials.mjs';
import {carrySelectionWithOrigins} from './selection-migration.mjs';

const castChanges = new Set(['roll', 'reroll', 'edit', 'ai-fill', 'unlock-all', 'history-restore']);
export const castUndoLimit = 32;
const drawHistoryLimit = 50;

export function castChange(state, cast, editing = false) {
  const generated = editing && hasGeneratedPrompt(state.current);
  const lineage = generated ? deriveCast(state.current, state.history) : {};
  const current = {...cast, generated, ...lineage};
  const history = generated ? appendGeneratedCast(state.history, state.current) : state.history;
  return {current, history: appendGeneratedCast(history, current)};
}

export function saveCastDesignFeedback(state, record, feedback) {
  const updated = withFeedbackForTarget(record, 'design', feedback);
  const index = state.history.findIndex(entry => entry.id === record.id);
  if (index >= 0) state.history[index] = updated;
  if (state.current?.id === record.id) {
    state.current = updated;
    state.history = appendGeneratedCast(state.history, updated);
  } else if (index < 0) return false;
  return true;
}

export function castRowsDiffer(source, target) {
  const sourceRows = rowsFor(source, 'studio');
  const targetRows = rowsFor(target, 'studio');
  return sourceRows.length !== targetRows.length || sourceRows.some((row, index) => {
    const other = targetRows[index];
    return row.id !== other.id || row.kind !== other.kind || row.source !== other.source;
  });
}

function unlockedTriggeredRuleTargets(profile, triggerRow, lockedRows) {
  const row = rowFor(profile, triggerRow);
  if (!row?.defaultSetting || row.seeded !== false) return [];
  return [...new Set((profile.rules?.compatibility ?? [])
    .filter(rule => rule.when?.row === triggerRow && rule.row !== triggerRow && !(lockedRows ?? []).includes(rule.row))
    .map(rule => rule.row))];
}

export function releaseUnlockedRuleConflicts(profile, selection, lockedRows, editedRow, manual) {
  const redrawn = [];
  const row = rowFor(profile, editedRow);
  if (!row?.defaultSetting || row.seeded !== false) return {selection, redrawn};
  const resolved = {...selection};
  while (true) {
    const issue = compatibilityIssue(profile, resolved, manual);
    if (!issue || issue.triggerRow !== editedRow || issue.row === editedRow || lockedRows.includes(issue.row)
        || !Object.hasOwn(resolved, issue.row)) {
      return {selection: resolved, redrawn};
    }
    delete resolved[issue.row];
    redrawn.push(issue.row);
  }
}

export function preparePresetReroll(profile, rowId, selection, lockedRows, manual, current) {
  const fixed = availableSelection(profile, selection, manual);
  const unchanged = {selection, fixed, redrawn: [], available: false};
  if (hasRerollCandidate(profile, rowId, fixed, manual, current)) {
    return {...unchanged, available: true};
  }

  const redrawn = unlockedTriggeredRuleTargets(profile, rowId, lockedRows)
    .filter(key => Object.hasOwn(selection, key));
  if (!redrawn.length) return unchanged;

  const released = {...selection};
  for (const key of redrawn) delete released[key];
  const releasedFixed = availableSelection(profile, released, manual);
  if (!hasRerollCandidate(profile, rowId, releasedFixed, manual, current)) {
    return unchanged;
  }
  return {selection: released, fixed: releasedFixed, redrawn, available: true};
}

export function carryCastSlots(state, source, target, manual = state.manualMaterials, selection = state.current.selection) {
  const archive = state.archivedManualMaterials;
  const keys = rowsFor(target, 'draw').map(row => row.id).filter(key => isCastSlotLocked(state, key)
    || !findArchivedMaterial(archive, key, selection[key])?.archivedFromLibrary);
  const effectiveManual = withArchivedManualMaterials(manual, archive, selection, keys, target);
  const {selection: carried, origins} = carrySelectionWithOrigins(selection, source, target, effectiveManual);
  const selectionForTarget = Object.create(null);
  const locks = [];
  const kept = new Set();
  const rejected = new Set();
  // A newer rule may reject a combination that was valid in the old library. Keep locks first,
  // then the other compatible values in draw order, so only the rejected rows are redrawn.
  const ordered = rowsFor(target, 'draw').filter(row => Object.hasOwn(carried, row.id));
  const isCarriedLock = id => origins.has(id) && isCastSlotLocked(state, origins.get(id));
  ordered.sort((a, b) => Number(isCarriedLock(b.id)) - Number(isCarriedLock(a.id)));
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
  return {selection: {...selectionForTarget}, origins, locks, redrawn, manual: effectiveManual};
}

export function applyCarriedLocks(state, locks, selection) {
  state.locks = locks.filter(key => key !== 'branch' && key !== 'style');
  state.prefs.branch = locks.includes('branch') ? selection.branch : '';
  if (Object.hasOwn(selection, 'style')) state.prefs.style = selection.style;
  if (locks.includes('style')) delete state.prefs.styleAuto;
  else state.prefs.styleAuto = true;
}

export function editCastRecord(profile, profileId, selection, manual, {id, seed, language, time}) {
  const prompt = Object.fromEntries(['zh', 'en', 'ja'].map(lang => [lang, renderPrompt(profile, selection, lang, manual)]));
  return {id, time, seed, algorithmVersion: 1, profileVersion: profile.profileVersion, profileId,
    selection: {...selection}, prompt, edits: {}, language};
}

export function migrateCurrentCast(state, source, target, profileId, manual, metadata) {
  const previous = state.current;
  const carried = carryCastSlots(state, source, target, manual);
  const {selection} = generate(target, previous.seed, {fixed: carried.selection, manual: carried.manual, exploration: state.prefs.exploration});
  const current = editCastRecord(target, profileId, selection, carried.manual, {...metadata, seed: previous.seed});
  // A library-only change gets its own record ID but does not advance the catalogue number.
  current.generated = hasGeneratedPrompt(previous);
  for (const key of ['variant', 'variantCount', 'parentCast']) {
    if (Object.hasOwn(previous, key)) current[key] = previous[key];
  }
  return {current, locks: carried.locks, redrawn: carried.redrawn};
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
        const current = {...state.current, time: now(), prompt, generated: true};
        onGenerated({current, history: appendGeneratedCast(state.history, current)});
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

export function isCastSlotLocked(state, key) {
  if (key === 'branch') return Boolean(state.prefs.branch);
  if (key === 'style') return !state.prefs.styleAuto;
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
    const id = selection[key];
    if (id == null) continue;
    const entry = findArchivedMaterial(archive, key, id);
    if (entry?.archivedFromLibrary && profile
      && pool(profile, key, selection, selected)?.some(item => item.id === id)) continue;
    if (entry && !manual[key]?.some(item => item.id === entry.id)) {
      selected[key] = [...(manual[key] ?? []), entry];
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

export function studioCastSelection(state, profile) {
  const {current} = state;
  if (Object.hasOwn(state.profiles, current.profileId)) return current.selection;

  // Keep the original record for its prompt, rating, and backup. Only the studio view
  // carries IDs that can still be used with the available library.
  const {selection} = carryCastSlots(state, profile, profile);
  const defaults = Object.fromEntries(rowsFor(profile, 'draw')
    .filter(row => row.defaultSetting && !Object.hasOwn(selection, row.id))
    .map(row => [row.id, profile.settings[row.defaultSetting]]));
  if (!Object.keys(defaults).length) return selection;
  return carryCastSlots(state, profile, profile, state.manualMaterials, {...selection, ...defaults}).selection;
}

export function restoreHistoryCast(state, record, libraryProfile) {
  const source = Object.hasOwn(state.profiles, record.profileId) ? state.profiles[record.profileId] : undefined;
  state.current = structuredClone(record);
  state.active = source ? record.profileId : state.library;
  state.prefs.branch = '';
  state.locks = [];
  if (source) restoreHistoricalStyle(state, record, source, libraryProfile);
  else {
    const {style} = studioCastSelection(state, libraryProfile);
    if (style !== undefined) state.prefs.style = style;
  }
}

export function isArchivedLockedValue(state, key) {
  const id = state.current?.selection?.[key];
  return id != null && isCastSlotLocked(state, key)
    && Boolean(findArchivedMaterial(state.archivedManualMaterials, key, id));
}

export function missingLockedValues(state, selected, available, profile) {
  return Object.keys(selected ?? {}).filter(key => (!profile || rowFor(profile, key))
    && isCastSlotLocked(state, key) && !Object.hasOwn(available ?? {}, key));
}

function lockPreferenceFields(profile) {
  return [...rowsFor(profile).filter(row => row.preferenceLock).map(row => row.id), 'styleAuto'];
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
      const entry = state.manualMaterials[key]?.find(item => item.id === id)
        ?? findArchivedMaterial(state.archivedManualMaterials, key, id);
      if (entry) (materials[key] ??= new Map()).set(id, {...entry});
    }
  }
  const profile = profiles[record.profileId] ?? state.profiles[state.library];
  const preferences = Object.fromEntries(lockPreferenceFields(profile).filter(key => Object.hasOwn(state.prefs, key))
    .map(key => [key, state.prefs[key]]));
  return {record, profiles, materials, preferences, locks: [...state.locks]};
}

export function restoreCapturedCast(state, snapshot) {
  let record = structuredClone(snapshot.record);
  const saved = state.history.find(entry => entry.id === record.id);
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
  const profile = state.profiles[state.active];
  for (const key of lockPreferenceFields(profile)) {
    if (Object.hasOwn(snapshot.preferences, key)) state.prefs[key] = snapshot.preferences[key];
    else delete state.prefs[key];
  }
  for (const [key, entries] of Object.entries(snapshot.materials)) {
    const library = state.manualMaterials[key] ?? [];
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
