import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {frozenFunctionSources} from './frozen-function-sources.mjs';

const fixture = JSON.parse(readFileSync(new URL('./frozen-function-hashes.json', import.meta.url), 'utf8'));
const frozenFiles = Object.keys(fixture.files);

function countSources(functions) {
  const counts = new Map();
  for (const {name, hash} of functions) {
    const key = `${name}\0${hash}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function withoutApprovedHooks(file, source) {
  const edits = {
    'cloud/cloud-history.mjs': [
      ['    if (await readImageHistoryMarker(record.id)) return null;\n', ''],
      ['    if (cloud.skipped) return null;\n', ''],
      [
        '          const thin = await transfer(record);\n'
          + '          if (!thin) continue;\n'
          + '          if (await replaceHistoryWithCloud(record, thin, readHistoryLimits(), readJobStatus)) replaced++;',
        '          if (await replaceHistoryWithCloud(record, await transfer(record), readHistoryLimits(), readJobStatus)) replaced++;',
      ],
      ['      const result = await mergeUnmarkedImageHistory(restored);',
        '      const result = await mergeCloudImageHistory(restored);'],
      ['        return {...await mergeUnmarkedImageHistory([]), upgraded: 0, unavailable: 0, limited: true};',
        '        return {...await mergeCloudImageHistory([]), upgraded: 0, unavailable: 0, limited: true};'],
    ],
    'cloud/cloud-image-store.mjs': [
      ['      if (await readImageHistoryMarker(metadata.id)) return {skipped: true};\n', ''],
    ],
    'images/image-deck.mjs': [
      ['    getLoadedOriginal(frameIndex) {\n      return originals.get(frameIndex) ?? null;\n    },\n', ''],
    ],
  }[file] ?? [];
  for (const [hook, headSource] of edits) {
    const occurrenceCount = source.split(hook).length - 1;
    assert.equal(occurrenceCount, 1, `${file} must contain its approved hook exactly once`);
    source = source.replace(hook, headSource);
  }
  return source;
}

test('function-source scanner covers declarations, signatures, methods, and braces in literals', () => {
  const source = String.raw`
function named() { const pattern = /[{}]/; return pattern; }
const callback = value => value + 1;
class Example { method() { return () => ({ready: true}); } }
`;
  const functions = frozenFunctionSources(source);
  assert.ok(functions.some(({name}) => name === 'named'));
  assert.ok(functions.some(({name}) => name === 'callback'));
  assert.ok(functions.some(({name}) => name === '<arrow>'));
  assert.ok(functions.some(({name}) => name === 'method'));

  const originalSignature = frozenFunctionSources('function saved(value) { return value; }')[0].hash;
  const changedSignature = frozenFunctionSources('function saved(input) { return input; }')[0].hash;
  assert.notEqual(originalSignature, changedSignature, 'parameter changes alter frozen source hash');
});

test('frozen functions retain their HEAD source while additive functions remain allowed', () => {
  let checked = 0;
  for (const file of frozenFiles) {
    const source = withoutApprovedHooks(file, readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
      .replace(/\r\n/g, '\n'));
    const actual = countSources(frozenFunctionSources(source));
    const expected = countSources(fixture.files[file]);
    assert.ok(expected.size > 0, `${file} fixture must enumerate existing function bodies`);
    for (const [key, expectedCount] of expected) {
      const [name, hash] = key.split('\0');
      const actualCount = actual.get(key) ?? 0;
      assert.ok(actualCount >= expectedCount,
        `${file} changed or removed HEAD function source ${name} (${hash.slice(0, 12)}): expected ${expectedCount}, found ${actualCount}`);
      checked += expectedCount;
    }
  }
  assert.equal(checked, 497, 'fixture must cover every function body recorded from HEAD');
});
