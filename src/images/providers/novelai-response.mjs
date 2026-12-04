import {readResponseChunk, throwIfAborted} from '../image-stream.mjs';

const maximumResponseBytes = 64 * 1024 * 1024;
const maximumEntryBytes = 32 * 1024 * 1024;
const maximumEntries = 4;
const endOfCentralDirectorySignature = 0x06054b50;
const centralDirectorySignature = 0x02014b50;
const localFileSignature = 0x04034b50;

const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function boundedOption(value, fallback, maximum) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return fallback;
  return Math.min(number, maximum);
}

function assertRange(offset, length, limit, message) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
    || offset < 0 || length < 0 || offset + length > limit) {
    throw new Error(message);
  }
}

async function responseBytes(response, limit, signal) {
  if (response && typeof response.arrayBuffer === 'function') {
    throwIfAborted(signal);
    if (response.ok === false) {
      throw new Error('NovelAI image response failed with HTTP ' + String(response.status || 'error') + '.');
    }
    if (Number.isFinite(response.size) && response.size > limit) {
      throw new Error('NovelAI image response exceeds the size limit.');
    }
    const contentLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > limit) {
      throw new Error('NovelAI image response exceeds the size limit.');
    }
    const stream = response.body ?? response.stream?.();
    const reader = stream?.getReader?.();
    if (reader) {
      return readBoundedStream(reader, limit, 'NovelAI image response exceeds the size limit.', signal);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    throwIfAborted(signal);
    if (bytes.byteLength > limit) throw new Error('NovelAI image response exceeds the size limit.');
    return bytes;
  }

  if (response instanceof ArrayBuffer) {
    if (response.byteLength > limit) throw new Error('NovelAI image response exceeds the size limit.');
    return new Uint8Array(response);
  }
  if (ArrayBuffer.isView(response)) {
    if (response.byteLength > limit) throw new Error('NovelAI image response exceeds the size limit.');
    return new Uint8Array(response.buffer, response.byteOffset, response.byteLength);
  }
  throw new TypeError('NovelAI image response must be a Response, Blob, or byte buffer.');
}

async function readBoundedStream(reader, limit, limitMessage, signal) {
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      throwIfAborted(signal);
      const {done, value} = await readResponseChunk(reader, signal);
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error(limitMessage);
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  throwIfAborted(signal);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function imageMimeType(bytes) {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return '';
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crc32Table[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(bytes, view) {
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= earliest; offset--) {
    if (view.getUint32(offset, true) !== endOfCentralDirectorySignature) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === bytes.length) return offset;
  }
  throw new Error('NovelAI ZIP response has no valid end record.');
}

function centralDirectoryEntries(bytes, view, endOffset, maxEntries, maxEntryBytes) {
  if (view.getUint16(endOffset + 4, true) !== 0 || view.getUint16(endOffset + 6, true) !== 0) {
    throw new Error('NovelAI ZIP response uses multiple disks.');
  }
  const diskEntries = view.getUint16(endOffset + 8, true);
  const totalEntries = view.getUint16(endOffset + 10, true);
  const directorySize = view.getUint32(endOffset + 12, true);
  const directoryOffset = view.getUint32(endOffset + 16, true);
  if (diskEntries !== totalEntries || totalEntries === 0 || totalEntries > maxEntries) {
    throw new Error('NovelAI ZIP response has too many or invalid entries.');
  }
  assertRange(directoryOffset, directorySize, endOffset, 'NovelAI ZIP response has an invalid directory range.');

  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < totalEntries; index++) {
    assertRange(offset, 46, directoryOffset + directorySize, 'NovelAI ZIP response has a truncated directory.');
    if (view.getUint32(offset, true) !== centralDirectorySignature) {
      throw new Error('NovelAI ZIP response has an invalid directory entry.');
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const checksum = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const diskNumber = view.getUint16(offset + 34, true);
    const localOffset = view.getUint32(offset + 42, true);
    const recordLength = 46 + nameLength + extraLength + commentLength;
    assertRange(offset, recordLength, directoryOffset + directorySize, 'NovelAI ZIP response has a truncated directory entry.');
    if (diskNumber !== 0 || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff
      || localOffset === 0xffffffff || nameLength === 0) {
      throw new Error('NovelAI ZIP response uses an unsupported entry format.');
    }
    if (flags & (0x0001 | 0x0040 | 0x2000)) {
      throw new Error('NovelAI ZIP response contains an encrypted entry.');
    }
    if (method !== 0 && method !== 8) throw new Error('NovelAI ZIP response uses an unsupported compression method.');
    if (uncompressedSize > maxEntryBytes) throw new Error('NovelAI ZIP entry exceeds the size limit.');

    let name;
    try {
      name = new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    } catch {
      throw new Error('NovelAI ZIP response has an invalid file name.');
    }
    const imageMatch = /^image_(\d+)\.(png|jpe?g|webp)$/i.exec(name);
    if (imageMatch) {
      entries.push({
        index: Number(imageMatch[1]),
        name,
        flags,
        method,
        checksum,
        compressedSize,
        uncompressedSize,
        localOffset,
      });
    }
    offset += recordLength;
  }
  if (offset !== directoryOffset + directorySize) throw new Error('NovelAI ZIP response has an invalid directory size.');
  if (!entries.length) throw new Error('NovelAI ZIP response contains no images.');
  entries.sort((left, right) => left.index - right.index);
  for (let index = 0; index < entries.length; index++) {
    if (entries[index].index !== index) throw new Error('NovelAI ZIP response has duplicate or missing image indexes.');
  }
  return entries;
}

async function inflateRaw(bytes, expectedLength, maxEntryBytes, signal) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot decompress NovelAI ZIP responses.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const output = await readBoundedStream(reader, Math.min(maxEntryBytes, expectedLength), 'NovelAI ZIP entry exceeds the size limit.', signal);
  if (output.byteLength !== expectedLength) throw new Error('NovelAI ZIP response has invalid image sizes.');
  return output;
}

async function imageFromEntry(bytes, view, entry, directoryOffset, maxEntryBytes, signal) {
  throwIfAborted(signal);
  assertRange(entry.localOffset, 30, directoryOffset, 'NovelAI ZIP response has a truncated file header.');
  const offset = entry.localOffset;
  if (view.getUint32(offset, true) !== localFileSignature) {
    throw new Error('NovelAI ZIP response has an invalid file header.');
  }
  const localFlags = view.getUint16(offset + 6, true);
  const localMethod = view.getUint16(offset + 8, true);
  const nameLength = view.getUint16(offset + 26, true);
  const extraLength = view.getUint16(offset + 28, true);
  const dataOffset = offset + 30 + nameLength + extraLength;
  assertRange(offset + 30, nameLength + extraLength, directoryOffset, 'NovelAI ZIP response has a truncated file header.');
  assertRange(dataOffset, entry.compressedSize, directoryOffset, 'NovelAI ZIP response has truncated image data.');
  if (localFlags !== entry.flags || localMethod !== entry.method) {
    throw new Error('NovelAI ZIP response has inconsistent file headers.');
  }
  const localName = bytes.subarray(offset + 30, offset + 30 + nameLength);
  const centralName = new TextEncoder().encode(entry.name);
  if (localName.length !== centralName.length || localName.some((byte, index) => byte !== centralName[index])) {
    throw new Error('NovelAI ZIP response has inconsistent file names.');
  }

  const compressed = bytes.subarray(dataOffset, dataOffset + entry.compressedSize);
  let imageBytes;
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) throw new Error('NovelAI ZIP response has invalid image sizes.');
    imageBytes = compressed;
  } else {
    imageBytes = await inflateRaw(compressed, entry.uncompressedSize, maxEntryBytes, signal);
  }
  if (imageBytes.byteLength > maxEntryBytes || imageBytes.byteLength !== entry.uncompressedSize) {
    throw new Error('NovelAI ZIP response has invalid image sizes.');
  }
  if (crc32(imageBytes) !== entry.checksum) throw new Error('NovelAI ZIP response failed its checksum.');
  throwIfAborted(signal);
  const mimeType = imageMimeType(imageBytes);
  if (!mimeType) throw new Error('NovelAI ZIP response contains an unsupported image format.');
  return {blob: new Blob([imageBytes], {type: mimeType}), mimeType};
}

async function unzipImages(bytes, options) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22) throw new Error('NovelAI ZIP response is truncated.');
  const endOffset = findEndOfCentralDirectory(bytes, view);
  const entries = centralDirectoryEntries(bytes, view, endOffset, options.maxEntries, options.maxEntryBytes);
  const directoryOffset = view.getUint32(endOffset + 16, true);
  const images = [];
  let totalSize = 0;
  for (const entry of entries) {
    throwIfAborted(options.signal);
    totalSize += entry.uncompressedSize;
    if (totalSize > options.maxTotalBytes) throw new Error('NovelAI images exceed the total size limit.');
    const image = await imageFromEntry(bytes, view, entry, directoryOffset, options.maxEntryBytes, options.signal);
    images.push(image);
  }
  throwIfAborted(options.signal);
  return images;
}

export async function readNovelAIImages(response, limits = {}) {
  const options = {
    maxTotalBytes: boundedOption(limits.maxTotalBytes, maximumResponseBytes, maximumResponseBytes),
    maxEntryBytes: boundedOption(limits.maxEntryBytes, maximumEntryBytes, maximumEntryBytes),
    maxEntries: boundedOption(limits.maxEntries, maximumEntries, maximumEntries),
    signal: limits.signal,
  };
  throwIfAborted(options.signal);
  const bytes = await responseBytes(response, options.maxTotalBytes, options.signal);
  throwIfAborted(options.signal);
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return unzipImages(bytes, options);
  }
  const mimeType = imageMimeType(bytes);
  if (!mimeType) throw new Error('NovelAI response is neither a ZIP archive nor a supported image.');
  if (bytes.byteLength > options.maxEntryBytes) throw new Error('NovelAI image exceeds the size limit.');
  return [{blob: new Blob([bytes], {type: mimeType}), mimeType}];
}
