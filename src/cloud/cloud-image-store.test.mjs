import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {createCloudImageStore, createTrackedCloudImageStore, importCloudGalleryKey,
  validateCloudGalleryAuthorization} from './cloud-image-store.mjs';
import {imageJobResultId} from '../images/image-jobs.mjs';

const auth = {token: 'image-token', expires: 8.64e15};
const password = 'independent image password';
const record = {id: 'batch-123', model: 'model-test', provider: 'custom', language: 'en', seed: 'seed',
  prompt: 'Private character prompt', time: Date.parse('2026-11-25T00:00:00Z'), apiKey: 'not-history-data',
  metrics: {elapsed: 50, tokens: {total: 10, credential: 'filter-me'}}};
const thumbnail = new Blob(['small thumbnail'], {type: 'image/webp'});
const preview = new Blob(['larger preview image'], {type: 'image/jpeg'});
const original = new Blob(['original image contents'], {type: 'image/svg+xml'});
const renditions = [{thumbnail, preview, original}];

test('a non-extractable PBKDF2 base key shares encrypted gallery data with passphrase stores', async t => {
  const {send} = fakeDrive(t);
  const baseKey = await importCloudGalleryKey(password);
  assert.equal(baseKey.extractable, false);
  assert.equal(baseKey.algorithm.name, 'PBKDF2');

  const passphraseStore = createCloudImageStore(auth, password, {send});
  const keyStore = createCloudImageStore(auth, baseKey, {send});
  await passphraseStore.putBatch(record, renditions);
  assert.equal(await keyStore.probePassword(), 'verified');
  const keyRecord = {...record, id: 'batch-from-base-key'};
  await keyStore.putBatch(keyRecord, renditions);

  const {records, skipped} = await passphraseStore.listBatches();
  assert.equal(skipped, 0);
  assert.deepEqual(records.map(item => item.id).sort(), [record.id, keyRecord.id].sort());
});

test('cloud image store keeps existing invalid passphrase rejection', () => {
  assert.throws(() => createCloudImageStore(auth, ''));
  assert.throws(() => createCloudImageStore(auth, 'x'.repeat(1025)));
  assert.throws(() => createCloudImageStore(auth, {type: 'secret', algorithm: {name: 'PBKDF2'},
    extractable: false, usages: ['deriveKey']}));
});

function renditionWithPreview(contents, originalContents = 'original image contents') {
  return {thumbnail, preview: new Blob([contents], {type: 'image/jpeg'}),
    original: new Blob([originalContents], {type: original.type})};
}

function mediaReadCount(events, id) {
  return events.filter(([action, fileId]) => action === 'media' && fileId === id).length;
}

async function readMultipart(request) {
  const delimiter = Buffer.from('\r\n--' + request.headers['Content-Type'].match(/boundary=(.+)$/)[1]);
  const breakBetweenHeadersAndBody = Buffer.from('\r\n\r\n');
  const body = Buffer.from(await request.body.arrayBuffer());
  const metadataStart = body.indexOf(breakBetweenHeadersAndBody) + breakBetweenHeadersAndBody.length;
  const metadataEnd = body.indexOf(delimiter, metadataStart);
  const mediaStart = body.indexOf(breakBetweenHeadersAndBody, metadataEnd) + breakBetweenHeadersAndBody.length;
  const mediaEnd = body.lastIndexOf(delimiter);
  return {metadata: JSON.parse(body.subarray(metadataStart, metadataEnd).toString('utf8')), bytes: body.subarray(mediaStart, mediaEnd)};
}

function installNoMarkerDatabase(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: {databases: async () => []},
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
}

function installMarkerDatabase(t, readMarker) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const database = {
    close() {},
    transaction(name, mode) {
      assert.equal(name, 'deletions');
      assert.equal(mode, 'readonly');
      const transaction = {};
      transaction.objectStore = storeName => {
        assert.equal(storeName, 'deletions');
        return {
          get(id) {
            const request = {};
            queueMicrotask(() => {
              request.result = readMarker(id) ?? undefined;
              request.onsuccess?.();
              transaction.oncomplete?.();
            });
            return request;
          },
        };
      };
      return transaction;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: {
      databases: async () => [{name: 'moonlight-image-deletions'}],
      open(name) {
        assert.equal(name, 'moonlight-image-deletions');
        const request = {};
        queueMicrotask(() => {
          request.result = database;
          request.onsuccess?.();
        });
        return request;
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
}

function fakeDrive(t, {checksum = 'immediate', manifestResponseLost = false, maxFilesPerPage = 100, readMarker} = {}) {
  if (readMarker) installMarkerDatabase(t, readMarker);
  else installNoMarkerDatabase(t);
  const files = new Map();
  const events = [];
  const send = async (href, request) => {
    const url = new URL(href);
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(request.headers.Authorization, 'Bearer image-token');
    assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit');
    if (request.method === 'POST') {
      const {metadata, bytes} = await readMultipart(request);
      assert.deepEqual(metadata.parents, ['appDataFolder']);
      assert.equal(metadata.mimeType, 'application/octet-stream');
      const kind = metadata.appProperties.moonlightImageManifest === '1' ? 'manifest' : 'rendition';
      assert.deepEqual(Object.keys(metadata.appProperties), [kind === 'manifest' ? 'moonlightImageManifest' : 'moonlightImageRendition']);
      assert(!JSON.stringify(metadata).includes(record.prompt));
      assert.equal(bytes.subarray(0, 8).toString('utf8'), 'MLCIMG01');
      assert(!bytes.includes(Buffer.from(record.prompt)));
      const id = `file-${files.size + 1}`;
      const sha256Checksum = createHash('sha256').update(bytes).digest('hex');
      const saved = {id, name: metadata.name, size: String(bytes.length), createdTime: new Date(Date.now()).toISOString(), sha256Checksum};
      files.set(id, {saved, kind, bytes});
      events.push(['create', id, kind]);
      if (kind === 'manifest' && manifestResponseLost) throw new TypeError('simulated dropped manifest response');
      if (kind === 'rendition') assert.match(url.searchParams.get('fields'), /sha256Checksum/);
      return Response.json({...saved, sha256Checksum: checksum === 'immediate' ? sha256Checksum
        : checksum === 'wrong' ? '0'.repeat(64) : undefined});
    }
    if (url.pathname === '/drive/v3/files') {
      assert.equal(url.searchParams.get('spaces'), 'appDataFolder');
      assert.match(url.searchParams.get('q'), /moonlightImageManifest/);
      assert.equal(url.searchParams.get('orderBy'), 'name desc');
      const requested = Number(url.searchParams.get('pageSize'));
      const offset = Number(url.searchParams.get('pageToken') || 0);
      const candidates = [...files.values()].filter(file => file.kind === 'manifest').map(file => file.saved)
        .sort((a, b) => a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
      const end = Math.min(offset + requested, offset + maxFilesPerPage, candidates.length);
      events.push(['list', requested, offset]);
      return Response.json({files: candidates.slice(offset, end), nextPageToken: end < candidates.length ? String(end) : undefined});
    }
    const id = url.pathname.split('/').at(-1);
    const file = files.get(id);
    if (!file) return new Response(null, {status: 404});
    if (request.method === 'DELETE') {
      events.push(['delete', id]);
      files.delete(id);
      return new Response(null, {status: 204});
    }
    if (url.searchParams.get('alt') === 'media') {
      events.push(['media', id, file.kind]);
      return new Response(file.bytes);
    }
    assert.equal(url.searchParams.get('fields'), 'id,size,sha256Checksum');
    events.push(['verify', id]);
    return Response.json({...file.saved, sha256Checksum: checksum === 'missing' ? undefined : file.saved.sha256Checksum});
  };
  return {send, files, events};
}

test('a deletion marker added during rendition upload skips manifest publication', async t => {
  let marker;
  const {send: transport, events} = fakeDrive(t, {readMarker: id => id === record.id ? marker : null});
  const send = async (href, request) => {
    const response = await transport(href, request);
    if (events.length === 1) marker = {id: record.id, deletedAt: 10};
    return response;
  };
  const client = createCloudImageStore(auth, password, {send, now: () => record.time});

  assert.deepEqual(await client.putBatch(record, renditions), {skipped: true});
  assert.deepEqual(events.map(([action, , kind]) => [action, kind]),
    [['create', 'rendition'], ['create', 'rendition'], ['create', 'rendition']]);
});

test('writes separately encrypted image tiers and publishes the manifest without retrieving originals', async t => {
  const {send, events, files} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send, now: () => record.time});
  const cloud = await client.putBatch(record, renditions);
  assert.equal(cloud.version, 1);
  assert.equal(cloud.manifestId, 'file-4');
  assert.match(files.get(cloud.manifestId).saved.name, /^moonlight-2026-11-25T00-00-00-000Z-/);
  assert.equal(cloud.batchId, record.id);
  const [image] = cloud.renditions;
  assert.deepEqual([image.thumbnail, image.preview, image.original], ['file-1', 'file-2', 'file-3']);
  assert.notDeepEqual(files.get(image.thumbnail).bytes.subarray(24, 36), files.get(image.preview).bytes.subarray(24, 36));
  assert.deepEqual(events.map(([operation, id, kind]) => [operation, kind]), [
    ['create', 'rendition'], ['create', 'rendition'], ['create', 'rendition'], ['create', 'manifest'],
  ]);

  const nextDevice = createCloudImageStore(auth, password, {send});
  const {records, skipped} = await nextDevice.listBatches();
  assert.equal(skipped, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].prompt, record.prompt);
  assert.equal(records[0].id, record.id);
  assert.equal(records[0].size, original.size);
  assert.equal(records[0].metrics.tokens.total, 10);
  assert(!Object.hasOwn(records[0], 'apiKey'));
  assert(!Object.hasOwn(records[0].metrics.tokens, 'credential'));
  assert(!Object.hasOwn(records[0], 'images'));
  assert.deepEqual(events.filter(event => event[0] === 'media'), [['media', cloud.manifestId, 'manifest']]);

  for (const [tier, expected] of Object.entries(renditions[0])) {
    const downloaded = await nextDevice.getImage(records[0].cloud, 0, tier);
    assert.equal(downloaded.type, expected.type);
    assert.equal(await downloaded.text(), await expected.text());
  }
  files.get(image.thumbnail).bytes[files.get(image.thumbnail).bytes.length - 1] ^= 1;
  await assert.rejects(nextDevice.getImage(cloud, 0, 'thumbnail'), /完整性校验/);
});

test('cloud manifests preserve valid processing metadata and ignore invalid or absent values', async t => {
  const {send} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  const processing = {kind: 'denoise', preset: 'strong', ratio: 0.8, lambda: 0.002,
    source: {id: 'source-record', frameIndex: 1}};
  await client.putBatch({...record, id: 'denoise-valid', processing}, renditions);
  await client.putBatch({...record, id: 'denoise-invalid', processing: {...processing, ratio: 1.1}}, renditions);
  await client.putBatch({...record, id: 'denoise-old'}, renditions);

  const {records, skipped} = await client.listBatches();
  assert.equal(skipped, 0);
  const byId = new Map(records.map(item => [item.id, item]));
  assert.deepEqual(byId.get('denoise-valid').processing, processing);
  assert.equal(Object.hasOwn(byId.get('denoise-invalid'), 'processing'), false);
  assert.equal(Object.hasOwn(byId.get('denoise-old'), 'processing'), false);
});

test('persists original pixel dimensions on uploaded rendition items', async t => {
  const {send} = fakeDrive(t);
  const images = [{...renditions[0], width: 1024, height: 1536}];
  const client = createCloudImageStore(auth, password, {send});

  const cloud = await client.putBatch(record, images);
  const {records, skipped} = await createCloudImageStore(auth, password, {send}).listBatches();

  assert.equal(skipped, 0);
  assert.deepEqual([cloud.renditions[0].width, cloud.renditions[0].height], [1024, 1536]);
  assert.deepEqual([records[0].cloud.renditions[0].width, records[0].cloud.renditions[0].height], [1024, 1536]);
});

test('accepts rendition items without original pixel dimensions', async t => {
  const {send} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});

  const cloud = await client.putBatch(record, renditions);
  const {records, skipped} = await createCloudImageStore(auth, password, {send}).listBatches();

  assert.equal(skipped, 0);
  assert.equal(records.length, 1);
  assert.equal(Object.hasOwn(cloud.renditions[0], 'width'), false);
  assert.equal(Object.hasOwn(cloud.renditions[0], 'height'), false);
  assert.equal(Object.hasOwn(records[0].cloud.renditions[0], 'width'), false);
  assert.equal(Object.hasOwn(records[0].cloud.renditions[0], 'height'), false);
});

test('drops out-of-range rendition dimensions while loading the manifest', async t => {
  const {send} = fakeDrive(t);
  const images = [{...renditions[0], width: 65_536, height: 1536}];
  const client = createCloudImageStore(auth, password, {send});

  const cloud = await client.putBatch(record, images);
  const {records, skipped} = await createCloudImageStore(auth, password, {send}).listBatches();

  assert.deepEqual([cloud.renditions[0].width, cloud.renditions[0].height], [65_536, 1536]);
  assert.equal(skipped, 0);
  assert.equal(records.length, 1);
  assert.equal(Object.hasOwn(records[0].cloud.renditions[0], 'width'), false);
  assert.equal(Object.hasOwn(records[0].cloud.renditions[0], 'height'), false);
});

test('accepts a generated image-job result ID as the gallery batch ID', async t => {
  const {send} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  const batchId = imageJobResultId({id: 'job:with:separators', attempts: 2});

  const cloud = await client.putBatch({...record, id: batchId}, renditions);

  assert.equal(cloud.batchId, batchId);
});

test('a later full manifest sorts ahead of an earlier partial manifest for the same batch', async t => {
  const {send} = fakeDrive(t, {maxFilesPerPage: 1});
  const client = createCloudImageStore(auth, password, {send, now: () => record.time + 1000});
  await client.putBatch({...record, imageIndices: [0]}, renditions);
  await client.putBatch({...record, imageIndices: [0, 1]}, [...renditions, ...renditions]);

  const {records, skipped} = await createCloudImageStore(auth, password, {send}).listBatches({limit: 1});

  assert.equal(skipped, 0);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].imageIndices, [0, 1]);
  assert.equal(records[0].time, record.time);
  assert.equal(records[0].cloud.renditions.length, 2);
});

test('encrypted cloud manifests preserve cast ownership and original image indices', async t => {
  const {send} = fakeDrive(t);
  const owner = {...record, castNo: 'A42·2', castId: 'cast-42', castSnapshot: {
    id: 'cast-42', seed: 'A42', time: 4, selection: {hair: 'Silver braid'},
  }, imageIndices: [2]};
  const client = createCloudImageStore(auth, password, {send});
  await client.putBatch(owner, renditions);
  const {records, skipped} = await createCloudImageStore(auth, password, {send}).listBatches();

  assert.equal(skipped, 0);
  assert.equal(records[0].castId, 'cast-42');
  assert.equal(records[0].castNo, 'A42·2');
  assert.equal(records[0].castSnapshot.seed, 'A42');
  assert.deepEqual(records[0].castSnapshot.selection, {hair: 'Silver braid'});
  assert.deepEqual(records[0].imageIndices, [2]);
});

test('encrypted cloud manifests preserve Japanese generation language', async t => {
  const {send} = fakeDrive(t);
  const japanese = {...record, language: 'ja', prompt: '月明かりの庭'};
  const client = createCloudImageStore(auth, password, {send});
  await client.putBatch(japanese, renditions);
  const {records, skipped} = await createCloudImageStore(auth, password, {send}).listBatches();

  assert.equal(skipped, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].language, 'ja');
  assert.equal(records[0].prompt, japanese.prompt);
});

test('verifies the exact large original SHA-256 through a metadata-only fallback', async t => {
  const {send, events} = fakeDrive(t, {checksum: 'later'});
  const client = createCloudImageStore(auth, password, {send});
  const image = new Blob([new Uint8Array(1024 * 1024 + 73), 'nonaligned bytes'], {type: 'image/png'});
  const cloud = await client.putBatch(record, [{thumbnail, preview, original: image}]);
  assert.deepEqual(events.filter(event => event[0] !== 'create'), [['verify', cloud.renditions[0].original]]);
  assert.equal(cloud.renditions[0].bytes, image.size);
});

test('checksum mismatch or absence cleans only newly created uncommitted rendition files', async t => {
  for (const checksum of ['wrong', 'missing']) {
    const {send, events, files} = fakeDrive(t, {checksum});
    files.set('previous', {kind: 'backup', saved: {id: 'previous'}, bytes: Buffer.from('previous encrypted backup')});
    const client = createCloudImageStore(auth, password, {send});
    await assert.rejects(client.putBatch(record, renditions), /保留本地原图/);
    assert.deepEqual([...files.keys()], ['previous']);
    assert.deepEqual(events.filter(event => event[0] === 'delete').map(event => event[1]), ['file-2', 'file-3', 'file-4']);
    assert(!events.some(event => event[2] === 'manifest' || event[0] === 'media'));
  }
});

test('after manifest publication is attempted, unresolved network outcomes do not delete possibly committed media', async t => {
  const {send, events} = fakeDrive(t, {manifestResponseLost: true});
  const client = createCloudImageStore(auth, password, {send});
  await assert.rejects(client.putBatch(record, renditions), /无法连接 Google Drive/);
  assert(!events.some(event => event[0] === 'delete'));
  assert.equal((await client.listBatches()).records.length, 1);
  const wrong = createCloudImageStore(auth, 'incorrect-password', {send});
  assert.deepEqual(await wrong.listBatches(), {records: [], skipped: 1});
});

test('polling caches authenticated manifests, evicts absent IDs, and rechecks failed reads', async t => {
  const {send, files, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  const {manifestId} = await client.putBatch(record, renditions);
  const manifest = files.get(manifestId);
  const reads = () => events.filter(([operation, id]) => operation === 'media' && id === manifestId).length;

  assert.equal((await client.listBatches()).records.length, 1);
  assert.equal((await client.listBatches()).records.length, 1);
  assert.equal(reads(), 1);

  files.delete(manifestId);
  assert.deepEqual(await client.listBatches(), {records: [], skipped: 0});
  files.set(manifestId, {...manifest, bytes: Buffer.from(manifest.bytes)});
  files.get(manifestId).bytes[manifest.bytes.length - 1] ^= 1;
  assert.deepEqual(await client.listBatches(), {records: [], skipped: 1});
  assert.equal(reads(), 2);

  files.set(manifestId, manifest);
  assert.equal((await client.listBatches()).records.length, 1);
  assert.equal(reads(), 3);
});

test('bounded manifest listing follows generation time even when older images were uploaded later', async t => {
  const {send, files, events} = fakeDrive(t, {maxFilesPerPage: 2});
  const client = createCloudImageStore(auth, password, {send});
  const uploaded = [];
  for (const [order, index] of [4, 2, 0, 3, 1].entries()) {
    const time = record.time + index * 1000;
    const cloud = await client.putBatch({...record, id: `batch-${index}`, time}, renditions);
    files.get(cloud.manifestId).saved.createdTime = new Date(record.time + 1000 * (10 + order)).toISOString();
    uploaded[index] = cloud.manifestId;
  }
  uploaded.reverse();
  const otherDevice = createCloudImageStore(auth, password, {send});
  assert.deepEqual(await otherDevice.listBatches({limit: 0}), {records: [], skipped: 0});
  assert(!events.some(([operation]) => operation === 'list'));

  const listing = await otherDevice.listBatches({limit: 3});
  assert.deepEqual(listing.records.map(item => item.id), ['batch-4', 'batch-3', 'batch-2']);
  assert.deepEqual(events.filter(([operation]) => operation === 'list'), [['list', 3, 0], ['list', 1, 2]]);
  assert.deepEqual(events.filter(([operation]) => operation === 'media').map(([, id]) => id), uploaded.slice(0, 3));

  const incorrect = createCloudImageStore(auth, 'wrong passphrase', {send});
  const beforeWrong = events.length;
  assert.equal(await incorrect.probePassword(), 'invalid');
  assert.deepEqual(events.slice(beforeWrong).filter(([operation]) => operation === 'media').map(([, id]) => id), uploaded.slice(0, 3));

  const unlocked = createCloudImageStore(auth, password, {send});
  const beforeCorrect = events.length;
  assert.equal(await unlocked.probePassword(), 'verified');
  assert.deepEqual(events.slice(beforeCorrect).filter(([operation]) => operation === 'media').map(([, id]) => id), uploaded.slice(0, 1));
  const beforeRestore = events.length;
  await unlocked.listBatches({limit: 1});
  assert.deepEqual(events.slice(beforeRestore), [['list', 1, 0]]);
});

test('encrypted manifests with older upload-time filenames can still unlock and restore', async t => {
  const {send, files} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  const {manifestId} = await client.putBatch(record, renditions);
  files.get(manifestId).saved.name = 'moonlight-2026-12-01T00-00-00-000Z-legacy.moonlight-image-manifest.enc';
  const otherDevice = createCloudImageStore(auth, password, {send});
  assert.equal(await otherDevice.probePassword(), 'verified');
  const {records, skipped} = await otherDevice.listBatches({limit: 1});
  assert.equal(skipped, 0);
  assert.equal(records[0].time, record.time);
  assert.equal(records[0].cloud.manifestId, manifestId);
});

test('unlock probe distinguishes an empty vault from unreadable manifest metadata', async t => {
  const {send, files, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  assert.equal(await client.probePassword(), 'empty');
  files.set('empty-manifest', {kind: 'manifest', saved: {id: 'empty-manifest', name: 'cloud.moonlight-image-manifest.enc',
    createdTime: new Date(record.time).toISOString(), size: '0'}});
  assert.equal(await client.probePassword(), 'invalid');
  assert.deepEqual(events, [['list', 3, 0], ['list', 3, 0]]);
});

test('caches verified preview blobs by rendition ID and digest', async t => {
  const {send, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  const cloud = await client.putBatch(record, renditions);
  const id = cloud.renditions[0].preview;

  const first = await client.getImage(cloud, 0, 'preview');
  const second = await client.getImage(cloud, 0, 'preview');

  assert.equal(first.type, preview.type);
  assert.equal(second.type, preview.type);
  assert.equal(await first.text(), await preview.text());
  assert.equal(await second.text(), await preview.text());
  assert.equal(mediaReadCount(events, id), 1);

  const item = cloud.renditions[0];
  const invalidManifest = {...cloud, renditions: [{...item, details: {
    ...item.details, preview: {...item.details.preview, digest: 'invalid'},
  }}]};
  await assert.rejects(client.getImage(invalidManifest, 0, 'preview'));
  assert.equal(mediaReadCount(events, id), 1);

  const changedDigest = {...cloud, renditions: [{...item, details: {
    ...item.details, preview: {...item.details.preview, digest: '0'.repeat(64)},
  }}]};
  await assert.rejects(client.getImage(changedDigest, 0, 'preview'));
  assert.equal(mediaReadCount(events, id), 2);
  await client.getImage(cloud, 0, 'preview');
  assert.equal(mediaReadCount(events, id), 2);
});

test('caches preview and original independently and downloads thumbnails each time', async t => {
  const {send, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send, imageCacheBytes: {
    preview: preview.size, original: original.size,
  }});
  const cloud = await client.putBatch(record, renditions);
  const item = cloud.renditions[0];

  const previewImage = await client.getImage(cloud, 0, 'preview');
  const originalImage = await client.getImage(cloud, 0, 'original');
  const secondPreviewImage = await client.getImage(cloud, 0, 'preview');
  const secondOriginalImage = await client.getImage(cloud, 0, 'original');
  const firstThumbnail = await client.getImage(cloud, 0, 'thumbnail');
  const secondThumbnail = await client.getImage(cloud, 0, 'thumbnail');

  assert.equal(previewImage.type, preview.type);
  assert.equal(await previewImage.text(), await preview.text());
  assert.equal(secondPreviewImage.type, preview.type);
  assert.equal(await secondPreviewImage.text(), await preview.text());
  assert.equal(originalImage.type, original.type);
  assert.equal(await originalImage.text(), await original.text());
  assert.equal(secondOriginalImage.type, original.type);
  assert.equal(await secondOriginalImage.text(), await original.text());
  assert.equal(await firstThumbnail.text(), await thumbnail.text());
  assert.equal(await secondThumbnail.text(), await thumbnail.text());
  assert.equal(mediaReadCount(events, item.preview), 1);
  assert.equal(mediaReadCount(events, item.original), 1);
  assert.equal(mediaReadCount(events, item.thumbnail), 2);
});

test('concurrent reads of one rendition share one download', async t => {
  const {send, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send});
  const cloud = await client.putBatch(record, renditions);
  const id = cloud.renditions[0].preview;

  const [first, second] = await Promise.all([
    client.getImage(cloud, 0, 'preview'),
    client.getImage(cloud, 0, 'preview'),
  ]);

  assert.equal(first.type, preview.type);
  assert.equal(second.type, preview.type);
  assert.equal(await first.text(), await preview.text());
  assert.equal(await second.text(), await preview.text());
  assert.equal(mediaReadCount(events, id), 1);
});

test('failed rendition reads are removed so the next read retries', async t => {
  const {send: transport, events} = fakeDrive(t);
  let previewId;
  let failNext = true;
  let attempts = 0;
  const send = async (href, request) => {
    const url = new URL(href);
    if (url.searchParams.get('alt') === 'media' && url.pathname.endsWith('/' + previewId)) {
      attempts++;
      if (failNext) {
        failNext = false;
        throw new TypeError('simulated rendition transport failure');
      }
    }
    return transport(href, request);
  };
  const client = createCloudImageStore(auth, password, {send});
  const cloud = await client.putBatch(record, renditions);
  previewId = cloud.renditions[0].preview;

  await assert.rejects(client.getImage(cloud, 0, 'preview'));
  const downloaded = await client.getImage(cloud, 0, 'preview');
  await client.getImage(cloud, 0, 'preview');

  assert.equal(downloaded.type, preview.type);
  assert.equal(await downloaded.text(), await preview.text());
  assert.equal(attempts, 2);
  assert.equal(mediaReadCount(events, previewId), 1);
});

test('preview cache evicts least recently used resolved blobs by byte budget', async t => {
  const {send, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send, imageCacheBytes: {preview: 8, original: 8}});
  const images = ['aaaa', 'bbbb', 'cccc'].map(contents => renditionWithPreview(contents, contents));
  const cloud = await client.putBatch({...record, id: 'batch-cache-lru'}, images);
  const previewIds = cloud.renditions.map(item => item.preview);
  const originalIds = cloud.renditions.map(item => item.original);

  for (const tier of ['preview', 'original']) {
    await client.getImage(cloud, 0, tier);
    await client.getImage(cloud, 1, tier);
    await client.getImage(cloud, 0, tier);
    await client.getImage(cloud, 2, tier);
    await client.getImage(cloud, 0, tier);
    await client.getImage(cloud, 1, tier);
  }

  for (const ids of [previewIds, originalIds]) {
    assert.equal(mediaReadCount(events, ids[0]), 1);
    assert.equal(mediaReadCount(events, ids[1]), 2);
    assert.equal(mediaReadCount(events, ids[2]), 1);
  }
});

test('preview larger than its cache budget is returned but downloaded again', async t => {
  const {send, events} = fakeDrive(t);
  const client = createCloudImageStore(auth, password, {send, imageCacheBytes: {preview: 8}});
  const image = renditionWithPreview('oversized');
  const cloud = await client.putBatch(record, [image]);
  const id = cloud.renditions[0].preview;

  const first = await client.getImage(cloud, 0, 'preview');
  const second = await client.getImage(cloud, 0, 'preview');

  assert.equal(first.type, image.preview.type);
  assert.equal(second.type, image.preview.type);
  assert.equal(await first.text(), await image.preview.text());
  assert.equal(await second.text(), await image.preview.text());
  assert.equal(mediaReadCount(events, id), 2);
});

test('a new store instance starts with an empty rendition cache', async t => {
  const {send, events} = fakeDrive(t);
  const firstStore = createCloudImageStore(auth, password, {send});
  const cloud = await firstStore.putBatch(record, renditions);
  const id = cloud.renditions[0].preview;

  await firstStore.getImage(cloud, 0, 'preview');
  await createCloudImageStore(auth, password, {send}).getImage(cloud, 0, 'preview');

  assert.equal(mediaReadCount(events, id), 2);
});

test('authorization validation probes candidate account with the active in-memory gallery key', async t => {
  const {send} = fakeDrive(t);
  const previousAuth = {...auth};
  const nextAuth = {...auth};
  const key = await importCloudGalleryKey(password);
  const activeStore = createTrackedCloudImageStore(previousAuth, key, {send});
  await activeStore.putBatch(record, renditions);
  let probedAuth;
  let probedKey;

  const status = await validateCloudGalleryAuthorization(previousAuth, nextAuth, {
    makeStore(auth, candidateKey) {
      probedAuth = auth;
      probedKey = candidateKey;
      return createCloudImageStore(auth, candidateKey, {send});
    },
  });

  assert.equal(status, 'valid');
  assert.ok(probedAuth === nextAuth, 'candidate probe must use renewed authorization');
  assert.ok(probedKey === key, 'candidate probe must reuse in-memory gallery key');
  assert.deepEqual((await activeStore.listBatches({limit: 1})).records.map(item => item.id), [record.id]);
});

test('authorization validation reads remembered gallery key only when requested', async () => {
  const previousAuth = {};
  const nextAuth = {};
  const key = await importCloudGalleryKey(password);
  let reads = 0;
  let probedKey;
  const keyStorage = {async read() { reads++; return key; }};
  const makeStore = (_auth, candidateKey) => {
    probedKey = candidateKey;
    return {async probePassword() { return 'empty'; }};
  };

  assert.equal(await validateCloudGalleryAuthorization(previousAuth, nextAuth, {
    keyStorage,
    makeStore,
  }), 'no-key');
  assert.equal(reads, 0);

  assert.equal(await validateCloudGalleryAuthorization(previousAuth, nextAuth, {
    remembered: true,
    keyStorage,
    makeStore,
  }), 'valid');
  assert.equal(reads, 1);
  assert.ok(probedKey === key, 'candidate probe must use remembered gallery key');
});

test('authorization validation returns invalid separately and propagates transient probe failures', async () => {
  const previousAuth = {};
  const nextAuth = {};
  const key = await importCloudGalleryKey(password);
  createTrackedCloudImageStore(previousAuth, key, {send: globalThis.fetch});

  assert.equal(await validateCloudGalleryAuthorization(previousAuth, nextAuth, {
    makeStore: () => ({async probePassword() { return 'invalid'; }}),
  }), 'invalid');

  const failure = new Error('temporary network failure');
  await assert.rejects(validateCloudGalleryAuthorization(previousAuth, nextAuth, {
    makeStore: () => ({async probePassword() { throw failure; }}),
  }), error => error === failure);
});
