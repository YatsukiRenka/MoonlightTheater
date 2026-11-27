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
  assert.deepEqual(Object.keys(profile.palettes[0]).sort(), ['en', 'eyeColors', 'hairColors', 'id', 'tags', 'weight', 'zh']);
  assert.deepEqual(Object.keys(profile.palettes[0].hairColors[0]).sort(), ['en', 'zh']);
  assert.deepEqual(Object.keys(profile.styles[0]).sort(), ['en', 'id', 'zh']);
  assert.deepEqual(Object.keys(profile.presentations[0]).sort(), ['en', 'id', 'zh']);
  assert.deepEqual(Object.keys(profile.pools.hair[0]).sort(), ['en', 'id', 'tags', 'weight', 'zh']);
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
