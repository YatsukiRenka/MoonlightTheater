import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {archiveLockedLibraryValues, missingLockedValues} from './cast-session.mjs';
import {availableSelection, generate, labels, materialChoices, promptValue, renderPrompt, validate, withBuiltInJapanese} from './engine.mjs';
import {findParentCast, lastVariantNumber, seededPresentation, seededStyle} from './ephemeris.mjs';
import {importManualMaterials, resolveManualMaterial} from './manual-materials.mjs';
import {catalogPrice, modelPrice, summarizeImageUsage} from './image-usage.mjs';
import {importDesignLibrary} from './design-library.mjs';
import {imageCapabilities, imageOptionFields, prepareImageOptions} from './image-options.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8')));

// Run the Studio's replay action with real cast lookup and generation, without mounting its UI.
const appSource = readFileSync(new URL('./app.mjs', import.meta.url), 'utf8');
const replayAction = appSource.match(/^function (?:fixed|make)\(.*?^\}/gms).join('\n') + "\nmake('replay');";
const savedSeed = 'TESTSEED';
const original = {
  id: 'original', seed: savedSeed, profileId: 'archived',
  selection: generate(profile, savedSeed).selection,
  prompt: {en: 'The original saved prompt'},
};
const currentLibrary = structuredClone(profile);
const unlockedStylePreference = profile.styles.find(style => style.id !== original.selection.style).id;

function replaySeed(seed, {locks = [], currentSelection = original.selection, preferences = {}} = {}) {
  const current = {id: 'current', seed: 'current-seed', profileId: 'library', selection: currentSelection};
  const pref = {branch: '', style: unlockedStylePreference, styleAuto: true, exploration: .37, ...preferences};
  const model = {current, locks: [...locks], library: 'library', profiles: {library: currentLibrary, archived: profile},
    prefs: pref, history: [original, current]};
  const prefsBefore = {...pref};
  const generationCalls = [];
  let committed, preferencesAtCommit;
  runInNewContext(replayAction, {
    $: () => ({value: seed}), t: message => message, cur: () => current, model, pref,
    findParentCast, lastVariantNumber, archiveLockedLibraryValues, missingLockedValues,
    libraryProfile: () => currentLibrary, rowKeys: Object.keys(labels), manualFor: () => ({}),
    availableSelection, seededStyle, seededPresentation,
    generate(library, key, options) {
      generationCalls.push({library, key, options});
      return generate(library, key, options);
    },
    notify: () => assert.fail('Replay should be possible with the selected locks'),
    rememberCast: () => {},
    commit(key, result) {
      committed = {seed: key, ...result};
      preferencesAtCommit = {...pref};
    },
  });
  assert.deepEqual(model.locks, locks);
  assert.deepEqual(pref, {...prefsBefore, style: prefsBefore.styleAuto ? pref.style : prefsBefore.style});
  return {committed, generationCalls, preferencesAtCommit};
}

test('replaying a saved seed with no locks restores the original cast and prompt', () => {
  const {committed, generationCalls, preferencesAtCommit} = replaySeed(savedSeed);
  assert.deepEqual(committed.selection, original.selection);
  assert.deepEqual(committed.prompt, original.prompt);
  assert.equal(committed.profileId, original.profileId);
  assert.equal(generationCalls.length, 0);
  assert.equal(preferencesAtCommit.style, unlockedStylePreference);
});

test('replaying a saved seed restores its cast when the slot, branch, and style locks agree', () => {
  const {committed, generationCalls} = replaySeed(savedSeed, {
    locks: ['outfit'],
    preferences: {branch: original.selection.branch, style: original.selection.style, styleAuto: false},
  });
  assert.deepEqual(committed.selection, original.selection);
  assert.equal(generationCalls.length, 0);
});

test('replaying a saved seed regenerates with a disagreeing slot lock and preserves the lock', () => {
  const outfit = materialChoices(profile, 'outfit', original.selection)
    .find(entry => entry.id !== original.selection.outfit).id;
  const {committed, generationCalls, preferencesAtCommit} = replaySeed(savedSeed, {
    locks: ['outfit'], currentSelection: {...original.selection, outfit},
  });
  assert.equal(committed.selection.outfit, outfit);
  assert.equal(generationCalls.length, 1);
  assert.equal(generationCalls[0].options.history.length, 0);
  assert.equal(preferencesAtCommit.style, committed.selection.style);
});

test('replaying a saved seed regenerates when the fixed style disagrees', () => {
  const {committed, generationCalls} = replaySeed(savedSeed, {preferences: {styleAuto: false}});
  assert.equal(committed.selection.style, unlockedStylePreference);
  assert.equal(generationCalls.length, 1);
});

test('replaying a saved seed regenerates when the fixed branch disagrees', () => {
  const branch = profile.branches.find(entry => entry.id !== original.selection.branch).id;
  const {committed, generationCalls} = replaySeed(savedSeed, {preferences: {branch}});
  assert.equal(committed.selection.branch, branch);
  assert.equal(generationCalls.length, 1);
});

test('replaying an unsaved seed uses the current library and settings without comparing History', () => {
  const seed = 'new-seed';
  const previousStyle = profile.styles.find(style => style.id !== seededStyle(currentLibrary, seed)).id;
  const {committed, generationCalls, preferencesAtCommit} = replaySeed(seed, {
    locks: ['outfit'], preferences: {style: previousStyle},
  });
  assert.equal(committed.seed, seed);
  assert.equal(committed.selection.outfit, original.selection.outfit);
  assert.equal(generationCalls.length, 1);
  assert.equal(generationCalls[0].library, currentLibrary);
  assert.equal(generationCalls[0].options.exploration, .37);
  assert.equal(generationCalls[0].options.history.length, 0);
  assert.notEqual(committed.selection.style, previousStyle);
  assert.equal(preferencesAtCommit.branch, '');
  assert.equal(preferencesAtCommit.style, committed.selection.style);
});

test('surrounding whitespace is ignored for saved and unsaved seeds', () => {
  for (const seed of [savedSeed, 'new-seed']) {
    const bare = replaySeed(seed).committed;
    const padded = replaySeed(` \t${seed} \n`).committed;
    assert.equal(padded.seed, seed);
    assert.deepEqual(padded.selection, bare.selection);
  }
});

test('all seventeen design fields support reusable bilingual choices and survive a locked redraw', () => {
  const native = generate(profile, 'test-design').selection;
  for (const key of Object.keys(labels)) {
    const choices = materialChoices(profile, key, native);
    const zh = '自定义' + labels[key];
    const en = 'Custom ' + key;
    const {entry} = resolveManualMaterial(choices, zh, en);
    const manual = {[key]: [entry]};
    const r = generate(profile, 'test-design', {fixed: {...native, [key]: entry.id}, manual});
    assert.equal(r.selection[key], entry.id);
    assert(renderPrompt(profile, r.selection, 'zh', manual).includes(zh));
    assert(renderPrompt(profile, r.selection, 'en', manual).includes(en));
    assert.equal(generate(profile, 'test-redraw', {fixed: {[key]: entry.id}, manual}).selection[key], entry.id);
    assert.deepEqual(generate(profile, 'test-design', {manual}).selection, native);
  }
});

test('Japanese prompts localize built-in text and all eight golden seed selections', () => {
  const builtInEntries = [
    ...Object.values(profile.pools).flat(),
    ...profile.palettes,
    ...profile.palettes.flatMap(palette => [...palette.hairColors, ...palette.eyeColors]),
    ...profile.styles,
    ...profile.presentations,
  ];
  assert(builtInEntries.every(entry => typeof entry.ja === 'string' && entry.ja.trim()));

  const seeds = ['TESTSEED', '0000AAAA', 'MOONLIT1', '7F3A9C21', 'DEADBEEF', 'C0FFEE42', '12345678', 'ABCDEF01'];
  for (const seed of seeds) {
    const selection = generate(profile, seed).selection;
    const prompt = renderPrompt(profile, selection, 'ja');
    assert.match(prompt, /[ぁ-ヿ一-龯]/);
    assert.doesNotMatch(prompt, /[A-Za-z]/);
    for (const [slot, id] of Object.entries(selection)) {
      if (slot === 'branch' || id === null || slot === 'legwear' && ['none', 'bare'].includes(id)) continue;
      const selected = materialChoices(profile, slot, selection).find(entry => entry.id === id);
      assert.ok(selected?.ja, `${seed}: missing Japanese material in ${slot}`);
      const phrase = selected.ja.replace(/[。.!！？?]+$/u, '');
      assert.ok(prompt.includes(phrase), `${seed}: Japanese prompt omitted ${slot} phrase ${phrase}`);
    }
  }
});

test('Japanese prompt values fall back per entry for imported and manual materials', () => {
  const selection = generate(profile, 'ja-fallback').selection;
  const partial = structuredClone(profile);
  const builtInHair = partial.pools.hair.find(entry => entry.id === selection.hair);
  delete builtInHair.ja;
  assert.equal(promptValue(partial, selection, 'hair', 'ja'), builtInHair.en);
  assert(renderPrompt(partial, selection, 'ja').includes(builtInHair.en));

  const manual = {hair: [{id: 'custom-hair', zh: '手绘发型', en: 'customly styled hair'}]};
  const manualSelection = {...selection, hair: 'custom-hair'};
  assert.equal(promptValue(profile, manualSelection, 'hair', 'ja', manual), 'customly styled hair');
  const zhFallback = {hair: [{id: 'custom-hair', zh: '手绘发型', en: ''}]};
  assert.equal(promptValue(profile, manualSelection, 'hair', 'ja', zhFallback), '手绘发型');
});

test('built-in Japanese text enriches old profiles in memory while preserving custom edits', () => {
  const oldProfile = structuredClone(profile);
  const removeJapanese = value => {
    if (Array.isArray(value)) return value.forEach(removeJapanese);
    if (!value || typeof value !== 'object') return;
    if (typeof value.zh === 'string' && typeof value.en === 'string') delete value.ja;
    Object.values(value).forEach(removeJapanese);
  };
  removeJapanese(oldProfile);
  assert.doesNotThrow(() => validate(oldProfile));
  oldProfile.pools.hair[0].ja = '明示した日本語';
  oldProfile.pools.hair[1].en += ' (customized)';
  oldProfile.pools.hair.push({id: 'custom-hair', zh: '自定义发型', en: 'custom hair'});

  const enriched = withBuiltInJapanese(oldProfile, profile);
  assert.equal(enriched.pools.hair[0].ja, '明示した日本語');
  assert.equal(enriched.pools.hair[1].ja, undefined);
  assert.equal(enriched.pools.hair[2].ja, profile.pools.hair[2].ja);
  assert.equal(enriched.pools.hair[enriched.pools.hair.length - 1].ja, undefined);
  assert.equal(oldProfile.pools.hair[2].ja, undefined);
  assert.equal(enriched.rules, oldProfile.rules);
  assert.strictEqual(withBuiltInJapanese(profile, profile), profile);
});

test('local designs deduplicate normalized input and import keeps existing entries', () => {
  const {entry} = resolveManualMaterial([], '银白  波浪', 'Silver wave');
  assert.equal(resolveManualMaterial([entry], ' SILVER　ＷＡＶＥ ').entry, entry);
  const {entry: updated, updated: changed} = resolveManualMaterial([entry], '银白 波浪', 'Silvery waves');
  assert(changed);
  assert.notEqual(updated.id, entry.id);
  assert.equal(updated.en, 'Silvery waves');
  const exported = JSON.parse(JSON.stringify({hair: [entry, updated], pose: [{zh: '转身', en: 'Turning'}]}));
  const imported = importManualMaterials({hair: [entry]}, exported);
  assert.deepEqual(imported.hair, [entry]);
  assert.equal(imported.pose[0].en, 'Turning');
  assert.throws(() => importManualMaterials({}, {hair: [{zh: 'Invalid'}]}), /文字无效/);
});

test('manual imports preserve optional Japanese text without replacing existing IDs or translations', () => {
  const imported = {hair: [{zh: '银白长发', en: 'silver hair', ja: '銀色のロングヘア'}]};
  const added = importManualMaterials({}, imported);
  assert.equal(added.hair[0].ja, '銀色のロングヘア');

  const local = {id: 'manual-stable-local', zh: '银白长发', en: 'silver hair', manual: true};
  const merged = importManualMaterials({hair: [local]}, imported);
  assert.equal(merged.hair[0].id, local.id);
  assert.equal(merged.hair[0].ja, '銀色のロングヘア');
  const translatedLocal = {...local, ja: '既存の訳'};
  const preserved = importManualMaterials({hair: [translatedLocal]}, {
    hair: [{...imported.hair[0], ja: '別の訳'}],
  });
  assert.equal(preserved.hair[0].ja, '既存の訳');

  const invalidTranslation = importManualMaterials({}, {
    hair: [{zh: '黑发', en: 'black hair', ja: {markup: true}}],
  });
  assert.equal(invalidTranslation.hair[0].ja, undefined);
  const updated = resolveManualMaterial([{...local, ja: '既存の訳'}], local.zh, 'updated English');
  assert.notEqual(updated.entry.id, local.id);
  assert.equal(updated.entry.ja, '既存の訳');
});

test('Japanese manual input remains Japanese in prompts even with an optional English translation', () => {
  const initial = generate(profile, 'MOONLIT1').selection;
  const {entry} = resolveManualMaterial([], '青い三つ編み', 'blue braid', 'ja');
  const restored = importManualMaterials({}, JSON.parse(JSON.stringify({hair: [entry]})));
  const selection = {...initial, hair: restored.hair[0].id};
  assert.equal(promptValue(profile, selection, 'hair', 'ja', restored), '青い三つ編み');
  assert.equal(promptValue(profile, selection, 'hair', 'en', restored), 'blue braid');
  assert.match(renderPrompt(profile, selection, 'ja', restored), /青い三つ編み/);

  const legacy = {id: 'manual-legacy', zh: '辫子', en: 'braid', manual: true};
  assert.equal(resolveManualMaterial([legacy], 'braid', '', 'ja').entry, legacy);
  const updated = resolveManualMaterial([legacy], 'braid', 'plait', 'ja').entry;
  assert.notEqual(updated.id, legacy.id);
  assert.deepEqual(updated, {...legacy, id: updated.id, en: 'plait'});
  const distinct = resolveManualMaterial([{...legacy, ja: 'おさげ'}], 'braid', '', 'ja');
  assert.equal(distinct.created, true);
  assert.equal(distinct.entry.ja, 'braid');
  assert.equal(resolveManualMaterial([], 'Dutch braid', '', 'en').entry.en, 'Dutch braid');
});

test('Google image estimates honor modality and thinking charges and report missing usage', () => {
  const rate = modelPrice('gemini-oauth', 'gemini-3.1-flash-image-preview');
  const usage = {promptTokenCount: 100, candidatesTokenCount: 1000, thoughtsTokenCount: 100};
  const mixed = summarizeImageUsage({usageMetadata: {
    ...usage, candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 900}, {modality: 'TEXT', tokenCount: 100}],
  }}, 'gemini', rate, 1);
  assert.equal(mixed.tokens.total, 1200);
  assert.equal(mixed.cost.value, 0.05465);
  assert(!mixed.cost.upperBound);
  assert(summarizeImageUsage({usageMetadata: usage}, 'gemini', rate, 1).cost.upperBound);
  assert.equal(summarizeImageUsage({}, 'gemini', rate, 1).cost, null);
  assert.equal(catalogPrice({currency: 'USD', input: 3, output: 4}), null);
  assert.deepEqual(catalogPrice({currency: 'USD', unit: 'per_token', input: 0.000003, output: 0.000004}),
    {currency: 'USD', input: 3, output: 4, source: 'catalog'});
});

test('merge keeps local weights and adds designs, and replace uses the incoming library', () => {
  const incoming = structuredClone(profile);
  incoming.pools.hair[0].weight += 10;
  incoming.pools.hair.push({...incoming.pools.hair[0], id: 'import-test', zh: '新发型'});
  incoming.manualMaterials = {hair: [{zh: '导入素材', en: 'Imported'}]};
  const {entry} = resolveManualMaterial([], '本地素材');
  const local = {hair: [entry]};
  const merged = importDesignLibrary(profile, local, incoming, 'merge');
  assert.equal(merged.profile.pools.hair[0].weight, profile.pools.hair[0].weight);
  assert.equal(merged.profile.pools.hair.at(-1).id, 'import-test');
  assert.deepEqual(merged.manual.hair.map(item => item.zh), ['本地素材', '导入素材']);
  const replaced = importDesignLibrary(profile, local, incoming, 'replace');
  assert.equal(replaced.profile.pools.hair[0].weight, incoming.pools.hair[0].weight);
  assert.deepEqual(replaced.manual.hair.map(item => item.zh), ['导入素材']);
});

test('outdated presets are resampled while valid and manual historic choices remain usable', () => {
  const historical = generate(profile, 'old-library').selection;
  const next = structuredClone(profile);
  next.palettes = next.palettes.filter(entry => entry.id !== historical.palette);
  next.pools.hair = next.pools.hair.filter(entry => entry.id !== historical.hair);
  const {entry} = resolveManualMaterial([], '历史手动姿势', 'Historic custom pose');
  const manual = {pose: [entry]};
  const proposed = {
    palette: historical.palette, hair: historical.hair, hairColor: '新版已移除的颜色',
    style: historical.style, pose: entry.id, prop: null,
  };
  const fixed = availableSelection(next, proposed, manual);
  assert.deepEqual(fixed, {style: historical.style, pose: entry.id, prop: null});
  const result = generate(next, 'new-library', {fixed, manual});
  assert.notEqual(result.selection.palette, historical.palette);
  assert.notEqual(result.selection.hair, historical.hair);
  assert.equal(result.selection.pose, entry.id);
  assert.match(renderPrompt(next, result.selection, 'en', manual), /Historic custom pose/);
});

test('historical native colors require a shared drawable palette', () => {
  const next = structuredClone(profile);
  const hair = next.palettes[0].hairColors[0];
  const eye = next.palettes[0].eyeColors[0];
  next.palettes = [
    {...next.palettes[0], id: 'hair-match', weight: 1, hairColors: [hair], eyeColors: [{zh: '新瞳色', en: 'New eye color'}]},
    {...next.palettes[1], id: 'eye-match', weight: 1, hairColors: [{zh: '新发色', en: 'New hair color'}], eyeColors: [eye]},
    {...next.palettes[2], id: 'both-match', weight: 0, hairColors: [hair], eyeColors: [eye]},
  ];
  const historical = {palette: 'removed-palette', hairColor: hair.zh, eyeColor: eye.zh};
  const fixed = availableSelection(next, historical);
  assert.deepEqual(fixed, {});
  assert.notEqual(generate(next, 'redraw-with-split-palettes', {fixed}).selection.palette, 'both-match');

  const {entry} = resolveManualMaterial([], '定制瞳色', 'Custom eye color');
  const manual = {eyeColor: [entry]};
  assert.deepEqual(availableSelection(next, {...historical, eyeColor: entry.id}, manual), {
    hairColor: hair.zh, eyeColor: entry.id,
  });
  assert.deepEqual(availableSelection(next, {...historical, palette: 'both-match'}), {
    palette: 'both-match', hairColor: hair.zh, eyeColor: eye.zh,
  });

  next.palettes[2].weight = 1;
  const jointlyAvailable = availableSelection(next, historical);
  assert.deepEqual(jointlyAvailable, {hairColor: hair.zh, eyeColor: eye.zh});
  assert.equal(generate(next, 'redraw-with-compatible-palette', {fixed: jointlyAvailable}).selection.palette, 'both-match');
});

test('settings reflect GPT Image and Nano Banana generations and remove incompatible parameters', () => {
  const fields = (provider, format, model) => Object.fromEntries(
    imageOptionFields(imageCapabilities(provider, format, model)).map(item => [item.key, item.values]));
  const opts = model => fields('openai', 'openai', model);
  assert(!opts('gpt-image-1.5').size.some(([value]) => value === 'custom'));
  assert(opts('gpt-image-2-2026-04-21').size.some(([value]) => value === 'custom'));
  assert(opts('gpt-image-2.5-sunburst-2026-09-08').quality.some(([value]) => value === 'max'));
  assert(!Object.hasOwn(opts('gpt-image-2.5-flare'), 'complexity'));
  const caps = imageCapabilities('openai', 'openai', 'gpt-image-2.6-sunburst');
  assert.deepEqual(prepareImageOptions(caps, {size: 'custom', width: '1536', height: '864', quality: 'max', n: '2', complexity: 'low'}, false),
    {size: '1536x864', quality: 'max', n: 2, complexity: 'low'});
  assert.throws(() => prepareImageOptions(caps, {size: 'custom', width: '3000', height: '1024'}, false), /步长/);
  assert.deepEqual(prepareImageOptions(caps, {output_format: 'svg', n: '3', partial_images: '2'}, false), {output_format: 'svg'});
  assert.deepEqual(prepareImageOptions(caps, {output_format: 'jpeg', background: 'transparent', output_compression: '50'}, true),
    {output_format: 'jpeg', output_compression: 50});
  assert.deepEqual(prepareImageOptions(caps, {output_format: 'gif', frame_count: '6', partial_images: '2'}, true),
    {output_format: 'gif', frame_count: 6});
  const banana = model => fields('gemini', 'gemini', model);
  assert(!Object.hasOwn(banana('gemini-2.5-flash-image'), 'imageSize'));
  assert(!Object.hasOwn(banana('gemini-3.1-flash-lite-image'), 'search'));
  assert(banana('gemini-3.1-flash-image').imageSize.some(([value]) => value === '512'));
  assert(!banana('gemini-nano-banana-2.1').imageSize.some(([value]) => value === '512'));
  assert(banana('gemini-nano-banana-2.1').thinkingLevel.some(([value]) => value === 'MEDIUM'));
  assert(!Object.hasOwn(banana('gemini-3-pro-image-preview'), 'thinkingLevel'));
});
