import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {dictionary} from '../ui/i18n-dict.mjs';
import {seededPreset} from './ephemeris.mjs';
import {
  availableSelection,
  compatible,
  generate,
  localizedText,
  materialChoices,
  pool,
  promptValue,
  replaceColorPlaceholders,
  renderPrompt,
  renderPromptRow,
  rowValueCompatible,
  rowShortName,
  rowsFor,
  similarity,
  validate,
} from './engine.mjs';

const readJson = filename => JSON.parse(readFileSync(new URL(filename, import.meta.url), 'utf8'));
const clone = value => JSON.parse(JSON.stringify(value));
const official = readJson('../../library/official.json');
const profile = validate(clone(official));
const schemaOne = validate(readJson('../../library/releases/0.1.0.json'));

test('visible cast text replaces colour placeholders in all languages and keeps defined fallbacks', () => {
  const streak = profile.pools.streak.find(entry => entry.zh.includes('{accent}'));
  const palette = profile.palettes.find(entry => entry.id === 'strawberry');
  const selection = {palette: palette.id, streak: streak.id};

  for (const language of ['zh', 'en', 'ja']) {
    const expected = streak[language].replaceAll('{accent}', localizedText(palette.colors.accent, language));
    assert.equal(replaceColorPlaceholders(profile, selection, streak[language], language), expected);
    assert.equal(promptValue(profile, selection, 'streak', language), expected);
  }

  const unknownPalette = {...selection, palette: 'missing-palette'};
  assert.equal(replaceColorPlaceholders(profile, unknownPalette, streak.zh, 'zh'),
    streak.zh.replaceAll('{accent}', localizedText(profile.placeholders.accent, 'zh')));
  const manualPalette = {...selection, palette: 'manual-palette'};
  assert.equal(replaceColorPlaceholders(profile, manualPalette, streak.en, 'en', {
    palette: [{id: 'manual-palette', zh: '自定义配色', en: 'Custom palette'}],
  }), streak.en.replaceAll('{accent}', localizedText(profile.placeholders.accent, 'en')));
});

function expectInvalid(candidate) {
  assert.throws(() => validate(candidate), error => {
    assert.match(error.message, /^词库配置有误：/);
    return true;
  });
}

function mutateOfficial(change) {
  const candidate = clone(official);
  change(candidate);
  expectInvalid(candidate);
}

test('schema 2 and schema 1 releases validate', () => {
  assert.equal(profile.profileVersion, official.profileVersion);
  assert.equal(schemaOne.profileVersion, '0.1.0');
});

test('presentation aspects are optional enum values on the three intended official entries', () => {
  const expected = {
    landscape_poster: 'landscape',
    portrait_poster: 'portrait',
    avatar: 'square',
  };
  const declared = Object.fromEntries(official.presentations
    .filter(entry => Object.hasOwn(entry, 'aspect'))
    .map(({id, aspect}) => [id, aspect]));
  assert.deepEqual(declared, expected);
  const aspectIds = [];
  const collectAspects = value => {
    if (Array.isArray(value)) return value.forEach(collectAspects);
    if (!value || typeof value !== 'object') return;
    if (Object.hasOwn(value, 'id') && Object.hasOwn(value, 'aspect')) aspectIds.push(value.id);
    Object.values(value).forEach(collectAspects);
  };
  collectAspects(official);
  assert.deepEqual(new Set(aspectIds), new Set(Object.keys(expected)));

  const withoutAspects = clone(official);
  for (const entry of withoutAspects.presentations) delete entry.aspect;
  assert.equal(validate(withoutAspects), withoutAspects);

  for (const value of [undefined, null, 'wide', 'Landscape', 1, {}, []]) {
    mutateOfficial(candidate => { candidate.presentations.find(entry => entry.id === 'avatar').aspect = value; });
  }
});

test('schema 2 aiFill row declaration accepts booleans only', () => {
  for (const value of [true, false]) {
    const candidate = clone(official);
    candidate.rows.find(row => row.id === 'silhouette').aiFill = value;
    assert.equal(validate(candidate).rows.find(row => row.id === 'silhouette').aiFill, value);
  }

  mutateOfficial(candidate => {
    candidate.rows.find(row => row.id === 'silhouette').aiFill = 'false';
  });
});

test('localizedText handles zh keys and three-language objects', () => {
  const branchText = official.branches[0].zh;
  assert.equal(localizedText(branchText, 'zh'), branchText);
  assert.equal(localizedText(branchText, 'en'), dictionary[branchText][0]);
  assert.equal(localizedText(branchText, 'ja'), dictionary[branchText][1]);

  const label = official.rows.find(row => row.id === 'palette').label;
  assert.equal(localizedText(label, 'zh'), label.zh);
  assert.equal(localizedText(label, 'en'), label.en);
  assert.equal(localizedText(label, 'ja'), label.ja);
});

test('rowShortName uses declared names and retains schema 1 short names', () => {
  const palette = profile.palettes[0];
  assert.equal(rowShortName(profile, 'palette', palette, 'en'), palette.name.en);
  assert.equal(rowShortName(profile, 'palette', palette, 'ja'), palette.name.ja);

  const styleRow = rowsFor(schemaOne).find(row => row.id === 'style');
  const style = schemaOne.styles[0];
  assert.equal(
    rowShortName(schemaOne, 'style', style, 'zh'),
    styleRow.shortNames[style.id],
  );
});

test('seededPreset honors seeded false for default-setting rows', () => {
  const row = rowsFor(profile).find(row => row.kind === 'presentation');
  assert.ok(row);
  for (const seed of ['0', 'same', 'another-seed']) {
    assert.equal(seededPreset(profile, row.id, seed), profile.settings[row.defaultSetting]);
  }
});

test('500 schema 2 draws satisfy pools, compatibility, optional rates, defaults, and determinism', () => {
  const rows = rowsFor(profile, 'draw');
  const optionalRows = rows.filter(row => row.probability);
  const filled = new Map(optionalRows.map(row => [row.id, 0]));
  const presentation = rows.find(row => row.kind === 'presentation');
  const expectedPresentation = profile.settings[presentation.defaultSetting];

  for (let index = 0; index < 500; index++) {
    const seed = `schema-two-${index}`;
    const selection = generate(profile, seed).selection;
    assert.equal(compatible(profile, selection), '');
    assert.equal(selection[presentation.id], expectedPresentation);

    for (const row of rows) {
      assert.ok(Object.hasOwn(selection, row.id), `${row.id} missing from selection`);
      const value = selection[row.id];
      if (row.probability && value === null) continue;
      assert.ok(
        (pool(profile, row.id, selection) ?? []).some(entry => entry.id === value),
        `${row.id}=${value} is outside its pool`,
      );
      if (row.probability) filled.set(row.id, filled.get(row.id) + 1);
    }

    for (const row of rows.filter(item => item.kind === 'color')) {
      const palette = profile.palettes.find(entry => entry.id === selection[row.source]);
      assert.ok(palette[row.collection].some(color => color.zh === selection[row.id]), row.id);
    }

    if (index % 31 === 0) assert.deepEqual(generate(profile, seed).selection, selection);
  }

  for (const row of optionalRows) {
    const rate = filled.get(row.id) / 500;
    const probability = profile.settings[row.probability];
    assert.ok(Math.abs(rate - probability) <= 0.06, `${row.id} rate ${rate}, expected ${probability}`);
  }
});

test('300 seeded draws under each presentation satisfy its background rule', () => {
  const presentationRow = rowsFor(profile).find(row => row.kind === 'presentation');
  const backgroundRow = rowsFor(profile).find(row => row.id === 'background');
  const singleFigureIds = new Set(['white_fullbody', 'white_halfbody', 'white_bust']);
  const plainBackgroundIds = ['white', 'soft_solid', 'gradient', 'shapes', 'bokeh', 'unspecified'];
  const backgroundRules = profile.rules.compatibility.filter(rule =>
    rule.row === backgroundRow.id && rule.when?.row === presentationRow.id);

  for (const presentation of profile.presentations) {
    const rule = backgroundRules.find(item => item.when.ids.includes(presentation.id));
    assert.ok(rule, `missing background rule for ${presentation.id}`);
    if (singleFigureIds.has(presentation.id)) {
      assert.deepEqual(rule.allow, plainBackgroundIds, `${presentation.id} plain backgrounds`);
    }

    const drawnBackgrounds = new Set();
    for (let index = 0; index < 300; index++) {
      const seed = `background-${presentation.id}-${index}`;
      const selection = generate(profile, seed, {
        fixed: {[presentationRow.id]: presentation.id},
      }).selection;
      const background = selection[backgroundRow.id];

      assert.equal(selection[presentationRow.id], presentation.id, seed);
      assert.equal(compatible(profile, selection), '', seed);
      assert.ok(pool(profile, backgroundRow.id, selection).some(entry => entry.id === background), seed);
      assert.ok(rule.allow ? rule.allow.includes(background) : !rule.deny.includes(background),
        `${seed}: ${presentation.id} with ${background}`);
      if (singleFigureIds.has(presentation.id)) {
        assert.notEqual(background, 'unspecified', `${seed}: unspecified is selected by hand only`);
      }
      drawnBackgrounds.add(background);
    }

    if (singleFigureIds.has(presentation.id)) {
      assert.ok([...drawnBackgrounds].some(background => background !== 'white'),
        `${presentation.id} should draw a non-white background for some seeds`);
    }
  }
});

test('single-figure background choices and prompts preserve explicit selections', () => {
  const presentationIds = ['white_fullbody', 'white_halfbody', 'white_bust'];
  const plainBackgroundIds = ['white', 'soft_solid', 'gradient', 'shapes', 'bokeh', 'unspecified'];
  const backgroundRow = rowsFor(profile).find(row => row.id === 'background');
  const sceneMessages = {
    zh: '立绘使用简洁背景，不使用场景',
    en: 'A standing illustration uses a plain background, not a scene',
    ja: '立ち絵は簡素な背景を使い、シーンは使いません',
  };

  for (const presentation of presentationIds) {
    const drawnSelection = generate(profile, `background-options-${presentation}`, {
      fixed: {presentation},
    }).selection;
    const availableBackgrounds = materialChoices(profile, backgroundRow.id, drawnSelection)
      .filter(entry => rowValueCompatible(profile, drawnSelection, backgroundRow.id, entry.id))
      .map(entry => entry.id)
      .sort();
    assert.deepEqual(availableBackgrounds, [...plainBackgroundIds].sort(), presentation);

    const whiteSelection = generate(profile, `white-background-${presentation}`, {
      fixed: {presentation, background: 'white'},
    }).selection;
    assert.equal(whiteSelection.presentation, presentation);
    assert.equal(whiteSelection[backgroundRow.id], 'white');
    assert.equal(availableSelection(profile, whiteSelection)[backgroundRow.id], 'white');

    const unspecifiedSelection = generate(profile, `unspecified-background-${presentation}`, {
      fixed: {presentation, background: 'unspecified'},
    }).selection;
    assert.equal(unspecifiedSelection[backgroundRow.id], 'unspecified');

    const sceneSelection = {...drawnSelection, [backgroundRow.id]: 'cafe'};
    assert.ok(materialChoices(profile, backgroundRow.id, drawnSelection)
      .some(entry => entry.id === 'cafe'), 'cafe is an available scene background');
    assert.equal(rowValueCompatible(profile, drawnSelection, backgroundRow.id, 'cafe'), false);

    for (const language of ['zh', 'en', 'ja']) {
      const whitePhrase = promptValue(profile, whiteSelection, backgroundRow.id, language);
      assert.ok(whitePhrase);
      assert.ok(renderPrompt(profile, whiteSelection, language).includes(whitePhrase),
        `${presentation} retains selected white background in ${language} prompt`);
      assert.equal(compatible(profile, sceneSelection, undefined, language), sceneMessages[language]);
      assert.equal(renderPromptRow(profile, unspecifiedSelection, backgroundRow.id, language), '',
        `${presentation} has no background sentence for unspecified in ${language}`);

      const prompt = renderPrompt(profile, unspecifiedSelection, language);
      const withoutBackground = {...unspecifiedSelection};
      delete withoutBackground[backgroundRow.id];
      assert.equal(prompt, renderPrompt(profile, withoutBackground, language),
        `${presentation} unspecified background adds no prompt text in ${language}`);
    }
  }
});

test('schema 2 uses the declared row id and collection throughout the engine', () => {
  const candidate = clone(official);
  const originalId = 'faceShape';
  const rowId = '__proto__';
  const row = candidate.rows.find(({id}) => id === originalId);
  row.id = rowId;
  row.collection = originalId;
  candidate.promptLayout[0][3].parts.find(part => part.row === originalId).row = rowId;
  candidate.rules.similarityWeights = {[rowId]: 1};
  const renamed = validate(candidate);

  assert.deepEqual(rowsFor(renamed, 'studio').map(({id}) => id), candidate.rows.map(({id}) => id));
  assert.equal(rowsFor(renamed, 'draw').indexOf(rowsFor(renamed).find(({id}) => id === rowId)), row.draw);
  const {selection} = generate(renamed, 'declared-row-id');
  const chosen = candidate.pools[originalId].find(({id}) => id === selection[rowId]);
  assert.ok(chosen);
  assert.equal(Object.getPrototypeOf(selection), Object.prototype);
  assert.deepEqual(availableSelection(renamed, {...selection, [originalId]: chosen.id}), selection);
  assert.deepEqual(materialChoices(renamed, rowId, selection), candidate.pools[originalId]);
  assert.equal(promptValue(renamed, selection, rowId, 'en'), chosen.en);
  assert.ok(renderPrompt(renamed, selection, 'en').includes(chosen.en));
  assert.equal(similarity(renamed, selection, {[rowId]: chosen.id}), 1);
});

test('fixed values stay locked and exclude forces a different pooled choice', () => {
  const seed = 'fixed-and-exclude';
  const original = generate(profile, seed).selection;
  const preset = rowsFor(profile).find(row => row.kind === 'presentation');
  const nonDefault = pool(profile, preset.id, original).find(entry => entry.id !== original[preset.id]);
  const fixed = {...original, [preset.id]: nonDefault.id};
  assert.deepEqual(generate(profile, 'different-seed', {fixed}).selection, fixed);

  const row = rowsFor(profile).find(candidate => !candidate.probability
    && candidate.kind === 'pool'
    && (pool(profile, candidate.id, original) ?? []).length > 1);
  assert.ok(row);
  const excluded = original[row.id];
  const result = generate(profile, seed, {exclude: {[row.id]: excluded}}).selection;
  assert.notEqual(result[row.id], excluded);
  assert.ok(pool(profile, row.id, result).some(entry => entry.id === result[row.id]));
});

test('declared compatibility rules report localized messages and honor manual exemptions', async t => {
  for (const [index, rule] of profile.rules.compatibility.entries()) {
    await t.test(`declared rule ${index}`, () => {
      const selection = {[rule.when.row]: rule.when.ids[0]};
      const candidates = pool(profile, rule.row, selection) ?? [];
      const target = rule.deny
        ? candidates.find(entry => rule.deny.includes(entry.id))?.id ?? rule.deny[0]
        : rule.checkNull
          ? null
          : candidates.find(entry => !rule.allow.includes(entry.id))?.id ?? '__unsupported__';
      selection[rule.row] = target;

      assert.equal(compatible(profile, selection), rule.message.zh);
      assert.equal(compatible(profile, selection, undefined, 'en'), rule.message.en);
      assert.equal(compatible(profile, selection, undefined, 'ja'), rule.message.ja);

      const manualId = rule.deny ? rule.deny[0] : `manual-${index}`;
      const manual = {[rule.row]: [{id: manualId, zh: '手动值', en: 'Manual value', manual: true}]};
      const withManualTarget = {...selection, [rule.row]: manualId};
      assert.equal(compatible(profile, withManualTarget, manual), rule.exceptManual ? '' : rule.message.zh);

      if (rule.when.exceptManual) {
        const triggerId = `manual-trigger-${index}`;
        const withManualTrigger = {
          ...selection,
          [rule.when.row]: triggerId,
        };
        const triggerManual = {...manual, [rule.when.row]: [{id: triggerId, zh: '手动触发', en: 'Manual trigger', manual: true}]};
        assert.equal(compatible(profile, withManualTrigger, triggerManual), '');
      }
    });
  }
});

test('engine-added palette rules reject unknown palettes and colors, with matching manual exemptions', () => {
  const paletteRow = rowsFor(profile).find(row => row.kind === 'palette');
  const schemaOneColorRow = rowsFor(schemaOne).find(row => row.kind === 'color');
  const colorRow = rowsFor(profile).find(row => row.id === schemaOneColorRow.id);
  const palette = profile.palettes[0];
  const schemaOnePaletteFailure = compatible(schemaOne, {[paletteRow.id]: '__unknown_palette__'});
  assert.equal(compatible(profile, {[paletteRow.id]: '__unknown_palette__'}), schemaOnePaletteFailure);

  const brokenColor = {[paletteRow.id]: palette.id, [colorRow.id]: '__unknown_color__'};
  const schemaOneColorFailure = compatible(schemaOne, {
    palette: schemaOne.palettes[0].id,
    [schemaOneColorRow.id]: '__unknown_color__',
  });
  assert.equal(compatible(profile, brokenColor), schemaOneColorFailure);

  const manualColor = {
    [paletteRow.id]: palette.id,
    [colorRow.id]: 'manual-color',
  };
  assert.equal(compatible(profile, manualColor, {
    [colorRow.id]: [{id: 'manual-color', zh: '手动颜色', en: 'Manual color', manual: true}],
  }), '');

  const manualPalette = {[paletteRow.id]: 'manual-palette', [colorRow.id]: '__unknown_color__'};
  assert.equal(compatible(profile, manualPalette, {
    [paletteRow.id]: [{id: 'manual-palette', zh: '手动配色', en: 'Manual palette', manual: true}],
  }), '');
});

test('schema 2 fills optional row when null would break a checkNull rule', () => {
  const candidate = clone(official);
  const legwear = candidate.rows.find(row => row.id === 'legwear');
  legwear.probability = 'legwearProbability';
  candidate.settings.legwearProbability = 0;
  const optionalProfile = validate(candidate);
  const constraint = optionalProfile.rules.compatibility.find(rule => rule.row === legwear.id && rule.checkNull);
  assert.ok(constraint);

  const result = generate(optionalProfile, 'fill-required-by-rule', {
    fixed: {[constraint.when.row]: constraint.when.ids[0]},
  }).selection;
  assert.notEqual(result[legwear.id], null);
  assert.ok(constraint.allow.includes(result[legwear.id]));
  assert.equal(compatible(optionalProfile, result), '');
});

test('validate rejects repeated row ids and draw ranks', () => {
  mutateOfficial(candidate => { candidate.rows[1].id = candidate.rows[0].id; });
  mutateOfficial(candidate => { candidate.rows[1].draw = candidate.rows[0].draw; });
});

test('validate rejects missing group references', () => {
  mutateOfficial(candidate => { candidate.rows[0].group = 'missing-group'; });
});

test('validate rejects a missing collection for every row kind', async t => {
  for (const row of official.rows) {
    await t.test(row.id, () => mutateOfficial(candidate => {
      const target = candidate.rows.find(item => item.id === row.id);
      if (target.kind === 'color') {
        delete candidate.palettes[0][target.collection];
      } else if (target.collection) {
        delete candidate[target.collection];
      } else {
        delete candidate.pools[target.id];
      }
    }));
  }
});

test('validate requires entry ids and zh and en text for ordinary rows', () => {
  mutateOfficial(candidate => { delete candidate.pools.faceShape[0].id; });
  mutateOfficial(candidate => { candidate.pools.faceShape[0].zh = ''; });
  mutateOfficial(candidate => { candidate.pools.faceShape[0].en = ''; });
});

test('validate requires valid weights and tags on weighted rows', () => {
  mutateOfficial(candidate => { candidate.pools.faceShape[0].weight = -1; });
  mutateOfficial(candidate => { delete candidate.pools.faceShape[0].tags; });
});

test('validate requires palette colors for each color row and palette', () => {
  mutateOfficial(candidate => { delete candidate.palettes[0].hairColors; });
  mutateOfficial(candidate => { candidate.palettes[0].eyeColors[0].en = ''; });
});

test('validate requires positive weight in every required weighted row', () => {
  mutateOfficial(candidate => { candidate.pools.faceShape.forEach(entry => { entry.weight = 0; }); });
});

test('validate checks probability settings and default settings', () => {
  mutateOfficial(candidate => { candidate.rows.find(row => row.id === 'streak').probability = 'missingProbability'; });
  mutateOfficial(candidate => { candidate.rows.find(row => row.id === 'style').defaultSetting = 'missingDefault'; });
  mutateOfficial(candidate => { candidate.settings.defaultStyle = 'missingStyle'; });
});

test('validate checks prompt rows exist and every declared row appears in layout', () => {
  mutateOfficial(candidate => { candidate.promptLayout[0][1][0].row = 'missing-row'; });

  mutateOfficial(candidate => {
    const replace = value => {
      if (Array.isArray(value)) return value.forEach(replace);
      if (!value || typeof value !== 'object') return;
      if (value.row === 'viewAngle') value.row = 'action';
      Object.values(value).forEach(replace);
    };
    replace(candidate.promptLayout);
  });
});

test('validate checks rows and ids referenced by compatibility rules', () => {
  const mutateRule = (predicate, change) => mutateOfficial(candidate => {
    const rule = candidate.rules.compatibility.find(predicate);
    assert.ok(rule);
    change(rule);
  });
  mutateRule(rule => rule.when, rule => { rule.row = 'missing-row'; });
  mutateRule(rule => rule.when, rule => { rule.when.row = 'missing-row'; });
  mutateRule(rule => rule.when?.ids?.length, rule => { rule.when.ids[0] = 'missing-id'; });
  mutateRule(rule => rule.deny?.length, rule => { rule.deny[0] = 'missing-id'; });
  mutateRule(rule => rule.allow?.length, rule => { rule.allow[0] = 'missing-id'; });
});

test('validate checks similarity weight row ids', () => {
  mutateOfficial(candidate => { candidate.rules.similarityWeights.missing = 0.1; });
});

test('validate checks legacy mapping shape without resolving historical ids', () => {
  const candidate = clone(official);
  candidate.legacy['old-release'] = {rows: {oldRow: {oldId: {retiredRow: 'retiredId'}}}, colours: {oldName: 'retiredName'}};
  assert.equal(validate(candidate), candidate);
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].rows.hair.long_straight.hairTie = 7; });
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].colours = []; });
});

test('validate accepts legacy defaults only for existing rows and collection entries', () => {
  const candidate = clone(official);
  const colorRow = candidate.rows.find(row => row.kind === 'color');
  candidate.legacy['0.1.0'].defaults[colorRow.id] = candidate.palettes[0][colorRow.collection][0].zh;
  assert.equal(validate(candidate), candidate);

  mutateOfficial(candidate => { candidate.legacy['0.1.0'].defaults = null; });
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].defaults = []; });
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].defaults = {missingRow: 'missingEntry'}; });
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].defaults = {skinTone: 'missingEntry'}; });
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].defaults = {skinTone: 7}; });
  mutateOfficial(candidate => { candidate.legacy['0.1.0'].defaults = {hairColor: 'missingEntry'}; });
});

test('validate requires a fallback for palette roles used in material text', () => {
  mutateOfficial(candidate => { delete candidate.placeholders.accent; });
  const streak = profile.pools.streak.find(entry => entry.en.includes('{accent}'));
  const selection = {streak: streak.id};
  assert.equal(promptValue(profile, selection, 'streak', 'en'),
    streak.en.replaceAll('{accent}', profile.placeholders.accent.en));
});

test('validate checks schema 1 numeric setting ranges', () => {
  for (const row of official.rows.filter(item => item.probability)) {
    mutateOfficial(candidate => { candidate.settings[row.probability] = 1.01; });
  }
  mutateOfficial(candidate => { candidate.settings.exploration = -0.01; });
  mutateOfficial(candidate => { candidate.settings.similarityThreshold = 1.01; });
  mutateOfficial(candidate => { candidate.settings.branchAffinityMultiplier = 0; });
  mutateOfficial(candidate => { candidate.settings.candidateCount = 0; });
  mutateOfficial(candidate => { candidate.settings.historySize = 101; });
});
