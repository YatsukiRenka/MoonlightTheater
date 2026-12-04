import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {applyCarriedLocks, castChange, castRowsDiffer, editCastRecord, migrateCurrentCast, restoreCapturedCast, saveCastDesignFeedback, studioCastSelection} from '../studio/cast-session.mjs';
import {importDesignLibrary} from './design-library.mjs';
import {drawWithSimilarity, formatSeed, seededPresentation} from './ephemeris.mjs';
import {mutateModelRevision, readStoredModel, writeModelRevision} from '../history/model-persistence.mjs';
import {
 applyLibraryRelease,
 applyLibrarySave,
 checkLibraryRelease,
 createLibraryReleaseLoader,
 createLibrarySnapshotStorage,
 declineLibraryRelease,
 initializeLibraryModel,
 pruneLibrarySnapshots,
 saveLibrarySnapshot,
 serializeLibraryModel,
} from './library-session.mjs';
import {compatibilityIssue, generate, nativeEntries, renderPrompt, rowsFor, validate} from './engine.mjs';
import {applyPromptDrafts} from '../studio/prompt-drafts.mjs';
import {feedbackForImageResult, feedbackForTarget, makePromptBackup, mergePromptBackup, validatePromptBackup, withFeedbackForImageResult, withFeedbackForTarget} from '../history/prompt-history.mjs';

const releaseDirectory = new URL('../../library/releases/', import.meta.url);
const [official, releaseFiles] = await Promise.all([
 readFile(new URL('../../library/official.json', import.meta.url), 'utf8').then(JSON.parse),
 readdir(releaseDirectory),
]);
const releases = new Map(await Promise.all(releaseFiles.filter(file => file.endsWith('.json')).sort()
 .map(async file => [file, JSON.parse(await readFile(new URL(file, releaseDirectory), 'utf8'))])));
const oldRelease = releases.get('0.1.0.json');
const previewRelease = releases.get('0.2.0.json');
const previousRelease = releases.get('0.2.2.json');
const singleFigureBackgrounds = ['white', 'soft_solid', 'gradient', 'shapes', 'bokeh', 'unspecified'];

function copy(value) {
 return structuredClone(value);
}

function modelStorage(initial) {
 let serialized = JSON.stringify(initial);
 return {
  getItem() { return serialized; },
  setItem(_key, value) { serialized = value; },
 };
}

function japaneseFree(value) {
 if (Array.isArray(value)) return value.map(japaneseFree);
 if (!value || typeof value !== 'object') return value;
 return Object.fromEntries(Object.entries(value)
  .filter(([key]) => key !== 'ja')
  .map(([key, entry]) => [key, japaneseFree(entry)]));
}

function liveModelFixture() {
 const profile = japaneseFree(oldRelease);
 const selection = {
  style: 'clean_cel',
  branch: 'elegant',
  presentation: 'white_fullbody',
  palette: 'strawberry',
  hairColor: '奶油金',
  eyeColor: '莓红',
  silhouette: 'petite',
  face: 'oval',
  hair: 'long_straight',
  expression: 'sleepy',
  outfit: 'qipao',
  nonhuman: null,
  headAccessory: null,
  legwear: 'white_tights',
  footwear: 'lace_boot',
  prop: null,
  pose: 'side',
 };
 const prompt = Object.fromEntries(['zh', 'en'].map(language => [
  language, renderPrompt(oldRelease, selection, language),
 ]));
 const current = {
  id: 'ca5e5a75-d70e-4e82-8704-9196af1c2cf8',
  time: 1795623887261,
  seed: 'DDC745DF',
  algorithmVersion: 1,
  profileVersion: '0.1.0',
  profileId: 'initial',
  selection,
  prompt,
  edits: {zh: prompt.zh},
  editTimes: {zh: 1796030834363},
 };
 return {
  schemaVersion: 1,
  profiles: {initial: profile},
  active: 'initial',
  prefs: {branch: '', style: 'clean_cel', exploration: 0.18, lang: 'zh'},
  history: [copy(current)],
  current,
  locks: [],
  manualMaterials: {},
  library: 'initial',
  archivedManualMaterials: {},
  storageRevision: 3,
  storageWriter: '0beb2ee5-785c-4562-82e1-e73c528e37c8',
 };
}

function storedModel(profile = oldRelease) {
 return initializeLibraryModel({
  schemaVersion: 1,
  profiles: {initial: copy(profile)},
  library: 'initial',
  active: 'initial',
  prefs: {branch: '', style: profile.settings.defaultStyle, exploration: profile.settings.exploration},
  history: [],
  current: null,
  locks: [],
  manualMaterials: {},
  imageRatingOwners: {},
 }, official);
}

async function offerFor(model, release = oldRelease) {
 return checkLibraryRelease(model, official, async version => {
  assert.equal(version, release.profileVersion);
  return copy(release);
 });
}

function saveWithCarriedCast(state, profile, {preserveCast = false} = {}) {
 const id = saveLibrarySnapshot(state, profile, {id: `official-${official.profileVersion}`});
 if (preserveCast) {
  pruneLibrarySnapshots(state);
  return;
 }
 const source = state.profiles[state.current.profileId];
 const migrated = migrateCurrentCast(state, source, profile, id, state.manualMaterials,
  {id: 'current-under-new-release', language: 'zh', time: 1796030835000});
 state.current = migrated.current;
 state.active = id;
 applyCarriedLocks(state, migrated.locks, migrated.current.selection);
 pruneLibrarySnapshots(state);
 return migrated;
}

function applyWithCarriedCast(model, offer) {
 return applyLibraryRelease(model, offer, official, {save: saveWithCarriedCast});
}

function replaceWithCarriedCast(model, profile) {
 return applyLibrarySave(model, model.library, profile, {replace: true, save: saveWithCarriedCast});
}

function editOldOnlyRows(profile) {
 for (const rowId of ['hair', 'pose', 'face']) {
  const entry = nativeEntries(profile, rowId)[0];
  entry.en += ' edited';
 }
 profile.pools.outfit[0].weight += 0.25;
}

test('new model starts with current official library and its declared rows', () => {
 const model = initializeLibraryModel(null, official);

 assert.equal(model.schemaVersion, 1);
 assert.equal(model.profiles.initial, official);
 assert.equal(model.profiles.initial.profileVersion, official.profileVersion);
 assert.equal(rowsFor(model.profiles.initial).length, rowsFor(official).length);
 assert.equal(model.profiles.initial.groups.length, official.groups.length);
 assert.equal(model.profiles.initial.palettes.length, official.palettes.length);
});

test('same-version stock presentations gain aspect metadata once without changing casts or custom entries', () => {
 const stock = copy(official);
 for (const entry of stock.presentations) delete entry.aspect;
 stock.presentations.find(entry => entry.id === 'avatar').aspect = 'portrait';
 stock.presentations.find(entry => entry.id === 'portrait_poster').zh += ' edited';
 stock.presentations.push({
  id: 'custom-presentation', zh: 'Custom picture', en: 'Custom picture', ja: 'Custom picture',
 });
 const current = {
  id: 'aspect-migration-cast',
  profileId: 'initial',
  profileVersion: official.profileVersion,
  selection: {presentation: 'landscape_poster'},
  prompt: {zh: 'Saved prompt', en: 'Saved prompt'},
 };
 const stored = {
  schemaVersion: 1,
  profiles: {initial: stock},
  library: 'initial',
  active: 'initial',
  history: [copy(current)],
  current,
  locks: [],
  prefs: {branch: '', style: stock.settings.defaultStyle, exploration: stock.settings.exploration},
 };
 const migrated = initializeLibraryModel(stored, official);
 const presentations = migrated.profiles.initial.presentations;

 assert.equal(presentations.find(entry => entry.id === 'landscape_poster').aspect, 'landscape');
 assert.equal(presentations.find(entry => entry.id === 'avatar').aspect, 'portrait');
 assert.equal(presentations.find(entry => entry.id === 'portrait_poster').aspect, undefined);
 assert.equal(presentations.find(entry => entry.id === 'custom-presentation').aspect, undefined);
 assert.equal(migrated.presentationAspectMetadataVersion, 1);
 assert.deepEqual(migrated.current, current);
 assert.deepEqual(migrated.history, [current]);

 const aspectlessImport = copy(official);
 for (const entry of aspectlessImport.presentations) delete entry.aspect;
 migrated.profiles.initial = importDesignLibrary(official, {}, aspectlessImport, 'replace').profile;
 const reloaded = initializeLibraryModel(copy(migrated), official);
 assert.equal(reloaded.profiles.initial.presentations.find(entry => entry.id === 'landscape_poster').aspect, undefined);
});

function unavailableHistoryRecord(id, profileId, profileVersion) {
 return {id, seed: '1234ABCD', profileId, profileVersion,
  prompt: {zh: `中文提示词 ${id}`, en: `Saved prompt ${id}`, ja: `保存済みプロンプト ${id}`}};
}

function startupFailureFixture() {
 const profile = copy(official);
 profile.pools.face = [{id: 'legacy-face', zh: 'legacy face', en: 'legacy face', weight: 1, tags: []}];
 profile.pools.hair = [{id: 'legacy-hair', zh: 'legacy hair', en: 'legacy hair', weight: 1, tags: []}];
 profile.pools.pose = [{id: 'legacy-pose', zh: 'legacy pose', en: 'legacy pose', weight: 1, tags: []}];
 profile.rules.similarityWeights = {...profile.rules.similarityWeights, face: 0.2, hair: 0.3, pose: 0.4};
 const selection = generate(profile, 'DDC745DF').selection;
 return {
  schemaVersion: 1,
  profiles: {initial: profile},
  active: 'initial',
  library: 'initial',
  prefs: {branch: '', style: profile.settings.defaultStyle, exploration: profile.settings.exploration},
  history: [
   unavailableHistoryRecord('release-0.1', 'initial', '0.1.0'),
   ...Array.from({length: 5}, (_, index) => unavailableHistoryRecord(`missing-${index}`, 'profile-32798957', '0.1.0')),
  ],
  current: {id: 'current', seed: 'DDC745DF', profileId: 'initial', profileVersion: official.profileVersion, selection,
   prompt: {zh: 'Current prompt', en: 'Current prompt', ja: 'Current prompt'}},
  locks: [],
  manualMaterials: {},
  __moonlightStorage: {removedFormat: true},
 };
}

test('startup fixture repairs harmless 0.1 leftovers, keeps six prompts, and removes removed-format keys', () => {
 let unreadable;
 const model = initializeLibraryModel(startupFailureFixture(), official, {
  onUnreadableProfile(profile) { unreadable = profile; },
 });

 assert.equal(model.profiles.initial.profileVersion, official.profileVersion);
 assert.equal(Object.keys(model.profiles).length, 1);
 assert.equal(Object.hasOwn(model.profiles.initial.pools, 'face'), false);
 assert.equal(Object.hasOwn(model.profiles.initial.pools, 'hair'), false);
 assert.equal(Object.hasOwn(model.profiles.initial.pools, 'pose'), false);
 assert.equal(Object.hasOwn(model.profiles.initial.rules.similarityWeights, 'face'), false);
 assert.equal(Object.hasOwn(model.profiles.initial.rules.similarityWeights, 'hair'), false);
 assert.equal(Object.hasOwn(model.profiles.initial.rules.similarityWeights, 'pose'), false);
 assert.equal(validate(model.profiles.initial), model.profiles.initial);
 assert.equal(unreadable, undefined);
 assert.equal(Object.hasOwn(model, '__moonlightStorage'), false);
 assert.equal(model.history.length, 6);
 assert.deepEqual(model.history.map(record => record.prompt.en), [
  'Saved prompt release-0.1', 'Saved prompt missing-0', 'Saved prompt missing-1',
  'Saved prompt missing-2', 'Saved prompt missing-3', 'Saved prompt missing-4',
 ]);
 assert.equal(Object.hasOwn(model.profiles, model.history[0].profileId), false);
});

test('schema one startup keeps every legacy rule key', () => {
 const model = storedModel();

 assert.deepEqual(model.profiles.initial.rules, oldRelease.rules);
});

test('unrepairable history-only profile is removed while its prompts remain available', () => {
 const model = storedModel(official);
 const unreadable = copy(oldRelease);
 unreadable.settings.similarityThreshold = 2;
 model.profiles.historyOnly = unreadable;
 model.history = [unavailableHistoryRecord('history-only', 'historyOnly', '0.1.0')];
 let savedCopy;

 const initialized = initializeLibraryModel(model, official, {
  onUnreadableProfile(profile) { savedCopy = profile; },
 });

 assert.equal(savedCopy, undefined);
 assert.equal(Object.hasOwn(initialized.profiles, 'historyOnly'), false);
 assert.equal(initialized.history[0].prompt.en, 'Saved prompt history-only');
 assert.equal(Object.hasOwn(initialized.profiles, initialized.history[0].profileId), false);
});

test('unrepairable current profile is quarantined and its cast migrates onto official library', () => {
 const damaged = copy(oldRelease);
 damaged.settings.similarityThreshold = 2;
 const model = {
  schemaVersion: 1,
  profiles: {initial: damaged},
  library: 'initial',
  active: 'initial',
  prefs: {branch: '', style: damaged.settings.defaultStyle, exploration: damaged.settings.exploration},
  current: copy(liveModelFixture().current),
  history: [copy(liveModelFixture().current)],
  locks: [],
  manualMaterials: {},
 };
 const savedCopies = [];

 const initialized = initializeLibraryModel(model, official, {
  onUnreadableProfile(profile, profileId) { savedCopies.push({profile, profileId}); },
  newCastId: 'recovered-current',
  now: () => 1796030835000,
 });

 assert.equal(savedCopies.length, 1);
 assert.equal(savedCopies[0].profileId, 'initial');
 assert.equal(savedCopies[0].profile.settings.similarityThreshold, 2);
 assert.equal(initialized.profiles.initial.profileVersion, official.profileVersion);
 assert.equal(initialized.current.id, 'recovered-current');
 assert.equal(initialized.current.profileId, 'initial');
 assert.equal(initialized.current.profileVersion, official.profileVersion);
 assert.equal(initialized.current.seed, model.current.seed);
 assert.equal(initialized.current.selection.hairLength, 'long');
 assert.equal(initialized.current.selection.hairTexture, 'straight');
 assert.equal(Object.hasOwn(initialized.profiles, initialized.history[0].profileId), false);
 assert.equal(initialized.history[0].prompt.en, model.history[0].prompt.en);
});

test('unreadable configured library carries valid current cast onto its official replacement', () => {
 const damaged = copy(oldRelease);
 damaged.settings.similarityThreshold = 2;
 const model = storedModel(official);
 model.profiles.damagedLibrary = damaged;
 model.library = 'damagedLibrary';
 const selection = generate(official, 'A1234567').selection;
 model.current = {id: 'current-before-recovery', seed: 'A1234567', profileId: 'initial', profileVersion: official.profileVersion,
  selection, prompt: {zh: 'Current prompt', en: 'Current prompt', ja: 'Current prompt'}};
 const savedCopies = [];

 const initialized = initializeLibraryModel(model, official, {
  onUnreadableProfile(profile, profileId) { savedCopies.push({profile, profileId}); },
  newCastId: 'recovered-configured-library',
  now: () => 1796030835000,
 });

 assert.equal(savedCopies.length, 1);
 assert.equal(savedCopies[0].profileId, 'damagedLibrary');
 assert.equal(initialized.library, 'damagedLibrary');
 assert.equal(initialized.active, 'damagedLibrary');
 assert.equal(initialized.current.profileId, 'damagedLibrary');
 assert.equal(initialized.current.profileVersion, official.profileVersion);
 assert.equal(initialized.current.seed, model.current.seed);
});

test('missing configured library starts with official defaults and preserves valid exploration preference', () => {
 const model = storedModel(official);
 model.library = 'missing-library';
 model.prefs = {...model.prefs, branch: 'removed-branch', style: 'removed-style', exploration: 0.31};

 const initialized = initializeLibraryModel(model, official);

 assert.equal(initialized.profiles['missing-library'].profileVersion, official.profileVersion);
 assert.equal(initialized.prefs.branch, '');
 assert.equal(initialized.prefs.style, official.settings.defaultStyle);
 assert.equal(initialized.prefs.styleAuto, true);
 assert.equal(initialized.prefs.exploration, 0.31);
});

test('record and current version mismatches retain prompts but point at unavailable libraries', () => {
 const model = storedModel(official);
 const oldProfileId = 'p'.repeat(128);
 model.profiles[oldProfileId] = copy(official);
 const record = unavailableHistoryRecord('old-version', oldProfileId, '0.1.0');
 model.history = [record];
 model.current = {...copy(record), selection: generate(official, 'ABCDEF12').selection};

 const initialized = initializeLibraryModel(model, official);

 assert.equal(initialized.current.prompt.en, record.prompt.en);
 assert.equal(initialized.history[0].prompt.en, record.prompt.en);
 assert.notEqual(initialized.current.profileId, oldProfileId);
 assert.notEqual(initialized.history[0].profileId, oldProfileId);
 assert.ok(initialized.current.profileId.length <= 128);
 assert.ok(initialized.history[0].profileId.length <= 128);
 assert.equal(Object.hasOwn(initialized.profiles, initialized.current.profileId), false);
 assert.equal(Object.hasOwn(initialized.profiles, initialized.history[0].profileId), false);
 assert.equal(initialized.profiles.initial.profileVersion, official.profileVersion);
});

test('official fallback carries values without interpreting a cast through a mismatched unreadable library', () => {
 const damaged = copy(oldRelease);
 damaged.settings.similarityThreshold = 2;
 const model = storedModel();
 model.profiles.initial = damaged;
 const seed = 'ACE12345';
 const streak = nativeEntries(official, 'streak')[0].id;
 const {selection} = generate(official, seed, {fixed: {streak}});
 model.current = {id: 'original', profileId: 'initial', profileVersion: official.profileVersion, seed,
  selection, generated: false};

 const recovered = initializeLibraryModel(model, official);

 assert.equal(recovered.current.selection.streak, streak);
});

test('an absent current cast remains supported for older schema one models', () => {
 const model = storedModel(official);
 delete model.current;

 const initialized = initializeLibraryModel(model, official);

 assert.equal(initialized.current, null);
 assert.equal(initialized.library, 'initial');
});

test('older stored models acquire library pointer from active profile', () => {
 const legacy = liveModelFixture();
 delete legacy.library;
 legacy.locks = ['branch', 'hair'];

 const model = initializeLibraryModel(legacy, official);

 assert.equal(model.library, 'initial');
 assert.equal(model.active, 'initial');
 assert.equal(model.profiles.initial.profileVersion, '0.1.0');
 assert.equal(model.prefs.branch, legacy.current.selection.branch);
 assert.deepEqual(model.locks, ['hair']);
});

test('live 0.1.0 model applies untouched release and keeps history and old snapshot byte-for-byte', async () => {
 const live = liveModelFixture();
 const historyBefore = JSON.stringify(live.history);
 const oldProfileBefore = JSON.stringify(live.profiles[live.library]);
 const model = initializeLibraryModel(live, official);
 const offer = await offerFor(model);
 assert.equal(offer.report.changed, false);

 const result = applyWithCarriedCast(model, offer);

 assert.equal(result.commit, true);
 assert.equal(model.current.selection.hairLength, 'long');
 assert.equal(model.current.selection.hairTexture, 'straight');
 assert.equal(model.current.selection.streak, null);
 assert.equal(model.current.selection.skinTone, 'unspecified');
 assert.ok(singleFigureBackgrounds.includes(model.current.selection.background));
 assert.equal(compatibilityIssue(model.profiles[model.current.profileId], model.current.selection), undefined);
 assert.equal(model.current.seed, live.current.seed);
 assert.equal(formatSeed(model.current.seed, model.current.variant), 'DDC745DF');
 assert.equal(model.current.profileId, model.library);
 assert.equal(model.profiles[model.library].profileVersion, official.profileVersion);
 assert.equal(JSON.stringify(model.history), historyBefore);
 assert.equal(JSON.stringify(model.profiles.initial), oldProfileBefore);
 assert.ok(model.profiles.initial, 'history still references old library snapshot');
});

test('stored 0.2.0 with stale rule keys automatically updates and preserves user data', async () => {
 const stored = storedModel(previewRelease);
 const rules = stored.profiles.initial.rules;
 for (const key of ['headAccessoryExcludeWhenNonhuman', 'forceLegwearNoneForOutfits', 'outfitHeadAccessoryExclusion']) {
  rules[key] = copy(oldRelease.rules[key]);
 }
 const outfit = {id: 'manual-preview-outfit', zh: '自定外套', en: 'Custom coat', ja: '手作りのコート'};
 stored.manualMaterials = {outfit: [outfit]};
 const seed = 'A13DF29B';
 const {selection} = generate(previewRelease, seed, {
  fixed: {outfit: outfit.id, skinTone: 'deep', hairLength: 'long'}, manual: stored.manualMaterials,
 });
 const drawn = editCastRecord(previewRelease, stored.library, selection, stored.manualMaterials,
  {id: 'preview-cast', seed, language: 'en', time: 1796030834000});
 const current = withFeedbackForImageResult(withFeedbackForTarget({
  ...drawn, generated: true, variant: 2, variantCount: 3,
 }, 'design', {rating: '喜欢', note: 'Keep this design', time: 1796030834500}),
 'preview-image-result', 0, {rating: '喜欢', note: 'Keep this image', time: 1796030834600});
 stored.current = current;
 stored.history = [copy(current)];
 stored.imageRatingOwners = {archived: {...copy(current), id: 'archived'}};
 stored.locks = ['outfit', 'hairLength'];
 stored.prefs.branch = selection.branch;
 const model = initializeLibraryModel(stored, official);
 assert.deepEqual(model.profiles.initial.rules, previewRelease.rules);

 const storage = modelStorage(stored);
 const writeOptions = {storage, key: 'model', writerId: 'preview-tab', validateProfile: validate};
 const repaired = await writeModelRevision({...writeOptions, base: stored, local: model});
 const offer = await offerFor(model, previewRelease);
 assert.equal(offer.report.changed, false);

 const saved = await mutateModelRevision({...writeOptions, knownModel: repaired,
  mutate: latest => applyWithCarriedCast(latest, offer),
 });
 const updated = readStoredModel(storage, 'model');

 assert.equal(saved.committed, true);
 assert.equal(saved.result.version, official.profileVersion);
 assert.deepEqual(saved.result.report.notCarriedOver, []);
 assert.deepEqual(updated.profiles[updated.library], official);
 assert.deepEqual(updated.profiles.initial.rules, previewRelease.rules);
 assert.deepEqual(updated.current, current);
 assert.equal(formatSeed(updated.current.seed, updated.current.variant), formatSeed(seed, current.variant));
 assert.deepEqual(updated.locks, stored.locks);
 assert.deepEqual(updated.prefs, stored.prefs);
 assert.deepEqual(updated.history, stored.history);
 assert.deepEqual(updated.manualMaterials, stored.manualMaterials);
 assert.deepEqual(updated.imageRatingOwners, stored.imageRatingOwners);
 assert.equal(feedbackForTarget(updated.current, 'design').note, 'Keep this design');
 assert.equal(feedbackForImageResult(updated.current, 'preview-image-result', 0).note, 'Keep this image');
});

for (const [file, release] of releases) {
 test(`${file} stock snapshot automatically updates and retains saved user data`, async () => {
  const stored = storedModel(release);
  const outfit = {id: 'manual-release-outfit', zh: '自定外套', en: 'Custom coat', ja: '手作りのコート'};
  const manual = {outfit: [outfit]};
  const seed = 'A13DF29B';
  const {selection} = generate(release, seed, {fixed: {outfit: outfit.id}, manual});
  const drawn = editCastRecord(release, stored.library, selection, manual,
   {id: 'release-cast', seed, language: 'en', time: 1796030834000});
  const current = {...drawn, generated: true, variant: 2, variantCount: 3};
  Object.assign(stored, {current, history: [copy(current)], locks: ['outfit'], manualMaterials: manual});
  const storage = modelStorage(stored);
  const model = initializeLibraryModel(readStoredModel(storage, 'model'), official);
  const offer = await offerFor(model, release);
  assert.equal(offer?.report.changed, false);

  const saved = await mutateModelRevision({storage, key: 'model', knownModel: model, writerId: 'release-tab',
   validateProfile: validate, mutate: latest => applyWithCarriedCast(latest, offer),
  });
  const updated = readStoredModel(storage, 'model');

  assert.equal(saved.committed, true);
  assert.deepEqual(updated.profiles[updated.library], official);
  assert.equal(formatSeed(updated.current.seed, updated.current.variant), formatSeed(seed, current.variant));
  assert.equal(updated.current.variantCount, current.variantCount);
  assert.equal(updated.current.generated, current.generated);
  assert.equal(updated.current.selection.outfit, outfit.id);
  assert.equal(compatibilityIssue(updated.profiles[updated.current.profileId], updated.current.selection, manual), undefined);
  if (!castRowsDiffer(release, official)) assert.deepEqual(updated.current, current);
  assert.deepEqual(updated.locks, stored.locks);
  assert.deepEqual(updated.history, stored.history);
  assert.deepEqual(updated.manualMaterials, stored.manualMaterials);
  assert.deepEqual(updated.profiles[stored.library], release);
 });

 test(`${file} stock snapshot with reordered keys and missing optional metadata is still untouched`, async () => {
  const stock = copy(release);
  delete stock.pools.outfit[0].ja;
  stock.presentations = stock.presentations.map(({aspect, ja, ...entry}) => Object.fromEntries(Object.entries(entry).reverse()));
  const reordered = Object.fromEntries(Object.entries(stock).reverse());
  const offer = await offerFor(storedModel(reordered), release);

  assert.ok(offer);
  assert.deepEqual(offer.report, {changed: false, kept: [], notCarriedOver: []});
  assert.deepEqual(offer.profile, official);
 });

 test(`${file} edited snapshot offers an update and keeps edits on acceptance`, async () => {
  const edited = copy(release);
  const outfit = {id: 'edited-release-outfit', zh: '自定外套', en: 'Custom coat', ja: '手作りのコート', weight: 1, tags: []};
  edited.pools.outfit.push(outfit);
  edited.settings.similarityThreshold = 0.61;
  const model = storedModel(edited);
  const sourceId = model.library;
  const offer = await offerFor(model, release);
  assert.equal(offer?.report.changed, true);

  const waiting = applyLibraryRelease(model, offer, official,
   {save() { assert.fail('edited release needs acceptance'); }});
  assert.equal(waiting.commit, false);
  assert.equal(model.library, sourceId);
  assert.deepEqual(model.profiles[sourceId], edited);

  const accepted = applyLibraryRelease(model, offer, official, {
   accept: true,
   save: (state, profile) => saveLibrarySnapshot(state, profile, {id: 'accepted-release-update'}),
  });
  const updated = model.profiles[model.library];
  assert.equal(accepted.commit, true);
  assert.equal(updated.profileVersion, official.profileVersion);
  assert.deepEqual(updated.pools.outfit.find(entry => entry.id === outfit.id), outfit);
  assert.equal(updated.settings.similarityThreshold, edited.settings.similarityThreshold);
 });
}

test('renamed 0.2.2 presentation updates through release offer without losing white-background cast', async () => {
 const edited = copy(previousRelease);
 const sourcePresentation = edited.presentations.find(entry => entry.id === 'white_fullbody');
 const originalPrompt = sourcePresentation.en;
 sourcePresentation.name.en = 'My custom full-body title';
 const model = storedModel(edited);
 const seed = 'A13DF29B';
 const {selection} = generate(previousRelease, seed, {
  fixed: {presentation: 'white_fullbody', background: 'white'},
 });
 const current = editCastRecord(previousRelease, model.library, selection, {}, {
  id: 'saved-white-background-cast', seed, language: 'zh', time: 1796030834000,
 });
 current.generated = true;
 model.current = current;
 model.history = [copy(current)];

 const offer = await offerFor(model, previousRelease);
 assert.equal(offer.version, official.profileVersion);
 assert.equal(offer.report.changed, true);

 const applied = applyLibraryRelease(model, offer, official, {
  accept: true,
  save: saveWithCarriedCast,
 });
 const updated = model.profiles[model.library];
 const presentation = updated.presentations.find(entry => entry.id === 'white_fullbody');
 const backgroundRule = updated.rules.compatibility.find(rule => rule.row === 'background'
  && rule.when?.row === 'presentation' && rule.when.ids.includes('white_fullbody'));

 assert.equal(applied.commit, true);
 assert.equal(updated.profileVersion, '0.2.3');
 assert.equal(presentation.name.en, 'My custom full-body title');
 assert.equal(presentation.en, originalPrompt);
 assert.deepEqual(backgroundRule.allow, ['white', 'soft_solid', 'gradient', 'shapes', 'bokeh', 'unspecified']);
 assert.ok(offer.report.kept.some(entry => entry.row === 'presentation' && entry.id === presentation.id
  && entry.fields.includes('name.en')));
 assert.equal(model.profiles[model.current.profileId].profileVersion, '0.2.2');
 assert.equal(model.current.selection.presentation, 'white_fullbody');
 assert.equal(model.current.selection.background, 'white');
 assert.equal(compatibilityIssue(updated, model.current.selection), undefined);
 assert.ok(model.current.prompt.zh.includes('纯白背景'));
 assert.equal(model.history.length, 1);
 assert.equal(model.history[0].selection.background, 'white');
 assert.ok(model.history[0].prompt.zh.includes('纯白背景'));

 const nextDraw = drawWithSimilarity(updated, 'r31-next-draw', {
  fixed: {presentation: 'white_fullbody'},
 }, [], []);
 assert.ok(backgroundRule.allow.includes(nextDraw.selection.background));
});

test('0.2.0 snapshot upgrades through the release chain to 0.2.3', async () => {
 const versionChain = [releases.get('0.2.1.json'), previousRelease, official];
 let sourceRelease = previewRelease;
 const model = storedModel(sourceRelease);

 for (const targetRelease of versionChain) {
  const offer = await checkLibraryRelease(model, targetRelease, async version => {
   assert.equal(version, sourceRelease.profileVersion);
   return copy(sourceRelease);
  });
  assert.equal(offer.version, targetRelease.profileVersion);
  assert.equal(offer.report.changed, false);

  const applied = applyLibraryRelease(model, offer, targetRelease, {
   save: (state, profile) => saveLibrarySnapshot(state, profile, {id: `step-${profile.profileVersion}`}),
  });

  assert.equal(applied.commit, true);
  assert.equal(model.profiles[model.library].profileVersion, targetRelease.profileVersion);
  sourceRelease = targetRelease;
 }

 assert.equal(sourceRelease.profileVersion, '0.2.3');
 assert.deepEqual(model.profiles[model.library], official);
});

test('0.2.2 chibi preference moves to default style and two-head proportion while preserving style lock', async () => {
 const model = storedModel(previousRelease);
 model.prefs.style = 'chibi';
 delete model.prefs.styleAuto;
 const offer = await offerFor(model, previousRelease);

 const result = applyLibraryRelease(model, offer, official, {
  save: (state, profile) => saveLibrarySnapshot(state, profile, {id: 'chibi-preference-release'}),
 });

 assert.equal(result.commit, true);
 assert.equal(model.prefs.style, official.settings.defaultStyle);
 assert.equal(model.prefs.proportion, 'chibi_2');
 assert.equal(Object.hasOwn(model.prefs, 'styleAuto'), false);
});

test('updating library keeps saved cast on its stored release and displays missing proportion as normal', async () => {
 const model = storedModel(previousRelease);
 const seed = 'saved-before-proportion';
 const {selection} = generate(previousRelease, seed);
 const current = editCastRecord(previousRelease, model.library, selection, {}, {
  id: 'saved-old-release-cast', seed, language: 'en', time: 1796030834000,
 });
 model.current = current;
 model.history = [copy(current)];
 const before = copy(current);
 const offer = await offerFor(model, previousRelease);
 let preservedCast;

 const result = applyLibraryRelease(model, offer, official, {
  save: (state, profile, options) => {
   preservedCast = options.preserveCast;
   return saveLibrarySnapshot(state, profile, {id: 'saved-cast-release'});
  },
 });
 const displayed = studioCastSelection(model, official);

 assert.equal(result.commit, true);
 assert.equal(preservedCast, true);
 assert.deepEqual(model.current, before);
 assert.deepEqual(model.history, [before]);
 assert.equal(model.profiles[before.profileId].profileVersion, previousRelease.profileVersion);
 assert.equal(Object.hasOwn(displayed, 'proportion'), true);
 assert.equal(displayed.proportion, 'normal');
 assert.equal(Object.hasOwn(model.current.selection, 'proportion'), false);
});

test('edited 0.2.0 offers an update, remembers decline across reload, and merges on acceptance', async () => {
 const edited = copy(previewRelease);
 delete edited.presentations.find(entry => entry.id === 'avatar').aspect;
 edited.presentations.find(entry => entry.id === 'portrait_poster').aspect = 'square';
 const changed = edited.pools.skinTone.find(entry => entry.id === 'deep');
 changed.weight = 3;
 const added = {id: 'preview-custom-outfit', zh: '自定外套', en: 'Custom coat', ja: '手作りのコート', weight: 1, tags: []};
 edited.pools.outfit.push(added);
 edited.pools.outfit = edited.pools.outfit.filter(entry => entry.id !== 'qipao');
 edited.settings.similarityThreshold = 0.64;
 edited.rules.similarityWeights.hairLength = 0.03;
 edited.rules.forceLegwearNoneForOutfits = copy(oldRelease.rules.forceLegwearNoneForOutfits);
 validate(edited);
 const model = storedModel(edited);
 const offer = await offerFor(model, previewRelease);
 assert.equal(offer.report.changed, true);
 const automatic = applyLibraryRelease(model, offer, official, {save() { assert.fail('edited update needs acceptance'); }});
 assert.equal(automatic.commit, false);
 assert.equal(model.library, 'initial');

 const storage = modelStorage(model);
 const declined = await mutateModelRevision({storage, key: 'model', knownModel: model, writerId: 'preview-tab',
  mutate: latest => declineLibraryRelease(latest, offer, official),
 });
 assert.equal(declined.committed, true);
 const reloaded = initializeLibraryModel(readStoredModel(storage, 'model'), official);
 assert.equal(reloaded.prefs.declinedLibraryVersion, official.profileVersion);
 const declinedOffer = await offerFor(reloaded, previewRelease);
 assert.equal(declinedOffer.declined, true);
 const stillDeclined = applyLibraryRelease(reloaded, declinedOffer, official,
  {save() { assert.fail('declined update needs explicit acceptance'); }});
 assert.equal(stillDeclined.commit, false);

 const accepted = applyLibraryRelease(reloaded, declinedOffer, official, {
  accept: true,
  save: (state, profile) => saveLibrarySnapshot(state, profile, {id: 'accepted-preview-update'}),
 });
 const profile = reloaded.profiles[reloaded.library];
 assert.equal(accepted.commit, true);
 assert.equal(profile.profileVersion, official.profileVersion);
 assert.equal(profile.pools.skinTone.find(entry => entry.id === changed.id).weight, changed.weight);
 assert.deepEqual(profile.pools.outfit.find(entry => entry.id === added.id), added);
 assert.equal(profile.pools.outfit.some(entry => entry.id === 'qipao'), false);
 assert.equal(profile.settings.similarityThreshold, edited.settings.similarityThreshold);
 assert.equal(profile.presentations.find(entry => entry.id === 'avatar').aspect, 'square');
 assert.equal(profile.presentations.find(entry => entry.id === 'portrait_poster').aspect, 'square');
 assert.equal(profile.rules.similarityWeights.hairLength, official.rules.similarityWeights.hairLength);
 assert.deepEqual(accepted.result.report.notCarriedOver, [{section: 'rules', fields: ['similarityWeights.hairLength']}]);
 assert.ok(accepted.result.report.kept.some(entry => entry.id === 'portrait_poster' && entry.fields.includes('aspect')));
 assert.ok(accepted.result.report.kept.every(entry => entry.id !== 'avatar'));
});

test('replacing default presentation carries a valid current cast and checks the next draw', () => {
 const model = initializeLibraryModel(liveModelFixture(), official);
 const imported = copy(official);
 imported.settings.defaultPresentation = 'scene_fullbody';
 validate(imported);

 const replacement = replaceWithCarriedCast(model, imported);
 assert.equal(replacement.commit, true);
 assert.equal(model.current.selection.presentation, 'white_fullbody');
 assert.ok(singleFigureBackgrounds.includes(model.current.selection.background));
 assert.equal(compatibilityIssue(imported, model.current.selection), undefined);

 const defaultPresentation = seededPresentation(imported, 'presentation', 'changed-default-presentation');
 assert.equal(defaultPresentation, 'scene_fullbody');
 const next = drawWithSimilarity(imported, 'changed-default-presentation', {
  fixed: {presentation: defaultPresentation},
 }, [], []);
 assert.equal(next.selection.presentation, 'scene_fullbody');
 assert.ok(!singleFigureBackgrounds.includes(next.selection.background));
 assert.equal(compatibilityIssue(imported, next.selection), undefined);

 const backgroundRule = imported.rules.compatibility.find(rule => rule.row === 'background'
  && rule.when?.row === 'presentation' && rule.when.ids.includes('scene_fullbody'));
 assert.throws(() => drawWithSimilarity(imported, 'changed-default-locked-background', {
  fixed: {presentation: defaultPresentation, background: 'white'},
 }, [], []), error => error.message.includes(backgroundRule.message.zh));
});

for (const action of ['rating', 'prompt edit', 'slot edit']) {
 test(`a carried cast's ${action} survives a roll, reload and backup round trip`, async () => {
  const model = initializeLibraryModel(liveModelFixture(), official);
  if (action === 'slot edit') {
   const root = model.current;
   Object.assign(model, castChange(model, {...root, id: 'previous-variant', time: root.time + 1}, true));
  }
  const previous = model.current;
  const historyBefore = JSON.stringify(model.history);
  applyWithCarriedCast(model, await offerFor(model));

  const carried = model.current;
  const profile = model.profiles[model.library];
  assert.equal(JSON.stringify(model.history), historyBefore);
  assert.equal(formatSeed(carried.seed, carried.variant), formatSeed(previous.seed, previous.variant));
  assert.deepEqual(carried.parentCast, previous.parentCast);
  let checkAction;
  if (action === 'rating') {
   saveCastDesignFeedback(model, carried, {rating: '喜欢', target: 'design', note: 'Carried cast',
    time: carried.time + 1, selection: carried.selection});
   checkAction = record => assert.equal(feedbackForTarget(record, 'design').note, 'Carried cast');
  } else if (action === 'prompt edit') {
   applyPromptDrafts(model, [{castId: carried.id, language: 'en', value: 'Edited carried prompt', updatedAt: carried.time + 1}]);
   checkAction = record => assert.equal(record.edits.en, 'Edited carried prompt');
  } else {
   const footwear = profile.pools.footwear.find(entry => entry.id !== carried.selection.footwear).id;
   const selection = generate(profile, carried.seed, {fixed: {...carried.selection, footwear}}).selection;
   const edited = editCastRecord(profile, model.library, selection, model.manualMaterials,
    {id: 'carried-slot-edit', seed: carried.seed, language: 'zh', time: carried.time + 1});
   Object.assign(model, castChange(model, edited, true));
   assert.equal(model.history.find(record => record.id === carried.id), carried);
   checkAction = record => {
    assert.equal(record.variant, previous.variant + 1);
    assert.equal(record.selection.footwear, footwear);
   };
  }
  const savedId = model.current.id;
  const roll = editCastRecord(profile, model.library, generate(profile, 'NEXT').selection, model.manualMaterials,
   {id: 'next-roll', seed: 'NEXT', language: 'zh', time: carried.time + 2});
  Object.assign(model, castChange(model, roll));
  const reloaded = initializeLibraryModel(JSON.parse(JSON.stringify(model)), official);
  assert.equal(reloaded.current.id, roll.id);
  checkAction(reloaded.history.find(record => record.id === savedId));

  const backup = validatePromptBackup(JSON.parse(JSON.stringify(makePromptBackup(reloaded))));
  const imported = mergePromptBackup(initializeLibraryModel(null, official), backup, 10);
  checkAction(imported.patch.history.find(record => record.id === savedId));
 });
}

test('edited library waits for acceptance and reports old-only edits after merge', async () => {
 const edited = copy(oldRelease);
 editOldOnlyRows(edited);
 validate(edited);
 const live = liveModelFixture();
 live.profiles.initial = edited;
 const model = initializeLibraryModel(live, official);
 const offer = await offerFor(model);
 assert.equal(offer.report.changed, true);
 let saveCalls = 0;

 const waiting = applyLibraryRelease(model, offer, official, {
  save() { saveCalls++; },
 });
 assert.equal(waiting.commit, false);
 assert.equal(saveCalls, 0);
 assert.equal(model.library, 'initial');

 const accepted = applyLibraryRelease(model, offer, official, {
  accept: true,
  save(state, profile, options) {
   saveCalls++;
   return saveWithCarriedCast(state, profile, options);
  },
 });
 assert.equal(accepted.commit, true);
 assert.equal(saveCalls, 1);
 assert.deepEqual(new Set(accepted.result.report.notCarriedOver.map(entry => entry.row)),
  new Set(['hair', 'pose', 'face']));
 assert.equal(model.profiles[model.library].profileVersion, official.profileVersion);
 assert.equal(model.current.profileId, model.library);
 assert.equal(model.current.selection.hairLength, 'long');
 assert.equal(model.current.selection.hairTexture, 'straight');
 assert.equal(model.current.selection.skinTone, 'unspecified');
 assert.ok(singleFigureBackgrounds.includes(model.current.selection.background));
 assert.equal(compatibilityIssue(model.profiles[model.current.profileId], model.current.selection), undefined);
 const outfit = edited.pools.outfit[0];
 assert.equal(model.profiles[model.library].pools.outfit.find(entry => entry.id === outfit.id).weight, outfit.weight);
});

test('declined version stays available as an offer and applies only after explicit acceptance', async () => {
 const edited = copy(oldRelease);
 editOldOnlyRows(edited);
 const model = storedModel(edited);
 const offer = await offerFor(model);

 const decline = declineLibraryRelease(model, offer, official);
 assert.equal(decline.commit, true);
 assert.equal(model.prefs.declinedLibraryVersion, official.profileVersion);
 const stillAvailable = await offerFor(model);
 assert.ok(stillAvailable);
 assert.equal(stillAvailable.declined, true);

 const skipped = applyLibraryRelease(model, stillAvailable, official, {save() {
  assert.fail('declined version must not auto apply');
 }});
 assert.equal(skipped.commit, false);
 const accepted = applyLibraryRelease(model, stillAvailable, official, {
  accept: true,
  save(state, profile) { saveLibrarySnapshot(state, profile, {id: 'manual-accept'}); },
 });
 assert.equal(accepted.commit, true);
});

test('declining an explicit offer persists even when imported release has no edits', async () => {
 const model = storedModel();
 const offer = await offerFor(model);
 assert.equal(offer.report.changed, false);

 const decline = declineLibraryRelease(model, offer, official);

 assert.equal(decline.commit, true);
 assert.equal(model.prefs.declinedLibraryVersion, official.profileVersion);
 assert.equal((await offerFor(model)).declined, true);
});

test('missing release leaves old library intact for later retry', async () => {
 const model = storedModel(previewRelease);
 const before = copy(model);
 const statuses = [404, 404, 500, 200];
 const requested = [];
 const loadRelease = createLibraryReleaseLoader(async url => {
  requested.push(url);
  const status = statuses.shift();
  return new Response(status === 200 ? JSON.stringify(previewRelease) : null, {status});
 });

 assert.equal(await loadRelease(previewRelease.profileVersion), null);
 assert.equal(await checkLibraryRelease(model, official, loadRelease), null);
 assert.equal(await checkLibraryRelease(model, official, loadRelease), null);
 assert.deepEqual(model, before);
 assert.equal((await checkLibraryRelease(model, official, loadRelease)).version, official.profileVersion);
 assert.equal((await checkLibraryRelease(model, official, loadRelease)).version, official.profileVersion);
 assert.deepEqual(requested, Array(4).fill('./library/releases/0.2.0.json'));
});

test('two simultaneous model transactions create one library snapshot', async () => {
 const initial = storedModel();
 const offer = await offerFor(initial);
 const storage = modelStorage(initial);
 let lockTail = Promise.resolve();
 const locks = {
  request(_name, _options, callback) {
   const queued = lockTail.then(callback);
   lockTail = queued.then(() => undefined, () => undefined);
   return queued;
  },
 };
 let snapshotCount = 0;
 const apply = writerId => mutateModelRevision({
  storage,
  key: 'model',
  locks,
  writerId,
  knownModel: initial,
  mutate(latest) {
   return applyLibraryRelease(latest, offer, official, {
    save(state, profile) {
     snapshotCount++;
     saveLibrarySnapshot(state, profile, {id: `updated-${snapshotCount}`});
    },
   });
  },
 });

 const [first, second] = await Promise.all([apply('tab-1'), apply('tab-2')]);
 const saved = readStoredModel(storage, 'model');
 assert.equal(snapshotCount, 1);
 assert.equal(saved.profiles[saved.library].profileVersion, official.profileVersion);
 assert.equal(saved.storageRevision, 1);
 assert.equal(Number(first.committed) + Number(second.committed), 1);
 assert.equal([first, second].filter(transaction => transaction.result !== null).length, 1);
});

test('ordinary save refuses a stale source inside the lock and returns the newer library', async () => {
 const tab = storedModel();
 const edit = copy(tab.profiles[tab.library]);
 edit.pools.outfit[0].weight += 0.25;
 const storage = modelStorage(tab);
 const otherTab = initializeLibraryModel(null, official);
 const newer = copy(official);
 newer.pools.hairLength[0].en += ' edited in the other tab';
 saveLibrarySnapshot(otherTab, newer, {id: 'other-tab-library'});
 pruneLibrarySnapshots(otherTab);
 otherTab.storageRevision = 1;
 let insideLock = false;
 const result = await mutateModelRevision({storage, key: 'model', knownModel: tab, writerId: 'stale-tab',
  locks: {request(_name, _options, mutate) {
   storage.setItem('model', JSON.stringify(otherTab));
   insideLock = true;
   return mutate();
  }},
  mutate(latest) {
   assert.ok(insideLock);
   return applyLibrarySave(latest, tab.library, edit, {save() { assert.fail('stale library save must not run'); }});
  },
 });

 assert.equal(result.committed, false);
 assert.equal(result.result.stale, true);
 assert.deepEqual(result.model, otherTab);
 assert.deepEqual(readStoredModel(storage, 'model'), otherTab);
});

test('an explicit import persists its decision so another tab leaves the update available for manual acceptance', async () => {
 const tab = initializeLibraryModel(null, official);
 const {profile} = importDesignLibrary(official, tab.manualMaterials, oldRelease, 'replace');
 const storage = modelStorage(tab);
 const imported = await mutateModelRevision({storage, key: 'model', knownModel: tab, writerId: 'importing-tab',
  mutate: latest => applyLibrarySave(latest, tab.library, profile, {replace: true, importedFor: official.profileVersion,
   save: (model, profile) => saveLibrarySnapshot(model, profile, {id: 'imported-old-release'}),
  }),
 });
 assert.equal(imported.committed, true);

 const otherTab = initializeLibraryModel(readStoredModel(storage, 'model'), official);
 const offer = await offerFor(otherTab);
 assert.equal(offer.report.changed, false);
 assert.equal(offer.declined, true);
 assert.equal(otherTab.prefs.declinedLibraryVersion, official.profileVersion);
 const automatic = applyLibraryRelease(otherTab, offer, official, {
  save() { assert.fail('imported choice must survive in another tab'); },
 });
 assert.equal(automatic.commit, false);
 const manual = applyLibraryRelease(otherTab, offer, official, {accept: true,
  save: (state, profile) => saveLibrarySnapshot(state, profile, {id: 'manually-updated'}),
 });
 assert.equal(manual.commit, true);
});

test('library update undo restores the cast read under the write lock', async () => {
 const tab = initializeLibraryModel(liveModelFixture(), official);
 const offer = await offerFor(tab);
 const storage = modelStorage(tab);
 const otherTab = copy(tab);
 otherTab.current = {...otherTab.current, id: 'cast-while-waiting', seed: 'LOCKED', generated: false};
 otherTab.locks = ['hair'];
 otherTab.storageRevision++;
 const transaction = await mutateModelRevision({storage, key: 'model', knownModel: tab, writerId: 'update-tab',
  locks: {request(_name, _options, mutate) {
   storage.setItem('model', JSON.stringify(otherTab));
   return mutate();
  }},
  mutate: state => applyWithCarriedCast(state, offer),
 });

 const {model, result} = transaction;
 assert.equal(model.current.seed, otherTab.current.seed);
 restoreCapturedCast(model, result.checkpoint);
 assert.deepEqual(model.current, otherTab.current);
 assert.deepEqual(model.locks, otherTab.locks);
 assert.equal(model.library, `official-${official.profileVersion}`);
});

test('prepared library update cannot overwrite a changed source with the same snapshot ID', async () => {
 const tab = storedModel();
 const offer = await offerFor(tab);
 const changed = copy(tab);
 changed.profiles[tab.library].pools.outfit[0].weight += 0.25;
 const result = applyLibraryRelease(changed, offer, official, {accept: true,
  save() { assert.fail('offer must be verified against source content'); },
 });
 assert.equal(result.commit, false);
 assert.equal(result.result, null);
});

test('reapplying after old-tab rollback reuses existing release snapshot', async () => {
 const model = storedModel();
 const firstOffer = await offerFor(model);
 applyLibraryRelease(model, firstOffer, official, {
  save(state, profile) {
   saveLibrarySnapshot(state, profile, {id: 'first-update'});
  },
 });

 model.library = 'initial';
 const retryOffer = await offerFor(model);
 applyLibraryRelease(model, retryOffer, official, {
  save(state, profile) {
   saveLibrarySnapshot(state, profile, {id: 'duplicate-update', reuse: true});
  },
 });

 assert.equal(model.library, 'first-update');
 assert.equal(Object.values(model.profiles).filter(profile => profile.profileVersion === official.profileVersion).length, 1);
});

test('snapshot pruning retains cast, history, and parent profile references', () => {
 const model = storedModel();
 model.profiles.unused = copy(oldRelease);
 model.profiles.parent = copy(oldRelease);
 model.profiles.history = copy(oldRelease);
 model.current = {profileId: 'current', parentCast: {profileId: 'parent'}};
 model.history = [{profileId: 'history'}];
 model.profiles.current = copy(oldRelease);

 pruneLibrarySnapshots(model);

 assert.deepEqual(Object.keys(model.profiles).sort(), ['current', 'history', 'initial', 'parent']);
});

test('reloading a restored cast without its library displays the active library and retains the record', () => {
 const model = storedModel(official);
 const record = {id: 'restore', profileId: 'pruned', selection: {hair: 'old-hair'}, prompt: {en: 'Saved prompt'}};
 model.current = record;
 model.history = [record];
 model.active = 'pruned';

 const reloaded = initializeLibraryModel(JSON.parse(JSON.stringify(model)), official);

 assert.equal(reloaded.active, model.library);
 assert.deepEqual(reloaded.current, record);
 assert.deepEqual(reloaded.history, [record]);
});

function pressureModel() {
 return {
  library: 'library',
  active: 'screen',
  current: {profileId: 'current', parentCast: {profileId: 'current-parent'}},
  history: [
   {profileId: 'large', time: 10, parentCast: {profileId: 'history-parent'}, selection: {hair: 'kept'}, prompt: {zh: 'kept prompt'}},
   {profileId: 'small', time: 5},
   {profileId: 'small', time: 20},
   {profileId: 'large', time: 7},
   {profileId: 'later', time: 30},
   {profileId: 'latest', time: 40},
   ...['library', 'screen', 'current', 'current-parent', 'history-parent', 'undo']
    .map(profileId => ({profileId, time: 1})),
  ],
  profiles: {
   library: {},
   screen: {},
   current: {},
   'current-parent': {},
   'history-parent': {},
   undo: {},
   large: {payload: 'x'.repeat(1_000_000)},
   small: {payload: 'x'.repeat(300_000)},
   later: {payload: 'x'.repeat(100_000)},
   latest: {payload: 'x'.repeat(100_000)},
  },
  padding: 'x'.repeat(1_600_000),
 };
}

test('history-only snapshots stay intact through the 3,000,000-code-unit threshold', () => {
 const model = {library: 'library', profiles: {library: {}, old: {payload: 'x'.repeat(600_000)}},
  history: [{profileId: 'old', time: 1}], padding: ''};
 model.padding = '月'.repeat(3_000_000 - JSON.stringify(model).length);

 const result = serializeLibraryModel(model);

 assert.equal(result.pruned, false);
 assert.ok(Object.hasOwn(model.profiles, 'old'));
 assert.equal(result.serialized.length, 3_000_000);
 model.padding += '月';
 assert.equal(serializeLibraryModel(model).pruned, true);
 assert.ok(!Object.hasOwn(model.profiles, 'old'));
});

test('prompt deletion marker bytes do not trigger snapshot pruning', () => {
 const model = {library: 'library', profiles: {library: {}, old: {payload: 'x'.repeat(600_000)}},
  history: [{profileId: 'old', time: 1}], promptHistoryDeletions: {removed: {deletedAt: 10, restoredAt: 0}}, padding: ''};
 const withoutMarkers = {...model};
 delete withoutMarkers.promptHistoryDeletions;
 model.padding = '月'.repeat(3_000_000 - 1 - JSON.stringify(withoutMarkers).length);
 withoutMarkers.padding = model.padding;
 assert.equal(JSON.stringify(withoutMarkers).length, 2_999_999);

 const result = serializeLibraryModel(model);

 assert.equal(result.pruned, false);
 assert.equal(result.serialized.length > 3_000_000, true);
 assert.ok(Object.hasOwn(model.profiles, 'old'));
});

test('pressure pruning orders snapshots by newest referring record and protects live, parent, and undo profiles', () => {
 const model = pressureModel();
 const historyBefore = JSON.stringify(model.history);

 const result = serializeLibraryModel(model, ['undo']);

 assert.equal(result.pruned, true);
 assert.equal(result.serialized.length < 2_500_000, true);
 assert.deepEqual(Object.keys(model.profiles).sort(), [
  'current', 'current-parent', 'history-parent', 'later', 'latest', 'library', 'screen', 'small', 'undo',
 ]);
 assert.equal(JSON.stringify(model.history), historyBefore);
 assert.deepEqual(model.history[0].selection, {hair: 'kept'});
 assert.deepEqual(model.history[0].prompt, {zh: 'kept prompt'});
 const stored = JSON.parse(result.serialized);
 assert.deepEqual(Object.keys(stored.profiles).sort(), Object.keys(model.profiles).sort());
 assert.deepEqual(stored.profiles.library, model.profiles.library);
});

test('pressure pruning leaves every snapshot when no history-only profile can be removed', () => {
 const model = pressureModel();
 const profilesBefore = Object.keys(model.profiles).sort();
 const protectedIds = ['undo', 'large', 'small', 'later', 'latest'];

 const result = serializeLibraryModel(model, protectedIds);

 assert.equal(result.pruned, false);
 assert.ok(result.serialized.length > 3_000_000);
 assert.deepEqual(Object.keys(model.profiles).sort(), profilesBefore);
});

test('library snapshot storage notifies once only after a pruned model saves', () => {
 let notifications = 0;
 const storage = createLibrarySnapshotStorage({protectedIds: ['undo'], onPruned() { notifications++; }});
 const failed = pressureModel();

 storage.serialize(failed);
 assert.equal(notifications, 0);

 const firstSaved = pressureModel();
 storage.serialize(firstSaved);
 assert.equal(storage.didSave(firstSaved), true);
 assert.equal(notifications, 1);

 const nextSaved = pressureModel();
 storage.serialize(nextSaved);
 assert.equal(storage.didSave(nextSaved), false);
 assert.equal(notifications, 1);
 assert.equal(storage.didSave({}), false);

 const perSaveStorage = createLibrarySnapshotStorage({protectedIds: () => undefined});
 const withAdditionalProtection = pressureModel();
 const serialized = perSaveStorage.serialize(withAdditionalProtection, ['large']);
 assert.ok(Object.hasOwn(JSON.parse(serialized).profiles, 'large'));
});

test('library save and snapshot insertion reject invalid profiles before mutating model', () => {
 const invalid = copy(oldRelease);
 invalid.rules.similarityWeights.removedRow = 0.25;

 const saveState = liveModelFixture();
 const saveStateBefore = copy(saveState);
 let saveCalls = 0;
 assert.throws(() => applyLibrarySave(saveState, 'initial', invalid, {
  save() { saveCalls++; },
 }), /词库配置有误/u);
 assert.equal(saveCalls, 0);
 assert.deepEqual(saveState, saveStateBefore);

 const snapshotState = storedModel();
 const snapshotStateBefore = copy(snapshotState);
 assert.throws(() => saveLibrarySnapshot(snapshotState, invalid, {id: 'invalid-profile'}),
  /词库配置有误/u);
 assert.deepEqual(snapshotState, snapshotStateBefore);
});

test('release save rejects a profile that becomes invalid after update review', async () => {
 const model = storedModel(oldRelease);
 const offer = await offerFor(model);
 offer.profile.rules.similarityWeights.removedRow = 0.25;
 const before = copy(model);
 let saveCalls = 0;

 assert.throws(() => applyLibraryRelease(model, offer, official, {
  accept: true,
  save() { saveCalls++; },
 }), /词库配置有误/u);
 assert.equal(saveCalls, 0);
 assert.deepEqual(model, before);
});
