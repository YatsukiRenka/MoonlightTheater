const UTF8_FLAG = 0x0800;
const ZIP32_MAX_BYTES = 2 ** 31 - 1;
const ZIP32_MAX_ENTRIES = 65000;
const END_OF_CENTRAL_DIRECTORY_BYTES = 22;
const CRC_YIELD_INTERVAL = 1024 * 1024;

const CRC32_TABLE = new Uint32Array(256);
for (let value = 0; value < CRC32_TABLE.length; value += 1) {
  let remainder = value;
  for (let bit = 0; bit < 8; bit += 1) {
    remainder = (remainder & 1) === 1
      ? 0xedb88320 ^ (remainder >>> 1)
      : remainder >>> 1;
  }
  CRC32_TABLE[value] = remainder >>> 0;
}

const encoder = new TextEncoder();

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error(typeof signal?.reason === 'string'
    ? signal.reason
    : 'The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}

function yieldToTaskQueue() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function updateCrc32(crc, bytes, start, end) {
  let remainder = crc;
  for (let index = start; index < end; index += 1) {
    remainder = CRC32_TABLE[(remainder ^ bytes[index]) & 0xff] ^ (remainder >>> 8);
  }
  return remainder >>> 0;
}

export async function crc32(blob, {signal} = {}) {
  if (!blob || typeof blob.stream !== 'function') {
    throw new TypeError('CRC-32 input must be a Blob');
  }

  throwIfAborted(signal);
  const reader = blob.stream().getReader();
  let remainder = 0xffffffff;
  let bytesSinceYield = 0;
  const cancelReader = () => {
    reader.cancel(signal.reason).catch(() => {});
  };

  signal?.addEventListener('abort', cancelReader, {once: true});
  try {
    while (true) {
      throwIfAborted(signal);
      const result = await reader.read();
      throwIfAborted(signal);
      if (result.done) break;

      const bytes = result.value instanceof Uint8Array
        ? result.value
        : new Uint8Array(result.value);
      for (let start = 0; start < bytes.length; start += CRC_YIELD_INTERVAL) {
        const end = Math.min(start + CRC_YIELD_INTERVAL, bytes.length);
        remainder = updateCrc32(remainder, bytes, start, end);
        bytesSinceYield += end - start;
        if (bytesSinceYield >= CRC_YIELD_INTERVAL) {
          bytesSinceYield = 0;
          await yieldToTaskQueue();
          throwIfAborted(signal);
        }
      }
    }
    return (remainder ^ 0xffffffff) >>> 0;
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancelReader);
    reader.releaseLock();
  }
}

function dosDateTime(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new TypeError('ZIP entry date must be a valid Date');
  }

  let year = date.getFullYear();
  let month = date.getMonth() + 1;
  let day = date.getDate();
  let hours = date.getHours();
  let minutes = date.getMinutes();
  let seconds = date.getSeconds();

  if (year < 1980) {
    year = 1980;
    month = 1;
    day = 1;
    hours = 0;
    minutes = 0;
    seconds = 0;
  } else if (year > 2107) {
    year = 2107;
    month = 12;
    day = 31;
    hours = 23;
    minutes = 59;
    seconds = 58;
  }

  return {
    time: (hours << 11) | (minutes << 5) | Math.floor(seconds / 2),
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function makeLocalHeader(entry) {
  const header = new Uint8Array(30 + entry.nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, UTF8_FLAG, true);
  view.setUint16(8, 0, true);
  view.setUint16(10, entry.time, true);
  view.setUint16(12, entry.dosDate, true);
  view.setUint32(14, entry.crc, true);
  view.setUint32(18, entry.size, true);
  view.setUint32(22, entry.size, true);
  view.setUint16(26, entry.nameBytes.length, true);
  view.setUint16(28, 0, true);
  header.set(entry.nameBytes, 30);
  return header;
}

function makeCentralDirectoryHeader(entry) {
  const header = new Uint8Array(46 + entry.nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, UTF8_FLAG, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, entry.time, true);
  view.setUint16(14, entry.dosDate, true);
  view.setUint32(16, entry.crc, true);
  view.setUint32(20, entry.size, true);
  view.setUint32(24, entry.size, true);
  view.setUint16(28, entry.nameBytes.length, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, entry.localOffset, true);
  header.set(entry.nameBytes, 46);
  return header;
}

function makeEndRecord(entryCount, centralDirectoryBytes, centralDirectoryOffset) {
  const record = new Uint8Array(END_OF_CENTRAL_DIRECTORY_BYTES);
  const view = new DataView(record.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralDirectoryBytes, true);
  view.setUint32(16, centralDirectoryOffset, true);
  view.setUint16(20, 0, true);
  return record;
}

function createArchive(entries, localParts, localBytes, centralBytes) {
  const centralParts = entries.map(makeCentralDirectoryHeader);
  const endRecord = makeEndRecord(entries.length, centralBytes, localBytes);
  return new Blob([...localParts, ...centralParts, endRecord], {type: 'application/zip'});
}

function readOptions(options) {
  const requestedBytes = options.maxBytes ?? ZIP32_MAX_BYTES;
  const requestedEntries = options.maxEntries ?? ZIP32_MAX_ENTRIES;
  if (!Number.isSafeInteger(requestedBytes) || requestedBytes < 1) {
    throw new RangeError('maxBytes must be a positive safe integer');
  }
  if (!Number.isSafeInteger(requestedEntries) || requestedEntries < 1) {
    throw new RangeError('maxEntries must be a positive safe integer');
  }
  return {
    maxBytes: Math.min(requestedBytes, ZIP32_MAX_BYTES),
    maxEntries: Math.min(requestedEntries, ZIP32_MAX_ENTRIES),
  };
}

function prepareEntry(entry) {
  if (!entry || typeof entry.name !== 'string' || !(entry.blob instanceof Blob)
    || !Number.isSafeInteger(entry.blob.size) || entry.blob.size < 0) {
    throw new TypeError('ZIP entry must contain a name and Blob');
  }

  const nameBytes = encoder.encode(entry.name);
  if (nameBytes.length > 0xffff) {
    throw new RangeError('ZIP entry name exceeds 65535 UTF-8 bytes');
  }

  const {time, date: dosDate} = dosDateTime(entry.date);
  return {
    blob: entry.blob,
    size: entry.blob.size,
    nameBytes,
    time,
    dosDate,
    crc: 0,
    localOffset: 0,
  };
}

function entryArchiveSize(entry) {
  return entry.size + 30 + entry.nameBytes.length + 46 + entry.nameBytes.length;
}

function finalizeArchive(entries, localParts, localBytes, centralBytes) {
  const blob = createArchive(entries, localParts, localBytes, centralBytes);
  return {blob, entryCount: entries.length};
}

export async function* createZipParts(entries, options = {}) {
  if (!entries || (typeof entries[Symbol.iterator] !== 'function'
    && typeof entries[Symbol.asyncIterator] !== 'function')) {
    throw new TypeError('ZIP entries must be iterable');
  }

  const {maxBytes, maxEntries} = readOptions(options);
  const {signal} = options;
  const onStored = options.onStored;
  const onOversize = options.onOversize;
  const onReadError = options.onReadError;
  let archiveEntries = [];
  let localParts = [];
  let localBytes = 0;
  let centralBytes = 0;
  let part = 1;
  let sawInput = false;

  for await (const sourceEntry of entries) {
    throwIfAborted(signal);
    sawInput = true;
    const entry = prepareEntry(sourceEntry);
    const addedArchiveBytes = entryArchiveSize(entry);
    const fullEntryArchiveBytes = addedArchiveBytes + END_OF_CENTRAL_DIRECTORY_BYTES;
    if (fullEntryArchiveBytes > maxBytes) {
      if (typeof onOversize !== 'function') {
        throw new RangeError('ZIP entry exceeds archive size limit');
      }
      await onOversize(sourceEntry);
      await yieldToTaskQueue();
      throwIfAborted(signal);
      continue;
    }

    const currentArchiveBytes = localBytes + centralBytes + END_OF_CENTRAL_DIRECTORY_BYTES;
    if (archiveEntries.length > 0 && (archiveEntries.length >= maxEntries
      || currentArchiveBytes + addedArchiveBytes > maxBytes)) {
      throwIfAborted(signal);
      const archive = finalizeArchive(archiveEntries, localParts, localBytes, centralBytes);
      yield {...archive, part};
      part += 1;
      archiveEntries = [];
      localParts = [];
      localBytes = 0;
      centralBytes = 0;
      throwIfAborted(signal);
    }

    entry.localOffset = localBytes;
    try {
      entry.crc = await crc32(entry.blob, {signal});
    } catch (error) {
      if (signal?.aborted || typeof onReadError !== 'function') throw error;
      await onReadError(sourceEntry, error);
      await yieldToTaskQueue();
      throwIfAborted(signal);
      continue;
    }
    throwIfAborted(signal);
    archiveEntries.push(entry);
    localParts.push(makeLocalHeader(entry), entry.blob);
    localBytes += 30 + entry.nameBytes.length + entry.size;
    centralBytes += 46 + entry.nameBytes.length;
    if (typeof onStored === 'function') {
      await onStored(sourceEntry, {part, entryCount: archiveEntries.length});
    }
    await yieldToTaskQueue();
    throwIfAborted(signal);
  }

  throwIfAborted(signal);
  if (!sawInput) throw new RangeError('Cannot create an empty ZIP archive');
  if (archiveEntries.length > 0) {
    yield {...finalizeArchive(archiveEntries, localParts, localBytes, centralBytes), part};
  }
}

export async function createZip(entries, options = {}) {
  const parts = [];
  for await (const part of createZipParts(entries, options)) {
    parts.push(part);
    if (parts.length > 1) {
      throw new RangeError('Entries require multiple ZIP archives');
    }
  }
  if (parts.length !== 1) throw new RangeError('Cannot create a ZIP without entries');
  return parts[0].blob;
}
