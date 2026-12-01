import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {generate} from '../engine/engine.mjs';
import {importDesignLibrary} from '../engine/design-library.mjs';
import {filterImageHistory, findImageRatings} from './history-page.mjs';
import {migrateImageJobResultId} from '../images/image-jobs.mjs';
import {archivedManualMaterialKey, importManualMaterials} from '../engine/manual-materials.mjs';
import {feedbackForImageResult, feedbackForTarget, feedbackTargetsForRating, imageRatingOwner, makePromptBackup,
  markPromptHistoryDeleted, matchesRating, mergePromptBackup, promptHistoryRecordIsDeleted, ratingOwnerRecord,
  removePromptHistorySelection, retainImageRatingOwners, saveImageResultFeedback, trimPromptHistory, validatePromptBackup,
  withFeedbackForImageResult, withFeedbackForTarget} from './prompt-history.mjs';

const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const manualId = 'manual-history-fixture';
const record = (id, time, overrides = {}) => ({id, time, profileId: 'initial', seed: id, selection: generate(profile, id).selection,
  prompt: {zh: '中文提示词', en: 'English prompt'}, edits: {}, ...overrides});
const state = overrides => ({library: 'initial', profiles: {initial: structuredClone(profile)}, history: [], manualMaterials: {}, ...overrides});

test('updating and clearing a legacy image rating retires its fallback without touching design', () => {
  const design = {rating: '一般', target: 'design'};
  const image = {rating: '喜欢', target: 'image', imageResultId: 'old-result'};
  const owner = record('legacy-rating', 1, {feedbackByTarget: {design, image}});

  const unrelated = withFeedbackForImageResult(owner, 'other-result', 0, null);
  assert.equal(feedbackForImageResult(unrelated, 'old-result', 0), image);

  const changed = withFeedbackForImageResult(owner, 'old-result', 0, {rating: '不喜欢'});
  const cleared = withFeedbackForImageResult(changed, 'old-result', 0, null);
  assert.equal(feedbackForImageResult(cleared, 'old-result', 0), null);
  assert.equal(feedbackForTarget(cleared, 'design'), design);

  const orphan = record('pruned-rating', 1, {legacyImageFeedback: image});
  assert.equal(feedbackForTarget(orphan, 'image', 'other-result'), null);
  assert.equal(feedbackForImageResult(withFeedbackForImageResult(orphan, 'old-result', 0, null), 'old-result', 0), null);
});

test('an unbound legacy rating is retired only after a legacy result is matched', () => {
  const image = {rating: '喜欢', target: 'image'};
  const owner = record('unbound-rating', 1, {feedback: image});
  assert.equal(feedbackForTarget(withFeedbackForImageResult(owner, 'new-result', 0, null), 'image'), image);
  const cleared = withFeedbackForImageResult(owner, 'matched-result', 0, null, {allowUnboundLegacy: true});
  assert.equal(feedbackForTarget(cleared, 'image'), null);
});

test('prompt export includes only relevant profiles and saved manual entries and strips unrelated data', () => {
  const entry = record('one', 1);
  entry.selection.hair = manualId;
  const local = state({history: [entry], archivedManualMaterials: {[manualId]: {id: manualId, zh: '发型', en: 'Hair', key: 'hidden-credential'}},
    config: {key: 'hidden-credential'}});
  local.profiles.initial.branches[0].en = {key: 'hidden-credential'};
  local.profiles.initial.styles[0].tags = [{key: 'hidden-credential'}];
  local.profiles.other = profile;
  const backup = makePromptBackup(local);
  assert(!JSON.stringify(backup).includes('hidden-credential'));
  assert.deepEqual(Object.keys(backup.profiles), ['initial']);
  assert.equal(backup.manualMaterials.hair[0].id, manualId);
});

test('history without a library snapshot keeps prompt, selection, ratings, and materials through backup', () => {
  const currentProfile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
  const selection = {...generate(currentProfile, 'missing-library-record').selection, orphanLayer: 'manual-orphan-layer'};
  const unprofiled = record('missing-library-record', 1, {
    profileId: 'removed-library-version',
    profileVersion: 'removed-library-version-tag',
    selection,
    prompt: {zh: '保留的中文提示词', en: 'Saved English prompt'},
  });
  const designRated = withFeedbackForTarget(unprofiled, 'design', {
    rating: '喜欢', note: 'Keep design rating', time: 2, selection: {...selection},
  });
  const local = state({library: 'current', profiles: {current: currentProfile}, history: [designRated],
    manualMaterials: {orphanLayer: [{id: 'manual-orphan-layer', zh: '孤立素材', en: 'Orphan material'}]}});
  const image = {id: 'image-without-library', castId: unprofiled.id};

  assert.equal(saveImageResultFeedback(local, imageRatingOwner(local, image), image, 0, {
    rating: '不喜欢', target: 'image', note: 'Keep image rating', time: 3,
  }), true);

  const backup = makePromptBackup(local, [image]);
  assert.deepEqual(Object.keys(backup.profiles), []);
  assert.deepEqual(backup.records[0].selection, selection);
  assert.equal(backup.records[0].profileVersion, 'removed-library-version-tag');
  assert.equal(backup.records[0].prompt.en, 'Saved English prompt');
  assert.equal(backup.manualMaterials.orphanLayer[0].en, 'Orphan material');

  const validated = validatePromptBackup(JSON.parse(JSON.stringify(backup)));
  const imported = mergePromptBackup(state({library: 'current', profiles: {current: currentProfile}}), validated, 10);
  const restored = imported.patch.history[0];
  assert.deepEqual(restored.selection, selection);
  assert.equal(restored.prompt.zh, '保留的中文提示词');
  assert.equal(restored.profileVersion, 'removed-library-version-tag');
  assert.equal(feedbackForTarget(restored, 'design').note, 'Keep design rating');
  assert.equal(feedbackForImageResult(restored, image.id, 0).note, 'Keep image rating');
  assert.equal(imported.patch.archivedManualMaterials['manual-orphan-layer'].en, 'Orphan material');

  const restoredModel = {library: 'current', profiles: imported.patch.profiles, history: imported.patch.history,
    manualMaterials: imported.patch.manualMaterials ?? {}, archivedManualMaterials: imported.patch.archivedManualMaterials,
    imageRatingOwners: imported.patch.imageRatingOwners};
  const repeatedBackup = makePromptBackup(restoredModel);
  const repeatedImport = mergePromptBackup(state({library: 'current', profiles: {current: currentProfile}}),
    validatePromptBackup(JSON.parse(JSON.stringify(repeatedBackup))), 10);
  assert.equal(repeatedImport.patch.history[0].profileId, 'removed-library-version');
  assert.equal(repeatedImport.patch.history[0].profileVersion, 'removed-library-version-tag');
  assert.deepEqual(repeatedImport.patch.history[0].selection, selection);
});

test('an unavailable library ID is remapped once if it collides with a local profile', () => {
  const missingProfileId = 'shared-library-id';
  const sourceRecord = record('missing-library-collision', 1, {
    profileId: missingProfileId,
    profileVersion: 'source-version',
    selection: {skinTone: 'unspecified', background: 'bokeh'},
  });
  const source = state({library: missingProfileId, profiles: {}, history: [sourceRecord]});
  const localProfile = structuredClone(profile);
  localProfile.profileVersion = 'unrelated-local-version';
  const local = state({library: missingProfileId, profiles: {[missingProfileId]: localProfile}});
  const backup = validatePromptBackup(makePromptBackup(source));

  const imported = mergePromptBackup(local, backup, 10);
  const restored = imported.patch.history[0];
  assert.notEqual(restored.profileId, missingProfileId);
  assert.equal(restored.profileVersion, 'source-version');
  assert.equal(Object.hasOwn(imported.patch.profiles, restored.profileId), false);
  assert.deepEqual(restored.selection, sourceRecord.selection);

  const repeatedBackup = makePromptBackup({...local, ...imported.patch});
  const repeatedImport = mergePromptBackup(local, validatePromptBackup(repeatedBackup), 10);
  assert.equal(repeatedImport.patch.history[0].profileId, restored.profileId);
  assert.equal(repeatedImport.patch.history[0].profileVersion, 'source-version');
  assert.equal(Object.hasOwn(repeatedImport.patch.profiles, restored.profileId), false);
});

test('image cast snapshot keeps opaque selection and ratings when its library is unavailable', () => {
  const selection = {skinTone: 'unspecified', background: 'bokeh'};
  const image = {
    id: 'image-with-snapshot-only',
    castId: 'snapshot-only-cast',
    castSnapshot: {id: 'snapshot-only-cast', seed: 'snapshot-seed', time: 1, selection},
  };
  const local = state({library: 'current', profiles: {current: structuredClone(profile)}});
  const owner = imageRatingOwner(local, image);

  assert.deepEqual(owner.selection, selection);
  assert.equal(saveImageResultFeedback(local, owner, image, 0, {
    rating: '喜欢', target: 'image', note: 'Snapshot rating', time: 2,
  }), true);

  const validated = validatePromptBackup(JSON.parse(JSON.stringify(makePromptBackup(local, [image]))));
  const imported = mergePromptBackup(state({library: 'current', profiles: {current: structuredClone(profile)}}), validated, 10);
  const restoredOwner = imported.patch.imageRatingOwners[image.castId];
  assert.deepEqual(restoredOwner.selection, selection);
  assert.equal(feedbackForImageResult(restoredOwner, image.id, 0).note, 'Snapshot rating');
});

test('Japanese prompt, edit, parent, profile and material text round-trip without migrating old records', () => {
  const profileWithJapanese = structuredClone(profile);
  profileWithJapanese.branches[0].ja = '甘くてふんわり';
  profileWithJapanese.palettes[0].hairColors[0].ja = '黒髪';
  const base = record('ja-parent', 1, {prompt: {zh: '中文', en: 'English', ja: '日本語'}});
  const japaneseRecord = record('ja-record', 2, {
    language: 'ja',
    seed: base.seed,
    selection: {...base.selection, hair: manualId},
    prompt: {zh: '中文提示', en: 'English prompt', ja: '月明かりの庭'},
    edits: {ja: '手動で編集したプロンプト'},
    variant: 1,
    parentCast: {
      id: base.id,
      seed: base.seed,
      profileId: 'initial',
      profileVersion: profileWithJapanese.profileVersion,
      language: 'ja',
      selection: {...base.selection},
      prompt: {zh: '親の中文', en: 'Parent English', ja: '親の日本語'},
    },
  });
  const material = {id: manualId, zh: '手动发型', en: 'Manual hairstyle', ja: '手動の髪型'};
  const legacyOwner = {
    id: 'ja-pruned-owner',
    seed: 'owner-seed',
    time: 4,
    language: 'ja',
    selection: {...base.selection},
    prompt: {zh: '旧中文', en: 'Old English', ja: '古い日本語'},
    edits: {ja: '古い手動編集'},
    legacyImageFeedback: {rating: '喜欢', target: 'image', time: 4, selection: {...base.selection}},
  };
  const backup = makePromptBackup(state({
    profiles: {initial: profileWithJapanese},
    history: [japaneseRecord],
    manualMaterials: {hair: [material]},
    imageRatingOwners: {[legacyOwner.id]: legacyOwner},
  }));
  const restored = validatePromptBackup(backup);

  assert.equal(restored.records[0].prompt.ja, japaneseRecord.prompt.ja);
  assert.equal(restored.records[0].language, 'ja');
  assert.equal(restored.records[0].edits.ja, japaneseRecord.edits.ja);
  assert.equal(restored.records[0].parentCast.prompt.ja, '親の日本語');
  assert.equal(restored.records[0].parentCast.language, 'ja');
  assert.equal(restored.profiles.get('initial').branches[0].ja, '甘くてふんわり');
  assert.equal(restored.profiles.get('initial').palettes[0].hairColors[0].ja, '黒髪');
  assert.equal(restored.manualMaterials.get(manualId).ja, '手動の髪型');
  assert.equal(restored.imageRatingOwners[legacyOwner.id].prompt.ja, '古い日本語');
  assert.equal(restored.imageRatingOwners[legacyOwner.id].language, 'ja');
  assert.equal(restored.imageRatingOwners[legacyOwner.id].edits.ja, '古い手動編集');

  const oldRecord = record('legacy-no-ja', 3);
  const legacyBackup = validatePromptBackup(makePromptBackup(state({history: [oldRecord]})));
  assert.deepEqual(legacyBackup.records[0].prompt, oldRecord.prompt);
  assert.equal(Object.hasOwn(legacyBackup.records[0].prompt, 'ja'), false);
  assert.equal(Object.hasOwn(legacyBackup.records[0], 'language'), false);
});

test('prompt edit timestamps round-trip through backups while older records remain valid', () => {
  const time = 1764000000000;
  const edited = record('timestamped-edit', 1, {edits: {en: 'Saved prompt edit'}, editTimes: {en: time, zh: 1e300, invalid: 'later'}});
  const backup = makePromptBackup(state({history: [edited]}));

  assert.deepEqual(backup.records[0].editTimes, {en: time});
  assert.deepEqual(validatePromptBackup(backup).records[0].editTimes, {en: time});

  const oldBackup = makePromptBackup(state({history: [record('older-edit', 2, {edits: {en: 'Old saved edit'}})]}));
  assert.equal(Object.hasOwn(oldBackup.records[0], 'editTimes'), false);
  assert.deepEqual(validatePromptBackup(oldBackup).records[0].edits, {en: 'Old saved edit'});
});

test('prompt backup preserves validated hair and eye color weights', () => {
  const weightedProfile = structuredClone(profile);
  weightedProfile.palettes[0].hairColors[0].weight = 7;
  weightedProfile.palettes[0].eyeColors[0].weight = 13;
  const entry = record('weighted-colors', 1);
  const backup = makePromptBackup(state({profiles: {initial: weightedProfile}, history: [entry]}));
  const restored = validatePromptBackup(backup).profiles.get('initial');

  assert.equal(restored.palettes[0].hairColors[0].weight, 7);
  assert.equal(restored.palettes[0].eyeColors[0].weight, 13);
  assert.equal(Object.hasOwn(restored.palettes[0].hairColors[1], 'weight'), false);
});

test('archived casts export and re-import legacy weights without rounding or clamping', () => {
  const legacy = structuredClone(profile);
  legacy.branches[0].weight = 1_000_001;
  legacy.palettes[0].hairColors[0].weight = 1_200_000.25;
  legacy.pools.hair[0].weight = 3_000_000;
  const backup = makePromptBackup(state({profiles: {initial: legacy}, history: [record('legacy-weight', 1)]}));
  const reimported = validatePromptBackup(JSON.parse(JSON.stringify(backup)));
  const restored = mergePromptBackup(state({}), reimported, 10);
  const {profileId} = restored.patch.history[0];
  const saved = restored.patch.profiles[profileId];
  assert.deepEqual(saved.branches, legacy.branches);
  assert.deepEqual(saved.palettes, legacy.palettes);
  assert.deepEqual(saved.pools, legacy.pools);
  backup.profiles.initial.palettes[0].hairColors[0].weight = Infinity;
  assert.throws(() => validatePromptBackup(backup), /非负有限数值/u);
});

test('manual material merge keeps a conflicting Japanese translation under a remapped ID', () => {
  const existing = record('local-ja-material', 1, {selection: {...generate(profile, 'local-ja-material').selection, hair: manualId}});
  const incoming = record('incoming-ja-material', 2, {selection: {...existing.selection}});
  const local = state({history: [existing], manualMaterials: {
    hair: [{id: manualId, zh: '发型', en: 'Hair', ja: '髪型 A'}],
  }});
  const imported = {
    records: [incoming],
    profiles: new Map([['initial', structuredClone(profile)]]),
    manualMaterials: new Map([[manualId, {id: manualId, zh: '发型', en: 'Hair', ja: '髪型 B', manual: true}]]),
  };

  const result = mergePromptBackup(local, imported, 10);
  const importedRecord = result.patch.history.find(entry => entry.id === incoming.id);
  const remappedId = importedRecord.selection.hair;
  assert.notEqual(remappedId, manualId);
  assert.equal(result.patch.archivedManualMaterials[remappedId].ja, '髪型 B');
});

test('restoring deduplicates recorded prompts and remaps conflicting library and manual IDs', () => {
  const first = record('existing', 10);
  first.selection.hair = manualId;
  const remote = record('remote', 20, {selection: {...first.selection}, edits: {en: 'My edited prompt'}});
  remote.feedback = {rating: '喜欢', target: 'design', note: '', time: 21, selection: {...remote.selection}};
  remote.feedbackByTarget = {design: remote.feedback, image: {rating: '一般', target: 'image', note: '成图', time: 22,
    selection: {...remote.selection}}};
  const changed = structuredClone(profile);
  changed.profileVersion = 'new-test-profile';
  const local = state({current: first, history: [first], manualMaterials: {hair: [{id: manualId, zh: '本地发型', en: 'Local hair'}]}});
  const source = state({profiles: {initial: changed}, history: [first, remote], manualMaterials: {hair: [{id: manualId, zh: '备份发型', en: 'Backup hair'}]}});
  const restored = mergePromptBackup(local, validatePromptBackup(makePromptBackup(source)), 10);
  assert.equal(restored.added, 1);
  assert.equal(restored.duplicates, 1);
  assert.equal(restored.patch.history[0], first);
  const restoredRemote = restored.patch.history[1];
  assert.notEqual(restoredRemote.profileId, 'initial');
  assert.equal(restored.patch.profiles[restoredRemote.profileId].profileVersion, changed.profileVersion);
  assert.equal(restoredRemote.edits.en, 'My edited prompt');
  assert.notEqual(restoredRemote.selection.hair, manualId);
  assert.equal(restored.patch.archivedManualMaterials[restoredRemote.selection.hair].zh, '备份发型');
  assert.equal(restoredRemote.feedback.selection.hair, restoredRemote.selection.hair);
  assert.equal(restoredRemote.feedbackByTarget.image.selection.hair, restoredRemote.selection.hair);
});

test('import restores a deleted prompt record and advances its deletion marker', () => {
  const remote = record('deleted-backup-record', 10, {edits: {en: 'Saved edit'}});
  const source = state({history: [remote]});
  const backup = validatePromptBackup(makePromptBackup(source));
  const current = structuredClone(remote);
  const deletions = markPromptHistoryDeleted({}, remote.id);
  const local = state({current, history: [], promptHistoryDeletions: deletions});

  const restored = mergePromptBackup(local, backup, 10);
  const marker = restored.patch.promptHistoryDeletions[remote.id];

  assert.equal(restored.added, 1);
  assert.equal(restored.patch.history[0].id, remote.id);
  assert.equal(restored.patch.history[0].edits.en, 'Saved edit');
  assert.equal(marker.restoredAt > marker.deletedAt, true);
  assert.equal(promptHistoryRecordIsDeleted(restored.patch, remote.id), false);
});

test('a zero retention count clears history while leaving the current design available', () => {
  const current = record('current', 5, {profileId: 'previous'});
  current.selection.hair = manualId;
  const local = state({current, history: [current], profiles: {initial: profile, previous: profile, unused: profile}, archivedManualMaterials: {
    [manualId]: {id: manualId, zh: '自定义发型', en: 'Custom hair'},
  }});
  const result = trimPromptHistory(local, 0);
  assert.deepEqual(result.history, []);
  assert.deepEqual(Object.keys(result.profiles), ['initial', 'previous']);
  assert.equal(result.archivedManualMaterials[manualId].zh, '自定义发型');
  assert.throws(() => validatePromptBackup({records: [record('bad\0id', 1)], profiles: {initial: profile}, manualMaterials: {}}), /格式无效/);
});

test('retention keeps scoped archived library values referenced by current and parent casts', () => {
  const current = record('current-archived-value', 5, {
    selection: {...generate(profile, 'current-archived-value').selection, hair: 'deleted-hair'},
    parentCast: {id: 'parent-archived-value', profileId: 'initial', selection: {branch: 'deleted-branch'}, seed: 'parent'},
  });
  const hairKey = archivedManualMaterialKey('hair', 'deleted-hair');
  const branchKey = archivedManualMaterialKey('branch', 'deleted-branch');
  const staleKey = archivedManualMaterialKey('hair', 'unused-hair');
  const local = state({current, history: [current], archivedManualMaterials: {
    [hairKey]: {id: 'deleted-hair', zh: '旧发型', en: 'Old hair', archivedFromLibrary: true},
    [branchKey]: {id: 'deleted-branch', zh: '旧分支', archivedFromLibrary: true},
    [staleKey]: {id: 'unused-hair', zh: '未使用', en: 'Unused', archivedFromLibrary: true},
  }});

  const trimmed = trimPromptHistory(local, 0);

  assert.equal(trimmed.archivedManualMaterials[hairKey].en, 'Old hair');
  assert.equal(trimmed.archivedManualMaterials[branchKey].zh, '旧分支');
  assert.equal(Object.hasOwn(trimmed.archivedManualMaterials, staleKey), false);
});

test('retention keeps scoped archived values referenced by stored keys outside the profile rows', () => {
  const current = record('current-unknown-row-value', 5, {
    selection: {...generate(profile, 'current-unknown-row-value').selection, legacyHairLayer: 'archived-hair-layer',
      legacyAccessory: 'manual-unknown-row'},
  });
  const archiveKey = archivedManualMaterialKey('legacyHairLayer', 'archived-hair-layer');
  const local = state({current, history: [current], archivedManualMaterials: {
    [archiveKey]: {id: 'archived-hair-layer', zh: '归档发层', en: 'Archived hair layer', archivedFromLibrary: true},
    'manual-unknown-row': {id: 'manual-unknown-row', zh: '归档配饰', en: 'Archived accessory'},
  }});

  const trimmed = trimPromptHistory(local, 0);

  assert.equal(trimmed.archivedManualMaterials[archiveKey].en, 'Archived hair layer');
  assert.equal(trimmed.archivedManualMaterials['manual-unknown-row'].en, 'Archived accessory');
});

test('archived built-in values export, validate and merge back with scoped IDs', () => {
  const sourceProfile = structuredClone(profile);
  const removedHair = sourceProfile.pools.hair.pop();
  const removedBranch = sourceProfile.branches.pop();
  assert.equal(typeof removedBranch.en, 'undefined');
  const selection = {...generate(profile, 'archived-backup').selection, hair: removedHair.id, branch: removedBranch.id};
  const entry = record('archived-backup', 10, {selection});
  sourceProfile.profileVersion = 'without-archived-values';
  const hairKey = archivedManualMaterialKey('hair', removedHair.id);
  const branchKey = archivedManualMaterialKey('branch', removedBranch.id);
  const local = state({history: [entry], profiles: {initial: sourceProfile}, archivedManualMaterials: {
    [hairKey]: {...removedHair, archivedFromLibrary: true},
    [branchKey]: {...removedBranch, archivedFromLibrary: true},
  }});
  const backup = makePromptBackup(local);

  assert.equal(backup.archivedMaterials.hair[0].id, removedHair.id);
  assert.equal(backup.archivedMaterials.branch[0].id, removedBranch.id);
  const validated = validatePromptBackup(backup);
  assert.equal(validated.records[0].selection.branch, removedBranch.id);
  const merged = mergePromptBackup(state({history: [], profiles: {initial: structuredClone(profile)}}), validated, 10);

  assert.equal(merged.patch.archivedManualMaterials[hairKey].en, removedHair.en);
  assert.equal(merged.patch.archivedManualMaterials[branchKey].zh, removedBranch.zh);
  assert.equal(merged.patch.history[0].selection.hair, removedHair.id);
  assert.equal(merged.patch.history[0].selection.branch, removedBranch.id);
});

test('a long imported library material survives backup export and import while manual entries stay capped', () => {
  const longZh = '发'.repeat(512);
  const longEn = 'hair '.repeat(80).trim();
  const longJa = '髪'.repeat(300);
  const imported = importDesignLibrary(profile, {}, {
    ...structuredClone(profile),
    pools: {
      ...structuredClone(profile.pools),
      hair: [...profile.pools.hair, {id: 'long-library-hair', zh: longZh, en: longEn, ja: longJa, weight: 1, tags: []}],
    },
  }, 'replace');
  const libraryMaterial = imported.profile.pools.hair.at(-1);
  assert.equal(libraryMaterial.zh, longZh);
  assert.equal(libraryMaterial.en, longEn);
  assert.equal(libraryMaterial.ja, longJa);

  const sourceProfile = structuredClone(imported.profile);
  sourceProfile.profileVersion = 'without-long-library-hair';
  sourceProfile.pools.hair = sourceProfile.pools.hair.filter(entry => entry.id !== libraryMaterial.id);
  const cast = record('long-library-backup', 1, {
    selection: {...generate(imported.profile, 'long-library-backup').selection, hair: libraryMaterial.id},
  });
  const archiveKey = archivedManualMaterialKey('hair', libraryMaterial.id);
  const source = state({
    history: [cast],
    profiles: {initial: sourceProfile},
    archivedManualMaterials: {[archiveKey]: {...libraryMaterial, archivedFromLibrary: true}},
  });

  const backup = makePromptBackup(source);
  const validated = validatePromptBackup(backup);
  const restored = mergePromptBackup(state({profiles: {initial: structuredClone(sourceProfile)}}), validated, 10);

  assert.equal(backup.archivedMaterials.hair[0].zh, longZh);
  assert.equal(backup.archivedMaterials.hair[0].en, longEn);
  assert.equal(backup.archivedMaterials.hair[0].ja, longJa);
  assert.equal(restored.patch.archivedManualMaterials[archiveKey].zh, longZh);
  assert.equal(restored.patch.archivedManualMaterials[archiveKey].en, longEn);
  assert.equal(restored.patch.archivedManualMaterials[archiveKey].ja, longJa);
  const manualBackup = structuredClone(backup);
  manualBackup.manualMaterials = {hair: [{id: 'manual-too-long', zh: '发'.repeat(241), en: 'Hair'}]};
  assert.throws(() => validatePromptBackup(manualBackup));
  assert.throws(() => importManualMaterials({}, {
    hair: [{id: 'manual-long-hair', zh: '发'.repeat(241), en: 'Hair'}],
  }), /240/u);
});

test('with prompt retention off, a current cast’s image rating reaches History and backup and survives the next roll', () => {
  const current = record('unretained-cast', 1);
  const next = record('next-cast', 3);
  const local = state({current});
  const image = {id: 'retained-image', castId: current.id};
  const rating = {rating: '喜欢', note: 'Keep the image note', time: 2};
  const ratings = (model, result) => findImageRatings([...model.history, ...Object.values(model.imageRatingOwners)], result);
  const likes = () => filterImageHistory([image], {rating: '喜欢', ratingForRecord: result => ratings(local, result)});

  assert.equal(saveImageResultFeedback(local, imageRatingOwner(local, image), image, 0, rating), true);
  assert.deepEqual(likes(), [image]);
  const restored = validatePromptBackup(makePromptBackup(local, [image]));
  assert.deepEqual(restored.records, []);
  assert.equal(ratings({history: [], imageRatingOwners: restored.imageRatingOwners}, image)[0].note, rating.note);

  local.current = next;
  local.history.push(next);
  Object.assign(local, trimPromptHistory(local, 0));
  assert.deepEqual(likes(), [image]);
  assert.equal(ratings(local, image)[0].note, rating.note);

  assert.equal(saveImageResultFeedback(local, imageRatingOwner(local, image), image, 0, null), true);
  assert.deepEqual(likes(), []);
  assert.deepEqual(makePromptBackup(local, [image]).imageRatingOwners, {});
});

test('an older image without a cast ID stays editable after its rated cast leaves the Studio', () => {
  const current = record('legacy-image-cast', 1);
  const local = state({current});
  const image = {id: 'legacy-image-result', seed: current.seed, language: 'en', prompt: current.prompt.en, time: 2};
  const rate = feedback => saveImageResultFeedback(local, imageRatingOwner(local, image), image, 0, feedback);

  assert.equal(rate({rating: '喜欢', note: 'First note', time: 3}), true);
  assert.equal(imageRatingOwner(local, image).profileId, current.profileId);
  local.current = record('next-legacy-cast', 4);

  assert.equal(rate({rating: '喜欢', note: 'Updated note', time: 5}), true);
  assert.equal(feedbackForImageResult(imageRatingOwner(local, image), image.id, 0).note, 'Updated note');
  assert.equal(rate(null), true);
  assert.equal(feedbackForImageResult(imageRatingOwner(local, image), image.id, 0), null);
  assert.equal(rate({rating: '喜欢', note: 'Updated note', time: 5}), true);
  assert.equal(feedbackForImageResult(imageRatingOwner(local, image), image.id, 0).note, 'Updated note');
});

const ratedRecords = [
  {id: '喜欢', feedback: {rating: '喜欢'}},
  {id: '一般', feedback: {rating: '一般'}},
  {id: '不喜欢', feedback: {rating: '不喜欢'}},
  {id: '未评价'},
  {id: '评价缺少rating', feedback: {}},
];

test('matchesRating with empty filter includes rated and unrated records', () => {
  assert.deepEqual(ratedRecords.filter(entry => matchesRating(entry, '')).map(entry => entry.id),
    ['喜欢', '一般', '不喜欢', '未评价', '评价缺少rating']);
});

for (const rating of ['喜欢', '一般', '不喜欢']) {
  test(`matchesRating filters for ${rating}`, () => {
    assert.deepEqual(ratedRecords.filter(entry => matchesRating(entry, rating)).map(entry => entry.id), [rating]);
  });
}

test('matchesRating with none includes only unrated records', () => {
  assert.deepEqual(ratedRecords.filter(entry => matchesRating(entry, 'none')).map(entry => entry.id),
    ['未评价', '评价缺少rating']);
});

test('matchesRating with unknown filter includes every record', () => {
  assert.deepEqual(ratedRecords.filter(entry => matchesRating(entry, 'unknown')).map(entry => entry.id),
    ratedRecords.map(entry => entry.id));
});

test('rating filters inspect both documented feedback targets', () => {
  const liked = ratedRecords[0].feedback.rating;
  const disliked = ratedRecords[2].feedback.rating;
  const entry = record('two-target-filter', 1, {feedback: {
    design: {rating: liked, note: 'Good design'},
    image: {rating: disliked, note: 'Image needs work'},
  }});
  assert(matchesRating(entry, liked));
  assert(matchesRating(entry, disliked));
  assert(!matchesRating(entry, 'none'));
  assert.equal(feedbackForTarget(entry, 'design').rating, liked);
  assert.equal(feedbackForTarget(entry, 'image').rating, disliked);
});

test('History rating labels include only target that matched active filter', () => {
  const liked = ratedRecords[0].feedback.rating;
  const disliked = ratedRecords[2].feedback.rating;
  const entry = record('target-label-filter', 1, {feedback: {
    design: {rating: liked},
    image: {rating: disliked},
  }});
  assert.deepEqual(feedbackTargetsForRating(entry, liked), ['design']);
  assert.deepEqual(feedbackTargetsForRating(entry, disliked), ['image']);
  assert.deepEqual(feedbackTargetsForRating(entry, ''), ['design', 'image']);
  assert.deepEqual(feedbackTargetsForRating(entry, 'none'), []);
});

test('image rating owner stays bound to its cast or becomes unavailable', () => {
  const imageOwner = record('image-owner', 1);
  const current = record('current-cast', 2);
  assert.equal(ratingOwnerRecord(current, [imageOwner], 'image', imageOwner.id), imageOwner);
  assert.equal(ratingOwnerRecord(current, [], 'image', imageOwner.id), null);
  assert.equal(ratingOwnerRecord(current, [], 'design', imageOwner.id), current);
});

test('matchesRating treats feedback without rating as unrated', () => {
  const entry = ratedRecords.find(item => item.id === '评价缺少rating');
  assert(matchesRating(entry, 'none'));
  for (const rating of ['喜欢', '一般', '不喜欢']) assert(!matchesRating(entry, rating));
});

test('the History filter and its labels use the same rating when legacy and target ratings coexist', () => {
  const record = {
    feedback: {rating: '喜欢', target: 'image'},
    feedbackByTarget: {image: {rating: '不喜欢', target: 'image'}},
  };
  assert.equal(matchesRating(record, '喜欢'), false);
  assert.equal(matchesRating(record, '不喜欢'), true);
  assert.deepEqual(feedbackTargetsForRating(record, '不喜欢'), ['image']);
});

test('legacy image feedback stays hidden from design and survives a design rating', () => {
  const selection = generate(profile, 'legacy-image').selection;
  const legacy = record('legacy-image', 1, {feedback: {
    rating: '喜欢', target: 'image', note: '成图备注', time: 2, selection: {...selection},
  }});
  assert.equal(feedbackForTarget(legacy, 'design'), null);
  assert.equal(feedbackForTarget(legacy, 'image').note, '成图备注');
  assert.equal(feedbackForTarget(legacy, 'image', 'new-image-batch').note, '成图备注');

  const designFeedback = {rating: '一般', target: 'design', note: '设定备注', time: 3, selection: {...selection}};
  const rated = withFeedbackForTarget(legacy, 'design', designFeedback);
  assert.equal(feedbackForTarget(rated, 'design').note, '设定备注');
  assert.equal(feedbackForTarget(rated, 'image').note, '成图备注');
  assert.equal(rated.feedback.target, 'design');
});

test('clearing a target preserves other rating and restoring undo restores its note exactly', () => {
  const entry = record('two-targets', 1);
  const designFeedback = {rating: '喜欢', target: 'design', note: '发型很合适', time: 5, selection: {...entry.selection}};
  const imageFeedback = {rating: '不喜欢', target: 'image', note: '颜色偏暗', time: 6, imageResultId: 'image-batch-3',
    selection: {...entry.selection}};
  const both = withFeedbackForTarget(withFeedbackForTarget(entry, 'design', designFeedback), 'image', imageFeedback);
  assert.equal(feedbackForTarget(both, 'image', 'image-batch-3').note, '颜色偏暗');
  assert.equal(feedbackForTarget(both, 'image', 'image-batch-4'), null);

  const cleared = withFeedbackForTarget(both, 'design', null);
  assert.equal(feedbackForTarget(cleared, 'design'), null);
  assert.deepEqual(feedbackForTarget(cleared, 'image'), imageFeedback);
  const restored = withFeedbackForTarget(cleared, 'design', designFeedback);
  assert.deepEqual(feedbackForTarget(restored, 'design'), designFeedback);
  assert.deepEqual(feedbackForTarget(restored, 'image'), imageFeedback);
  const clearedBoth = withFeedbackForTarget(cleared, 'image', null);
  assert.equal(Object.hasOwn(clearedBoth, 'feedback'), false);
  assert.equal(Object.hasOwn(clearedBoth, 'feedbackByTarget'), false);
});

test('image ratings stay independent by result and image index on their cast', () => {
  const entry = record('rated-cast-images', 1);
  const first = {rating: '喜欢', target: 'image', note: 'First image', time: 2, selection: {...entry.selection}};
  const second = {rating: '一般', target: 'image', note: 'Second image', time: 3, selection: {...entry.selection}};
  const anotherResult = {rating: '不喜欢', target: 'image', note: 'Later result', time: 4, selection: {...entry.selection}};
  const rated = withFeedbackForImageResult(
    withFeedbackForImageResult(
      withFeedbackForImageResult(entry, 'image-batch-one', 0, first), 'image-batch-one', 1, second),
    'image-batch-two', 0, anotherResult);

  assert.equal(feedbackForImageResult(rated, 'image-batch-one', 0).note, 'First image');
  assert.equal(feedbackForImageResult(rated, 'image-batch-one', 1).rating, '一般');
  assert.equal(feedbackForImageResult(rated, 'image-batch-two', 0).rating, '不喜欢');
  assert.equal(feedbackForImageResult(rated, 'image-batch-one', 2), null);
  assert.equal(feedbackForTarget(rated, 'image').rating, '不喜欢');
  assert.deepEqual(feedbackTargetsForRating(rated, '喜欢'), ['image']);
  assert.deepEqual(feedbackTargetsForRating(rated, '一般'), ['image']);

  const cleared = withFeedbackForImageResult(rated, 'image-batch-one', 0, null);
  assert.equal(feedbackForImageResult(cleared, 'image-batch-one', 0), null);
  assert.equal(feedbackForImageResult(cleared, 'image-batch-one', 1).note, 'Second image');
  assert.equal(feedbackForImageResult(cleared, 'image-batch-two', 0).note, 'Later result');
});

test('per-image feedback survives backup round trip and history pruning', () => {
  const owner = record('rated-cast-images-backup', 1);
  const feedback = {rating: '一般', target: 'image', note: 'Keep this image', time: 3, selection: {...owner.selection}};
  const rated = withFeedbackForImageResult(owner, 'image-batch-backup', 2, feedback);
  const restored = validatePromptBackup(makePromptBackup(state({history: [rated]}))).records[0];

  assert.equal(feedbackForImageResult(restored, 'image-batch-backup', 2).note, 'Keep this image');
  assert.equal(feedbackForImageResult(restored, 'image-batch-backup', 0), null);
  assert.equal(feedbackForTarget(restored, 'image').imageIndex, 2);
  assert.deepEqual(trimPromptHistory({history: [restored], profiles: {initial: profile}, library: 'initial'}, 1).history, [restored]);
});

test('pruning moves rated image owners into compact backup metadata', () => {
  const cast = record('pruned-image-owner', 1);
  const rated = withFeedbackForImageResult(cast, 'image-kept-after-prune', 1, {
    rating: '喜欢', target: 'image', note: 'Still reachable', time: 2, selection: {...cast.selection},
  });
  const trimmed = trimPromptHistory(state({history: [rated]}), 0);
  assert.deepEqual(trimmed.history, []);
  assert.equal(feedbackForImageResult(trimmed.imageRatingOwners[cast.id], 'image-kept-after-prune', 1).note, 'Still reachable');

  const backup = makePromptBackup(state({imageRatingOwners: trimmed.imageRatingOwners}));
  const validated = validatePromptBackup(backup);
  const restored = mergePromptBackup(state({}), validated, 10).patch;
  assert.equal(restored.history.length, 0);
  assert.equal(feedbackForImageResult(restored.imageRatingOwners[cast.id], 'image-kept-after-prune', 1).note, 'Still reachable');
});

test('retention removes expired image notes only when the owning cast is also outside retention', () => {
  const ratedImage = (cast, imageId, note) => withFeedbackForImageResult(cast, imageId, 0, {
    rating: '喜欢', target: 'image', note, time: 7,
  });
  const expired = ratedImage(record('expired-cast', 1), 'removed-image', 'Private expired note');
  const kept = ratedImage(ratedImage(record('image-only-cast', 2), 'kept-image', 'Keep with image'),
    'removed-sibling', 'Private sibling note');
  const current = ratedImage(record('current-cast', 3), 'removed-current-image', 'Keep with current cast');
  const input = state({history: [expired, kept, current], current});
  const trimmed = {...input, ...trimPromptHistory(input, 0)};
  const images = [{id: 'kept-image', castId: kept.id}];
  const owners = retainImageRatingOwners(trimmed, images);
  assert.deepEqual(Object.keys(owners).sort(), [kept.id, current.id].sort());
  assert.deepEqual(Object.keys(owners[kept.id].imageFeedbackByResult), ['kept-image']);
  assert.deepEqual(Object.keys(owners[current.id].imageFeedbackByResult), ['removed-current-image']);
  const backup = makePromptBackup(trimmed, images);
  assert.equal(backup.records.length, 0);
  assert.doesNotMatch(JSON.stringify(backup), /Private (expired|sibling) note/);
  assert.match(JSON.stringify(backup), /Keep with image/);
});

test('import retention preserves ratings for images whose cast leaves the prompt limit', () => {
  const oldCast = record('older-rated-cast', 1);
  const ratedOldCast = withFeedbackForImageResult(oldCast, 'image-outlives-cast', 0, {
    rating: '喜欢', target: 'image', note: 'Keep this image rating', time: 2,
    selection: {...oldCast.selection},
  });
  const incomingCast = record('newer-imported-cast', 3);
  const backup = validatePromptBackup(makePromptBackup(state({history: [incomingCast]})));

  const merged = mergePromptBackup(state({history: [ratedOldCast]}), backup, 1);

  assert.deepEqual(merged.patch.history.map(entry => entry.id), [incomingCast.id]);
  assert.equal(feedbackForImageResult(merged.patch.imageRatingOwners[oldCast.id], 'image-outlives-cast', 0).note,
    'Keep this image rating');
});

test('backup merge preserves local image notes by result and frame and imports only missing frames', () => {
  const selection = generate(profile, 'older-image-notes').selection;
  const feedback = (rating, note, time) => ({rating, target: 'image', note, time, selection: {...selection}});
  const ownerId = 'pruned-image-notes-owner';
  const resultId = 'image-job:legacy-batch:1';
  const localOwner = {
    id: ownerId, seed: 'older-image-notes', time: 1, selection: {...selection},
    imageFeedbackByResult: {
      [resultId]: {
        0: feedback('喜欢', 'Updated local note', 20),
        2: feedback('一般', 'Second local note', 22),
      },
      'other-result': {0: feedback('不喜欢', 'Other local note', 23)},
    },
  };
  assert.equal(feedbackForImageResult(localOwner, migrateImageJobResultId(resultId), 0).note, 'Updated local note');
  const backedUpOwner = {
    ...localOwner,
    imageFeedbackByResult: {
      [resultId]: {
        0: feedback('喜欢', 'Older note', 10),
        1: feedback('一般', 'Missing frame note', 11),
        2: feedback('不喜欢', 'Older second note', 12),
        3: feedback('喜欢', 'Another missing frame note', 13),
      },
      'other-result': {
        0: feedback('喜欢', 'Older other note', 14),
        1: feedback('一般', 'Other missing frame note', 15),
      },
    },
  };
  const backup = validatePromptBackup(makePromptBackup(state({imageRatingOwners: {[ownerId]: backedUpOwner}})));

  const merged = mergePromptBackup(state({imageRatingOwners: {[ownerId]: localOwner}}), backup, 10);
  const restored = merged.patch.imageRatingOwners[ownerId];

  assert.deepEqual(Object.keys(restored.imageFeedbackByResult).sort(), [migrateImageJobResultId(resultId), 'other-result'].sort());
  assert.equal(feedbackForImageResult(restored, resultId, 0).note, 'Updated local note');
  assert.equal(feedbackForImageResult(restored, resultId, 1).note, 'Missing frame note');
  assert.equal(feedbackForImageResult(restored, resultId, 2).note, 'Second local note');
  assert.equal(feedbackForImageResult(restored, resultId, 3).note, 'Another missing frame note');
  assert.equal(feedbackForImageResult(restored, 'other-result', 0).note, 'Other local note');
  assert.equal(feedbackForImageResult(restored, 'other-result', 1).note, 'Other missing frame note');
});

test('backup image frames merge into an active duplicate without replacing local cast data', () => {
  const resultId = 'image-job:active-batch:1';
  const current = record('active-image-cast', 1, {
    prompt: {zh: '本地提示', en: 'Local prompt'},
    feedbackByTarget: {image: {
      rating: '喜欢', target: 'image', imageResultId: resultId, imageIndex: 0,
      note: 'Current local note', time: 20,
    }},
  });
  const backedUp = record(current.id, 2, {
    prompt: {zh: '旧提示', en: 'Older backup prompt'},
    imageFeedbackByResult: {[resultId]: {
      0: {rating: '不喜欢', note: 'Older active note', time: 10},
      1: {rating: '一般', note: 'Missing active frame', time: 11},
    }},
  });
  const backup = validatePromptBackup(makePromptBackup(state({history: [backedUp]})));

  const merged = mergePromptBackup(state({current}), backup, 10);

  assert.equal(merged.added, 0);
  assert.equal(merged.duplicates, 1);
  assert.equal(merged.patch.current.prompt.en, 'Local prompt');
  assert.equal(feedbackForImageResult(merged.patch.current, resultId, 0).note, 'Current local note');
  assert.equal(feedbackForImageResult(merged.patch.current, resultId, 1).note, 'Missing active frame');
});

test('backup record imports missing frames into its locally archived image owner', () => {
  const selection = generate(profile, 'archived-image-notes').selection;
  const ownerId = 'archived-image-notes-owner';
  const resultId = 'image-job:archived-batch:1';
  const localOwner = {
    id: ownerId, seed: 'archived-image-notes', time: 1, selection: {...selection},
    legacyImageFeedback: {rating: '喜欢', target: 'image', note: 'Archived local note', time: 20,
      imageResultId: resultId, imageIndex: 0, selection: {...selection}},
  };
  const backedUp = record(ownerId, 2, {
    imageFeedbackByResult: {[resultId]: {
      0: {rating: '不喜欢', note: 'Older archived note', time: 10},
      1: {rating: '一般', note: 'Missing archived frame', time: 11},
    }},
  });
  const backup = validatePromptBackup(makePromptBackup(state({history: [backedUp]})));

  const merged = mergePromptBackup(state({imageRatingOwners: {[ownerId]: localOwner}}), backup, 10);
  const imported = merged.patch.history.find(entry => entry.id === ownerId);

  assert.equal(merged.added, 1);
  assert.equal(feedbackForImageResult(imported, resultId, 0).note, 'Archived local note');
  assert.equal(feedbackForImageResult(imported, resultId, 1).note, 'Missing archived frame');
});

test('prompt backup round trips design and image feedback separately', () => {
  const entry = record('rated-cast', 1);
  const designFeedback = {rating: '喜欢', target: 'design', note: '设定备注', time: 2, selection: {...entry.selection}};
  const imageFeedback = {rating: '一般', target: 'image', note: '成图备注', time: 3, imageResultId: 'image-batch-9',
    selection: {...entry.selection}};
  const rated = withFeedbackForTarget(withFeedbackForTarget(entry, 'design', designFeedback), 'image', imageFeedback);
  const restored = validatePromptBackup(makePromptBackup(state({history: [rated]}))).records[0];

  assert.deepEqual(feedbackForTarget(restored, 'design'), designFeedback);
  assert.deepEqual(feedbackForTarget(restored, 'image'), imageFeedback);
  assert(matchesRating(restored, '喜欢'));
  assert(matchesRating(restored, '一般'));
  assert(!matchesRating(restored, 'none'));
});

test('imports documented, target-map, and flat legacy rating shapes', () => {
  const base = record('rating-shapes', 1);
  const liked = ratedRecords[0].feedback.rating;
  const neutral = ratedRecords[1].feedback.rating;
  const disliked = ratedRecords[2].feedback.rating;
  const design = {rating: liked, note: 'Design note', time: 2, selection: {...base.selection}};
  const image = {rating: disliked, note: 'Image note', time: 3, imageResultId: 'image-shape',
    selection: {...base.selection}};
  const targetMap = {design: {...design, target: 'design'}, image: {...image, target: 'image'}};
  const backup = {
    records: [
      {...base, id: 'documented', feedback: {design, image}},
      {...base, id: 'target-map', feedbackByTarget: targetMap},
      {...base, id: 'flat-legacy', feedback: {...design, rating: neutral, target: 'image'}},
    ],
    profiles: {initial: profile},
    manualMaterials: {},
  };

  const [documented, byTarget, legacy] = validatePromptBackup(backup).records;
  assert.equal(feedbackForTarget(documented, 'design').note, 'Design note');
  assert.equal(feedbackForTarget(documented, 'image').note, 'Image note');
  assert.equal(feedbackForTarget(byTarget, 'design').rating, liked);
  assert.equal(feedbackForTarget(byTarget, 'image').imageResultId, 'image-shape');
  assert.equal(feedbackForTarget(legacy, 'image').rating, neutral);
});

test('prompt backup writes ratings in the documented target shape', () => {
  const entry = record('documented-export', 1);
  const liked = ratedRecords[0].feedback.rating;
  const disliked = ratedRecords[2].feedback.rating;
  const rated = withFeedbackForTarget(withFeedbackForTarget(entry, 'design', {
    rating: liked, note: '', time: 2, selection: {...entry.selection},
  }), 'image', {
    rating: disliked, note: '', time: 3, selection: {...entry.selection}, imageResultId: 'image-export',
  });
  const backup = makePromptBackup(state({history: [rated]}));
  assert.equal(backup.records[0].feedback.design.rating, liked);
  assert.equal(backup.records[0].feedback.image.rating, disliked);
  assert.equal(Object.hasOwn(backup.records[0], 'feedbackByTarget'), false);
});

test('parent snapshots accept the referenced profile version contract, including an empty version', () => {
  const emptyVersion = structuredClone(profile);
  emptyVersion.profileVersion = '';
  const parent = record('parent-empty-version', 1);
  const variant = record('variant-empty-version', 2, {
    seed: parent.seed,
    variant: 1,
    parentCast: {id: parent.id, seed: parent.seed, profileId: 'initial', profileVersion: '',
      selection: {...parent.selection}, prompt: {...parent.prompt}},
  });
  const backup = makePromptBackup(state({profiles: {initial: emptyVersion}, history: [variant]}));
  assert.equal(backup.profiles.initial.profileVersion, '');
  assert.equal(backup.records[0].parentCast.profileVersion, '');
});

test('parent snapshot must contain complete, profile-valid cast selection', () => {
  const base = record('parent-validation', 1);
  const variant = record('invalid-parent', 2, {
    seed: base.seed,
    variant: 1,
    parentCast: {id: 'parent', seed: base.seed, profileId: 'initial', profileVersion: profile.profileVersion,
      selection: {}, prompt: {...base.prompt}},
  });
  const backup = {records: [variant], profiles: {initial: profile}, manualMaterials: {}};
  assert.throws(() => validatePromptBackup(backup));

  variant.parentCast.selection = {...base.selection, hair: 'missing-material'};
  assert.throws(() => validatePromptBackup(backup));
});

test('root casts require complete compatible selections and resolve archived manual material by slot', () => {
  const root = record('root', 1);
  const selection = root.selection;
  const backup = {records: [root], profiles: {initial: profile}, manualMaterials: {}};
  for (const invalid of [{}, {...selection, hair: 'missing-material'},
    {...selection, outfit: 'hoodie', headAccessory: 'hood'}]) {
    root.selection = invalid;
    assert.throws(() => validatePromptBackup(backup), /提示词历史格式无效/u);
  }
  root.selection = {...selection, hair: 'manual-archived-hair'};
  assert.throws(() => validatePromptBackup(backup), /提示词历史格式无效/u);
  backup.manualMaterials.hair = [{id: 'manual-archived-hair', zh: '旧发型', en: 'Archived hairstyle'}];
  assert.equal(validatePromptBackup(backup).records[0].selection.hair, 'manual-archived-hair');
});

test('parent snapshot accepts manual values only when matching archived material is included', () => {
  const base = record('parent-manual', 1);
  const manualHair = 'manual-parent-hair';
  const variant = record('variant-manual', 2, {
    seed: base.seed,
    variant: 1,
    parentCast: {id: base.id, seed: base.seed, profileId: 'initial', profileVersion: profile.profileVersion,
      selection: {...base.selection, hair: manualHair}, prompt: {...base.prompt}},
  });
  const backup = {records: [variant], profiles: {initial: profile}, manualMaterials: {
    hair: [{id: manualHair, zh: 'Archived hair', en: 'Archived hair'}],
  }};
  assert.doesNotThrow(() => validatePromptBackup(backup));
  backup.manualMaterials = {};
  assert.throws(() => validatePromptBackup(backup));
});

test('parent snapshot rejects profile-valid values that violate cast compatibility rules', () => {
  const base = record('parent-incompatible', 1);
  const variant = record('variant-incompatible', 2, {
    seed: base.seed,
    variant: 1,
    parentCast: {id: base.id, seed: base.seed, profileId: 'initial', profileVersion: profile.profileVersion,
      selection: {...base.selection, outfit: 'hoodie', headAccessory: 'hood'}, prompt: {...base.prompt}},
  });
  assert.throws(() => validatePromptBackup({records: [variant], profiles: {initial: profile}, manualMaterials: {}}));
});

test('prompt deletion rejects a stale time or prompt snapshot and refreshes from the latest record', () => {
  const shown = record('confirmation-target', 1, {prompt: {zh: 'Before', en: 'Before', ja: 'Before'}});
  const changedTime = {...shown, time: 2};
  const request = {kind: 'prompt', records: [structuredClone(shown)]};
  const latest = state({history: [changedTime]});

  const stale = removePromptHistorySelection(request, latest, Date.now(), latest);

  assert.equal(stale.skipWrite, true);
  assert.ok(stale.model === latest);
  assert.equal(stale.result.records[0].time, 2);
  assert.deepEqual(latest.history, [changedTime]);
});

test('prompt deletion checks captured prompt text against persisted model', () => {
  const shown = record('prompt-text-target', 1, {prompt: {zh: 'Before', en: 'Before', ja: 'Before'}});
  const changed = {...shown, prompt: {zh: 'Before', en: 'After', ja: 'Before'}};
  const request = {kind: 'prompt', records: [structuredClone(shown)]};
  const latest = state({history: [changed]});

  const stale = removePromptHistorySelection(request, latest, Date.now(), latest);

  assert.equal(stale.skipWrite, true);
  assert.equal(stale.result.records[0].prompt.en, 'After');
});

test('prompt deletion checks edited text shown from an edit override', () => {
  const shown = record('edited-confirmation-target', 1, {edits: {en: 'Shown edit'}});
  const changed = {...shown, edits: {en: 'Changed edit'}};
  const request = {kind: 'prompt', records: [structuredClone(shown)]};
  const latest = state({history: [changed]});

  const stale = removePromptHistorySelection(request, latest, Date.now(), latest);

  assert.equal(stale.skipWrite, true);
  assert.equal(stale.result.records[0].edits.en, 'Changed edit');
});

test('prompt deletion accepts equivalent legacy and normalized empty edit shapes', () => {
  const legacy = record('legacy-confirmation-target', 1, {prompt: {zh: 'Text', en: 'Text', ja: 'Text'}});
  delete legacy.edits;
  const normalized = {...legacy, edits: {}};
  const request = {kind: 'prompt', records: [structuredClone(legacy)]};
  const latest = state({history: [normalized]});

  const deleted = removePromptHistorySelection(request, latest, Date.now(), latest);

  assert.equal(deleted.commit, true);
  assert.deepEqual(deleted.model.history, []);
});

test('prompt deletion compares original storage and candidate and refreshes candidate changes', () => {
  const shown = record('rebased-target', 1, {prompt: {zh: 'Before', en: 'Before', ja: 'Before'}});
  const candidate = {...shown, prompt: {zh: 'Before', en: 'Candidate edit', ja: 'Before'}};
  const request = {kind: 'prompt', records: [structuredClone(shown)]};
  const stored = state({history: [shown]});
  const latest = state({history: [candidate]});

  const stale = removePromptHistorySelection(request, latest, Date.now(), stored);

  assert.equal(stale.skipWrite, true);
  assert.equal(stale.result.records[0].prompt.en, 'Candidate edit');
  assert.ok(stale.model === latest);
});

test('persisted prompt changes win when only the candidate matches shown snapshot', () => {
  const shown = record('persisted-target', 1, {prompt: {zh: 'Shown', en: 'Shown', ja: 'Shown'}});
  const persisted = {...shown, prompt: {zh: 'Changed', en: 'Changed', ja: 'Changed'}};
  const request = {kind: 'prompt', records: [structuredClone(shown)]};
  const stored = state({history: [persisted]});
  const latest = state({history: [shown]});

  const stale = removePromptHistorySelection(request, latest, Date.now(), stored);

  assert.equal(stale.skipWrite, true);
  assert.equal(stale.result.records[0].prompt.en, 'Changed');
});

test('mixed prompt deletion refresh keeps matching selections and omits missing records', () => {
  const unchanged = record('unchanged-batch-target', 1);
  const changed = record('changed-batch-target', 2);
  const replacement = {...changed, prompt: {zh: 'Updated', en: 'Updated', ja: 'Updated'}};
  const missing = record('missing-batch-target', 3);
  const request = {kind: 'prompt', batch: true, records: [
    structuredClone(unchanged), structuredClone(changed), structuredClone(missing),
  ]};
  const latest = state({history: [unchanged, replacement]});

  const stale = removePromptHistorySelection(request, latest, Date.now(), latest);

  assert.equal(stale.skipWrite, true);
  assert.deepEqual(stale.result.records.map(entry => entry.id), [unchanged.id, changed.id]);
  assert.equal(stale.result.records[0].prompt.en, unchanged.prompt.en);
  assert.equal(stale.result.records[1].prompt.en, 'Updated');
});

test('prompt deletion preserves ratings by using retention trim path', () => {
  const feedback = {rating: '喜欢', target: 'image', imageResultId: 'surviving-image', imageIndex: 0,
    note: 'Keep with image', time: 10, selection: {}};
  const earlierFeedback = {rating: '一般', target: 'image', imageResultId: 'earlier-image', imageIndex: 2,
    note: 'Keep earlier rating', time: 9, selection: {}};
  const prompt = record('deleted-prompt-owner', 1, {imageFeedbackByResult: {
    'surviving-image': {'0': feedback},
  }});
  const retained = record('retained-prompt', 2);
  const latest = state({history: [prompt, retained], imageRatingOwners: {[prompt.id]: {
    id: prompt.id, seed: prompt.seed, time: prompt.time, selection: prompt.selection,
    imageFeedbackByResult: {'earlier-image': {'2': earlierFeedback}},
  }}});
  const request = {kind: 'prompt', records: [structuredClone(prompt)]};
  const expected = trimPromptHistory({...latest, history: [prompt, retained]}, 1);

  const deleted = removePromptHistorySelection(request, latest, Date.now(), latest).model;

  assert.deepEqual(deleted.history, expected.history);
  assert.deepEqual(deleted.imageRatingOwners, expected.imageRatingOwners);
  const owner = imageRatingOwner({...latest, ...deleted}, {id: 'surviving-image', castId: prompt.id});
  assert.equal(feedbackForImageResult(owner, 'surviving-image', 0).note, 'Keep with image');
  assert.equal(feedbackForImageResult(owner, 'earlier-image', 2).note, 'Keep earlier rating');
  assert.equal(deleted.promptHistoryDeletions[prompt.id].deletedAt > 0, true);
});
