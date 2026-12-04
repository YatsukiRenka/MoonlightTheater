import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {exportDesignLibrary, importDesignLibrary, validateLibraryWeights} from './design-library.mjs';
import {rowsFor, validate} from './engine.mjs';

const sourceProfile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const officialProfile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
const cloneProfile = profile => JSON.parse(JSON.stringify(profile));
const skippedRowsForMerge = (current, incoming) => {
  const incomingById = new Map(rowsFor(incoming).map(row => [row.id, row]));
  const sharedIds = new Set(rowsFor(current).filter(row => {
    const matching = incomingById.get(row.id);
    return matching?.kind === row.kind && (row.kind !== 'color' || matching.source === row.source);
  }).map(row => row.id));
  return rowsFor(incoming).filter(row => !sharedIds.has(row.id)).map(row => row.id);
};

test('official library 0.2.3 renames single figures and allows the same backgrounds as avatars', () => {
  const names = {
    white_fullbody: {zh: '单人全身立绘', en: 'Full-body single figure', ja: '単独全身立ち絵'},
    white_halfbody: {zh: '单人半身像', en: 'Half-body single figure', ja: '単独半身像'},
    white_bust: {zh: '单人胸像', en: 'Bust portrait', ja: '単独バストアップ'},
  };
  assert.equal(officialProfile.profileVersion, '0.2.3');
  for (const [id, name] of Object.entries(names)) {
    assert.deepEqual(officialProfile.presentations.find(entry => entry.id === id)?.name, name, id);
  }

  const rules = officialProfile.rules.compatibility.filter(rule =>
    rule.row === 'background' && rule.when.row === 'presentation');
  const singleFigureRules = rules.filter(rule => rule.when.ids.some(id => Object.hasOwn(names, id)));
  assert.deepEqual(singleFigureRules, [{
    when: {row: 'presentation', ids: Object.keys(names)},
    row: 'background',
    allow: ['white', 'soft_solid', 'gradient', 'shapes', 'bokeh', 'unspecified'],
    message: {
      zh: '立绘使用简洁背景，不使用场景',
      en: 'A standing illustration uses a plain background, not a scene',
      ja: '立ち絵は簡素な背景を使い、シーンは使いません',
    },
  }]);
  const avatarRule = rules.find(rule => rule.when.ids.includes('avatar'));
  assert.deepEqual(singleFigureRules[0].allow, avatarRule.allow);
});

test('official library 0.2.3 declares sticky proportions after art style', () => {
  const proportion = rowsFor(officialProfile).find(row => row.id === 'proportion');
  const expectedEntries = [
    {
      id: 'normal',
      name: {zh: '正常比例', en: 'standard proportions', ja: '通常の頭身'},
      zh: '正常比例',
      en: 'standard proportions',
      ja: '通常の頭身',
    },
    {
      id: 'chibi_2',
      name: {zh: 'Q版二头身', en: 'Chibi, two heads tall', ja: '二頭身ちびキャラ'},
      zh: 'Q版二头身比例，大头小身体，造型圆润简化',
      en: 'chibi proportions about two heads tall, a large head on a small body, rounded simplified shapes',
      ja: '二頭身のちびキャラ体型、大きな頭と小さな体、丸く簡略化した造形',
    },
    {
      id: 'chibi_3',
      name: {zh: 'Q版三头身', en: 'Chibi, three heads tall', ja: '三頭身ちびキャラ'},
      zh: 'Q版三头身比例，头部偏大，身体短小，造型圆润',
      en: 'chibi proportions about three heads tall, a slightly oversized head, a short small body, rounded shapes',
      ja: '三頭身のちびキャラ体型、やや大きな頭と短く小さな体、丸みのある造形',
    },
  ];
  const expectedRule = {
    when: {row: 'proportion', ids: ['chibi_2', 'chibi_3']},
    row: 'silhouette',
    allow: ['unspecified', 'petite', 'compact'],
    message: {
      zh: 'Q版比例只适合娇小或紧凑的体态',
      en: 'Chibi proportions only fit a petite or compact build',
      ja: 'ちびキャラ体型には小柄またはコンパクトな体型だけが合います',
    },
  };

  assert.equal(officialProfile.profileVersion, '0.2.3');
  assert.deepEqual(proportion.label, {zh: '头身比例', en: 'Proportions', ja: '頭身'});
  assert.equal(proportion.group, 'picture');
  assert.equal(proportion.kind, 'pool');
  assert.equal(officialProfile.settings[proportion.defaultSetting], 'normal');
  assert.equal(proportion.preferenceLock, true);
  assert.equal(proportion.seeded, false);
  assert.deepEqual(proportion.omittedIds, ['normal']);
  for (const order of ['library', 'studio']) {
    const rowIds = rowsFor(officialProfile, order).map(row => row.id);
    const index = rowIds.indexOf('style');
    assert.deepEqual(rowIds.slice(index, index + 3), ['style', 'proportion', 'presentation'], order);
  }
  const entries = officialProfile.pools.proportion.map(({id, name, zh, en, ja}) => ({id, name, zh, en, ja}));
  assert.deepEqual(entries, expectedEntries);
  assert.equal(officialProfile.styles.some(entry => entry.id === 'chibi'), false);
  assert.deepEqual(officialProfile.rules.compatibility.find(rule => rule.when?.row === 'proportion'), expectedRule);
  assert.doesNotThrow(() => validate(officialProfile));
});

test('custom proportion materials survive a schema 2 library export and replace import', () => {
  const profile = cloneProfile(officialProfile);
  const custom = {
    id: 'custom-proportion',
    name: {zh: '自定义头身', en: 'Custom proportions', ja: 'カスタム頭身'},
    zh: '自定义比例描述',
    en: 'Custom proportions prompt text',
    ja: 'カスタム比率の説明',
    weight: 1,
    tags: [],
  };
  profile.pools.proportion.push(custom);

  const exported = exportDesignLibrary(profile, {});
  const imported = importDesignLibrary(officialProfile, {}, exported, 'replace').profile;

  assert.deepEqual(imported.pools.proportion.at(-1), custom);
});

test('the 0.2.2 release archive matches the previous official build', () => {
  const archived = readFileSync(new URL('../../library/releases/0.2.2.json', import.meta.url), 'utf8');
  const digest = createHash('sha256').update(archived.replace(/\r\n/g, '\n')).digest('hex');
  assert.equal(digest, 'f01b62194e7942cb75344279b8693ade931f03531aff162f98a4edd9b390c2af');
});

test('schema 2 design library export and replace import preserve its declaration and colors', () => {
  const manualMaterials = {
    hair: [{id: 'manual-legacy', zh: 'Manual legacy hair', en: 'Manual legacy hair', manual: true}],
    unknownUiRow: [{zh: 'Ignored row', en: 'Ignored row'}],
  };
  const exported = exportDesignLibrary(officialProfile, manualMaterials, officialProfile.settings.exploration);
  const imported = importDesignLibrary(officialProfile, {}, exported, 'replace');

  assert.deepEqual(imported.profile, officialProfile);
  assert.deepEqual(imported.skippedRows, []);
  assert.deepEqual(imported.manual.hair, manualMaterials.hair);
  assert.equal(imported.manual.unknownUiRow, undefined);
  assert.deepEqual(exported.groups, officialProfile.groups);
  assert.deepEqual(exported.rows, officialProfile.rows);
  assert.deepEqual(exported.promptLayout, officialProfile.promptLayout);
  assert.deepEqual(exported.placeholders, officialProfile.placeholders);
  assert.deepEqual(exported.legacy, officialProfile.legacy);
  assert.deepEqual(exported.palettes[0].colors, officialProfile.palettes[0].colors);
  assert.equal(exported.palettes[0].hairColors[0].hex, officialProfile.palettes[0].hairColors[0].hex);
  assert.deepEqual(exported.presentations.map(({id, aspect}) => [id, aspect]),
    officialProfile.presentations.map(({id, aspect}) => [id, aspect]));
});

test('schema 2 presentation aspects survive import replace and merge', () => {
  const exported = exportDesignLibrary(officialProfile, {});
  const replaced = importDesignLibrary(officialProfile, {}, exported, 'replace').profile;
  assert.deepEqual(replaced.presentations, officialProfile.presentations);

  const current = cloneProfile(officialProfile);
  for (const entry of current.presentations) delete entry.aspect;
  const merged = importDesignLibrary(current, {}, exported, 'merge').profile;
  assert.deepEqual(merged.presentations, officialProfile.presentations);
});

test('schema 2 import copies an unweighted color row through its palette', () => {
  const profile = cloneProfile(officialProfile);
  profile.rows.find(row => row.kind === 'color').weighted = false;
  const file = exportDesignLibrary(profile, {});

  const imported = importDesignLibrary(profile, {}, file, 'replace');

  assert.deepEqual(imported.profile, profile);
  const palette = imported.profile.palettes[0];
  const colorRow = imported.profile.rows.find(row => row.kind === 'color');
  assert.deepEqual(palette[colorRow.collection], profile.palettes[0][colorRow.collection]);
});

test('merge of a library with different rows imports common collections and reports skipped row IDs', () => {
  const incoming = cloneProfile(officialProfile);
  incoming.pools.outfit.push({
    id: 'imported-outfit',
    zh: 'Imported outfit zh',
    en: 'Imported outfit',
    weight: 2,
    tags: [],
  });
  const result = importDesignLibrary(sourceProfile, {}, incoming, 'merge', [sourceProfile, officialProfile]);

  assert.ok(result.profile.pools.outfit.some(entry => entry.id === 'imported-outfit'));
  assert.deepEqual(new Set(result.skippedRows), new Set(skippedRowsForMerge(sourceProfile, incoming)));
});

test('schema 2 import merge drops orphan pools, orphan weights, and undeclared rules', () => {
  const current = cloneProfile(officialProfile);
  current.pools.unusedPool = [{id: 'old-entry', zh: 'Old entry', en: 'Old entry', weight: 1, tags: []}];
  current.rules.similarityWeights.removedRow = 0.25;
  current.rules.forceLegwearNoneForOutfits = sourceProfile.rules.forceLegwearNoneForOutfits;
  current.rules.undeclaredRule = true;
  const incoming = cloneProfile(officialProfile);
  incoming.pools.unusedPool = [{id: 'imported-entry', zh: 'Imported entry', en: 'Imported entry', weight: 1, tags: []}];

  const {profile} = importDesignLibrary(current, {}, incoming, 'merge');
  const rowIds = new Set(rowsFor(profile).map(row => row.id));
  const poolCollections = new Set(rowsFor(profile).filter(row => row.kind === 'pool').map(row => row.collection));

  assert.equal(Object.hasOwn(profile.pools, 'unusedPool'), false);
  assert.deepEqual(Object.keys(profile.pools).sort(), [...poolCollections].sort());
  assert.equal(Object.hasOwn(profile.rules.similarityWeights, 'removedRow'), false);
  assert.ok(Object.keys(profile.rules.similarityWeights).every(id => rowIds.has(id)));
  assert.deepEqual(Object.keys(profile.rules).sort(), ['compatibility', 'similarityWeights']);
  assert.doesNotThrow(() => validate(profile));
});

test('a schema 1 export merges shared rows without importing materials for retired rows', () => {
  const incoming = cloneProfile(sourceProfile);
  incoming.pools.outfit.push({id: 'old-outfit', zh: '旧衣装', en: 'Legacy outfit', weight: 2, tags: []});
  const localManual = {hair: [{id: 'manual-kept', zh: '保留旧发型', en: 'Kept hairstyle', manual: true}]};
  const file = exportDesignLibrary(incoming, {hair: [{zh: '跳过旧发型', en: 'Skipped hairstyle'}]});
  const imported = importDesignLibrary(officialProfile, localManual, file, 'merge');

  assert.ok(imported.profile.pools.outfit.some(entry => entry.id === 'old-outfit'));
  assert.deepEqual(new Set(imported.skippedRows), new Set(skippedRowsForMerge(officialProfile, incoming)));
  assert.deepEqual(imported.manual, localManual);
});

test('palette merge maps shared color rows to the target collection and supplies required colors', () => {
  const incoming = cloneProfile(officialProfile);
  const row = incoming.rows.find(item => item.id === 'hairColor');
  row.collection = 'alternateHairColors';
  row.probability = 'hairColorProbability';
  incoming.settings.hairColorProbability = 0.4;
  for (const palette of incoming.palettes) {
    palette.alternateHairColors = palette.hairColors;
    delete palette.hairColors;
  }
  const prototype = incoming.palettes[1];
  incoming.palettes.push({...prototype, id: 'palette-with-colors'},
    {...prototype, id: 'palette-without-colors', alternateHairColors: []});

  const {profile, skippedRows} = importDesignLibrary(officialProfile, {}, incoming, 'merge');
  const withColors = profile.palettes.find(palette => palette.id === 'palette-with-colors');
  const withoutColors = profile.palettes.find(palette => palette.id === 'palette-without-colors');

  assert.deepEqual(skippedRows, []);
  assert.deepEqual(withColors.hairColors, prototype.alternateHairColors);
  assert.equal(Object.hasOwn(withColors, 'alternateHairColors'), false);
  assert.deepEqual(withoutColors.hairColors, officialProfile.palettes[0].hairColors);
});

test('library imports discard fields unsupported by each material type', () => {
  const current = cloneProfile(sourceProfile);
  const incoming = cloneProfile(sourceProfile);
  incoming.branches[0].onerror = 'alert(1)';
  incoming.palettes[0].onclick = 'alert(1)';
  incoming.palettes[0].hairColors[0].onerror = 'alert(1)';
  incoming.styles[0].weight = '" autofocus onfocus="alert(1)';
  incoming.styles[0].onload = 'alert(1)';
  incoming.presentations[0].weight = '1" onfocus="alert(1)';
  incoming.pools.hair[0].onfocus = 'alert(1)';
  incoming.pools.extension = {version: 1, entries: [{label: 'future material'}]};

  const {profile} = importDesignLibrary(current, {}, incoming, 'replace');

  assert.deepEqual(Object.keys(profile.branches[0]).sort(), ['id', 'preferredTags', 'weight', 'zh']);
  assert.deepEqual(Object.keys(profile.palettes[0]).sort(), ['en', 'eyeColors', 'hairColors', 'id', 'ja', 'tags', 'weight', 'zh']);
  assert.deepEqual(Object.keys(profile.palettes[0].hairColors[0]).sort(), ['en', 'ja', 'zh']);
  assert.deepEqual(Object.keys(profile.styles[0]).sort(), ['en', 'id', 'ja', 'zh']);
  assert.deepEqual(Object.keys(profile.presentations[0]).sort(), ['en', 'id', 'ja', 'zh']);
  assert.deepEqual(Object.keys(profile.pools.hair[0]).sort(), ['en', 'id', 'ja', 'tags', 'weight', 'zh']);
  assert.deepEqual(profile.pools.extension, incoming.pools.extension);
  assert.equal(profile.styles[0].weight, undefined);
  assert.equal(profile.presentations[0].weight, undefined);
  assert.equal(profile.pools.hair[0].weight, sourceProfile.pools.hair[0].weight);
});

test('library import preserves supported branch translations and optional color weights only', () => {
  const incoming = cloneProfile(sourceProfile);
  incoming.branches[0].en = 'Soft sweet';
  incoming.branches[0].onclick = 'alert(1)';
  incoming.palettes[0].hairColors[0].weight = 2.5;
  incoming.palettes[0].hairColors[0].onerror = 'alert(1)';

  const {profile} = importDesignLibrary(cloneProfile(sourceProfile), {}, incoming, 'replace');

  assert.equal(profile.branches[0].en, 'Soft sweet');
  assert.equal(profile.branches[0].onclick, undefined);
  assert.equal(profile.palettes[0].hairColors[0].weight, 2.5);
  assert.equal(profile.palettes[0].hairColors[0].onerror, undefined);
  assert.equal(profile.palettes[0].eyeColors[0].weight, undefined);
});

test('library import rejects weights outside finite 0 to 1,000,000 boundary', () => {
  for (const value of [-1, Infinity, Number.MAX_VALUE, 1_000_000.01]) {
    const incoming = cloneProfile(sourceProfile);
    incoming.palettes[0].hairColors[0].weight = value;
    assert.throws(
      () => importDesignLibrary(cloneProfile(sourceProfile), {}, incoming, 'replace'),
      /素材权重必须是 0 到 1,000,000 之间的有限数值/u,
    );
  }

  const branchWeight = cloneProfile(sourceProfile);
  branchWeight.branches[0].weight = 1_000_001;
  assert.throws(
    () => importDesignLibrary(cloneProfile(sourceProfile), {}, branchWeight, 'replace'),
    /素材权重必须是 0 到 1,000,000 之间的有限数值/u,
  );

  const poolWeight = cloneProfile(sourceProfile);
  poolWeight.pools.hair[0].weight = -0.1;
  assert.throws(
    () => importDesignLibrary(cloneProfile(sourceProfile), {}, poolWeight, 'replace'),
    /素材权重必须是 0 到 1,000,000 之间的有限数值/u,
  );

  assert.equal(validateLibraryWeights(sourceProfile), sourceProfile);

  const emptyPool = cloneProfile(sourceProfile);
  for (const color of emptyPool.palettes[0].eyeColors) color.weight = 0;
  const emptyImport = importDesignLibrary(cloneProfile(sourceProfile), {}, emptyPool, 'replace');
  assert.equal(emptyImport.profile.palettes[0].eyeColors.every(color => color.weight === undefined), true);
});

test('an exported known legacy library accepts its unchanged high weights on merge and replace', () => {
  const legacy = cloneProfile(sourceProfile);
  legacy.branches[0].weight = 1_000_001;
  legacy.pools.face[0].weight = 2_200_000.75;
  legacy.palettes[0].eyeColors[0].weight = 1_800_000;
  const file = JSON.parse(JSON.stringify(exportDesignLibrary(legacy, {})));
  for (const mode of ['merge', 'replace']) {
    const roundTrip = importDesignLibrary(legacy, {}, file, mode).profile;
    assert.equal(roundTrip.branches[0].weight, 1_000_001);
    assert.equal(roundTrip.pools.face[0].weight, 2_200_000.75);
    assert.equal(roundTrip.palettes[0].eyeColors[0].weight, 1_800_000);
  }
  const restored = importDesignLibrary(sourceProfile, {}, file, 'replace', [sourceProfile, legacy]);
  assert.equal(restored.profile.branches[0].weight, 1_000_001);
  file.branches[0].weight += 1;
  assert.throws(() => importDesignLibrary(legacy, {}, file, 'replace'), /素材权重必须/u);
});

test('design library export includes effective exploration and merge preserves local settings', () => {
  const exported = exportDesignLibrary(sourceProfile, {hair: [{zh: '手工条目', en: 'Manual item'}]}, 0.83);
  assert.equal(exported.settings.exploration, 0.83);
  assert.deepEqual(exported.manualMaterials, {hair: [{zh: '手工条目', en: 'Manual item'}]});

  const replaced = importDesignLibrary(cloneProfile(sourceProfile), {}, exported, 'replace');
  assert.equal(replaced.profile.settings.exploration, 0.83);

  const local = cloneProfile(sourceProfile);
  local.settings.exploration = 0.41;
  local.settings.accessoryProbability = 0.27;
  const merged = importDesignLibrary(local, {}, exported, 'merge');
  assert.deepEqual(merged.profile.settings, local.settings);

  const legacyProfile = cloneProfile(sourceProfile);
  legacyProfile.branches[0].weight = Number.MAX_VALUE;
  const legacyExport = exportDesignLibrary(legacyProfile, {}, 0.83);
  assert.equal(legacyExport.branches[0].weight, Number.MAX_VALUE);
  assert.deepEqual(Object.keys(legacyExport).sort(), [
    'branches', 'manualMaterials', 'note', 'palettes', 'pools', 'presentations', 'profileVersion',
    'rules', 'schemaVersion', 'settings', 'styles',
  ]);
});

test('library imports preserve safe Japanese text and fill only missing matching entries on merge', () => {
  const current = cloneProfile(sourceProfile);
  const incoming = cloneProfile(sourceProfile);
  delete current.pools.hair[0].ja;
  current.pools.hair[1].ja = 'ローカルの日本語';
  delete current.palettes[0].ja;
  delete current.palettes[0].hairColors[0].ja;
  incoming.pools.hair[1].ja = 'インポート側の日本語';
  incoming.palettes[0].hairColors[0].ja = '輸入した髪色';
  incoming.pools.hair[2].ja = {text: 'invalid'};

  const merged = importDesignLibrary(current, {}, incoming, 'merge').profile;
  assert.equal(merged.pools.hair[0].ja, incoming.pools.hair[0].ja);
  assert.equal(merged.pools.hair[1].ja, 'ローカルの日本語');
  assert.equal(merged.palettes[0].ja, incoming.palettes[0].ja);
  assert.equal(merged.palettes[0].hairColors[0].ja, '輸入した髪色');
  assert.equal(merged.pools.hair[2].ja, sourceProfile.pools.hair[2].ja);

  const replacedInput = cloneProfile(sourceProfile);
  replacedInput.pools.hair[0].ja = {markup: true};
  const replaced = importDesignLibrary(cloneProfile(sourceProfile), {}, replacedInput, 'replace').profile;
  assert.equal(replaced.pools.hair[0].ja, undefined);
});

test('library imports still accept profiles saved before Japanese fields existed', () => {
  const legacy = cloneProfile(sourceProfile);
  const removeJapanese = value => {
    if (Array.isArray(value)) return value.forEach(removeJapanese);
    if (!value || typeof value !== 'object') return;
    if (typeof value.zh === 'string' && typeof value.en === 'string') delete value.ja;
    Object.values(value).forEach(removeJapanese);
  };
  removeJapanese(legacy);

  const {profile} = importDesignLibrary(cloneProfile(sourceProfile), {}, legacy, 'replace');
  assert.equal(profile.pools.hair[0].ja, undefined);
  assert.equal(profile.palettes[0].hairColors[0].ja, undefined);
  assert.equal(profile.styles[0].ja, undefined);
});

test('library import replace and merge reject profiles that startup cannot validate', () => {
  for (const mode of ['replace', 'merge']) {
    const current = cloneProfile(officialProfile);
    const incoming = cloneProfile(officialProfile);
    incoming.rules.similarityWeights.removedRow = 0.25;
    const before = JSON.stringify(current);

    assert.throws(() => importDesignLibrary(current, {}, incoming, mode), /词库配置有误/u);
    assert.equal(JSON.stringify(current), before);
  }
});
