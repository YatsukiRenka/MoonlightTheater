import {rowFor, validate} from './engine.mjs';
import {captureCast} from './cast-session.mjs';
import {mergeOfficialRelease} from './library-upgrade.mjs';
import {sameStoredModel} from './model-persistence.mjs';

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
 model.active = model.current?.profileId ?? model.library;
 model.prefs ??= {
  branch: '',
  style: model.profiles[model.library].settings.defaultStyle,
  exploration: model.profiles[model.library].settings.exploration,
 };
 model.locks ??= [];
 // Early models kept branch locks in the same array as ordinary slots.
 if (model.locks.includes('branch') && !model.prefs.branch && model.current) model.prefs.branch = model.current.selection.branch;
 const profile = model.profiles[model.active] ?? model.profiles[model.library];
 model.locks = model.locks.filter(key => !rowFor(profile, key)?.preferenceLock);
 return model;
}

export function initializeLibraryModel(stored, official) {
 validate(official);
 const model = isRecord(stored) && stored.schemaVersion === 1
  ? structuredClone(stored)
  : emptyLibraryModel(official);

 if (!isRecord(model.profiles)) throw new TypeError('Stored model has no profile collection');
 for (const profile of Object.values(model.profiles)) validate(profile);
 return normalizeLibraryModel(model);
}

export async function checkLibraryRelease(state, official, loadRelease) {
 const sourceId = state?.library;
 const sourceProfile = state?.profiles?.[sourceId];
 const version = official?.profileVersion;
 if (!sourceProfile || !version || sourceProfile.profileVersion === version) return null;

 let release;
 try {
  release = await loadRelease(sourceProfile.profileVersion);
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
 const checkpoint = replace && state.current ? captureCast(state) : null;
 const saveResult = save(state, profile);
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

 const saved = applyLibrarySave(state, offer.sourceId, profile, {save, replace: true});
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
