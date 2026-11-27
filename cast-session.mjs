import {withFeedbackForTarget} from './prompt-history.mjs';

const lockPreferences = ['branch', 'style', 'styleAuto'];
const castChanges = new Set(['roll', 'reroll', 'edit', 'unlock-all']);
export const castUndoLimit = 32;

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

export function setCastLock(state, key, locked) {
  if (key === 'branch') {
    state.prefs.branch = locked ? state.current.selection.branch : '';
  } else if (key === 'style') {
    if (locked) {
      state.prefs.style = state.current.selection.style;
      delete state.prefs.styleAuto;
    } else state.prefs.styleAuto = true;
  } else {
    state.locks = locked ? [...new Set([...state.locks, key])] : state.locks.filter(item => item !== key);
  }
}

export function captureCast(state) {
  const record = structuredClone(state.current);
  const records = [record, record.parentCast].filter(Boolean);
  // A session cast can outlive the profile and material references in saved history.
  const profiles = Object.create(null);
  const materials = Object.create(null);
  for (const {profileId, selection} of records) {
    if (Object.hasOwn(state.profiles, profileId)) profiles[profileId] = state.profiles[profileId];
    for (const [key, id] of Object.entries(selection)) {
      const entry = state.manualMaterials[key]?.find(item => item.id === id)
        ?? (Object.hasOwn(state.archivedManualMaterials ?? {}, id) ? state.archivedManualMaterials[id] : undefined);
      if (entry) (materials[key] ??= new Map()).set(id, {...entry});
    }
  }
  const preferences = Object.fromEntries(lockPreferences.filter(key => Object.hasOwn(state.prefs, key))
    .map(key => [key, state.prefs[key]]));
  return {record, profiles, materials, preferences, locks: [...state.locks]};
}

export function restoreCapturedCast(state, snapshot) {
  let record = structuredClone(snapshot.record);
  const rated = state.current?.id === record.id ? state.current
    : state.history.find(entry => entry.id === record.id);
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
  state.active = record.profileId;
  state.locks = [...snapshot.locks];
  for (const key of lockPreferences) {
    if (Object.hasOwn(snapshot.preferences, key)) state.prefs[key] = snapshot.preferences[key];
    else delete state.prefs[key];
  }
  state.profiles = {...snapshot.profiles, ...state.profiles};
  for (const [key, entries] of Object.entries(snapshot.materials)) {
    const library = state.manualMaterials[key] ?? [];
    for (const [id, entry] of entries) {
      if (!library.some(item => item.id === id)) {
        (state.archivedManualMaterials ??= Object.create(null))[id] = entry;
      }
    }
  }
  return record;
}

export function createCastSession(limit = castUndoLimit) {
  const previous = [];
  return {
    remember(change, snapshot) {
      if (!snapshot || !castChanges.has(change)) return;
      previous.push(snapshot);
      if (previous.length > limit) previous.shift();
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
