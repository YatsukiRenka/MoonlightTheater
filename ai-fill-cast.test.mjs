import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createCastSession} from './cast-session.mjs';
import {prepareAiFill} from './ai-fill-cast.mjs';
import {compatible, generate, rowsFor, validate} from './engine.mjs';

const official = JSON.parse(readFileSync(new URL('./library/official.json', import.meta.url), 'utf8'));
const profile = validate(official);
const empty = id => ({id, zh: '', en: '', ja: ''});

test('AI-filled rows become fixed values, custom text becomes manual material, and blank rows stay open', () => {
  const face = profile.pools.faceShape[0];
  const answer = {
    palette: empty(profile.palettes[0].id),
    faceShape: empty(face.id),
    hairColor: {id: '', zh: '青绿色', en: 'Turquoise', ja: '青緑色'},
    outfit: empty(''),
    style: empty(profile.settings.defaultStyle),
  };
  const prepared = prepareAiFill(profile, answer, {language: 'zh'});
  const color = prepared.manualMaterials.hairColor.find(entry => entry.id === prepared.fixed.hairColor);

  assert.equal(prepared.fixed.palette, profile.palettes[0].id);
  assert.equal(prepared.fixed.faceShape, face.id);
  assert.equal(prepared.fixed.hairColor, color.id);
  assert.deepEqual(prepared.aiLocks, ['palette', 'hairColor', 'faceShape']);
  assert.equal(color.manual, true);
  assert.equal(color.zh, '青绿色');
  assert.equal(color.en, 'Turquoise');
  assert.equal(color.ja, '青緑色');
  assert.deepEqual(prepared.materialChanges.map(change => change.row), ['hairColor']);
  assert.equal(prepared.preview.some(item => item.row.id === 'outfit'), false);
  assert.equal(prepared.preview.some(item => item.row.id === 'style'), false);

  const cast = generate(profile, 'ai-fill-apply', {
    fixed: prepared.fixed,
    manual: prepared.manualMaterials,
  });
  assert.equal(cast.selection.hairColor, prepared.fixed.hairColor);
  assert.equal(compatible(profile, cast.selection, prepared.manualMaterials), '');

  const session = createCastSession();
  const before = {record: {id: 'before'}, locks: []};
  session.remember('ai-fill', before);
  assert.ok(session.restore() === before);
  assert.equal(session.restore(), null);
});

test('a conflict between model values drops target row and keeps its trigger row', () => {
  const prepared = prepareAiFill(profile, {
    outfit: empty('hoodie'),
    headAccessory: empty('hood'),
  }, {language: 'en'});
  const accessory = prepared.preview.find(item => item.row.id === 'headAccessory');

  assert.equal(prepared.fixed.outfit, 'hoodie');
  assert.equal(Object.hasOwn(prepared.fixed, 'headAccessory'), false);
  assert.equal(accessory.status, 'conflict');
  assert.equal(accessory.rule.row, 'headAccessory');
  assert.equal(accessory.rule.triggerRow, 'outfit');
  assert.match(accessory.rule.message, /conflicts with this headwear/);
  assert.ok(accessory.rule.messages.ja.length > 0);
  assert.deepEqual(prepared.aiLocks, ['outfit']);
});

test('a user lock wins when model value triggers a rule against the locked target row', () => {
  const prepared = prepareAiFill(profile, {
    outfit: empty('hoodie'),
    headAccessory: empty('cap'),
  }, {
    fixed: {headAccessory: 'hood'},
    language: 'en',
  });
  const outfit = prepared.preview.find(item => item.row.id === 'outfit');

  assert.equal(prepared.fixed.headAccessory, 'hood');
  assert.equal(Object.hasOwn(prepared.fixed, 'outfit'), false);
  assert.equal(outfit.status, 'conflict');
  assert.equal(outfit.rule.row, 'headAccessory');
  assert.match(outfit.rule.message, /conflicts with this headwear/);
  assert.deepEqual(prepared.aiLocks, []);
});

test('custom text reuses matching manual entry without replacing its translations', () => {
  const previous = {id: 'manual-silhouette', zh: '羽毛轮廓', en: 'Old translation', ja: '前の訳', manual: true};
  const prepared = prepareAiFill(profile, {
    silhouette: {id: '', zh: '羽毛轮廓', en: 'Feather silhouette', ja: '羽毛の輪郭'},
  }, {manualMaterials: {silhouette: [previous]}});

  assert.equal(prepared.fixed.silhouette, previous.id);
  assert.equal(prepared.preview[0].entry.id, previous.id);
  assert.deepEqual(prepared.materialChanges, []);
  assert.equal(prepared.manualMaterials.silhouette[0].en, previous.en);
});

test('custom color stays manual when model palette conflicts with a user-locked color', () => {
  const strawberry = profile.palettes.find(palette => palette.id === 'strawberry');
  const anotherPalette = profile.palettes.find(palette => palette.hairColors.some(color =>
    !strawberry.hairColors.some(strawberryColor => strawberryColor.zh === color.zh)));
  const lockedColor = anotherPalette.hairColors.find(color =>
    !strawberry.hairColors.some(strawberryColor => strawberryColor.zh === color.zh)).zh;
  const modelColor = strawberry.eyeColors[0].zh;
  const prepared = prepareAiFill(profile, {
    palette: empty(strawberry.id),
    eyeColor: {id: '', zh: modelColor, en: 'Model color', ja: 'モデル色'},
  }, {fixed: {hairColor: lockedColor}});

  assert.equal(Object.hasOwn(prepared.fixed, 'palette'), false);
  assert.equal(prepared.fixed.hairColor, lockedColor);
  assert.ok(prepared.fixed.eyeColor.startsWith('manual-'));
  assert.equal(prepared.manualMaterials.eyeColor.some(entry => entry.id === prepared.fixed.eyeColor), true);
  const cast = generate(profile, 'ai-fill-custom-color', {
    fixed: prepared.fixed,
    manual: prepared.manualMaterials,
  });
  assert.equal(compatible(profile, cast.selection, prepared.manualMaterials), '');
});

test('checkNull rule does not treat a missing target as a conflict before normal generation', () => {
  const prepared = prepareAiFill(profile, {
    outfit: empty('long_coat'),
    legwear: empty(''),
  });

  assert.equal(prepared.fixed.outfit, 'long_coat');
  assert.equal(Object.hasOwn(prepared.fixed, 'legwear'), false);
  assert.equal(prepared.preview.some(item => item.row.id === 'legwear'), false);
  const cast = generate(profile, 'ai-fill-check-null', {
    fixed: prepared.fixed,
    manual: prepared.manualMaterials,
  });
  assert.equal(compatible(profile, cast.selection, prepared.manualMaterials), '');
  assert.ok(rowsFor(profile, 'draw').some(row => row.id === 'legwear'));
});
