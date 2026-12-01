import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {rowsFor} from './engine.mjs';
import {exportDesignLibrary, importDesignLibrary} from './design-library.mjs';
import {libraryRuleDescriptors, ruleValues} from '../library/library-page.mjs';

const sourceProfile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const cloneProfile = () => JSON.parse(JSON.stringify(sourceProfile));

test('library rule controls derive optional settings and copy from profile rows', () => {
  const profile = cloneProfile();
  const optionalRows = rowsFor(profile).filter(row => row.probability);
  const optionalRules = libraryRuleDescriptors(profile).filter(rule =>
    optionalRows.some(row => row.probability === rule.key));

  assert.deepEqual(optionalRules, optionalRows.map(row => ({
    key: row.probability,
    label: row.probabilityLabel,
    explanation: row.probabilityExplanation,
  })));
  const values = ruleValues(profile);
  for (const row of optionalRows) assert.equal(values[row.probability], profile.settings[row.probability]);
});

test('manual library imports retain profile rows and discard unknown categories', () => {
  const profile = cloneProfile();
  const row = rowsFor(profile, 'library')[0];
  const file = exportDesignLibrary(profile, {
    [row.id]: [{zh: '自定义条目', en: 'Custom entry'}],
    unknownCategory: [{zh: '未知条目', en: 'Unknown entry'}],
  });

  const imported = importDesignLibrary(profile, {}, file, 'replace');
  assert.deepEqual(imported.manual[row.id], [{
    id: imported.manual[row.id][0].id,
    zh: '自定义条目',
    en: 'Custom entry',
    manual: true,
  }]);
  assert.equal(imported.manual.unknownCategory, undefined);
});

test('library merge combines compatibility collections and keeps local similarity weights', () => {
  const current = cloneProfile();
  const incoming = cloneProfile();
  const nonhuman = current.pools.nonhuman[0].id;
  const outfit = current.pools.outfit[0].id;
  const accessory = current.pools.headAccessory[0].id;
  current.rules.headAccessoryExcludeWhenNonhuman = [];
  incoming.rules.headAccessoryExcludeWhenNonhuman = [nonhuman];
  current.rules.forceLegwearNoneForOutfits = [];
  incoming.rules.forceLegwearNoneForOutfits = [outfit];
  current.rules.outfitHeadAccessoryExclusion = {};
  incoming.rules.outfitHeadAccessoryExclusion = {[outfit]: [accessory]};
  const weightedRow = rowsFor(current).find(row => row.weighted && Object.hasOwn(current.rules.similarityWeights, row.id));
  current.rules.similarityWeights[weightedRow.id] = 1;
  incoming.rules.similarityWeights[weightedRow.id] = 2;

  const merged = importDesignLibrary(current, {}, incoming, 'merge').profile;
  assert.deepEqual(merged.rules.headAccessoryExcludeWhenNonhuman, [nonhuman]);
  assert.deepEqual(merged.rules.forceLegwearNoneForOutfits, [outfit]);
  assert.deepEqual(merged.rules.outfitHeadAccessoryExclusion, {[outfit]: [accessory]});
  assert.equal(merged.rules.similarityWeights[weightedRow.id], 1);
});

test('library merge preserves legacy empty similarity weights and merges outfit exclusions', () => {
  const current = cloneProfile();
  const incoming = cloneProfile();
  current.rules.similarityWeights = [];
  current.rules.outfitHeadAccessoryExclusion = [];

  const merged = importDesignLibrary(current, {}, incoming, 'merge').profile;

  assert.deepEqual(merged.rules.similarityWeights, []);
  assert.deepEqual(merged.rules.outfitHeadAccessoryExclusion, incoming.rules.outfitHeadAccessoryExclusion);
});
