import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {castChange, prepareLockedPrompt} from './cast-session.mjs';
import {availableSelection, generate, materialChoices, promptValue, renderPrompt, rowsFor, validate, withBuiltInJapanese} from '../engine/engine.mjs';
import {drawWithSimilarity, replaySavedCast, seededPresentation, seededStyle} from '../engine/ephemeris.mjs';
import {hasGeneratedPrompt} from '../history/prompt-history.mjs';
import {importManualMaterials, resolveManualMaterial} from '../engine/manual-materials.mjs';
import {catalogPrice, modelPrice, priceLabel, summarizeImageUsage} from '../images/image-usage.mjs';
import {importDesignLibrary} from '../engine/design-library.mjs';
import {imageCapabilities, imageOptionFields, prepareImageOptions} from '../images/image-options.mjs';
import {compactStudioLayout, isPromptLockEffective, promptFocusDestination, studioPromptState, studioRowSections, studioSettingSections, studioZones, studioZonesAt} from './studio-layout.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8')));
const savedSeed = 'TESTSEED';
const original = {
  id: 'original', seed: savedSeed, profileId: 'archived', time: 15,
  selection: generate(profile, savedSeed).selection,
  prompt: {en: 'The original saved prompt'}, edits: {en: 'An edited version of the prompt'},
};
const profiles = {library: profile, archived: profile};
const history = [original];

const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < .001, `${actual} ≠ ${expected}`);

test('the studio exposes Proportions for a cast whose saved prompt still uses 0.2.2', () => {
  const stored = validate(JSON.parse(readFileSync(new URL('../../library/releases/0.2.2.json', import.meta.url), 'utf8')));
  const library = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));
  const selection = generate(stored, 'existing-cast', {fixed: {style: 'clean_cel'}}).selection;
  const prompt = renderPrompt(stored, selection, 'en');

  assert.ok(!studioSettingSections(stored).flatMap(section => section.rows).some(row => row.id === 'proportion'));
  const picture = studioSettingSections(library, stored).find(section => section.id === 'picture');
  const ids = picture.rows.map(row => row.id);
  assert.equal(ids[ids.indexOf('style') + 1], 'proportion');
  assert.ok(materialChoices(library, 'proportion', selection).some(entry => entry.id === 'chibi_2'));
  assert.equal(Object.hasOwn(selection, 'proportion'), false);
  assert.equal(renderPrompt(stored, selection, 'en'), prompt);
});

test('studio tracks share the masthead edges and leave a 24px settings-to-prompt gutter', () => {
  for (const [width, edge] of [[1280, 51.2], [1440, 57.6], [1920, 72]]) {
    const right = width - edge;
    const closed = studioZones(width, false);
    assert.equal(closed.moon.x, edge);
    closeTo(closed.settings.width / closed.moon.width, 1.5);
    closeTo(closed.settings.x + closed.settings.width, right);
    assert.equal(closed.prompt.width, 0);

    const open = studioZones(width, true);
    assert.equal(open.moon.x, edge);
    closeTo(open.settings.width / open.moon.width, 2);
    closeTo(open.prompt.width / open.moon.width, 2);
    closeTo(open.prompt.x - (open.settings.x + open.settings.width), 24);
    closeTo(open.prompt.x + open.prompt.width, right);
  }
});

test('studio tracks fill the frame while the prompt slides', () => {
  for (const width of [1280, 1440, 1920]) {
    const closed = studioZones(width, false);
    const open = studioZones(width, true);
    const halfway = studioZonesAt(width, .5);
    closeTo(halfway.moon.width, (closed.moon.width + open.moon.width) / 2);
    closeTo(halfway.settings.x, halfway.moon.x + halfway.moon.width);
    closeTo(halfway.prompt.x - (halfway.settings.x + halfway.settings.width), 12);
    closeTo(halfway.prompt.x + halfway.prompt.width, width - halfway.margin);
  }
});

test('a prompt needs a generated cast, and the drawer covers it without changing its open state', () => {
  assert.deepEqual(studioPromptState(false, true, false), {open: false, exposed: false});
  assert.deepEqual(studioPromptState(true, false, false), {open: false, exposed: false});
  assert.deepEqual(studioPromptState(true, true, false), {open: true, exposed: true});
  assert.deepEqual(studioPromptState(true, true, true), {open: true, exposed: false});
});

test('prompt lock is off by default and takes effect only on desktop', () => {
  assert.equal(isPromptLockEffective(undefined, false), false);
  assert.equal(isPromptLockEffective(false, false), false);
  assert.equal(isPromptLockEffective(false, true), false);
  assert.equal(isPromptLockEffective(true, false), true);
  assert.equal(isPromptLockEffective(true, true), false);
});

test('a desktop roll with prompt lock generates and opens in one step', () => {
  const seed = 'ROLLLOCK';
  const selection = generate(profile, seed).selection;
  const draft = castChange({current: original, history}, {id: 'new-roll', seed, selection});
  const prompt = Object.fromEntries(['zh', 'en', 'ja'].map(language => [language, renderPrompt(profile, selection, language)]));
  for (const [preference, compact] of [[false, false], [true, true]]) {
    const locked = isPromptLockEffective(preference, compact);
    assert.equal(prepareLockedPrompt(draft, locked, () => assert.fail('unlocked roll generated a prompt'), 20), null);
    assert.equal(hasGeneratedPrompt(draft.current), false);
    assert.deepEqual(draft.history, [original]);
    assert.deepEqual(studioPromptState(hasGeneratedPrompt(draft.current), false, false, locked), {open: false, exposed: false});
  }

  const locked = isPromptLockEffective(true, false);
  const generated = prepareLockedPrompt(draft, locked, () => prompt, 20);
  assert.equal(generated.current.generated, true);
  assert.deepEqual(generated.current.prompt, prompt);
  assert.deepEqual(generated.history.map(record => record.id), ['original', 'new-roll']);
  assert.deepEqual(studioPromptState(hasGeneratedPrompt(generated.current), false, false, locked), {open: true, exposed: true});
});

test('prompt lock generates an edited draft and leaves a generated cast untouched on reentry', () => {
  const draft = {...original, id: 'draft', generated: false};
  const prompt = {zh: '修改后的设定', en: 'Edited settings', ja: '編集した設定'};
  const edit = castChange({current: draft, history}, {...draft, id: 'edited', prompt}, true);
  const generated = prepareLockedPrompt(edit, true, cast => cast.prompt, 20);
  assert.equal(generated.current.generated, true);
  assert.deepEqual(generated.current.prompt, prompt);
  assert.deepEqual(studioPromptState(hasGeneratedPrompt(generated.current), false, true, true), {open: true, exposed: false});
  assert.equal(prepareLockedPrompt(generated, true, () => assert.fail('generated cast was regenerated'), 21), null);
});

test('studio row sections preserve the legacy lead rows and use declared group order for custom libraries', () => {
  const [lead, other] = studioRowSections(rowsFor(profile, 'studio'));
  assert.equal(lead.label, '');
  assert.deepEqual(lead.rows.map(row => row.id), ['palette', 'hair', 'expression', 'outfit', 'pose']);
  assert.equal(other.label, '其余设定');
  assert.equal(other.rows[0].id, 'silhouette');

  const rows = [{id: 'boots', group: 'clothes'}, {id: 'hairColor', group: 'hair'}, {id: 'skirt', group: 'clothes'}];
  const groups = [{id: 'hair', label: 'Hair'}, {id: 'clothes', label: 'Clothes'}];
  assert.deepEqual(studioRowSections(rows, groups).map(({id, rows}) => [id, rows.map(row => row.id)]), [
    ['hair', ['hairColor']], ['clothes', ['boots', 'skirt']],
  ]);
});

test('replaying a saved seed restores the generated cast, including any edited prompt', () => {
  const restored = replaySavedCast(savedSeed, null, history, profiles, {});
  assert.deepEqual(restored, original);
  assert.equal(hasGeneratedPrompt(restored), true);
  assert.deepEqual(history, [original]);
});

test('replaying a saved seed restores its cast when the slot, branch, and style locks agree', () => {
  const {outfit, branch, style} = original.selection;
  assert.deepEqual(replaySavedCast(savedSeed, null, history, profiles, {outfit, branch, style}), original);
});

test('a conflicting outfit, branch or style lock prevents a saved-seed restoration', () => {
  const outfit = materialChoices(profile, 'outfit', original.selection).find(entry => entry.id !== original.selection.outfit).id;
  const branch = profile.branches.find(entry => entry.id !== original.selection.branch).id;
  const style = profile.styles.find(entry => entry.id !== original.selection.style).id;
  for (const fixed of [{outfit}, {branch}, {style}]) {
    assert.equal(replaySavedCast(savedSeed, null, history, profiles, fixed), null);
    const {selection} = drawWithSimilarity(profile, savedSeed, {fixed}, history, []);
    for (const [key, value] of Object.entries(fixed)) assert.equal(selection[key], value);
  }
});

test('a typed seed without a matching generated cast produces a draft using the current settings', () => {
  const seed = 'new-seed';
  const draft = {...original, id: 'previous-draft', seed, generated: false};
  const fixed = {
    outfit: original.selection.outfit,
    style: seededStyle(profile, seed),
    presentation: seededPresentation(profile, seed),
  };
  assert.equal(replaySavedCast(seed, draft, history, profiles, fixed), null);
  const {selection} = drawWithSimilarity(profile, seed, {fixed, exploration: .37}, history, [draft.selection]);
  const outcome = castChange({current: draft, history}, {id: 'new-draft', seed, selection});
  assert.equal(outcome.current.seed, seed);
  for (const [key, value] of Object.entries(fixed)) assert.equal(outcome.current.selection[key], value);
  assert.equal(hasGeneratedPrompt(outcome.current), false);
  assert.deepEqual(outcome.history, [original]);
});

test('profile-defined rows support reusable bilingual choices and survive a locked redraw', () => {
  const native = generate(profile, 'test-design').selection;
  for (const {id: key, label} of rowsFor(profile)) {
    const choices = materialChoices(profile, key, native);
    const zh = '自定义' + label;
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

test('xAI and MiniMax image prices include model and reference-image charges', () => {
  assert.deepEqual(modelPrice('xai', 'grok-imagine-image'), {
    perImage: 0.02, currency: 'USD', source: 'official',
  });
  assert.deepEqual(modelPrice('xai', 'grok-imagine-image-quality'), {
    perImage: 0.05, currency: 'USD', source: 'official',
  });

  const xaiTextRate = modelPrice('xai', 'grok-imagine-image-2.0', undefined, {quality: 'auto'});
  assert.equal(xaiTextRate.perImage, 0.04);
  assert.equal(summarizeImageUsage({}, 'xai', xaiTextRate, 2).cost.value, 0.08);
  assert.ok(!priceLabel(xaiTextRate).includes('0.01'));

  const xaiEditRate = modelPrice('xai', 'grok-imagine-image-2.0', undefined, {
    resolution: '2k', referenceCount: 2,
  });
  assert.equal(xaiEditRate.perImage, 0.08);
  assert.equal(summarizeImageUsage({}, 'xai', xaiEditRate, 3).cost.value, 0.26);
  const xaiEditLabel = priceLabel(xaiEditRate);
  assert.ok(xaiEditLabel.includes('0.08'));
  assert.ok(xaiEditLabel.includes('0.01'));

  const minimaxRate = modelPrice('minimax', 'image-01');
  assert.equal(summarizeImageUsage({}, 'minimax', minimaxRate, 2).cost.value, 0.007);
  assert.equal(modelPrice('minimax', 'image-01-live'), null);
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

test('studio tracks shrink with the root font size', () => {
  // The page at 1280 wide and 80% is the 1600-wide page, smaller.
  for (const open of [false, true]) {
    const full = studioZones(1600, open);
    const small = studioZones(1280, open, .8);
    for (const zone of ['moon', 'settings', 'prompt']) {
      closeTo(small[zone].x, full[zone].x * .8);
      closeTo(small[zone].width, full[zone].width * .8);
    }
    closeTo(small.margin, full.margin * .8);
  }
  closeTo(studioZonesAt(1280, .5, .8).prompt.x, studioZonesAt(1600, .5).prompt.x * .8);
  // The margin's rem bounds follow the root font size: 4.5rem caps it on a wide, short window.
  closeTo(studioZones(1920, false, .75).margin, 54);
});

test('compact studio mirrors the centered 40rem column and both moon seats', () => {
  for (const [width, margin] of [[360, 16], [390, 16], [768, 64]]) {
    const layout = compactStudioLayout(width);
    closeTo(layout.margin, margin);
    closeTo(layout.seat.x, margin);
    closeTo(layout.seat.y, 56);
    closeTo(layout.seat.size, 168);
  }
  const tablet = compactStudioLayout(768);
  closeTo(768 - 2 * tablet.margin, 640);

  const short = compactStudioLayout(844, 1, 'compact-short');
  closeTo(short.margin, 16);
  closeTo(short.seat.x, 44);
  closeTo(short.seat.y, 60);
  closeTo(short.seat.size, 136);
});

test('compact studio layout scales every rem length with the root font size', () => {
  for (const [layout, width] of [['compact', 520], ['compact-short', 844]]) {
    const full = compactStudioLayout(width / .75, 1, layout);
    const small = compactStudioLayout(width, .75, layout);
    closeTo(small.margin, full.margin * .75);
    closeTo(small.seat.x, full.seat.x * .75);
    closeTo(small.seat.y, full.seat.y * .75);
    closeTo(small.seat.size, full.seat.size * .75);
  }
});

test('prompt focus moves only when compact visibility removes the current control', () => {
  assert.equal(promptFocusDestination({open: true, compact: true, focusInControls: true, focusInPrompt: false}), 'close');
  assert.equal(promptFocusDestination({open: true, compact: false, focusInControls: true, focusInPrompt: false}), null);
  assert.equal(promptFocusDestination({open: true, compact: true, focusInControls: false, focusInPrompt: true}), null);
  assert.equal(promptFocusDestination({open: false, compact: true, focusInControls: false, focusInPrompt: true}), 'generate');
  assert.equal(promptFocusDestination({open: false, compact: false, focusInControls: false, focusInPrompt: true}), 'generate');
  assert.equal(promptFocusDestination({open: false, compact: true, focusInControls: true, focusInPrompt: false}), null);
});
