import assert from 'node:assert/strict';
import test from 'node:test';
import {createZip, createZipParts, crc32} from './zip-store.mjs';

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const UTF8_FLAG = 0x0800;

function readUint16(view, offset) {
  return view.getUint16(offset, true);
}

function readUint32(view, offset) {
  return view.getUint32(offset, true);
}

async function readArchive(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endOffset = bytes.length - 22;
  assert.equal(readUint32(view, endOffset), END_OF_CENTRAL_DIRECTORY);
  assert.equal(readUint16(view, endOffset + 20), 0);

  const entryCount = readUint16(view, endOffset + 10);
  assert.equal(readUint16(view, endOffset + 8), entryCount);
  const centralDirectoryBytes = readUint32(view, endOffset + 12);
  const centralDirectoryOffset = readUint32(view, endOffset + 16);
  assert.equal(centralDirectoryOffset + centralDirectoryBytes, endOffset);

  const decoder = new TextDecoder();
  const entries = [];
  let centralOffset = centralDirectoryOffset;
  let expectedLocalOffset = 0;
  for (let index = 0; index < entryCount; index += 1) {
    assert.equal(readUint32(view, centralOffset), CENTRAL_DIRECTORY_HEADER);
    const flags = readUint16(view, centralOffset + 8);
    const method = readUint16(view, centralOffset + 10);
    const crc = readUint32(view, centralOffset + 16);
    const compressedSize = readUint32(view, centralOffset + 20);
    const uncompressedSize = readUint32(view, centralOffset + 24);
    const nameLength = readUint16(view, centralOffset + 28);
    const extraLength = readUint16(view, centralOffset + 30);
    const commentLength = readUint16(view, centralOffset + 32);
    const localOffset = readUint32(view, centralOffset + 42);
    const nameBytes = bytes.slice(centralOffset + 46, centralOffset + 46 + nameLength);
    const name = decoder.decode(nameBytes);

    assert.equal(flags, UTF8_FLAG);
    assert.equal(method, 0);
    assert.equal(compressedSize, uncompressedSize);
    assert.equal(localOffset, expectedLocalOffset);
    assert.equal(readUint32(view, localOffset), LOCAL_FILE_HEADER);
    assert.equal(readUint16(view, localOffset + 6), flags);
    assert.equal(readUint16(view, localOffset + 8), method);
    assert.equal(readUint32(view, localOffset + 14), crc);
    assert.equal(readUint32(view, localOffset + 18), compressedSize);
    assert.equal(readUint32(view, localOffset + 22), uncompressedSize);

    const localNameLength = readUint16(view, localOffset + 26);
    const localExtraLength = readUint16(view, localOffset + 28);
    assert.equal(localNameLength, nameLength);
    assert.equal(decoder.decode(bytes.slice(localOffset + 30, localOffset + 30 + localNameLength)), name);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const contents = bytes.slice(dataOffset, dataOffset + uncompressedSize);
    assert.equal(await crc32(new Blob([contents])), crc);

    entries.push({name, contents, crc, flags, localOffset});
    expectedLocalOffset = dataOffset + uncompressedSize;
    centralOffset += 46 + nameLength + extraLength + commentLength;
  }

  assert.equal(centralOffset, centralDirectoryOffset + centralDirectoryBytes);
  assert.equal(expectedLocalOffset, centralDirectoryOffset);
  return entries;
}

function entry(name, contents, date = new Date(2026, 11, 4, 15, 27, 38)) {
  const bytes = Array.isArray(contents) ? Uint8Array.from(contents) : contents;
  return {name, blob: new Blob([bytes]), date};
}

async function collectParts(entries, options) {
  const parts = [];
  for await (const part of createZipParts(entries, options)) parts.push(part);
  return parts;
}

test('crc32 matches IEEE reference vectors', async () => {
  assert.equal(await crc32(new Blob(['123456789'])), 0xcbf43926);
  assert.equal(await crc32(new Blob([])), 0);
});

test('createZip writes stored UTF-8 names, sizes, offsets and CRC values', async () => {
  const inputs = [
    entry('月光 花园.png', Uint8Array.from([0, 1, 2, 255])),
    entry('image with spaces.webp', Uint8Array.from([10, 20, 30, 40, 50])),
  ];
  const archive = await createZip(inputs);
  assert.equal(archive.type, 'application/zip');

  const output = await readArchive(archive);
  assert.equal(output.length, 2);
  assert.deepEqual(output.map(item => item.name), inputs.map(item => item.name));
  assert.deepEqual(output.map(item => [...item.contents]), [[0, 1, 2, 255], [10, 20, 30, 40, 50]]);
  assert.ok(output.every(item => item.flags & UTF8_FLAG));

  const bytes = new Uint8Array(await archive.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dosDate = readUint16(view, 12);
  const dosTime = readUint16(view, 10);
  assert.equal((dosDate >> 9) + 1980, 2026);
  assert.equal((dosDate >> 5) & 0x0f, 12);
  assert.equal(dosDate & 0x1f, 4);
  assert.equal((dosTime >> 11) & 0x1f, 15);
  assert.equal((dosTime >> 5) & 0x3f, 27);
  assert.equal((dosTime & 0x1f) * 2, 38);
});

test('createZip clamps dates before 1980 to local midnight on January 1, 1980', async () => {
  const archive = await createZip([entry('old.bin', [7], new Date(1970, 5, 20, 18, 45, 59))]);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const time = readUint16(view, 10);
  const date = readUint16(view, 12);

  assert.equal((date >> 9) + 1980, 1980);
  assert.equal((date >> 5) & 0x0f, 1);
  assert.equal(date & 0x1f, 1);
  assert.equal(time, 0);
});

test('empty input rejects', async () => {
  await assert.rejects(async () => {
    for await (const _part of createZipParts([])) {}
  }, /empty ZIP archive/i);
});

test('createZipParts splits at injected archive size limits without losing entries', async () => {
  const inputs = [
    entry('frame-1.bin', [1, 2, 3, 4]),
    entry('frame-2.bin', [5, 6, 7, 8]),
    entry('frame-3.bin', [9, 10, 11, 12]),
  ];
  const parts = await collectParts(inputs, {maxBytes: 160});
  assert.equal(parts.length, 3);

  const output = [];
  for (let index = 0; index < parts.length; index += 1) {
    assert.equal(parts[index].part, index + 1);
    assert.equal(parts[index].entryCount, 1);
    output.push(...await readArchive(parts[index].blob));
  }
  assert.deepEqual(output.map(item => item.name), inputs.map(item => item.name));
  assert.deepEqual(output.map(item => [...item.contents]), [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]);
});

test('oversized entries can be skipped and reported', async () => {
  const skippedNames = [];
  const parts = await collectParts([entry('too-large.bin', [1, 2, 3])], {
    maxBytes: 100,
    onOversize(skipped) {
      skippedNames.push(skipped.name);
    },
  });
  assert.equal(parts.length, 0);
  assert.deepEqual(skippedNames, ['too-large.bin']);
});

test('read errors skip only failed entries before writing headers', async () => {
  class UnreadableBlob extends Blob {
    stream() {
      return new ReadableStream({
        start(controller) {
          controller.error(new Error('image bytes unavailable'));
        },
      });
    }
  }

  const failures = [];
  const inputs = [
    entry('before.bin', [1, 2]),
    {name: 'unreadable.bin', blob: new UnreadableBlob([]), date: new Date(2026, 11, 4)},
    entry('after.bin', [3, 4]),
  ];
  const parts = await collectParts(inputs, {
    onReadError(failedEntry, error) {
      failures.push(`${failedEntry.name}:${error.message}`);
    },
  });

  assert.deepEqual(failures, ['unreadable.bin:image bytes unavailable']);
  assert.equal(parts.length, 1);
  const output = await readArchive(parts[0].blob);
  assert.deepEqual(output.map(item => item.name), ['before.bin', 'after.bin']);
});

test('abort during progress callback rejects before yielding an archive', async () => {
  const controller = new AbortController();
  const yieldedParts = [];
  await assert.rejects(async () => {
    for await (const part of createZipParts([entry('one.bin', [1, 2, 3])], {
      signal: controller.signal,
      onStored() {
        controller.abort();
      },
    })) {
      yieldedParts.push(part);
    }
  }, {name: 'AbortError'});
  assert.equal(yieldedParts.length, 0);
});
