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
