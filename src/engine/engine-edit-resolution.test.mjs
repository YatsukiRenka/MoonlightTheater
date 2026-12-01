import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {
  compatible,
  generate,
  hasCastRowReroll,
  reconcileRowEdit,
  rerollCastRow,
  validate,
} from './engine.mjs';

const readJson = filename => JSON.parse(readFileSync(new URL(filename, import.meta.url), 'utf8'));
const profile = validate(readJson('../../library/official.json'));
const schemaOne = validate(readJson('../../profile.json'));

function castFor(targetProfile, overrides = {}) {
  return {...generate(targetProfile, 'row-edit-resolution').selection, ...overrides};
}

test('editing either side of a compatibility rule redraws the other unlocked row', () => {
  const selection = castFor(profile, {hairLength: 'long', hairTie: 'high_twins'});
  assert.equal(compatible(profile, selection), '');

  const shorterHair = reconcileRowEdit(profile, selection, {
    rowId: 'hairLength', value: 'short', seed: 'edit-hair-length',
  });
  assert.equal(shorterHair.issue, undefined);
  assert.equal(shorterHair.selection.hairLength, 'short');
  assert.notEqual(shorterHair.selection.hairTie, 'high_twins');
  assert.ok(shorterHair.redrawn.includes('hairTie'));
  assert.equal(compatible(profile, shorterHair.selection), '');

  const shortHair = {...selection, hairLength: 'short', hairTie: 'down'};
  assert.equal(compatible(profile, shortHair), '');
  const higherTie = reconcileRowEdit(profile, shortHair, {
    rowId: 'hairTie', value: 'high_twins', seed: 'edit-hairstyle',
  });
  assert.equal(higherTie.issue, undefined);
  assert.equal(higherTie.selection.hairTie, 'high_twins');
  assert.notEqual(higherTie.selection.hairLength, 'short');
  assert.ok(higherTie.redrawn.includes('hairLength'));
  assert.equal(compatible(profile, higherTie.selection), '');
});

test('redraw cascades from edited row through two dependent rows', () => {
  const candidate = structuredClone(profile);
  candidate.rules.compatibility.push({
    when: {row: 'hairTie', ids: candidate.pools.hairTie.map(entry => entry.id).filter(id => id !== 'high_twins')},
    row: 'bangs',
    deny: ['hime'],
    message: {
      zh: '这种扎法不适合姬发式',
      en: 'This hairstyle does not work with a hime cut',
      ja: 'この結び方は姫カットに合いません',
    },
  });
  const cascadeProfile = validate(candidate);
  const selection = castFor(cascadeProfile, {
    hairLength: 'long', hairTie: 'high_twins', bangs: 'hime', hairTexture: 'straight',
  });
  assert.equal(compatible(cascadeProfile, selection), '');

  const result = reconcileRowEdit(cascadeProfile, selection, {
    rowId: 'hairLength', value: 'short', seed: 'cascade-hair-rule',
  });
  assert.equal(result.issue, undefined);
  assert.equal(result.selection.hairLength, 'short');
  assert.notEqual(result.selection.hairTie, 'high_twins');
  assert.notEqual(result.selection.bangs, 'hime');
  assert.deepEqual(result.redrawn, ['hairTie', 'bangs']);
  assert.equal(compatible(cascadeProfile, result.selection), '');
});

test('a locked conflicting row refuses edit and returns rule message without changing selection', () => {
  const selection = castFor(profile, {hairLength: 'long', hairTie: 'high_twins'});
  const result = reconcileRowEdit(profile, selection, {
    rowId: 'hairLength', value: 'short', lockedRows: ['hairTie'], seed: 'locked-rule',
  });

  assert.equal(result.issue.message, '及耳短发扎不成这种发型');
  assert.equal(result.issue.messages.en, 'Ear-length hair is too short for this hairstyle');
  assert.deepEqual(result.selection, selection);
  assert.deepEqual(result.redrawn, []);
});

test('an optional row can become empty when its rule excludes every material value', () => {
  const condition = profile.rules.compatibility.find(rule => rule.when?.row === 'nonhuman'
    && rule.row === 'headAccessory');
  assert.ok(condition);
  const benignTrait = profile.pools.nonhuman.find(entry => !condition.when.ids.includes(entry.id)).id;
  const selection = castFor(profile, {nonhuman: benignTrait, headAccessory: 'bow'});
  assert.equal(compatible(profile, selection), '');

  const result = reconcileRowEdit(profile, selection, {
    rowId: 'nonhuman', value: condition.when.ids[0], seed: 'empty-accessory',
  });
  assert.equal(result.issue, undefined);
  assert.equal(result.selection.headAccessory, null);
  assert.ok(result.redrawn.includes('headAccessory'));
  assert.equal(compatible(profile, result.selection), '');
});

test('manual values still participate in rules that do not exempt them', () => {
  const strictProfile = structuredClone(profile);
  const legwearRule = strictProfile.rules.compatibility.find(rule => rule.row === 'legwear');
  legwearRule.exceptManual = false;
  validate(strictProfile);
  const manual = {
    legwear: [{id: 'custom-legwear', zh: '手织红袜', en: 'Hand-knit red socks', manual: true}],
  };
  const selection = castFor(profile, {outfit: 'tailcoat', legwear: 'none'});
  const edit = {rowId: 'legwear', value: 'custom-legwear', lockedRows: ['legwear'], manual, seed: 'manual-legwear'};

  const strict = reconcileRowEdit(strictProfile, selection, edit);
  assert.equal(strict.issue, undefined);
  assert.equal(strict.selection.legwear, 'custom-legwear');
  assert.notEqual(strict.selection.outfit, 'tailcoat');
  assert.ok(strict.redrawn.includes('outfit'));
  assert.equal(compatible(strictProfile, strict.selection, manual), '');

  const exempt = reconcileRowEdit(profile, selection, edit);
  assert.equal(exempt.selection.legwear, 'custom-legwear');
  assert.equal(exempt.selection.outfit, 'tailcoat');
  assert.deepEqual(exempt.redrawn, []);
});

test('an edit with no drawable replacement is refused even if every other row is unlocked', () => {
  const limited = structuredClone(schemaOne);
  limited.pools.legwear.find(entry => entry.id === 'none').weight = 0;
  validate(limited);
  const selection = castFor(schemaOne, {outfit: 'sweet_jsk', legwear: 'white_tights'});
  const result = reconcileRowEdit(limited, selection, {rowId: 'outfit', value: 'tailcoat', seed: 'no-legwear'});
  assert.equal(result.issue.message, '这套服装要求袜装选择「不单独指定」');
  assert.deepEqual(result.selection, selection);
  assert.deepEqual(result.redrawn, []);
});

test('schema 1 profile compatibility rules redraw their unlocked target row', () => {
  const condition = schemaOne.rules.headAccessoryExcludeWhenNonhuman;
  const benignTrait = schemaOne.pools.nonhuman.find(entry => !condition.includes(entry.id)).id;
  const selection = castFor(schemaOne, {nonhuman: benignTrait, headAccessory: 'bow'});
  assert.equal(compatible(schemaOne, selection), '');

  const result = reconcileRowEdit(schemaOne, selection, {
    rowId: 'nonhuman', value: condition[0], seed: 'schema-one-rule',
  });
  assert.equal(result.issue, undefined);
  assert.equal(result.selection.nonhuman, condition[0]);
  assert.equal(result.selection.headAccessory, null);
  assert.ok(result.redrawn.includes('headAccessory'));
  assert.equal(compatible(schemaOne, result.selection), '');
});

test('per-row reroll checks full cascades and stays deterministic for a seed', () => {
  const selection = castFor(profile, {hairLength: 'short', hairTie: 'down'});
  assert.equal(hasCastRowReroll(profile, selection, {rowId: 'hairLength'}), true);
  assert.equal(hasCastRowReroll(profile, selection, {rowId: 'hairLength', lockedRows: ['hairLength']}), false);

  const first = rerollCastRow(profile, selection, {rowId: 'hairLength', seed: 'seeded-row-reroll'});
  const second = rerollCastRow(profile, selection, {rowId: 'hairLength', seed: 'seeded-row-reroll'});
  assert.ok(first?.selection);
  assert.deepEqual(first.selection, second.selection);
  assert.notEqual(first.selection.hairLength, selection.hairLength);
  assert.equal(compatible(profile, first.selection), '');
});
