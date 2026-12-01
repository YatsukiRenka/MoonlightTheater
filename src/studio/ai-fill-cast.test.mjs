import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createCastSession} from './cast-session.mjs';
import {drawAiFillWithFallback, prepareAiFill} from './ai-fill-cast.mjs';
import {compatible, generate, rowsFor, validate} from '../engine/engine.mjs';

const official = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
const profile = validate(official);
const empty = id => ({id, zh: '', en: '', ja: ''});

function drawAnswer(profile, answer, options = {}) {
  return drawAiFillWithFallback(profile, answer, options, (fixed, manual) =>
    generate(profile, 'ai-fill-recovery', {fixed, manual}));
}

function ruleMessage(text) {
  return {zh: text, en: text, ja: text};
}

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

test('aiFill false rows ignore model answers and stay absent from the prepared result', () => {
  const rowId = 'silhouette';
  const profileWithOptOut = {
    ...profile,
    rows: profile.rows.map(row => row.id === rowId ? {...row, aiFill: false} : row),
  };
  const prepared = prepareAiFill(profileWithOptOut, {
    [rowId]: empty(profile.pools.silhouette[0].id),
  });

  assert.equal(Object.hasOwn(prepared.fixed, rowId), false);
  assert.equal(prepared.aiLocks.includes(rowId), false);
  assert.equal(prepared.preview.some(candidate => candidate.row.id === rowId), false);
  assert.equal(prepared.materialChanges.some(change => change.row === rowId), false);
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

test('custom text is normalized in all languages and an explicit ID wins over custom text', () => {
  const face = profile.pools.faceShape[0];
  const prepared = prepareAiFill(profile, {
    faceShape: {...empty(face.id), zh: '长'.repeat(241)},
    silhouette: {id: '', zh: '  星点\r\n\t轮廓\0 ', en: '\t Starry\x7f silhouette ', ja: ' 星の\u0085\t輪郭\n'},
  });

  assert.equal(prepared.fixed.faceShape, face.id);
  const material = prepared.materialChanges[0].entry;
  assert.equal(material.zh, '星点 轮廓');
  assert.equal(material.en, 'Starry silhouette');
  assert.equal(material.ja, '星の 輪郭');
  assert.equal(prepared.preview.find(item => item.row.id === 'silhouette').entry.id, material.id);
});

test('overlong custom text in any language drops the row and reports why before preview', () => {
  for (const language of ['zh', 'en', 'ja']) {
    const answer = {id: '', zh: '星点轮廓', en: 'Starry silhouette', ja: '星の輪郭'};
    answer[language] = 'a'.repeat(241);
    const skipped = prepareAiFill(profile, {silhouette: answer});
    assert.equal(Object.hasOwn(skipped.fixed, 'silhouette'), false, language);
    assert.equal(skipped.materialChanges.length, 0, language);
    assert.equal(skipped.preview[0].row.id, 'silhouette', language);
    assert.equal(skipped.preview[0].status, 'conflict', language);
    assert.match(skipped.preview[0].rule.messages[language], /240/u, language);

    answer[language] = 'a'.repeat(240);
    const accepted = prepareAiFill(profile, {silhouette: answer});
    assert.equal(accepted.materialChanges[0].entry[language].length, 240, language);
  }
});

test('an effective palette native color wins over a matching manual material', () => {
  const palette = profile.palettes[0];
  const color = palette.hairColors[0];
  const duplicate = {id: 'manual-existing-color', ...color, manual: true};
  const prepared = prepareAiFill(profile, {
    palette: empty(palette.id),
    hairColor: {...empty(''), zh: color.zh, en: color.en},
  }, {manualMaterials: {hairColor: [duplicate]}});

  assert.equal(prepared.fixed.hairColor, color.zh);
  assert.equal(prepared.materialChanges.length, 0);
});

test('a custom color cannot bypass a native deny rule in a selected or drawn palette', () => {
  const library = structuredClone(official);
  const palette = library.palettes[0];
  const color = palette.hairColors[0];
  for (const alternative of library.palettes.slice(1)) alternative.weight = 0;
  library.rules.compatibility.unshift({
    when: {row: 'palette', ids: [palette.id]}, row: 'hairColor', deny: [color.zh], exceptManual: true,
    message: ruleMessage('Palette denies this hair color.'),
  });
  validate(library);
  const hairColor = {...empty(''), zh: color.zh, en: color.en};

  for (const paletteAnswer of [empty(palette.id), empty('')]) {
    const {prepared, result} = drawAnswer(library, {palette: paletteAnswer, hairColor});
    assert.equal(result.selection.palette, palette.id);
    assert.notEqual(result.selection.hairColor, color.zh);
    assert.equal(prepared.aiLocks.includes('hairColor'), false);
    assert.equal(prepared.aiLocks.includes('palette'), Boolean(paletteAnswer.id));
    assert.equal(prepared.materialChanges.some(change => change.row === 'hairColor'), false);
    const skipped = prepared.preview.find(item => item.row.id === 'hairColor');
    assert.equal(skipped.status, 'conflict');
    assert.equal(skipped.rule.messages.en, 'Palette denies this hair color.');
  }
});

test('a drawn color uses its own palette source in an imported library', () => {
  const library = structuredClone(official);
  const main = library.rows.find(row => row.id === 'palette');
  const hairPalette = 'hairPalette';
  for (const row of library.rows) if (row.draw > main.draw) row.draw++;
  library.rows.push({...main, id: hairPalette, draw: main.draw + 1});
  library.rows.find(row => row.id === 'hairColor').source = hairPalette;
  library.promptLayout[0].push([{row: hairPalette}]);
  const [palette, ...alternatives] = library.palettes;
  for (const alternative of alternatives) alternative.weight = 0;
  const color = palette.hairColors[0];
  library.rules.compatibility.unshift({
    when: {row: hairPalette, ids: [palette.id]}, row: 'hairColor', deny: [color.zh], exceptManual: true,
    message: ruleMessage('Hair palette denies this color.'),
  });
  validate(library);

  const {prepared, result} = drawAnswer(library, {hairColor: {...empty(''), zh: color.zh}}, {
    fixed: {palette: palette.id},
  });
  assert.equal(result.selection[hairPalette], palette.id);
  assert.notEqual(result.selection.hairColor, color.zh);
  assert.deepEqual(prepared.aiLocks, []);
  assert.equal(prepared.preview[0].rule.messages.en, 'Hair palette denies this color.');
});

test('an AI outfit with no drawable legwear is skipped, but a user-locked outfit is kept', () => {
  const legacy = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  legacy.pools.outfit.find(entry => entry.id === 'tailcoat').weight = 0;
  legacy.pools.legwear.find(entry => entry.id === 'none').weight = 0;
  validate(legacy);
  const hair = legacy.pools.hair[0].id;

  const {prepared, result} = drawAnswer(legacy, {outfit: empty('tailcoat')}, {fixed: {hair}});
  assert.equal(result.selection.hair, hair);
  assert.notEqual(result.selection.outfit, 'tailcoat');
  assert.equal(prepared.aiLocks.includes('outfit'), false);
  const skipped = prepared.preview.find(item => item.row.id === 'outfit');
  assert.equal(skipped.status, 'conflict');
  assert.equal(skipped.rule.row, 'legwear');

  assert.throws(() => drawAnswer(legacy, {hair: empty(hair)}, {fixed: {outfit: 'tailcoat'}}),
    /袜装没有兼容的其他候选/u);
});

test('only AI values participating in the rules that blocked all branches are skipped', () => {
  const library = structuredClone(official);
  const face = library.pools.faceShape[0].id;
  const silhouette = library.pools.silhouette[0].id;
  const eye = library.pools.eyeShape[0].id;
  const branches = library.branches.map(entry => entry.id);
  library.rules.compatibility.unshift(
    {when: {row: 'faceShape', ids: [face]}, row: 'branch', deny: branches.slice(0, 4), message: ruleMessage('First branch rule.')},
    {when: {row: 'silhouette', ids: [silhouette]}, row: 'branch', deny: branches.slice(4), message: ruleMessage('Second branch rule.')},
  );
  validate(library);
  const answer = {faceShape: empty(face), silhouette: empty(silhouette), eyeShape: empty(eye)};
  const {prepared, result} = drawAnswer(library, answer);

  assert.equal(result.selection.eyeShape, eye);
  assert.deepEqual(prepared.aiLocks, ['eyeShape']);
  for (const [row, message] of [['faceShape', 'First branch rule.'], ['silhouette', 'Second branch rule.']]) {
    const skipped = prepared.preview.find(item => item.row.id === row);
    assert.equal(skipped.status, 'conflict');
    assert.equal(skipped.rule.messages.en, message);
  }
});

test('a rule that forbids omitting an optional row is reported when its options have zero weight', () => {
  const library = structuredClone(official);
  const face = library.pools.faceShape[0];
  face.weight = 0;
  for (const prop of library.pools.prop) prop.weight = 0;
  library.rules.compatibility.unshift({
    when: {row: 'faceShape', ids: [face.id]}, row: 'prop', allow: [library.pools.prop[0].id], checkNull: true,
    message: ruleMessage('This face requires a prop.'),
  });
  validate(library);

  const {prepared, result} = drawAnswer(library, {faceShape: empty(face.id)});
  assert.notEqual(result.selection.faceShape, face.id);
  assert.equal(prepared.preview[0].status, 'conflict');
  assert.equal(prepared.preview[0].rule.messages.en, 'This face requires a prop.');
});
