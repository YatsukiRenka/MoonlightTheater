import { createZipParts } from './zip-store.mjs';

export const CLOUD_ORIGINAL_LOCKED = 'cloud-locked';

function abortError() {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw signal.reason ?? abortError();
  }
}

function isAbort(_error, signal) {
  return signal?.aborted;
}

function isBlob(value) {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

function reportProgress(onProgress, progress, signal) {
  progress.done += 1;
  onProgress({ done: progress.done, total: progress.total });
  throwIfAborted(signal);
}

function notifyUnavailable(notify, counts) {
  notify('error', '没有可下载的原图。', {
    n: 0,
    m: counts.cloudSkipped + counts.failed,
  });
}

function partFilename(filename, part, partCount) {
  if (partCount === 1) {
    return filename;
  }

  const extension = filename.toLowerCase().endsWith('.zip') ? '.zip' : '';
  const stem = extension ? filename.slice(0, -extension.length) : filename;
  return `${stem}-part${part}${extension}`;
}

function uniqueEntryName(name, names) {
  const extensionIndex = name.lastIndexOf('.');
  const stem = extensionIndex > 0 ? name.slice(0, extensionIndex) : name;
  const extension = extensionIndex > 0 ? name.slice(extensionIndex) : '';
  let candidate = name;
  let suffix = 2;

  while (names.has(candidate.toLowerCase())) {
    candidate = `${stem}-${suffix}${extension}`;
    suffix += 1;
  }

  return candidate;
}

/**
 * Downloads one selected original through the existing single-image path, or
 * packs multiple selected originals into ZIP archives before starting downloads.
 *
 * `downloadZip` must synchronously start its browser download and schedule its
 * object-URL cleanup. This lets all prepared parts start before an abort event
 * can interleave with the download loop.
 */
export async function downloadHistorySelection(items, {
  signal,
  onProgress = () => {},
  loadOriginal,
  entryName,
  zipFilename,
  downloadSingle,
  downloadZip,
  notify = () => {},
  archiveOptions = {},
  createArchives = createZipParts,
} = {}) {
  const selected = Array.from(items ?? []);

  if (selected.length === 1) {
    throwIfAborted(signal);
    return downloadSingle(selected[0], { signal });
  }

  const counts = { downloaded: 0, cloudSkipped: 0, failed: 0 };
  const progress = { done: 0, total: selected.length };
  const archives = [];
  const usedEntryNames = new Set();
  let providedEntries = 0;

  if (selected.length === 0) {
    notifyUnavailable(notify, counts);
    return { ...counts, archives: 0, aborted: false };
  }

  onProgress({ done: 0, total: selected.length });

  async function* originalEntries() {
    for (const item of selected) {
      throwIfAborted(signal);

      let original;
      try {
        original = await loadOriginal(item, { signal });
        throwIfAborted(signal);
      } catch (error) {
        if (isAbort(error, signal)) {
          throw error;
        }
        counts.failed += 1;
        reportProgress(onProgress, progress, signal);
        continue;
      }

      if (original === CLOUD_ORIGINAL_LOCKED) {
        counts.cloudSkipped += 1;
        reportProgress(onProgress, progress, signal);
        continue;
      }

      if (!isBlob(original)) {
        counts.failed += 1;
        reportProgress(onProgress, progress, signal);
        continue;
      }

      let name;
      try {
        name = entryName(item, original);
      } catch (error) {
        if (isAbort(error, signal)) {
          throw error;
        }
        counts.failed += 1;
        reportProgress(onProgress, progress, signal);
        continue;
      }

      if (typeof name !== 'string' || name.length === 0) {
        counts.failed += 1;
        reportProgress(onProgress, progress, signal);
        continue;
      }

      providedEntries += 1;
      yield { name: uniqueEntryName(name, usedEntryNames), blob: original, date: item.date };
    }
  }

  try {
    for await (const archive of createArchives(originalEntries(), {
      ...archiveOptions,
      signal,
      onStored: entry => {
        usedEntryNames.add(entry.name.toLowerCase());
        counts.downloaded += 1;
        reportProgress(onProgress, progress, signal);
      },
      onOversize: () => {
        counts.failed += 1;
        reportProgress(onProgress, progress, signal);
      },
      onReadError: (_entry, error) => {
        if (isAbort(error, signal)) {
          throw error;
        }
        counts.failed += 1;
        reportProgress(onProgress, progress, signal);
      },
    })) {
      archives.push(archive);
    }
  } catch (error) {
    if (isAbort(error, signal)) {
      return { downloaded: 0, cloudSkipped: counts.cloudSkipped, failed: counts.failed, archives: 0, aborted: true };
    }

    if (providedEntries === 0) {
      notifyUnavailable(notify, counts);
      return { ...counts, downloaded: 0, archives: 0, aborted: false };
    }

    const failed = selected.length - counts.cloudSkipped;
    notifyUnavailable(notify, { cloudSkipped: counts.cloudSkipped, failed });
    return { downloaded: 0, cloudSkipped: counts.cloudSkipped, failed, archives: 0, aborted: false };
  }

  if (signal?.aborted) {
    return { downloaded: 0, cloudSkipped: counts.cloudSkipped, failed: counts.failed, archives: 0, aborted: true };
  }

  if (archives.length === 0 || counts.downloaded === 0) {
    notifyUnavailable(notify, counts);
    return { ...counts, downloaded: 0, archives: 0, aborted: false };
  }

  let downloadFailures = 0;
  for (const archive of archives) {
    try {
      downloadZip(
        archive.blob,
        partFilename(zipFilename, archive.part, archives.length),
        { signal },
      );
    } catch {
      downloadFailures += archive.entryCount;
    }
  }

  counts.downloaded -= downloadFailures;
  counts.failed += downloadFailures;

  if (counts.downloaded === 0) {
    notifyUnavailable(notify, counts);
    return { ...counts, archives: 0, aborted: false };
  }

  if (counts.failed === 0 && counts.cloudSkipped === 0) {
    notify('success', '已下载 {n} 张图片。', { n: counts.downloaded });
  } else if (counts.failed === 0) {
    notify('warning', '已下载 {n} 张；{m} 张云端原图需要先解锁云图库才能下载。', {
      n: counts.downloaded,
      m: counts.cloudSkipped,
    });
  } else {
    notify('warning', '已下载 {n} 张；{m} 张未能下载。', {
      n: counts.downloaded,
      m: counts.failed + counts.cloudSkipped,
    });
  }

  return { ...counts, archives: archives.length, aborted: false };
}
