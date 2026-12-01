import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {generate} from '../engine/engine.mjs';
import {deriveCast} from '../engine/ephemeris.mjs';
import {makePromptBackup, mergePromptBackup, trimPromptHistory, validatePromptBackup} from './prompt-history.mjs';

const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const parentSeed = '7F3A9C21';
const manualId = 'manual-parent-hair';
const makeParent = () => ({
  id: 'parent-cast', seed: parentSeed, algorithmVersion: 1, profileId: 'original',
  profileVersion: profile.profileVersion, selection: generate(profile, parentSeed).selection,
  prompt: {zh: '原始提示词', en: 'Original prompt'},
});

test('variant backup retains its parent cast, profile and manual materials', () => {
  const sourceProfile = structuredClone(profile);
  sourceProfile.profileVersion = 'original-profile';
  const parent = makeParent();
  parent.profileVersion = sourceProfile.profileVersion;
  parent.selection.hair = manualId;
  const variantProfile = structuredClone(profile);
  variantProfile.profileVersion = 'variant-profile';
  const variant = {
    id: 'variant-cast', time: 2, profileId: 'variant', seed: parentSeed,
    selection: generate(profile, 'variant-roll').selection, prompt: {zh: '新提示词', en: 'New prompt'}, edits: {},
    variant: 1, parentCast: structuredClone(parent),
  };
  const source = {
    library: 'variant', profiles: {original: sourceProfile, variant: variantProfile}, history: [variant],
    manualMaterials: {hair: [{id: manualId, zh: '手作发型', en: 'Handmade hair'}]},
    archivedManualMaterials: {[manualId]: {id: manualId, zh: '手作发型', en: 'Handmade hair'}},
  };

  const backup = makePromptBackup(source);
  assert.equal(backup.records[0].variant, 1);
  assert.deepEqual(backup.records[0].parentCast, parent);
  assert.deepEqual(Object.keys(backup.profiles).sort(), ['original', 'variant']);
  assert.equal(backup.manualMaterials.hair[0].id, manualId);

  const validated = validatePromptBackup(backup);
  const localProfile = structuredClone(profile);
  localProfile.profileVersion = 'local-profile';
  const local = {
    library: 'original', profiles: {original: localProfile}, history: [], current: undefined,
    manualMaterials: {hair: [{id: manualId, zh: '本地发型', en: 'Local hair'}]},
    archivedManualMaterials: {},
  };
  const imported = mergePromptBackup(local, validated, 10).patch.history[0];
  assert.equal(imported.variant, 1);
  assert.equal(imported.parentCast.seed, parentSeed);
  assert.notEqual(imported.parentCast.profileId, 'original');
  assert.equal(imported.parentCast.profileVersion, sourceProfile.profileVersion);
  assert.notEqual(imported.parentCast.selection.hair, manualId);
  assert.equal(imported.selection.hair === manualId, false);
  assert.equal(imported.parentCast.prompt.en, parent.prompt.en);
});

test('history trimming keeps profiles and manual entries referenced only by parent snapshot', () => {
  const parentOnly = makeParent();
  parentOnly.selection.hair = manualId;
  const variant = {
    id: 'variant-only', time: 3, profileId: 'variant', seed: parentSeed,
    selection: generate(profile, 'variant-only').selection, prompt: {zh: '提示', en: 'Prompt'}, edits: {},
    variant: 2, parentCast: parentOnly,
  };
  const state = {
    library: 'variant', profiles: {original: profile, variant: profile, unused: profile},
    current: variant, history: [variant], manualMaterials: {},
    archivedManualMaterials: {[manualId]: {id: manualId, zh: '手作发型', en: 'Handmade hair'}},
  };
  const trimmed = trimPromptHistory(state, 0);
  assert.deepEqual(Object.keys(trimmed.profiles).sort(), ['original', 'variant']);
  assert.equal(trimmed.archivedManualMaterials[manualId].id, manualId);
});

test('backup preserves the next variant number after older variants have been pruned', () => {
  const replayed = {...makeParent(), id: 'replayed', time: 3, variantCount: 4, edits: {}};
  const source = {
    library: 'original', profiles: {original: profile}, history: [replayed],
    manualMaterials: {}, archivedManualMaterials: {},
  };
  const receiver = {...source, history: []};
  const backup = validatePromptBackup(makePromptBackup(source));
  const imported = mergePromptBackup(receiver, backup, 1).patch.history[0];
  assert.equal(imported.variant, undefined);
  assert.equal(deriveCast(imported, []).variant, 5);
});
