import {nativeEntries, rowFor, rowsFor, validate} from './engine.mjs';
import {applyCarriedLocks, captureCast, castRowsDiffer, migrateCurrentCast} from '../studio/cast-session.mjs';
import {pruneUndeclaredRules, pruneUnmatchedModelData} from './design-library.mjs';
import {mergeOfficialRelease} from './library-upgrade.mjs';
import {sameStoredModel} from '../history/model-persistence.mjs';
import {appendGeneratedCast, hasGeneratedPrompt, hasPromptHistoryDeletionMarkers} from '../history/prompt-history.mjs';

function isRecord(value) {
 return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function emptyLibraryModel(official) {
 return {
  schemaVersion: 1,
  profiles: {initial: official},
  active: 'initial',
  prefs: {
   branch: '',
   style: official.settings.defaultStyle,
   exploration: official.settings.exploration,
  },
  history: [],
  current: null,
  locks: [],
 };
}

export function normalizeLibraryModel(model) {
 model.manualMaterials ??= {};
 model.imageRatingOwners ??= {};
 model.library ??= model.active;
 if (!Object.hasOwn(model.profiles, model.library)) {
  throw new TypeError('Stored model library profile is missing');
 }
 const currentProfileId = model.current?.profileId;
 model.active = currentProfileId && Object.hasOwn(model.profiles, currentProfileId) ? currentProfileId : model.library;
 model.prefs ??= {
  branch: '',
  style: model.profiles[model.library].settings.defaultStyle,
  exploration: model.profiles[model.library].settings.exploration,
 };
 model.locks ??= [];
 // Early models kept branch locks in the same array as ordinary slots.
 if (model.locks.includes('branch') && !model.prefs.branch && model.current) model.prefs.branch = model.current.selection.branch;
 migrateChibiPreference(model.prefs, model.profiles[model.library]);
 const profile = model.profiles[model.active];
 model.locks = model.locks.filter(key => !rowFor(profile, key)?.preferenceLock);
 return model;
}

function repairHarmlessProfile(profile) {
 const repaired = structuredClone(profile);
 try {
  return pruneUnmatchedModelData(repaired, {prunePools: repaired?.schemaVersion === 2});
 } catch {
  return repaired;
 }
}

function validateOrRepairProfile(profile) {
 try {
  validate(profile);
  // Valid schema 2 snapshots can still contain rules the engine ignores.
  pruneUndeclaredRules(profile);
  return {profile, valid: true};
 } catch {
  const repaired = repairHarmlessProfile(profile);
  try {
   validate(repaired);
   return {profile: repaired, valid: true};
  } catch {
   return {profile: repaired, valid: false};
  }
 }
}

function addMissingOfficialPresentationAspects(profile, official) {
 if (profile?.schemaVersion !== 2 || profile.profileVersion !== official.profileVersion) return;
 const officialRow = rowsFor(official).find(row => row.kind === 'presentation');
 const profileRow = rowsFor(profile).find(row => row.kind === 'presentation' && row.id === officialRow?.id);
 if (!officialRow || !profileRow || profileRow.collection !== officialRow.collection) return;

 const officialEntries = nativeEntries(official, officialRow.id) ?? [];
 const entriesById = new Map(officialEntries.filter(entry => Object.hasOwn(entry, 'aspect'))
  .map(entry => [entry.id, entry]));
 const profileEntries = nativeEntries(profile, profileRow.id);
 if (!Array.isArray(profileEntries)) return;

 let changed = false;
 const migratedEntries = profileEntries.map(entry => {
  const officialEntry = entriesById.get(entry.id);
  if (!officialEntry || Object.hasOwn(entry, 'aspect')) return entry;
  const baseline = {...officialEntry};
  delete baseline.aspect;
  if (!sameStoredModel(entry, baseline)) return entry;
  changed = true;
  return {...entry, aspect: officialEntry.aspect};
 });
 if (!changed) return;
 profile[profileRow.collection] = migratedEntries;
 validate(profile);
}

function carryPreferencesToProfile(prefs, profile) {
 const branches = nativeEntries(profile, 'branch') ?? [];
 if (prefs.branch && !branches.some(entry => entry.id === prefs.branch)) prefs.branch = '';
 const styles = nativeEntries(profile, 'style') ?? [];
 if (prefs.style && !styles.some(entry => entry.id === prefs.style)) {
  prefs.style = profile.settings.defaultStyle;
  prefs.styleAuto = true;
 }
 if (!Number.isFinite(prefs.exploration) || prefs.exploration < 0 || prefs.exploration > 1) {
  prefs.exploration = profile.settings.exploration;
 }
}

function chibiPreferenceNeedsMigration(prefs, profile) {
 return prefs?.style === 'chibi' && !Object.hasOwn(prefs, 'proportion')
  && rowsFor(profile, 'draw').some(row => row.id === 'proportion');
}

function migrateChibiPreference(prefs, profile) {
 if (!chibiPreferenceNeedsMigration(prefs, profile)) return false;
 prefs.style = profile.settings.defaultStyle;
 prefs.proportion = 'chibi_2';
 return true;
}

function createUnavailableProfileIdAllocator(model) {
 const reservedIds = new Set(Object.keys(model.profiles));
 const reserveCast = cast => {
  if (!isRecord(cast)) return;
  if (cast.profileId !== undefined && cast.profileId !== null) reservedIds.add(String(cast.profileId));
  if (isRecord(cast.parentCast)) reserveCast(cast.parentCast);
 };
 reserveCast(model.current);
 for (const record of model.history) reserveCast(record);

 const idsBySource = new Map();
 let sequence = 0;
 return (sourceId, version) => {
 const key = JSON.stringify([String(sourceId), version ?? null]);
 if (idsBySource.has(key)) return idsBySource.get(key);
 let id;
 do {
  id = `unavailable-profile-${++sequence}`;
 } while (reservedIds.has(id));
 reservedIds.add(id);
 idsBySource.set(key, id);
 return id;
 };
}

function markCastLibraryUnavailable(cast, model, unavailableIds, allocateUnavailableId) {
 if (!isRecord(cast)) return;
 const sourceId = cast.profileId;
 if (sourceId !== undefined && sourceId !== null) {
  const key = String(sourceId);
  const profile = model.profiles[key];
  const stored = Object.hasOwn(model.profiles, key);
  const versionMismatch = stored && Object.hasOwn(cast, 'profileVersion')
   && cast.profileVersion !== profile?.profileVersion;
  if (unavailableIds.has(key) || versionMismatch) {
   cast.profileId = allocateUnavailableId(key, cast.profileVersion);
  }
 }
 if (isRecord(cast.parentCast)) {
  markCastLibraryUnavailable(cast.parentCast, model, unavailableIds, allocateUnavailableId);
 }
}

function preserveGeneratedCurrent(model, unavailableIds, allocateUnavailableId) {
 const previous = structuredClone(model.current);
 markCastLibraryUnavailable(previous, model, unavailableIds, allocateUnavailableId);
 if (hasGeneratedPrompt(previous) && previous.id) {
  const historyIndex = model.history.findIndex(record => record?.id === previous.id);
  if (historyIndex >= 0) model.history[historyIndex] = previous;
  else model.history = appendGeneratedCast(model.history, previous);
 }
 return previous;
}

function migrateRecoveredCurrent(model, source, targetId, {language, newCastId, now, unavailableIds, allocateUnavailableId}) {
 const target = model.profiles[targetId];
 model.current = preserveGeneratedCurrent(model, unavailableIds, allocateUnavailableId);
 const sourceForCarry = (() => {
  try {
   rowsFor(source);
   return source;
  } catch {
   return target;
  }
 })();
 try {
  const id = typeof newCastId === 'function' ? newCastId()
   : typeof newCastId === 'string' ? newCastId
    : globalThis.crypto?.randomUUID?.() ?? `recovered-${now()}`;
  const migrated = migrateCurrentCast(model, sourceForCarry, target, targetId, model.manualMaterials, {
   id,
   language,
   time: now(),
  });
  model.current = migrated.current;
  model.active = targetId;
  applyCarriedLocks(model, migrated.locks, migrated.current.selection);
 } catch {
  model.current = null;
  model.active = model.library;
  model.locks = [];
  model.prefs.branch = '';
  model.prefs.style = target.settings.defaultStyle;
  model.prefs.styleAuto = true;
  if (!Number.isFinite(model.prefs.exploration) || model.prefs.exploration < 0 || model.prefs.exploration > 1) {
   model.prefs.exploration = target.settings.exploration;
  }
 }
}

export function initializeLibraryModel(stored, official, {
 onUnreadableProfile = () => {},
 language = 'zh',
 newCastId,
 now = Date.now,
} = {}) {
 validate(official);
 const hasStoredModel = isRecord(stored) && stored.schemaVersion === 1;
 if (hasStoredModel && !isRecord(stored.profiles)) throw new TypeError('Stored model has no profile collection');
 const model = hasStoredModel ? structuredClone(stored) : emptyLibraryModel(official);

 for (const key of Object.keys(model)) {
  if (key.startsWith('__')) delete model[key];
 }
 if (!Array.isArray(model.history)) throw new TypeError('Stored model history is invalid');
 if (model.current !== null && model.current !== undefined && !isRecord(model.current)) {
  throw new TypeError('Stored model current cast is invalid');
 }
 model.current ??= null;

 const libraryId = typeof model.library === 'string' && model.library
  ? model.library
  : typeof model.active === 'string' && model.active ? model.active : 'initial';
 model.library = libraryId;
 const missingLibraryProfile = !Object.hasOwn(model.profiles, libraryId);
 if (missingLibraryProfile) model.profiles[libraryId] = structuredClone(official);

 const invalidProfiles = new Map();
 for (const [id, profile] of Object.entries(model.profiles)) {
  const result = validateOrRepairProfile(profile);
  model.profiles[id] = result.profile;
  if (!result.valid) invalidProfiles.set(id, profile);
 }

 const currentId = model.current?.profileId;
 const protectedIds = new Set([libraryId, ...(typeof currentId === 'string' ? [currentId] : [])]);
 const replacedIds = new Set();
 if (missingLibraryProfile) replacedIds.add(libraryId);
 for (const [id] of invalidProfiles) {
  if (protectedIds.has(id)) {
   model.profiles[id] = structuredClone(official);
   replacedIds.add(id);
  } else {
   delete model.profiles[id];
  }
 }

 if (invalidProfiles.size) {
  const protectedUnreadableIds = [...invalidProfiles.keys()].filter(id => protectedIds.has(id));
  const preferredUnreadableId = protectedUnreadableIds[protectedUnreadableIds.length - 1];
  if (preferredUnreadableId) {
   onUnreadableProfile(structuredClone(invalidProfiles.get(preferredUnreadableId)), preferredUnreadableId);
  }
 }

 if (!Number.isInteger(model.presentationAspectMetadataVersion)
  || model.presentationAspectMetadataVersion < 1) {
  for (const profile of Object.values(model.profiles)) {
   addMissingOfficialPresentationAspects(profile, official);
  }
  model.presentationAspectMetadataVersion = 1;
 }

 model.prefs ??= {
  branch: '',
  style: model.profiles[libraryId].settings.defaultStyle,
  exploration: model.profiles[libraryId].settings.exploration,
 };
 model.manualMaterials ??= {};
 model.archivedManualMaterials ??= {};
 model.locks ??= [];
 if (replacedIds.has(libraryId) && !model.current) carryPreferencesToProfile(model.prefs, model.profiles[libraryId]);

 const unavailableIds = new Set([...invalidProfiles.keys(), ...(missingLibraryProfile ? [libraryId] : [])]);
 const allocateUnavailableId = createUnavailableProfileIdAllocator(model);
 for (const record of model.history) markCastLibraryUnavailable(record, model, unavailableIds, allocateUnavailableId);
 if (model.current) {
  if (isRecord(model.current.parentCast)) {
   markCastLibraryUnavailable(model.current.parentCast, model, unavailableIds, allocateUnavailableId);
  }
  if (!replacedIds.has(String(model.current.profileId))) {
   markCastLibraryUnavailable(model.current, model, unavailableIds, allocateUnavailableId);
  }
 }

 const invalidCurrentId = typeof currentId === 'string' && invalidProfiles.has(currentId)
  && replacedIds.has(currentId) ? currentId : null;
 const migrationTargetId = invalidCurrentId ?? (replacedIds.has(libraryId) ? libraryId : null);
 if (migrationTargetId && model.current) {
  const oldProfile = invalidCurrentId ? invalidProfiles.get(invalidCurrentId)
   : typeof currentId === 'string' && Object.hasOwn(model.profiles, currentId) ? model.profiles[currentId] : undefined;
  const matchingVersion = !Object.hasOwn(model.current, 'profileVersion')
   || model.current.profileVersion === oldProfile?.profileVersion;
  const source = oldProfile && matchingVersion ? oldProfile : model.profiles[migrationTargetId];
  migrateRecoveredCurrent(model, source, migrationTargetId, {
   language, newCastId, now, unavailableIds, allocateUnavailableId,
  });
 }

 return normalizeLibraryModel(model);
}

export async function readLibraryProfile(request, url, {allowNotFound = false} = {}) {
 const response = await request(url);
 if (allowNotFound && response.status === 404) return null;
 if (!response.ok) throw Error(`Library request failed (${response.status})`);
 return validate(await response.json());
}

export function createLibraryReleaseLoader(request) {
 const requests = new Map();
 return function loadRelease(version) {
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version ?? '')) {
   return Promise.reject(Error('Invalid library release version'));
  }
  if (!requests.has(version)) {
   const pending = readLibraryProfile(request, `./library/releases/${version}.json`, {allowNotFound: true});
   requests.set(version, pending.then(release => {
    if (release === null) requests.delete(version);
    return release;
   }, error => {
    requests.delete(version);
    throw error;
   }));
  }
  return requests.get(version);
 };
}

export async function checkLibraryRelease(state, official, loadRelease) {
 const sourceId = state?.library;
 const sourceProfile = state?.profiles?.[sourceId];
 const version = official?.profileVersion;
 if (!sourceProfile || !version || sourceProfile.profileVersion === version) return null;

 let release;
 try {
  release = await loadRelease(sourceProfile.profileVersion);
  if (release === null) return null;
  validate(release);
 } catch {
  return null;
 }
 if (release.profileVersion !== sourceProfile.profileVersion) return null;
 const {profile, report} = mergeOfficialRelease(sourceProfile, release, official);
 return {sourceId, sourceProfile, release, version, profile, report,
  declined: state.prefs?.declinedLibraryVersion === version};
}

function offerSource(state, offer, official) {
 if (!offer || !official || state?.library !== offer.sourceId
  || offer.version !== official.profileVersion) return null;
 const sourceProfile = state.profiles?.[offer.sourceId];
 if (!sourceProfile || !sameStoredModel(sourceProfile, offer.sourceProfile)) return null;
 return sourceProfile;
}

export function applyLibrarySave(state, sourceId, profile, {save, replace = false, importedFor} = {}) {
 if (state.library !== sourceId) {
  return {model: state, commit: false, skipWrite: true, result: {stale: true}};
 }
 validate(profile);
 const checkpoint = replace && state.current ? captureCast(state) : null;
 const migrateStylePreference = chibiPreferenceNeedsMigration(state.prefs, profile);
 const hadStyleAuto = Boolean(state.prefs && Object.hasOwn(state.prefs, 'styleAuto'));
 const styleAuto = state.prefs?.styleAuto;
 const saveResult = save(state, profile);
 state.prefs ??= {};
 if (migrateStylePreference) {
  state.prefs.style = profile.settings.defaultStyle;
  state.prefs.proportion = 'chibi_2';
  if (hadStyleAuto) state.prefs.styleAuto = styleAuto;
  else delete state.prefs.styleAuto;
 } else migrateChibiPreference(state.prefs, profile);
 if (importedFor && profile.profileVersion !== importedFor) {
  state.prefs.declinedLibraryVersion = importedFor;
 }
 return {model: state, commit: true, result: {saveResult, checkpoint}};
}

export function applyLibraryRelease(state, offer, official, {accept = false, save} = {}) {
 const sourceProfile = offerSource(state, offer, official);
 if (!sourceProfile || !accept && state.prefs?.declinedLibraryVersion === offer.version) return {model: state, commit: false, result: null};
 const {profile, report} = offer;
 if (!accept && report.changed) return {model: state, commit: false, result: null};
 if (typeof save !== 'function') throw new TypeError('Library update needs a save callback');

 // Keep a same-layout cast tied to its saved snapshot, including prompt and rating ownership.
 const currentProfileId = state.current?.profileId;
 const currentProfile = Object.hasOwn(state.profiles, currentProfileId) && state.profiles[currentProfileId];
 const preserveCast = Boolean(currentProfile && !castRowsDiffer(currentProfile, profile,
  {ignoreNewFixedPresets: true}));
 const saved = applyLibrarySave(state, offer.sourceId, profile, {
  save: (state, profile) => save(state, profile, {preserveCast}),
  replace: !preserveCast,
 });
 return {
  ...saved,
  result: {
   ...saved.result,
   report,
   sourceId: offer.sourceId,
   sourceProfile,
   version: offer.version,
  },
 };
}

export function declineLibraryRelease(state, offer, official) {
 if (!offerSource(state, offer, official) || state.prefs?.declinedLibraryVersion === offer.version) {
  return {model: state, commit: false, result: null};
 }

 state.prefs ??= {};
 state.prefs.declinedLibraryVersion = offer.version;
 return {model: state, commit: true, result: {version: offer.version}};
}

export function saveLibrarySnapshot(state, profile, {id, reuse = false} = {}) {
 validate(profile);
 if (!isRecord(state.profiles)) throw new TypeError('Stored model has no profile collection');
 let snapshotId = id;
 if (reuse) {
  const existing = Object.entries(state.profiles).find(([, candidate]) => candidate.profileVersion === profile.profileVersion && sameStoredModel(candidate, profile));
  if (existing) snapshotId = existing[0];
 }
 if (typeof snapshotId !== 'string' || !snapshotId) throw new TypeError('Library snapshot needs an ID');

 const existing = state.profiles[snapshotId];
 if (existing && !sameStoredModel(existing, profile)) throw new Error('Library snapshot ID is already in use');
 if (!existing) state.profiles[snapshotId] = profile;
 state.library = snapshotId;
 return snapshotId;
}

function addRecordProfiles(used, record) {
 if (!record) return;
 for (const cast of [record, record.parentCast]) {
  if (cast?.profileId) used.add(cast.profileId);
 }
}

export function pruneLibrarySnapshots(state) {
 const used = new Set([state.library, state.active].filter(Boolean));
 addRecordProfiles(used, state.current);
 for (const record of state.history ?? []) addRecordProfiles(used, record);
 for (const id of Object.keys(state.profiles ?? {})) {
  if (!used.has(id)) delete state.profiles[id];
 }
 return state.profiles;
}

const libraryModelPressureLimit = 3_000_000;
const libraryModelTargetSize = 2_500_000;

function snapshotReferences(state, protectedIds) {
 const protectedProfiles = new Set([
  state.library,
  state.active,
  state.current?.profileId,
  state.current?.parentCast?.profileId,
  ...(protectedIds ?? []),
 ]);
 const historyReferences = new Map();

 for (const [index, record] of (state.history ?? []).entries()) {
  if (record?.profileId && Object.hasOwn(state.profiles ?? {}, record.profileId)) {
   const latestTime = Number.isFinite(record.time) ? record.time : index;
   const existing = historyReferences.get(record.profileId);
   if (!existing) historyReferences.set(record.profileId, {latestTime, firstIndex: index});
   else if (latestTime > existing.latestTime) existing.latestTime = latestTime;
  }
  if (record?.parentCast?.profileId) protectedProfiles.add(record.parentCast.profileId);
 }

 return [...historyReferences]
  .filter(([id]) => !protectedProfiles.has(id))
  .sort(([, left], [, right]) => left.latestTime - right.latestTime || left.firstIndex - right.firstIndex)
  .map(([id]) => id);
}

export function serializeLibraryModel(state, protectedIds = []) {
 let serialized = JSON.stringify(state);
 let pressureLength = serialized.length;
 if (hasPromptHistoryDeletionMarkers(state)) {
  const withoutPromptDeletions = {...state};
  delete withoutPromptDeletions.promptHistoryDeletions;
  pressureLength = JSON.stringify(withoutPromptDeletions).length;
 }
 if (pressureLength <= libraryModelPressureLimit) {
  return {serialized, pruned: false};
 }

 let pruned = false;
 let profileCount = Object.keys(state.profiles ?? {}).length;
 let estimatedLength = pressureLength;
 for (const id of snapshotReferences(state, protectedIds)) {
  // Deleting from a multi-profile object also removes one comma separator.
  const entryLength = JSON.stringify(id).length + 1 + JSON.stringify(state.profiles[id]).length;
  estimatedLength -= entryLength + (profileCount > 1 ? 1 : 0);
  delete state.profiles[id];
  profileCount--;
  pruned = true;
  if (estimatedLength < libraryModelTargetSize) break;
 }
 if (pruned) serialized = JSON.stringify(state);
 return {serialized, pruned};
}

export function createLibrarySnapshotStorage({protectedIds = [], onPruned = () => {}} = {}) {
 const pendingPrunedModels = new WeakSet();
 let notified = false;

 return {
  serialize(state, additionalProtectedIds = []) {
   const ids = (typeof protectedIds === 'function' ? protectedIds(state) : protectedIds) ?? [];
   const result = serializeLibraryModel(state, [...ids, ...additionalProtectedIds]);
   if (result.pruned) pendingPrunedModels.add(state);
   return result.serialized;
  },
  didSave(state) {
   if (!pendingPrunedModels.has(state)) return false;
   pendingPrunedModels.delete(state);
   if (notified) return false;
   notified = true;
   onPruned();
   return true;
  },
 };
}
