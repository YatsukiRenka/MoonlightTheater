import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {applyCarriedLocks, archivedMaterialKey, captureCast, carryCastSlots, castPresentation, castRowsDiffer,
  changedCastPresentationAspect, migrateCurrentCast, missingLockedValues, restoreHistoryCast} from './cast-session.mjs';
import {compatible, generate, renderPrompt, rowsFor, validate} from '../engine/engine.mjs';

const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const previousRelease = JSON.parse(readFileSync(new URL('../../library/releases/0.2.2.json', import.meta.url), 'utf8'));
const official = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));

function legacyCast() {
  const seed = 'DDC745DF';
  const selection = generate(profile, seed).selection;
  const prompt = Object.fromEntries(['zh', 'en', 'ja'].map(language => [language, renderPrompt(profile, selection, language)]));
  return {id: 'original', time: 1, seed, profileId: 'old', profileVersion: '0.1.0', selection, prompt,
    edits: {en: 'Hand-edited prompt'}, language: 'en'};
}

test('a restored 17-row cast retains its prompt and converts its selected values on a slot edit', () => {
  const current = legacyCast();
  const original = structuredClone(current);
  const state = {current, locks: ['hair'], manualMaterials: {}, prefs: {branch: '', styleAuto: true}};

  assert.equal(rowsFor(profile, 'studio').length, 17);
  assert.equal(castRowsDiffer(profile, official), true);
  const carried = carryCastSlots(state, profile, official);
  const hair = official.legacy['0.1.0'].rows.hair[current.selection.hair];
  const replacement = official.pools.footwear.find(entry => entry.id !== carried.selection.footwear).id;
  const edited = generate(official, current.seed, {fixed: {...carried.selection, footwear: replacement}}).selection;

  assert.deepEqual(current, original);
  assert.equal(current.edits.en, 'Hand-edited prompt');
  assert.deepEqual(new Set(Object.keys(edited)), new Set(official.rows.map(row => row.id)));
  for (const [row, id] of Object.entries(hair)) assert.equal(edited[row], id);
  assert.equal(carried.selection.skinTone, 'unspecified');
  const {background, ...editedValues} = edited;
  assert.deepEqual(editedValues, {...carried.selection, footwear: replacement});
  assert.ok(['white', 'soft_solid', 'gradient', 'shapes', 'bokeh'].includes(background));
  assert.deepEqual(new Set(carried.locks), new Set([...Object.keys(hair), 'proportion']));
  assert.deepEqual(carried.redrawn, []);
});

test('editing a legacy chibi cast switches to default art style and carries two-head proportion', () => {
  const disallowedSilhouette = previousRelease.pools.silhouette
    .find(entry => !['unspecified', 'petite', 'compact'].includes(entry.id)).id;
  const seed = 'chibi-migration-cast';
  const selection = generate(previousRelease, seed, {
    fixed: {style: 'chibi', silhouette: disallowedSilhouette},
  }).selection;
  const current = {
    ...legacyCast(),
    profileId: 'release-0.2.2',
    profileVersion: previousRelease.profileVersion,
    seed,
    selection,
  };
  const state = {
    current,
    profiles: {'release-0.2.2': previousRelease},
    library: 'current',
    locks: [],
    manualMaterials: {},
    prefs: {branch: '', style: 'chibi', styleAuto: false, exploration: previousRelease.settings.exploration},
  };
  const original = structuredClone(current);

  const carried = carryCastSlots(state, previousRelease, official);
  assert.equal(carried.selection.proportion, 'chibi_2');
  assert.ok(carried.locks.includes('proportion'));

  const migrated = migrateCurrentCast(state, previousRelease, official, 'current', {},
    {id: 'migrated-chibi', language: 'en', time: 2});

  assert.equal(migrated.current.selection.style, official.settings.defaultStyle);
  assert.equal(migrated.current.selection.proportion, 'chibi_2');
  assert.ok(['unspecified', 'petite', 'compact'].includes(migrated.current.selection.silhouette));
  assert.ok(!migrated.locks.includes('proportion'));
  assert.deepEqual(migrated.redrawn, ['silhouette']);
  assert.equal(compatible(official, migrated.current.selection), '');
  assert.equal(migrated.current.prompt.en, renderPrompt(official, migrated.current.selection, 'en'));
  assert.deepEqual(current, original);

  const updated = {current: migrated.current, profiles: {current: official}, library: 'current', locks: [], prefs: {}};
  applyCarriedLocks(updated, migrated.locks, migrated.current.selection);
  assert.equal(updated.prefs.proportion, 'chibi_2');
  assert.ok(!updated.locks.includes('proportion'));
});

test('editing a split legacy row keeps all of its mapped values while resolving current library rules', () => {
  const target = structuredClone(official);
  target.rules.compatibility.push({
    when: {row: 'outfit', ids: ['sweet_jsk']},
    row: 'hairLength',
    deny: ['short'],
    message: {zh: '这件服装与短发冲突', en: 'This outfit conflicts with short hair', ja: 'この衣装はショートヘアと両立しません'},
  });
  validate(target);
  const selection = generate(profile, 'legacy-slot-edit', {fixed: {outfit: 'sweet_jsk', hair: 'long_straight'}}).selection;
  const state = {current: {selection}, locks: [], prefs: {branch: '', styleAuto: true}, manualMaterials: {}};
  const proposed = {...selection, hair: 'bob'};
  const options = {origin: 'hair', seed: 'legacy-bob'};
  const edited = carryCastSlots(state, profile, target, {}, proposed, options);

  assert.equal(edited.selection.hairLength, 'short');
  assert.equal(edited.selection.hairTexture, 'straight');
  assert.equal(edited.selection.hairTie, 'down');
  assert.equal(edited.selection.bangs, 'airy');
  assert.notEqual(edited.selection.outfit, 'sweet_jsk');
  assert.ok(edited.adjusted.includes('outfit'));
  assert.equal(compatible(target, edited.selection), '');

  assert.throws(() => carryCastSlots({...state, locks: ['outfit']}, profile, target, {}, proposed, options),
    /这件服装与短发冲突/);
  assert.equal(state.current.selection.hair, 'long_straight');
  assert.equal(state.current.selection.outfit, 'sweet_jsk');
});

test('library replacement keeps the original record and redraws retired custom values by source row', () => {
  const current = legacyCast();
  current.selection.hair = 'custom-hair';
  const manualMaterials = {hair: [{id: 'custom-hair', zh: '手作发型', en: 'custom hair'}]};
  const state = {current, history: [current], locks: ['hair', 'footwear'], manualMaterials,
    prefs: {branch: '', style: current.selection.style, exploration: 0.18}};
  const original = JSON.stringify(current);

  const result = migrateCurrentCast(state, profile, official, 'release', manualMaterials,
    {id: 'edited', language: 'en', time: 2});
  applyCarriedLocks(state, result.locks, result.current.selection);

  assert.equal(result.current.seed, current.seed);
  assert.equal(result.current.profileId, 'release');
  assert.equal(result.current.variant, undefined);
  assert.equal(result.current.parentCast, undefined);
  assert.equal(result.current.prompt.en, renderPrompt(official, result.current.selection, 'en'));
  assert.deepEqual(result.redrawn, ['hair']);
  assert.deepEqual(state.locks, ['footwear']);
  assert.equal(JSON.stringify(state.history[0]), original);
  assert.equal(state.manualMaterials, manualMaterials);
});

test('carry keeps a locked archived value on a surviving row and prefers a native target value', () => {
  const current = legacyCast();
  current.selection.outfit = 'qipao';
  const source = structuredClone(profile);
  const target = structuredClone(official);
  source.pools.outfit = source.pools.outfit.filter(entry => entry.id !== 'qipao');
  target.pools.outfit = target.pools.outfit.filter(entry => entry.id !== 'qipao');
  const archivedOutfit = {id: 'qipao', zh: '旧款旗袍', en: 'archived cheongsam', archivedFromLibrary: true};
  const state = {current, history: [current], locks: ['outfit'], manualMaterials: {},
    archivedManualMaterials: {[archivedMaterialKey('outfit', 'qipao')]: archivedOutfit},
    prefs: {branch: '', style: current.selection.style, exploration: 0.18}};
  const metadata = {id: 'carried', language: 'en', time: 2};

  const fallback = migrateCurrentCast(state, source, target, 'target', state.manualMaterials, metadata);
  assert.equal(fallback.current.selection.outfit, 'qipao');
  assert.ok(fallback.locks.includes('outfit'));
  assert.ok(fallback.current.prompt.en.includes(archivedOutfit.en));

  const native = migrateCurrentCast(state, source, official, 'target', state.manualMaterials, metadata);
  assert.equal(native.current.selection.outfit, 'qipao');
  assert.ok(native.locks.includes('outfit'));
  assert.equal(native.current.prompt.en, renderPrompt(official, native.current.selection, 'en'));
  assert.ok(!native.current.prompt.en.includes(archivedOutfit.en));
});

test('locked-value warnings use profile rows and preserve selection order', () => {
  const state = {
    current: {profileId: 'stored'},
    profiles: {stored: profile},
    locks: ['ghost', 'hair', 'prop'],
    prefs: {branch: '', style: 'ink', styleAuto: false},
  };

  assert.deepEqual(missingLockedValues(state,
    {ghost: 'stale', hair: 'saved-hair', prop: 'saved-prop', style: 'ink'}, {}, profile),
  ['hair', 'prop', 'style']);
});

test('cast capture stores manual values only for rows in each record profile', () => {
  const parentCast = {id: 'parent', profileId: 'parent-profile', selection: {pose: 'saved-pose', removed: 'stale'}};
  const record = {id: 'cast', profileId: 'cast-profile', selection: {hair: 'saved-hair', removed: 'stale'}, parentCast};
  const state = {
    current: record,
    library: 'library',
    profiles: {library: profile, 'cast-profile': profile, 'parent-profile': profile},
    locks: [],
    prefs: {},
    manualMaterials: {
      hair: [{id: 'saved-hair', zh: '手作发型'}],
      pose: [{id: 'saved-pose', zh: '手作姿势'}],
      removed: [{id: 'stale', zh: '过期素材'}],
    },
  };

  const snapshot = captureCast(state);

  assert.deepEqual(snapshot.record, record);
  assert.deepEqual(Object.keys(snapshot.materials), ['hair', 'pose']);
  assert.deepEqual(snapshot.materials.hair.get('saved-hair'), {id: 'saved-hair', zh: '手作发型'});
  assert.deepEqual(snapshot.materials.pose.get('saved-pose'), {id: 'saved-pose', zh: '手作姿势'});
});

test('a cast presentation edit requests a size only when it changes to an entry with a shape', () => {
  const selection = {presentation: 'white_fullbody'};
  const state = {current: {profileId: 'official', selection}, profiles: {official}, manualMaterials: {}};
  const current = () => castPresentation(state, official);

  const before = current();
  assert.equal(before.aspect, undefined);
  for (const [id, aspect] of [['landscape_poster', 'landscape'], ['portrait_poster', 'portrait'], ['avatar', 'square']]) {
    selection.presentation = id;
    assert.equal(changedCastPresentationAspect(before, current()), aspect);
    assert.equal(changedCastPresentationAspect(current(), current()), undefined);
  }
  const avatar = current();
  selection.presentation = 'white_fullbody';
  assert.equal(changedCastPresentationAspect(avatar, current()), undefined);
});

test('history restore uses the restored library and an applicable default uses the replacement library', () => {
  const historical = structuredClone(official);
  historical.presentations.find(entry => entry.id === 'avatar').aspect = 'portrait';
  const state = {
    current: {profileId: 'official', selection: {presentation: 'avatar'}},
    profiles: {official, historical}, library: 'official', manualMaterials: {}, prefs: {}, locks: [],
  };
  const record = {profileId: 'historical', selection: {presentation: 'avatar'}, prompt: {en: 'Saved prompt'}};
  const before = castPresentation(state, official);
  restoreHistoryCast(state, record, official);
  assert.equal(changedCastPresentationAspect(before, castPresentation(state, historical)), 'portrait');
  assert.equal(state.current.prompt.en, record.prompt.en);

  const replacement = structuredClone(official);
  replacement.settings.defaultPresentation = 'landscape_poster';
  state.current = {seed: 'R20', profileId: 'official', selection: {}};
  const priorDefault = castPresentation(state, official);
  const result = migrateCurrentCast(state, official, replacement, 'replacement', {}, {id: 'migrated', language: 'en', time: 2});
  state.profiles.replacement = replacement;
  state.current = result.current;
  assert.equal(changedCastPresentationAspect(priorDefault, castPresentation(state, replacement)), 'landscape');
});
