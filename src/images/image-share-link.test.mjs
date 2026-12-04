import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {generate, renderPrompt, validate} from '../engine/engine.mjs';
import {createImageShareLink, decodeImageShareFragment} from './image-share-link.mjs';

const location = {origin: 'https://moonlight.example', pathname: '/studio/index.html'};
const rowKeys = new Set(['hair', 'outfit', 'skinTone']);
const languages = new Set(['zh', 'en', 'ja']);
const officialProfile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));
const officialRowKeys = new Set(officialProfile.rows.map(({id}) => id));

function sharePayload(language, prompt, extra = {}) {
  return {
    v: 1,
    cast: {
      seed: 'F3B9B0BC',
      selection: {hair: 'braid'},
      language,
      prompt,
      profileVersion: '0.2.2',
      algorithmVersion: 1,
    },
    image: {model: 'gpt-image-1', size: '1024x1536'},
    ...extra,
  };
}

async function fragmentFor(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  reader.releaseLock();
  const compressed = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    compressed.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let binary = '';
  for (const byte of compressed) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/gu, '');
  return `#share=1.${encoded}`;
}

async function decode(fragment) {
  return decodeImageShareFragment(fragment, {rowKeys, languages});
}

test('share links round-trip prompts in all page languages and use fragment-only URL shape', async () => {
  const prompts = {zh: '月色下的旅人', en: 'A traveler beneath the moon', ja: '月明かりの下の旅人'};
  for (const [language, prompt] of Object.entries(prompts)) {
    const link = await createImageShareLink(sharePayload(language, prompt), location);
    assert.match(link, /^https:\/\/moonlight\.example\/studio\/index\.html#share=1\.[A-Za-z0-9_-]+$/u);
    assert.equal(link.slice(link.lastIndexOf('.') + 1).includes('='), false, 'base64url payload has no padding');
    const payload = await decode(new URL(link).hash);
    assert.equal(payload.cast.language, language);
    assert.equal(payload.cast.prompt, prompt);
    assert.deepEqual(payload.cast.selection, {hair: 'braid'});
    assert.deepEqual(payload.image, {model: 'gpt-image-1', size: '1024x1536'});
  }
});

test('share links preserve empty optional rows from an engine-generated official cast', async () => {
  const seed = '00000000';
  const {selection} = generate(officialProfile, seed);
  assert.ok(Object.values(selection).includes(null), 'official seed includes an empty optional row');

  const payload = {
    v: 1,
    cast: {
      seed,
      selection,
      language: 'zh',
      prompt: renderPrompt(officialProfile, selection, 'zh'),
      profileVersion: officialProfile.profileVersion,
      algorithmVersion: 1,
    },
  };
  const link = await createImageShareLink(payload, location);
  const decoded = await decodeImageShareFragment(new URL(link).hash, {
    rowKeys: officialRowKeys,
    languages,
  });

  assert.deepEqual(decoded.cast.selection, selection);
  assert.ok(Object.values(decoded.cast.selection).includes(null), 'import retains null values');
});

test('share links whitelist payload fields and referenced manual material fields', async () => {
  const payload = sharePayload('zh', '设定好的提示词');
  payload.cast.selection = {hair: 'manual-braid'};
  payload.privateKey = 'must not be shared';
  payload.materials = {hair: [{id: 'manual-braid', zh: '手工编发', en: 'Braided hair', ja: '手編みの髪', manual: true,
    resourceName: 'private-resource'}]};
  const link = await createImageShareLink(payload, location);
  const decoded = await decode(new URL(link).hash);
  assert.deepEqual(decoded.materials, {hair: [{id: 'manual-braid', zh: '手工编发', en: 'Braided hair', ja: '手編みの髪', manual: true}]});
  assert.equal(Object.hasOwn(decoded, 'privateKey'), false);
  assert.equal(Object.hasOwn(decoded.cast, 'resourceName'), false);
});

test('link creation rejects encoded payloads above 12,000 characters', async () => {
  const entropy = Array.from({length: 20_000}, () => Math.floor(Math.random() * 36).toString(36)).join('');
  await assert.rejects(createImageShareLink(sharePayload('en', entropy), location), error => error.code === 'too-large');
  await assert.rejects(createImageShareLink(sharePayload('en', 'x'.repeat(20_001)), location),
    error => error.code === 'too-large');
});

test('link creation rejects raw JSON over 64 KiB even when compression makes it small', async () => {
  const payload = sharePayload('zh', 'x'.repeat(20_000));
  const selection = {};
  const materials = {};
  const repeatedChinese = '发'.repeat(240);
  for (let index = 0; index < 64; index++) {
    const key = `row_${String(index).padStart(2, '0')}`;
    const id = `manual-${index}`;
    selection[key] = id;
    materials[key] = [{id, zh: repeatedChinese, en: 'e'.repeat(240), ja: repeatedChinese, manual: true}];
  }
  payload.cast.selection = selection;
  payload.materials = materials;
  assert.ok((await fragmentFor(payload)).length < 12_000, 'repeated material text compresses below link limit');
  await assert.rejects(createImageShareLink(payload, location), error => error.code === 'too-large');
});

test('decoder keeps an unresolved manual selection when no material was shared', async () => {
  const payload = sharePayload('zh', '提示词');
  payload.cast.selection = {hair: 'manual-from-another-library'};
  const link = await createImageShareLink(payload, location);
  const decoded = await decode(new URL(link).hash);
  assert.equal(decoded.cast.selection.hair, 'manual-from-another-library');
  assert.equal(Object.hasOwn(decoded, 'materials'), false);
});

test('decoder preserves prototype-named row keys as ordinary own properties', async () => {
  const payload = sharePayload('zh', '提示词');
  payload.cast.selection = Object.fromEntries([['__proto__', 'manual-prototype-row']]);
  payload.materials = Object.fromEntries([['__proto__', [{
    id: 'manual-prototype-row', zh: '手工内容', en: 'Manual text', manual: true,
  }]]]);
  const decoded = await decodeImageShareFragment(await fragmentFor(payload), {
    rowKeys: new Set([...rowKeys, '__proto__']), languages,
  });
  assert.equal(Object.getPrototypeOf(decoded.cast.selection), Object.prototype);
  assert.ok(Object.hasOwn(decoded.cast.selection, '__proto__'));
  assert.equal(decoded.cast.selection.__proto__, 'manual-prototype-row');
  assert.ok(Object.hasOwn(decoded.materials, '__proto__'));
  assert.equal(decoded.materials.__proto__[0].id, 'manual-prototype-row');
});

test('decoder rejects malformed base64url, unsupported versions and oversized fragments', async () => {
  await assert.rejects(decode('#share=1.!'), error => error.code === 'invalid');
  await assert.rejects(decode(await fragmentFor({...sharePayload('zh', '提示词'), v: 2})), error => error.code === 'invalid');
  await assert.rejects(decode('#share=1.' + 'A'.repeat(16_000)), error => error.code === 'invalid');
});

test('decoder stops an inflate bomb after 64 KiB', async () => {
  const fragment = await fragmentFor(sharePayload('zh', 'x'.repeat(70 * 1024)));
  assert.ok(fragment.length < 1_000, 'compressed test fragment stays small');
  await assert.rejects(decode(fragment), error => error.code === 'inflated-too-large');
});

test('decoder rejects invalid cast fields and material references', async t => {
  const valid = sharePayload('zh', '可分享提示词');
  const invalidPayloads = [
    ['bad seed', {...valid, cast: {...valid.cast, seed: 'f3b9b0bc'}}],
    ['too many selection keys', {...valid, cast: {...valid.cast,
      selection: Object.fromEntries(Array.from({length: 65}, (_, index) => [`row${index}`, 'value']))}}],
    ['bad row key', {...valid, cast: {...valid.cast, selection: {'bad key': 'value'}}}],
    ['unknown row', {...valid, cast: {...valid.cast, selection: {unknown: 'value'}}}],
    ['long selection value', {...valid, cast: {...valid.cast, selection: {hair: 'x'.repeat(129)}}}],
    ['non-string prompt', {...valid, cast: {...valid.cast, prompt: 5}}],
    ['unsupported language', {...valid, cast: {...valid.cast, language: 'fr'}}],
    ['manual ID mismatch', {...valid, cast: {...valid.cast, selection: {hair: 'manual-braid'}},
      materials: {hair: [{id: 'manual-other', zh: '手工编发', en: 'Braided hair', manual: true}]}}],
    ['manual text exceeds app limit', {...valid, cast: {...valid.cast, selection: {hair: 'manual-braid'}},
      materials: {hair: [{id: 'manual-braid', zh: '发'.repeat(241), en: 'Hair', manual: true}]}}],
    ['manual text missing', {...valid, cast: {...valid.cast, selection: {hair: 'manual-braid'}},
      materials: {hair: [{id: 'manual-braid', en: 'Hair', manual: true}]}}],
  ];

  for (const [name, payload] of invalidPayloads) {
    await t.test(name, async () => {
      await assert.rejects(decode(await fragmentFor(payload)), error => error.code === 'invalid');
    });
  }
});
