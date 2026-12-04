import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import test from 'node:test';
import {readNovelAIImages} from './novelai-response.mjs';

const encoder = new TextEncoder();
const pngSignature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function joinBytes(parts) {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function pngBytes(length = 8) {
  const output = new Uint8Array(length);
  output.set(pngSignature);
  for (let index = pngSignature.length; index < output.length; index++) output[index] = index % 7;
  return output;
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return (value ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const localParts = [];
  const directoryParts = [];
  let localOffset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const image = file.bytes;
    const method = file.method ?? 0;
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(image)) : image;
    const checksum = crc32(image);
    const flags = 0x0800;
    const local = new Uint8Array(30 + name.length + compressed.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, flags, true);
    localView.setUint16(8, method, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, compressed.length, true);
    localView.setUint32(22, image.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(compressed, 30 + name.length);
    localParts.push(local);

    const directory = new Uint8Array(46 + name.length);
    const directoryView = new DataView(directory.buffer);
    directoryView.setUint32(0, 0x02014b50, true);
    directoryView.setUint16(4, 20, true);
    directoryView.setUint16(6, 20, true);
    directoryView.setUint16(8, flags, true);
    directoryView.setUint16(10, method, true);
    directoryView.setUint32(16, checksum, true);
    directoryView.setUint32(20, compressed.length, true);
    directoryView.setUint32(24, image.length, true);
    directoryView.setUint16(28, name.length, true);
    directoryView.setUint32(42, localOffset, true);
    directory.set(name, 46);
    directoryParts.push(directory);
    localOffset += local.length;
  }

  const localData = joinBytes(localParts);
  const directory = joinBytes(directoryParts);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, directory.length, true);
  endView.setUint32(16, localData.length, true);
  return joinBytes([localData, directory, end]);
}

test('reads ZIP responses with stored images and sorts by image index', async () => {
  const first = pngBytes(12);
  const second = pngBytes(16);
  const archive = makeZip([
    {name: 'image_1.png', bytes: second},
    {name: 'image_0.png', bytes: first},
  ]);

  const images = await readNovelAIImages(new Blob([archive]));

  assert.equal(images.length, 2);
  assert.equal(images[0].mimeType, 'image/png');
  assert.deepEqual(new Uint8Array(await images[0].blob.arrayBuffer()), first);
  assert.deepEqual(new Uint8Array(await images[1].blob.arrayBuffer()), second);
});

test('reads deflate ZIP images and verifies image signatures', async () => {
  const image = pngBytes(2048);
  const archive = makeZip([{name: 'image_0.png', bytes: image, method: 8}]);

  const images = await readNovelAIImages(archive);

  assert.equal(images.length, 1);
  assert.equal(images[0].blob.type, 'image/png');
  assert.deepEqual(new Uint8Array(await images[0].blob.arrayBuffer()), image);
});

test('reads bare PNG, JPEG and WebP responses by magic bytes', async () => {
  const formats = [
    {bytes: pngBytes(), mimeType: 'image/png'},
    {bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0x00]), mimeType: 'image/jpeg'},
    {bytes: Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]), mimeType: 'image/webp'},
  ];

  for (const format of formats) {
    const images = await readNovelAIImages(new Response(new Blob([format.bytes])));
    assert.equal(images.length, 1);
    assert.equal(images[0].mimeType, format.mimeType);
    assert.equal(images[0].blob.type, format.mimeType);
  }
});

test('rejects archives with too many entries', async () => {
  const files = Array.from({length: 5}, (_, index) => ({name: `image_${index}.png`, bytes: pngBytes()}));
  await assert.rejects(readNovelAIImages(makeZip(files)), /too many or invalid entries/);
});

test('rejects ZIP entries and expanded image totals over configured bounds', async () => {
  const repeatedImage = new Uint8Array(2048);
  repeatedImage.set(pngSignature);
  const archive = makeZip([
    {name: 'image_0.png', bytes: repeatedImage, method: 8},
    {name: 'image_1.png', bytes: repeatedImage, method: 8},
  ]);

  await assert.rejects(readNovelAIImages(archive, {maxEntryBytes: 1024}), /entry exceeds the size limit/);
  await assert.rejects(readNovelAIImages(archive, {maxTotalBytes: 1024}), /total size limit/);
});

test('rejects oversized streamed bodies and unknown response formats', async () => {
  const image = pngBytes(32);
  const oversizedResponse = new Response(image, {headers: {'content-length': '1024'}});
  await assert.rejects(readNovelAIImages(oversizedResponse, {maxTotalBytes: 64}), /response exceeds the size limit/);
  await assert.rejects(readNovelAIImages(new Blob([encoder.encode('not an image')])), /neither a ZIP archive nor a supported image/);
});

test('aborts and releases a pending response body read', async () => {
  let markReadStarted;
  let finishPendingPull;
  let cancelled = false;
  const readStarted = new Promise(resolve => { markReadStarted = resolve; });
  const body = new ReadableStream({
    pull(controller) {
      markReadStarted();
      controller.enqueue(Uint8Array.of(0x50));
      return new Promise(resolve => { finishPendingPull = resolve; });
    },
    cancel() {
      cancelled = true;
      finishPendingPull?.();
    },
  });
  const response = {
    ok: true,
    headers: {get: () => null},
    body,
    arrayBuffer() {
      throw new Error('The stream path should be used.');
    },
  };
  const controller = new AbortController();
  const pending = readNovelAIImages(response, {signal: controller.signal});
  await readStarted;
  controller.abort();

  await assert.rejects(pending, error => error?.name === 'AbortError');
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});
