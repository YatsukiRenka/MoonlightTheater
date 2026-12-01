import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {availableSelection, generate, materialChoices, pool, promptValue, renderPrompt, renderPromptRow, rowsFor, similarity, validate} from './engine.mjs';

const readProfile = () => JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const readOfficialProfile = () => JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
const manualEntry = {id: 'manual-value', zh: '手动', en: 'Manual', manual: true};

test('renderPromptRow applies schema 2 wraps in every prompt language', () => {
  const profile = validate(readOfficialProfile());
  const {selection} = generate(profile, 'single-prompt-row');

  for (const row of ['hairColor', 'eyeColor']) {
    const part = profile.promptLayout.flatMap(paragraph => paragraph).flatMap(sentence =>
      Array.isArray(sentence) ? sentence : sentence.parts).find(item => item.row === row);
    assert.ok(part?.wrap, `${row} should declare localized prompt wrapping`);

    for (const language of ['zh', 'en', 'ja']) {
      const value = promptValue(profile, selection, row, language);
      const expected = part.wrap[language].replaceAll('{}', () => value);
      assert.equal(renderPromptRow(profile, selection, row, language), expected);
      assert.ok(renderPrompt(profile, selection, language).includes(expected));
    }
  }
});

test('renderPromptRow recovers schema 1 color wrapping and omits empty or omitted values', () => {
  const profile = validate(readProfile());
  const {selection} = generate(profile, 'legacy-single-prompt-row');
  const expectedWraps = {
    hairColor: {zh: '的头发', en: ' hair', ja: 'の髪'},
    eyeColor: {zh: '眼睛', en: ' eyes', ja: 'の瞳'},
  };

  for (const [row, expectedWrap] of Object.entries(expectedWraps)) {
    for (const language of ['zh', 'en', 'ja']) {
      const value = promptValue(profile, selection, row, language);
      const rendered = renderPromptRow(profile, selection, row, language);
      const formattedValue = language === 'zh' && !value.endsWith('色') && !value.includes('挑染')
        ? value + '色'
        : value;
      assert.equal(rendered, formattedValue + expectedWrap[language]);
      assert.ok(renderPrompt(profile, selection, language).includes(rendered));
    }
  }

  assert.equal(renderPromptRow(profile, {}, 'hairColor', 'zh'), '');
  assert.equal(renderPromptRow(profile, {...selection, legwear: 'bare'}, 'legwear', 'zh'), '');
  assert.equal(renderPromptRow(profile, selection, 'not-a-row', 'zh'), '');

  const whitespaceColor = {id: 'manual-whitespace-color', zh: '　', en: ' \t ', ja: '　', manual: true};
  const manual = {hairColor: [whitespaceColor]};
  const whitespaceSelection = {...selection, hairColor: whitespaceColor.id};
  for (const language of ['zh', 'en', 'ja']) {
    assert.equal(renderPromptRow(profile, whitespaceSelection, 'hairColor', language, manual), '');
  }
});

test('renderPromptRow uses manual row text in each language', () => {
  const profile = validate(readOfficialProfile());
  const {selection} = generate(profile, 'manual-single-prompt-row');
  const manualText = {
    id: 'manual-outfit', zh: '手绘短外套', en: 'hand-painted cropped jacket', ja: '手描きのショートジャケット', manual: true,
  };
  const manual = {outfit: [manualText]};
  const editedSelection = {...selection, outfit: manualText.id};

  for (const language of ['zh', 'en', 'ja']) {
    assert.equal(renderPromptRow(profile, editedSelection, 'outfit', language, manual), manualText[language]);
  }
});

test('extra selection keys stay outside the row model even with native and manual entries', () => {
  const profile = validate(readProfile());
  const hair = profile.pools.hair[0].id;
  const selection = {hair, obsolete: manualEntry.id};
  const manual = {obsolete: [manualEntry]};
  const withExtraPool = {
    ...profile,
    pools: {...profile.pools, obsolete: [{id: 'unlisted', zh: '旧素材', en: 'Obsolete'}]},
    rules: {...profile.rules, similarityWeights: {hair: 1, obsolete: 1}},
  };

  assert.deepEqual(availableSelection(withExtraPool, selection, manual), {hair});
  assert.equal(pool(withExtraPool, 'obsolete', selection), undefined);
  assert.equal(promptValue(withExtraPool, selection, 'obsolete', 'en', manual), '');
  assert.equal(similarity(withExtraPool, selection, {hair, obsolete: 'unlisted'}), 1);
  assert.deepEqual(materialChoices(withExtraPool, 'obsolete', selection, manual), [manualEntry]);
  assert.deepEqual(materialChoices(withExtraPool, 'constructor', selection, manual), []);
});

test('a missing native pool leaves manual choices without using that row in the cast', () => {
  const profile = readProfile();
  const face = profile.pools.face[0].id;
  const selection = {face, hair: manualEntry.id, prop: null};
  const manual = {hair: [manualEntry]};
  delete profile.pools.hair;
  delete profile.pools.prop;
  profile.rules.similarityWeights = {face: 1, hair: 1, prop: 1};

  assert.deepEqual(availableSelection(profile, selection, manual), {face});
  assert.equal(pool(profile, 'hair', selection), undefined);
  assert.equal(promptValue(profile, selection, 'hair', 'en', manual), '');
  assert.equal(similarity(profile, selection, {face, hair: 'old-hair', prop: 'old-prop'}), 1);
  assert.deepEqual(materialChoices(profile, 'hair', selection, manual), [manualEntry]);
  assert.deepEqual(materialChoices(profile, 'prop', selection), []);
});

test('the active palette determines whether its color pool is present', () => {
  const profile = readProfile();
  const [palette, other] = profile.palettes;
  delete palette.hairColors;
  profile.rules.similarityWeights = {hairColor: 1, face: 1};
  const face = profile.pools.face[0].id;
  const selection = {face, palette: palette.id, hairColor: manualEntry.id};
  const manual = {hairColor: [manualEntry]};

  assert.deepEqual(availableSelection(profile, selection, manual), {face, palette: palette.id});
  assert.equal(promptValue(profile, selection, 'hairColor', 'en', manual), '');
  assert.equal(similarity(profile, selection, {face, palette: other.id, hairColor: other.hairColors[0].zh}), 1);
  assert.deepEqual(materialChoices(profile, 'hairColor', selection, manual), [manualEntry]);
});

test('schema 1 derives view orders without adding fields to profile data', () => {
  const profile = validate(readProfile());
  const before = JSON.stringify(profile);
  const studio = rowsFor(profile, 'studio');
  assert.deepEqual(studio.filter(row => row.lead).map(row => row.id), ['palette', 'hair', 'expression', 'outfit', 'pose']);
  assert.deepEqual(rowsFor(profile, 'draw').slice(0, 6).map(row => row.id), ['branch', 'style', 'presentation', 'palette', 'hairColor', 'eyeColor']);
  assert.deepEqual(rowsFor(profile).filter(row => row.kind === 'pool').map(row => row.collection), Object.keys(profile.pools));
  assert.equal(JSON.stringify(profile), before);
  const extended = {...profile, rows: [{id: 'ignored'}], promptLayout: [['ignored']]};
  assert.equal(validate(extended), extended);
  assert.deepEqual(rowsFor(extended), rowsFor(profile));
  assert.throws(() => validate({...profile, schemaVersion: 3}), {message: '词库配置有误：版本不兼容'});
});
