import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {generate, rowsFor} from '../engine/engine.mjs';
import {makePromptBackup, profilesByCastId, promptHistorySearchText, trimPromptHistory, validatePromptBackup} from './prompt-history.mjs';

const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const officialProfile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));

test('prompt backup and search read only rows from the recorded profile', () => {
  const record = {
    id: 'profile-row-filter',
    profileId: 'initial',
    seed: 'profile-row-filter',
    time: 1,
    selection: {...generate(profile, 'profile-row-filter').selection, futureRow: 'manual-future-row'},
    prompt: {zh: '中文提示词', en: 'English prompt'},
    edits: {},
  };
  const state = {
    library: 'initial',
    profiles: {initial: structuredClone(profile)},
    history: [record],
    manualMaterials: {
      futureRow: [{id: 'manual-future-row', zh: '未来素材', en: 'Future material'}],
    },
  };

  const backup = makePromptBackup(state);

  assert.equal(Object.hasOwn(backup.records[0].selection, 'futureRow'), false);
  assert.equal(Object.hasOwn(backup.manualMaterials, 'futureRow'), false);
  assert.doesNotMatch(promptHistorySearchText(record, state.profiles), /manual-future-row/u);
});

test('empty prompt backups still accept known row categories', () => {
  const backup = validatePromptBackup({records: [], profiles: {}, manualMaterials: {hair: []}});

  assert.equal(backup.records.length, 0);
  assert.equal(backup.manualMaterials.size, 0);
});

test('archive cast IDs resolve their own profiles, including parent-only casts', () => {
  const older = {...profile, profileVersion: 'older'};
  const newer = {...profile, profileVersion: 'newer'};
  const casts = profilesByCastId([
    {id: 'variant', profileId: 'newer', parentCast: {id: 'parent', profileId: 'older'}},
    {id: 'detached', profileId: 'missing'},
  ], {older, newer});

  assert.equal(casts.get('variant'), newer);
  assert.equal(casts.get('parent'), older);
  assert.equal(casts.has('detached'), false);
});

test('prompt backups preserve schema 2 profiles and selections beside schema 1 records', () => {
  const oldSelection = generate(profile, 'history-backup-old').selection;
  const newSelection = generate(officialProfile, 'history-backup-new').selection;
  const records = [
    {id: 'old-cast', profileId: 'old', seed: 'history-backup-old', time: 1, algorithmVersion: 1,
      selection: oldSelection, prompt: {zh: '旧版提示词', en: 'Legacy prompt'}, edits: {}},
    {id: 'new-cast', profileId: 'new', seed: 'history-backup-new', time: 2, algorithmVersion: 1,
      selection: newSelection, prompt: {zh: '新版提示词', en: 'Current prompt'}, edits: {}},
  ];
  const state = {
    library: 'new',
    profiles: {old: structuredClone(profile), new: structuredClone(officialProfile)},
    history: records,
    manualMaterials: {},
    imageRatingOwners: {},
  };

  const backup = makePromptBackup(state);
  const imported = validatePromptBackup(backup);

  assert.deepEqual(backup.profiles.new, officialProfile);
  assert.deepEqual(imported.records, backup.records);
  assert.deepEqual(imported.records[0].selection, oldSelection);
  assert.deepEqual(imported.records[1].selection, newSelection);
  assert.deepEqual(rowsFor(imported.profiles.get('new'), 'studio').map(row => row.id),
    officialProfile.rows.map(row => row.id));
});

test('a pre-schema-2 history backup still imports with its recorded schema 1 rows', () => {
  const selection = generate(profile, 'pre-schema-2-backup').selection;
  const record = {
    id: 'legacy-backup-cast',
    profileId: 'initial',
    seed: 'pre-schema-2-backup',
    time: 1,
    algorithmVersion: 1,
    selection,
    prompt: {zh: '旧版提示词', en: 'Legacy prompt'},
    edits: {},
  };
  const backup = {records: [record], profiles: {initial: structuredClone(profile)}, manualMaterials: {}};

  const imported = validatePromptBackup(backup);

  assert.deepEqual(imported.records, [record]);
  assert.equal(imported.profiles.get('initial').schemaVersion, 1);
  assert.equal(rowsFor(imported.profiles.get('initial')).length, 17);
});

test('detached image owners retain well-formed custom keys without a matching library', () => {
  const selection = {
    ...generate(officialProfile, 'detached-image-owner').selection,
    customRow: 'custom-entry',
    nullableCustomRow: null,
    ['x'.repeat(129)]: 'too-long-key',
    tooLongValue: 'x'.repeat(129),
    'invalid\nkey': 'invalid-key',
    invalidValue: 7,
  };
  const owner = {id: 'detached-owner', seed: 'detached-image-owner', time: 1, selection,
    imageFeedbackByResult: {'image-result': {'0': {rating: '\u559c\u6b22', time: 2}}}};
  const state = {
    history: [],
    profiles: {initial: structuredClone(profile)},
    imageRatingOwners: {'detached-owner': owner},
    manualMaterials: {},
  };

  const backup = makePromptBackup(state);
  const imported = validatePromptBackup(backup);
  const expected = Object.fromEntries(Object.entries(selection).filter(([key, id]) =>
    key.length <= 128 && !/[\u0000-\u001f\u007f]/.test(key)
      && (id === null || (typeof id === 'string' && id.length <= 128 && !/[\u0000-\u001f\u007f]/.test(id)))));

  assert.deepEqual(backup.imageRatingOwners['detached-owner'].selection, expected);
  assert.deepEqual(imported.imageRatingOwners['detached-owner'].selection, expected);
  assert.deepEqual(imported.imageRatingOwners['detached-owner'].imageFeedbackByResult['image-result']['0'].selection, expected);
});

test('pruned schema 2 image ratings keep their cast rows through backup round trip', () => {
  const profileId = 'official';
  const castId = 'schema-2-pruned-image-rating';
  const selection = generate(officialProfile, castId).selection;
  const cast = {
    id: castId,
    profileId,
    profileVersion: officialProfile.profileVersion,
    seed: castId,
    time: 1,
    selection,
    prompt: {zh: '中文提示词', en: 'English prompt'},
    edits: {},
    feedback: {rating: '喜欢', target: 'image', imageResultId: 'schema-2-image', imageIndex: 0,
      time: 2, selection},
  };
  const source = {
    library: profileId,
    profiles: {[profileId]: structuredClone(officialProfile)},
    history: [cast],
    manualMaterials: {},
  };

  const pruned = trimPromptHistory(source, 0);
  const archivedFeedback = pruned.imageRatingOwners[castId].imageFeedbackByResult['schema-2-image']['0'];
  const imported = validatePromptBackup(makePromptBackup(pruned)).imageRatingOwners[castId];

  assert.deepEqual(archivedFeedback.selection, selection);
  assert.deepEqual(imported.imageFeedbackByResult['schema-2-image']['0'].selection, selection);
});
