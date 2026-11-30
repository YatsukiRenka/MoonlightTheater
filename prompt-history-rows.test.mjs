import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {generate} from './engine.mjs';
import {makePromptBackup, profilesByCastId, promptHistorySearchText, validatePromptBackup} from './prompt-history.mjs';

const profile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));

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
