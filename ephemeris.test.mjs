import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {generate, optional, pool, renderPrompt, validate} from './engine.mjs';
import {resolveManualMaterial} from './manual-materials.mjs';
import {deriveCast, describeRecentCast, findParentCast, formatSeed, formatShare, hasRerollCandidate, lastVariantNumber, matchesBuiltInText, phraseRange, releaseCastLocks,
  seedRollState, seededPresentation, seededStyle, studioDockState, supersededPromptEdit, weightShare} from './ephemeris.mjs';
import {dictionary} from './i18n-dict.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8')));

test('a palette with edited copy cannot use the original palette label', () => {
  const original = profile.palettes[0];
  assert.equal(matchesBuiltInText({...original, weight: 7}, original), true);
  for (const language of ['zh', 'en', 'ja']) {
    assert.equal(matchesBuiltInText({...original, [language]: 'Midnight ink'}, original), false);
  }
});

test('only an attempted roll exposes the seed-editor block message', () => {
  const message = '随机生成前，请先应用或取消种子';
  assert.deepEqual(seedRollState(true, true), {reason: message, description: '重抽所有未锁定的设定'});
  assert.deepEqual(seedRollState(true, true, true), {reason: message, description: message});
  assert.deepEqual(seedRollState(false, true, true), {reason: '', description: '重抽所有未锁定的设定'});
  assert.equal(seedRollState(true, false).description, '所有设定均已锁定');
});

test('Studio keeps roll on the pin while visible and docks copy by breakpoint', () => {
  assert.deepEqual(studioDockState({width: 899, pinVisible: true, promptVisible: true}),
    {dockVisible: false, rollInDock: false});
  assert.deepEqual(studioDockState({width: 899, pinVisible: true, promptVisible: false}),
    {dockVisible: false, rollInDock: false});
  assert.deepEqual(studioDockState({width: 899, pinVisible: false, promptVisible: true}),
    {dockVisible: true, rollInDock: true});
  assert.deepEqual(studioDockState({width: 899, pinVisible: false, promptVisible: false}),
    {dockVisible: true, rollInDock: true});
  assert.deepEqual(studioDockState({width: 900, pinVisible: true, promptVisible: true}),
    {dockVisible: false, rollInDock: false});
  assert.deepEqual(studioDockState({width: 900, pinVisible: true, promptVisible: false}),
    {dockVisible: true, rollInDock: false});
  assert.deepEqual(studioDockState({width: 900, pinVisible: false, promptVisible: true}),
    {dockVisible: true, rollInDock: true});
  assert.deepEqual(studioDockState({width: 900, pinVisible: false, promptVisible: false}),
    {dockVisible: true, rollInDock: true});
  const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.equal([...page.matchAll(/\bid="generate"/gu)].length, 1);
});

test('a seed displays exactly as the engine receives it', () => {
  assert.equal(formatSeed('3F2A9C21'), '3F2A9C21');
  assert.equal(formatSeed('3F2A9C21', 2), '3F2A9C21·2');
  assert.equal(formatSeed('TESTSEED'), 'TESTSEED');
  for (const seed of ['', 'ABC', '123456789', ' With  Space ', '星河与月光', 'x'.repeat(128)]) assert.equal(formatSeed(seed), seed);
  assert.equal(formatSeed(null), '');
  assert.equal(formatSeed(undefined), '');
});

test('recent cast descriptions and accessible names include context, number and lead values in every language', () => {
  const localize = language => (source, values = {}) => {
    const translated = language === 'zh' ? source : dictionary[source]?.[language === 'en' ? 0 : 1] ?? source;
    return translated.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? `{${key}}`));
  };
  const expected = {
    zh: {
      description: 'Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
      current: '当前角色 · Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
      restore: '恢复角色 · Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
    },
    en: {
      description: 'Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
      current: 'Current cast · Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
      restore: 'Restore cast · Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
    },
    ja: {
      description: 'Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
      current: '現在のキャスト · Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
      restore: 'キャストを復元 · Nº 1BEB6642 · 薰衣草紫 · 高双马尾',
    },
  };

  for (const [language, labels] of Object.entries(expected)) {
    const translate = localize(language);
    assert.deepEqual(describeRecentCast(translate, true, 'Nº 1BEB6642', ['薰衣草紫', '高双马尾']), {
      description: labels.description,
      accessibleName: labels.current,
    });
    assert.deepEqual(describeRecentCast(translate, false, 'Nº 1BEB6642', ['薰衣草紫', '高双马尾']), {
      description: labels.description,
      accessibleName: labels.restore,
    });
  }
});

test('derived casts retain parent seed and count variants for that parent', () => {
  const parent = {
    id: 'parent', seed: '7F3A9C21', algorithmVersion: 1,
    profileId: 'profile-a', profileVersion: 'v1',
    selection: {hair: 'braids'}, prompt: {zh: '原始提示词', en: 'Original prompt'},
  };
  const first = {...deriveCast(parent, [parent]), id: 'variant-1', seed: parent.seed};
  assert.equal(first.variant, 1);
  assert.deepEqual(first.parentCast, parent);

  const second = {...deriveCast(first, [parent, first]), id: 'variant-2', seed: parent.seed};
  assert.equal(second.variant, 2);
  assert.deepEqual(second.parentCast, parent);
  assert.deepEqual(findParentCast(parent.seed, second, [parent, first]), parent);
});

test('parent resolution uses latest retained variant snapshot, then oldest legacy row', () => {
  const makeCast = (id, seed, selection, extra = {}) => ({
    id, seed, algorithmVersion: 1, profileId: 'profile-a', profileVersion: 'v1',
    selection: {hair: selection}, prompt: {zh: selection, en: selection}, ...extra,
  });
  const original = makeCast('original', 'SAMESEED', 'braids');
  const variant = {...makeCast('variant', 'SAMESEED', 'short'), ...deriveCast(original, [original])};
  assert.deepEqual(findParentCast('SAMESEED', undefined, [original, variant]), original);
  assert.deepEqual(findParentCast('SAMESEED', undefined, [
    makeCast('legacy-old', 'SAMESEED', 'first'),
    makeCast('legacy-new', 'SAMESEED', 'second'),
  ]), makeCast('legacy-old', 'SAMESEED', 'first'));
  assert.equal(findParentCast('MISSING', undefined, [original, variant]), null);
});

test('editing a restored root snapshots that root when legacy seeds collide', () => {
  const root = (id, hair) => ({id, seed: 'SAMESEED', algorithmVersion: 1, profileId: 'profile-a', profileVersion: 'v1',
    selection: {hair}, prompt: {zh: hair, en: hair}});
  const first = root('legacy-first', 'braids');
  const restored = {...root('legacy-restored', 'short'), profileId: 'profile-b', profileVersion: 'v2'};

  const derived = deriveCast(restored, [first, restored]);
  assert.deepEqual(derived.parentCast, restored);

  const variant = {...derived, id: 'variant', seed: restored.seed};
  const edited = deriveCast(variant, [first, restored, variant]);
  assert.deepEqual(edited.parentCast, restored);
});

test('replaying a parent preserves its cast and the next derived number after clearing cast locks', () => {
  const seed = 'Original', unlocked = generate(profile, seed).selection;
  const selection = {...unlocked, style: profile.styles[1].id};
  const original = {id: 'original', seed, profileId: 'local', profileVersion: profile.profileVersion,
    selection, prompt: {zh: renderPrompt(profile, selection, 'zh'), en: renderPrompt(profile, selection, 'en')}};
  const variant = {...original, id: 'variant', ...deriveCast(original, [original])};
  const model = {current: variant, history: [original, variant], locks: ['hair', 'pose'],
    prefs: {branch: selection.branch, style: selection.style, styleAuto: false}};
  const before = findParentCast(seed, model.current, model.history);
  releaseCastLocks(model);
  assert.deepEqual(model.locks, []);
  assert.deepEqual(model.prefs, {branch: '', style: selection.style, styleAuto: false});
  assert.deepEqual(findParentCast(seed, model.current, model.history), before);
  const replayed = {...original, id: 'replayed', variantCount: lastVariantNumber(seed, model.current, model.history)};
  assert.equal(deriveCast(replayed, [...model.history, replayed]).variant, 2);
  assert.equal(deriveCast(replayed, []).variant, 2, 'history retention of zero still keeps the current lineage count');
});

test('bulk unlock leaves a manually released style lock alone', () => {
  const model = {locks: ['outfit'], prefs: {branch: 'sweet', style: 'soft_pastel', styleAuto: true}};
  releaseCastLocks(model);
  assert.deepEqual(model.prefs, {branch: '', style: 'soft_pastel', styleAuto: true});
});

test('prompt regeneration preserves the overwritten hand edit verbatim for undo', () => {
  const previous = {edits: {en: '  Hand-written\ntext. ', zh: ''}, prompt: {en: 'Old cast', zh: '旧角色'}};
  const nextPrompt = {en: 'New cast', zh: '新角色'};
  assert.equal(supersededPromptEdit(previous, nextPrompt, 'en'), previous.edits.en);
  assert.equal(supersededPromptEdit(previous, nextPrompt, 'zh'), '');
  assert.equal(supersededPromptEdit({prompt: nextPrompt}, nextPrompt, 'en', previous.edits.en), previous.edits.en);
  assert.equal(supersededPromptEdit(previous, {en: previous.edits.en}, 'en'), null);
  assert.equal(supersededPromptEdit({edits: {en: 'Old cast'}, prompt: previous.prompt}, nextPrompt, 'en'), null);
});

test('single reroll requires an eligible alternative to the current value', () => {
  const {presentation, hair, ...selection} = generate(profile, 'reroll').selection;
  assert.equal(hasRerollCandidate(profile, 'presentation', selection, {}, presentation), false);
  assert.equal(hasRerollCandidate(profile, 'hair', selection, {}, hair), true);
  const noAlternative = {...profile, pools: {...profile.pools, hair: profile.pools.hair.map(entry =>
    ({...entry, weight: entry.id === hair ? 1 : 0}))}};
  assert.equal(hasRerollCandidate(noAlternative, 'hair', selection, {}, hair), false);
});

test('a forced value cannot reroll and omitting an optional item counts as an alternative', () => {
  const outfit = profile.rules.forceLegwearNoneForOutfits[0];
  assert.ok(outfit);
  assert.equal(hasRerollCandidate(profile, 'legwear', {outfit}, {}, 'none'), false);
  const accessory = profile.pools.headAccessory.find(entry => entry.weight > 0).id;
  assert.equal(hasRerollCandidate(profile, 'headAccessory', {}, {}, accessory), true);
  const emptyPool = {...profile, pools: {...profile.pools, headAccessory: []}};
  assert.equal(hasRerollCandidate(emptyPool, 'headAccessory', {}, {}, null), false);
});

test('the weight share of every value in a pool adds up to the whole', () => {
  const selection = generate(profile, 'shares').selection;
  for (const key of ['branch', 'palette', 'hair', 'outfit', 'pose', 'style', 'hairColor']) {
    const total = pool(profile, key, selection).reduce((sum, entry) => sum + weightShare(profile, key, {...selection, [key]: entry.id}), 0);
    assert.ok(Math.abs(total - 1) < 1e-9, `${key} adds up to ${total}`);
  }
  const branch = profile.branches.find(entry => entry.id === 'sweet');
  const branchTotal = profile.branches.reduce((sum, entry) => sum + entry.weight, 0);
  assert.equal(weightShare(profile, 'branch', {branch: 'sweet'}), branch.weight / branchTotal);
});

test('optional attributes share their chance of appearing; none takes the rest', () => {
  const selection = generate(profile, 'optional').selection;
  for (const key of Object.keys(optional)) {
    const chance = profile.settings[optional[key]];
    const values = pool(profile, key, selection).reduce((sum, entry) => sum + weightShare(profile, key, {...selection, [key]: entry.id}), 0);
    assert.ok(Math.abs(values - chance) < 1e-9, `${key} values add up to ${values}`);
    assert.ok(Math.abs(weightShare(profile, key, {...selection, [key]: null}) - (1 - chance)) < 1e-9);
  }
});

test('manual and unknown values have no share and read as fixed', () => {
  const {entry} = resolveManualMaterial([], '手作发型', 'Handmade hair');
  const manual = {hair: [entry]};
  assert.equal(weightShare(profile, 'hair', {hair: entry.id}, manual), null);
  assert.equal(weightShare(profile, 'hair', {hair: 'no-such-hair'}), null);
  assert.equal(weightShare(profile, 'hair', {hair: null}), null);
  assert.equal(formatShare(null), null);
});

test('shares print as whole percent from 10%, one decimal below', () => {
  assert.equal(formatShare(.24), '24%');
  assert.equal(formatShare(.1), '10%');
  assert.equal(formatShare(.054), '5.4%');
  assert.equal(formatShare(.0049), '0.5%');
  assert.equal(formatShare(.0004), '<0.1%');
  assert.equal(formatShare(0), '0%');
  assert.equal(formatShare(1), '100%');
  assert.equal(formatShare(Number.NaN), null);
});

test('every lead value is found in the prompt it was written into', () => {
  for (const seed of ['TESTSEED', '0000AAAA', 'MOONLIT1', 'DEADBEEF']) {
    const selection = generate(profile, seed, {fixed: {style: profile.settings.defaultStyle}}).selection;
    for (const lang of ['zh', 'en']) {
      const prompt = renderPrompt(profile, selection, lang);
      for (const key of ['palette', 'hair', 'expression', 'outfit', 'pose', 'style']) {
        const entry = pool(profile, key, selection).find(item => item.id === selection[key]);
        const range = phraseRange(prompt, entry[lang]);
        assert.ok(range, `${seed} ${lang} ${key}`);
        assert.equal(prompt.slice(...range), entry[lang].replace(/[。.!！]+$/u, '').trim());
      }
    }
  }
});

test('only a nonempty phrase that occurs in the prompt is highlighted', () => {
  assert.equal(phraseRange('原创角色设计。', '不存在的短语'), null);
  assert.equal(phraseRange('原创角色设计。', ''), null);
  assert.equal(phraseRange('原创角色设计。', '。'), null);
  assert.deepEqual(phraseRange('原创角色设计。', '角'), [2, 3]);
  assert.equal(phraseRange('', '角色'), null);
  assert.deepEqual(phraseRange('原创角色设计。', '角色设计。'), [2, 6]);
  assert.deepEqual(phraseRange('A design. Twin braids, soft ends. Calm.', 'Twin braids, soft ends.'), [10, 32]);
});

test('an unlocked style rolls: each seed draws one of the library styles, the same one every time', () => {
  const ids = profile.styles.map(style => style.id);
  const drawn = new Map();
  for (let index = 0; index < 300; index++) {
    const seed = `style-${index}`;
    const style = seededStyle(profile, seed);
    assert.ok(ids.includes(style));
    assert.equal(seededStyle(profile, seed), style);
    drawn.set(style, (drawn.get(style) ?? 0) + 1);
  }
  // Every style turns up, roughly evenly.
  assert.equal(drawn.size, ids.length);
  for (const count of drawn.values()) assert.ok(count > 300 / ids.length / 2, `${count}`);
  // A library with one style always draws it.
  assert.equal(seededStyle({...profile, styles: [profile.styles[1]]}, 'any'), profile.styles[1].id);
});

test('an unlocked presentation varies by seed, while a fixed presentation stays selected', () => {
  const alternate = {...profile.presentations[0], id: 'alternate_presentation', zh: '双人构图', en: 'Two-character composition'};
  const dualProfile = {...profile, presentations: [...profile.presentations, alternate]};
  const available = new Set(dualProfile.presentations.map(presentation => presentation.id));
  const drawn = new Set();

  for (let index = 0; index < 20; index++) {
    const seed = `presentation-${index}`;
    const presentation = seededPresentation(dualProfile, seed);
    assert.ok(available.has(presentation));
    assert.equal(seededPresentation(dualProfile, seed), presentation, 'replaying a seed repeats its presentation');
    assert.equal(generate(dualProfile, seed, {fixed: {presentation}}).selection.presentation, presentation);
    drawn.add(presentation);
  }
  assert.equal(drawn.size, available.size, 'unlocked rolls reach every presentation in the two-value library');

  const fixedPresentation = alternate.id;
  for (let index = 0; index < 10; index++) {
    const result = generate(dualProfile, `locked-presentation-${index}`, {fixed: {presentation: fixedPresentation}});
    assert.equal(result.selection.presentation, fixedPresentation, 'locked presentation survives a new roll');
  }

  assert.equal(seededPresentation(profile, 'single-presentation'), profile.settings.defaultPresentation,
    'a one-value library preserves its existing default prompt');
});

