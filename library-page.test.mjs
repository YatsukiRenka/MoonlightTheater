import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {materialChoices} from './engine.mjs';
import {
  deleteLibraryMaterial,
  addLibraryMaterial,
  editLibraryMaterial,
  libraryCategories,
  materialShares,
  parseMaterialWeight,
  parseRulePercentage,
  ruleValues,
  saveManualLibraryMaterial,
  secondaryMaterialText,
  setLibraryMaterialWeight,
  undoLibraryDeletion,
  updateLibraryRule,
} from './library-page.mjs';

const sourceProfile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
const cloneProfile = () => JSON.parse(JSON.stringify(sourceProfile));

test('material weights accept finite nonnegative numbers and reject invalid text', () => {
  assert.deepEqual(parseMaterialWeight('0'), {valid: true, value: 0});
  assert.deepEqual(parseMaterialWeight('2.75'), {valid: true, value: 2.75});
  for (const value of ['', ' ', '-0.1', 'NaN', 'Infinity', '1e999']) {
    assert.deepEqual(parseMaterialWeight(value), {valid: false});
  }
});

test('color weights allow zero while keeping every color pool drawable', () => {
  const profile = cloneProfile();
  const palette = profile.palettes[0];
  const firstColor = palette.hairColors[0];
  const changed = setLibraryMaterialWeight(profile, {}, 'hairColor', firstColor.zh, {palette: palette.id}, '0');
  assert.equal(changed.profile.palettes[0].hairColors[0].weight, 0);

  const emptyPool = cloneProfile();
  for (const color of emptyPool.palettes[0].eyeColors) color.weight = 0;
  assert.throws(
    () => setLibraryMaterialWeight(emptyPool, {}, 'eyeColor', emptyPool.palettes[0].eyeColors[0].zh, {palette: emptyPool.palettes[0].id}, '0'),
    /至少保留一项正权重素材/u,
  );
});

test('library material shares exclude hand-entered values that generation does not sample', () => {
  const shares = materialShares([
    {weight: 3},
    {weight: 1},
    {manual: true, weight: 20},
  ], 'hair');

  assert.deepEqual(shares, [0.75, 0.25, null]);
  assert.deepEqual(materialShares([{weight: 2}], 'style'), [null]);
  assert.deepEqual(
    materialShares([{weight: Number.MAX_VALUE}, {weight: Number.MAX_VALUE}], 'hair'),
    [0.5, 0.5],
  );
});

test('library material names show a distinct secondary language value', () => {
  const material = {zh: '银色编发', en: 'Silver braid'};
  assert.equal(secondaryMaterialText(material, 'zh'), 'Silver braid');
  assert.equal(secondaryMaterialText(material, 'en'), '银色编发');
  assert.equal(secondaryMaterialText(material, 'ja'), '银色编发');
  assert.equal(secondaryMaterialText({zh: '单色', en: '单色'}, 'zh'), '');
  assert.equal(secondaryMaterialText({zh: '只用中文'}, 'zh'), '');
});

test('manual material edits archive old identity so history selections remain resolvable', () => {
  const created = saveManualLibraryMaterial({}, 'hair', {
    zh: '手工编织短发',
    en: 'Hand-woven short hair',
  });
  const id = created.entry.id;
  assert.equal(created.created, true);
  assert.equal(created.entry.weight, undefined);

  const edited = editLibraryMaterial(cloneProfile(), created.manual, 'hair', id, {}, {
    zh: '手工编织长发',
    en: 'Hand-woven long hair',
  });
  assert.notEqual(edited.manual.hair[0].id, id);
  assert.equal(edited.manual.hair[0].zh, '手工编织长发');
  assert.deepEqual(edited.removedEntries, [{category: 'hair', entry: created.entry}]);

  const nativeId = sourceProfile.pools.hair[0].id;
  const weighted = setLibraryMaterialWeight(cloneProfile(), edited.manual, 'hair', nativeId, {}, '2.5');
  assert.equal(weighted.profile.pools.hair[0].weight, 2.5);
  assert.throws(
    () => setLibraryMaterialWeight(cloneProfile(), weighted.manual, 'hair', nativeId, {}, '-1'),
    /权重必须是大于或等于 0 的有限数值/u,
  );

  const editedId = edited.manual.hair[0].id;
  const deleted = deleteLibraryMaterial(cloneProfile(), weighted.manual, 'hair', editedId, {});
  assert.equal(deleted.manual.hair, undefined);
  assert.equal(deleted.removedEntries[0].entry.id, editedId);

  const restored = undoLibraryDeletion(cloneProfile(), deleted.manual, deleted.undo);
  assert.equal(restored.manual.hair[0].id, editedId);
  assert.equal(restored.manual.hair[0].zh, '手工编织长发');
});

test('Japanese material names remain primary and keep a distinct localized secondary name', () => {
  const translated = {zh: '銀色编发', en: 'Silver braid', ja: '銀色の編み込み'};
  assert.equal(secondaryMaterialText(translated, 'ja'), 'Silver braid');

  const legacy = {zh: '银色编发', en: 'Silver braid'};
  assert.equal(secondaryMaterialText(legacy, 'ja'), '银色编发');

  const sameName = {zh: 'Monochrome', en: 'Monochrome', ja: 'Monochrome'};
  assert.equal(secondaryMaterialText(sameName, 'ja'), '');
});

test('adding native material creates valid selectable entries for each library category', () => {
  for (const category of libraryCategories.filter(key => key !== 'rules')) {
    const profile = cloneProfile();
    const selection = {palette: profile.palettes[0].id};
    const added = addLibraryMaterial(profile, {}, category, selection, {
      zh: `测试${category}`,
      en: `Test ${category}`,
    });
    assert.equal(added.source, 'profile', category);
    assert.ok(added.entry, category);
    assert.ok(
      materialChoices(added.profile, category, selection, added.manual).some(entry => (entry.id ?? entry.zh) === (added.entry.id ?? added.entry.zh)),
      category,
    );
    const deleted = deleteLibraryMaterial(added.profile, added.manual, category, added.entry.id ?? added.entry.zh, selection);
    const restored = undoLibraryDeletion(deleted.profile, deleted.manual, deleted.undo);
    assert.deepEqual(restored.profile, added.profile, category);
  }
});

test('native profile material deletion can be undone without changing its original order', () => {
  const profile = cloneProfile();
  const [first, second] = profile.pools.hair;
  const deleted = deleteLibraryMaterial(profile, {}, 'hair', first.id, {});

  assert.equal(deleted.profile.pools.hair[0].id, second.id);
  const restored = undoLibraryDeletion(deleted.profile, {}, deleted.undo);
  assert.deepEqual(restored.profile.pools.hair, profile.pools.hair);
});

test('rule edits keep existing profile keys and defaults while exploration stays in page preferences', () => {
  const profile = cloneProfile();
  const oldSettings = {...profile.settings};
  const savedExploration = profile.settings.exploration;

  assert.deepEqual(ruleValues(profile, savedExploration), {
    exploration: savedExploration,
    accessoryProbability: oldSettings.accessoryProbability,
    nonhumanProbability: oldSettings.nonhumanProbability,
    propProbability: oldSettings.propProbability,
    similarityThreshold: oldSettings.similarityThreshold,
  });
  assert.deepEqual(parseRulePercentage(''), {valid: false});
  assert.deepEqual(parseRulePercentage('101'), {valid: false});
  assert.deepEqual(parseRulePercentage('37.5'), {valid: true, value: 0.375});

  const updated = updateLibraryRule(profile, 'propProbability', '37.5');
  assert.deepEqual(Object.keys(updated.settings).sort(), Object.keys(oldSettings).sort());
  assert.equal(updated.settings.propProbability, 0.375);
  assert.equal(updated.settings.exploration, savedExploration);
  for (const [key, value] of Object.entries(oldSettings)) {
    if (key !== 'propProbability') assert.equal(updated.settings[key], value);
  }
  assert.throws(() => updateLibraryRule(profile, 'exploration', '50'), /页面偏好保存/u);
});
