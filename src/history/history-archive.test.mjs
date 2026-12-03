import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {archiveIsEncrypted, createHistoryArchive, decryptHistoryArchive, encryptHistoryArchive, readHistoryArchive} from './history-archive.mjs';
import {generate} from '../engine/engine.mjs';
import {archivedManualMaterialKey} from '../engine/manual-materials.mjs';
import {validatePromptBackup} from './prompt-history.mjs';

const pngBytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw0cAAAAASUVORK5CYII='),
  value => value.charCodeAt(0));
const image = new Blob([pngBytes], {type: 'image/png'});
const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'], {type: 'image/svg+xml'});
const prompts = {
  records: [{id: 'last-prompt', profileId: 'initial', prompt: {zh: '月下的向日葵', en: 'Sunflower in moonlight'}}],
  profiles: {initial: {profileVersion: '0.1.0'}},
  manualMaterials: {},
};
const record = {
  id: 82, model: 'gpt-image-1.5', provider: 'openai', prompt: '画一张花', seed: 'SEED42', language: 'zh', time: 1700000000123,
  text: '完成', metrics: {elapsed: 42, tokens: {input: 120, output: null}, cost: {value: .02, currency: 'USD', source: 'official'}},
  sources: [{title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Sunflower'}], images: [image],
};

const bytes = async blob => new Uint8Array(await blob.arrayBuffer());

async function rewriteManifest(archive, rewrite) {
  const header = new Uint8Array(await archive.slice(0, 12).arrayBuffer());
  const manifestLength = new DataView(header.buffer).getUint32(8);
  const manifest = JSON.parse(await archive.slice(12, 12 + manifestLength).text());
  rewrite(manifest);
  const encoded = new TextEncoder().encode(JSON.stringify(manifest));
  new DataView(header.buffer).setUint32(8, encoded.byteLength);
  return new Blob([header, encoded, archive.slice(12 + manifestLength)], {type: 'application/octet-stream'});
}

test('the archive round-trips the history order, IDs, Unicode, MIME types and original image bytes', async () => {
  const archived = createHistoryArchive({prompts, images: [record, {...record, id: 'later-record', images: [svg, image]}]});
  const restored = await readHistoryArchive(archived);
  assert.equal(await archiveIsEncrypted(archived), false);
  assert.deepEqual(restored.prompts, prompts);
  assert.deepEqual(restored.images.map(group => group.id), [82, 'later-record']);
  assert.deepEqual({...restored.images[0], images: undefined}, {...record, images: undefined});
  assert.deepEqual(restored.images.map(group => group.images.map(blob => blob.type)), [['image/png'], ['image/svg+xml', 'image/png']]);
  assert.deepEqual(await bytes(restored.images[0].images[0]), pngBytes);
  assert.deepEqual(await bytes(restored.images[1].images[0]), await bytes(svg));
  assert.deepEqual(await bytes(restored.images[1].images[1]), pngBytes);
});

test('image archives retain valid processing metadata and ignore invalid or absent values', async () => {
  const processing = {kind: 'denoise', preset: 'recommended', ratio: 0.6, lambda: 0.001,
    source: {id: 'source-record', frameIndex: 2}};
  const archive = createHistoryArchive({prompts, images: [{...record, processing}]});
  const {images: [restored]} = await readHistoryArchive(archive);
  assert.deepEqual(restored.processing, processing);

  const invalidArchive = await rewriteManifest(archive, manifest => {
    manifest.images[0].processing = {...processing, lambda: 0.006};
  });
  const {images: [invalidRestored]} = await readHistoryArchive(invalidArchive);
  assert.equal(Object.hasOwn(invalidRestored, 'processing'), false);

  const oldArchive = createHistoryArchive({prompts, images: [record]});
  const {images: [oldRestored]} = await readHistoryArchive(oldArchive);
  assert.equal(Object.hasOwn(oldRestored, 'processing'), false);
});

test('scoped archived library materials survive archive write, read and prompt validation', async () => {
  const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const hair = profile.pools.hair.at(-1);
  const branch = profile.branches.at(-1);
  const reducedProfile = structuredClone(profile);
  reducedProfile.pools.hair.pop();
  reducedProfile.branches.pop();
  reducedProfile.profileVersion = 'archived-values-test';
  const selection = {...generate(profile, 'archive-round-trip').selection, hair: hair.id, branch: branch.id};
  const prompts = {
    records: [{id: 'archived-cast', time: 1, seed: 'archive-round-trip', profileId: 'initial',
      selection, prompt: {zh: '中文提示词', en: 'English prompt'}, edits: {}}],
    profiles: {initial: reducedProfile},
    manualMaterials: {},
    archivedMaterials: {
      hair: [{id: hair.id, zh: hair.zh, en: hair.en}],
      branch: [{id: branch.id, zh: branch.zh}],
    },
  };

  const archive = createHistoryArchive({prompts, images: []});
  const restored = await readHistoryArchive(archive);
  const validated = validatePromptBackup(restored.prompts);

  assert.equal(validated.records[0].selection.hair, hair.id);
  assert.equal(validated.records[0].selection.branch, branch.id);
  assert.equal(validated.archivedMaterials.get(archivedManualMaterialKey('branch', branch.id)).material.zh, branch.zh);
});

test('Japanese generation language survives image and prompt history archive round-trips', async () => {
  const japanesePrompts = {
    ...prompts,
    records: [{
      id: 'ja-cast',
      profileId: 'initial',
      language: 'ja',
      prompt: {zh: '月下的向日葵', en: 'Sunflower in moonlight', ja: '月明かりのひまわり'},
      edits: {ja: '手動で編集したプロンプト'},
    }],
  };
  const japaneseImage = {...record, id: 'ja-image', prompt: '月明かりのひまわり', language: 'ja'};
  const archived = createHistoryArchive({prompts: japanesePrompts, images: [japaneseImage]});
  const restored = await readHistoryArchive(archived);

  assert.deepEqual(restored.prompts, japanesePrompts);
  assert.equal(restored.images[0].language, 'ja');
  assert.equal(restored.images[0].prompt, japaneseImage.prompt);
});

test('backup projection excludes unrelated controls, credentials and extra image metadata', async () => {
  const token = 'fixture-account-secret';
  const original = {
    apiKey: token,
    prompts: {...prompts, settings: {apiKey: token}},
    images: [{...record, apiKey: token, size: 0, metrics: {...record.metrics, credentials: token,
      tokens: {...record.metrics.tokens, authentication: token}, cost: {...record.metrics.cost, key: token}},
    sources: [{...record.sources[0], apiKey: token}]}],
  };
  const archived = createHistoryArchive(original);
  assert(!((await archived.text()).includes(token)));
  const restored = await readHistoryArchive(archived);
  assert.deepEqual(restored.prompts, prompts);
  assert.deepEqual(restored.images[0].metrics, record.metrics);
  assert.deepEqual(restored.images[0].sources, record.sources);
  assert.equal(restored.images[0].size, undefined);
});

test('archives retain image rating ownership and original slots after a prompt was pruned', async () => {
  const castId = 'cast-1';
  const castSnapshot = {id: castId, seed: record.seed, time: record.time, selection: {hairColor: 'black'}};
  const owner = {...castSnapshot, imageFeedbackByResult: {'batch-1': {2: {rating: '喜欢'}}}};
  const input = {...record, id: 'batch-1', castId, castSnapshot, imageIndices: [2]};
  const archive = createHistoryArchive({prompts: {...prompts, imageRatingOwners: {[castId]: owner}}, images: [input]});
  const restored = await readHistoryArchive(archive);
  assert.deepEqual(restored.prompts.imageRatingOwners, {[castId]: owner});
  assert.equal(restored.images[0].castId, castId);
  assert.deepEqual(restored.images[0].castSnapshot, castSnapshot);
  assert.deepEqual(restored.images[0].imageIndices, [2]);
  assert.throws(() => createHistoryArchive({prompts, images: [{...input, images: [image, svg], imageIndices: [2, 2]}]}), /格式无效/);
});

test('detached image snapshots retain well-formed keys regardless of known libraries', async () => {
  const profile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
  const castId = 'detached-schema-2-cast';
  const expectedSelection = {
    ...generate(profile, 'detached-schema-2-cast').selection,
    customRow: 'custom-entry',
    nullableCustomRow: null,
    'custom-color.2': '淡い 桜色',
    '髪飾り': 'silver',
  };
  const selection = {
    ...expectedSelection,
    ['x'.repeat(129)]: 'too-long-key',
    tooLongValue: 'x'.repeat(129),
    'invalid\nkey': 'invalid-key',
    'invalid key': 'invalid-key',
    invalidValue: 7,
  };
  const snapshot = {id: castId, seed: record.seed, time: record.time, selection};
  const prompts = {records: [], profiles: {}, manualMaterials: {}};
  const detachedImage = {...record, id: 'detached-schema-2-image', castId, castSnapshot: snapshot};

  const archiveWithoutLibrary = createHistoryArchive({prompts, images: [detachedImage]});
  const otherPrompts = {...prompts, records: [{id: 'other-cast', profileId: 'official'}], profiles: {official: profile}};
  const archiveWithUnrelatedLibrary = createHistoryArchive({prompts: otherPrompts, images: [detachedImage]});
  const restoredWithoutLibrary = await readHistoryArchive(archiveWithoutLibrary);
  const restoredWithUnrelatedLibrary = await readHistoryArchive(archiveWithUnrelatedLibrary);

  assert.deepEqual(restoredWithoutLibrary.images[0].castSnapshot.selection, expectedSelection);
  assert.deepEqual(restoredWithUnrelatedLibrary.images[0].castSnapshot.selection, expectedSelection);
});

test('image snapshots still filter keys by their linked cast profile', async () => {
  const profile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
  const castId = 'profiled-image-cast';
  const selection = {...generate(profile, castId).selection, customRow: 'custom-entry'};
  const prompts = {records: [{id: castId, profileId: 'official'}], profiles: {official: profile}, manualMaterials: {}};
  const relatedImage = {...record, id: 'profiled-image', castId,
    castSnapshot: {id: castId, seed: record.seed, time: record.time, selection}};
  const restored = await readHistoryArchive(createHistoryArchive({prompts, images: [relatedImage]}));

  assert.deepEqual(restored.images[0].castSnapshot.selection, generate(profile, castId).selection);
});

test('image backup preserves catalogue variants and remains compatible with records without them', async () => {
  const variant = {...record, id: 'variant-image', castNo: 'SEED42·2'};
  const archive = createHistoryArchive({prompts, images: [variant, record]});
  const restored = await readHistoryArchive(archive);

  assert.equal(restored.images[0].castNo, 'SEED42·2');
  assert.equal(Object.hasOwn(restored.images[1], 'castNo'), false);
  assert.throws(() => createHistoryArchive({prompts, images: [{...record, castNo: 'Nº\nSEED42'}]}), /格式无效/);
});

test('archive import drops unsafe image source URLs before storing history metadata', async () => {
  const archive = createHistoryArchive({prompts, images: [{...record, sources: []}]});
  const urls = [
    'javascript:alert(document.domain)', 'data:text/html,unsafe', 'vbscript:alert(1)',
    'https://accounts.google.com@evil.example/signin', 'https://user:pw@phish.example/',
    'https://[::1', 'https://127.0.0.1/image.png', 'https://example.com/',
  ];
  const crafted = await rewriteManifest(archive, manifest => {
    manifest.images[0].sources = urls.map((url, index) => ({url, title: `source-${index}`}));
  });
  const imported = await readHistoryArchive(crafted);
  assert.deepEqual(imported.images[0].sources, [{url: 'https://example.com/', title: 'source-7'}]);
});

test('cloud-only image records export cached thumbnails and preserve Drive references', async () => {
  const thumbnail = {mime: 'image/png', bytes: image.size, digest: 'a'.repeat(64)};
  const preview = {mime: 'image/jpeg', bytes: 512_000, digest: 'b'.repeat(64)};
  const original = {mime: 'image/webp', bytes: 2_000_000, digest: 'c'.repeat(64)};
  const cloud = {version: 1, batchId: 'legacy-82', manifestId: 'manifest-82', renditions: [{
    thumbnail: 'thumb-82', preview: 'preview-82', original: 'original-82', mime: original.mime, bytes: original.bytes,
    details: {thumbnail, preview, original},
  }]};
  const archived = createHistoryArchive({prompts, images: [{...record, id: cloud.batchId, cloud, images: [image]}]});
  assert(archived.size < preview.bytes);
  const {images: [restored]} = await readHistoryArchive(archived);
  assert.deepEqual(restored.cloud, cloud);
  assert.deepEqual(await bytes(restored.images[0]), pngBytes);
  assert.throws(() => createHistoryArchive({prompts, images: [{...restored, cloud: {...cloud, manifestId: '../escape'}}]}), /格式无效/);
});

test('archives preserve sparse job frames, partial cloud mappings and expected frame count', async () => {
  const details = digest => ({mime: 'image/png', bytes: image.size, digest});
  const rendition = suffix => ({
    thumbnail: `thumb-${suffix}`,
    preview: `preview-${suffix}`,
    original: `original-${suffix}`,
    mime: 'image/png',
    bytes: image.size,
    details: {
      thumbnail: details('a'.repeat(64)),
      preview: details('b'.repeat(64)),
      original: details('c'.repeat(64)),
    },
  });
  const cloud = {
    version: 1,
    manifestId: 'manifest-first',
    batchId: 'partial-job',
    imageIndices: [1],
    renditions: [rendition('first')],
    additional: [{
      version: 1,
      manifestId: 'manifest-retry',
      batchId: 'partial-job',
      imageIndices: [null, 3],
      renditions: [rendition('overlap'), rendition('third')],
    }],
  };
  const partial = {...record, id: 'partial-job', images: [image, svg], imageIndices: [1, 3], expectedFrameCount: 4, cloud};
  const restored = (await readHistoryArchive(createHistoryArchive({prompts, images: [partial]}))).images[0];

  assert.deepEqual(restored.imageIndices, [1, 3]);
  assert.equal(restored.expectedFrameCount, 4);
  assert.deepEqual(restored.cloud, cloud);
  assert.throws(() => createHistoryArchive({prompts, images: [{...partial, expectedFrameCount: 3}]}), /格式无效/);
  assert.throws(() => createHistoryArchive({prompts, images: [{...partial,
    cloud: {...cloud, additional: [{...cloud.additional[0], imageIndices: [null, 2]}]}}]}), /格式无效/);
});

test('malformed headers, unsupported MIME types, invalid IDs and truncation are rejected', async () => {
  assert.throws(() => createHistoryArchive({prompts, images: [{...record, images: [new Blob(['html'], {type: 'text/html'})]}]}), /格式无效/);
  assert.throws(() => createHistoryArchive({prompts, images: [{...record, id: '__proto__'}]}), /格式无效/);
  assert.throws(() => createHistoryArchive({prompts, images: [{...record, id: '../outside'}]}), /格式无效/);
  const archived = createHistoryArchive({prompts, images: [record]});
  await assert.rejects(readHistoryArchive(archived.slice(0, -1)), /格式无效/);
  await assert.rejects(readHistoryArchive(new Blob([archived, 'extra bytes'])), /格式无效/);
  const header = await bytes(archived.slice(0, 12));
  new DataView(header.buffer).setUint32(8, 0xffffffff);
  await assert.rejects(readHistoryArchive(new Blob([header, archived.slice(12)])), /格式无效/);
});

test('encryption protects the complete multichunk archive with independent salts and exact passwords', async () => {
  const large = new Blob([image, new Uint8Array(2 * 1024 * 1024 + 37)], {type: 'image/png'});
  const archived = createHistoryArchive({prompts, images: [{...record, images: [large, svg]}]});
  const password = ' 包含两侧空格的密码 ☽ ';
  const encrypted = await encryptHistoryArchive(archived, password);
  assert(await archiveIsEncrypted(encrypted));
  assert.notDeepEqual(await bytes(encrypted.slice(8, 32)), await bytes((await encryptHistoryArchive(archived, password)).slice(8, 32)));
  await assert.rejects(readHistoryArchive(encrypted), /先解密/);
  assert.deepEqual(await bytes(await decryptHistoryArchive(encrypted, password)), await bytes(archived));
  await assert.rejects(decryptHistoryArchive(encrypted, password.trim()), /密码不正确/);

  const finalByte = await bytes(encrypted.slice(-1));
  finalByte[0] ^= 1;
  await assert.rejects(decryptHistoryArchive(new Blob([encrypted.slice(0, -1), finalByte]), password), /加密文件已损坏/);
  await assert.rejects(decryptHistoryArchive(encrypted.slice(0, -1), password), /格式无效/);
  const headerSize = 36;
  const cipherChunkSize = 1024 * 1024 + 16;
  const second = headerSize + cipherChunkSize;
  const third = second + cipherChunkSize;
  const rearranged = new Blob([encrypted.slice(0, headerSize), encrypted.slice(second, third),
    encrypted.slice(headerSize, second), encrypted.slice(third)]);
  await assert.rejects(decryptHistoryArchive(rearranged, password), /加密文件已损坏/);
});
