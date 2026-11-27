import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {importDesignLibrary} from './design-library.mjs';

const sourceProfile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
const cloneProfile = profile => JSON.parse(JSON.stringify(profile));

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

test('library import drops invalid or entirely zero-weight optional color weights', () => {
  const invalidWeight = cloneProfile(sourceProfile);
  invalidWeight.palettes[0].hairColors[0].weight = -1;
  const invalidImport = importDesignLibrary(cloneProfile(sourceProfile), {}, invalidWeight, 'replace');
  assert.equal(invalidImport.profile.palettes[0].hairColors[0].weight, undefined);

  const emptyPool = cloneProfile(sourceProfile);
  for (const color of emptyPool.palettes[0].eyeColors) color.weight = 0;
  const emptyImport = importDesignLibrary(cloneProfile(sourceProfile), {}, emptyPool, 'replace');
  assert.equal(emptyImport.profile.palettes[0].eyeColors.every(color => color.weight === undefined), true);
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
