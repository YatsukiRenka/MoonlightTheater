import {imageHistoryCloudFrame} from '../../images/image-history.mjs';

function historyTime(record) {
  return Number.isFinite(record?.time) ? record.time : 0;
}

function compareHistoryRecords(left, right) {
  return historyTime(right.record) - historyTime(left.record)
    || String(left.record?.id ?? '').localeCompare(String(right.record?.id ?? ''), 'en')
    || left.index - right.index;
}

export function listDenoiseHistoryFrames(records = []) {
  if (!Array.isArray(records)) return [];

  return records.map((record, index) => ({record, index})).sort(compareHistoryRecords).flatMap(({record}) => {
    if (!Array.isArray(record?.images)) return [];

    return record.images.map((preview, slot) => ({
      record,
      slot,
      seed: record.seed,
      n: slot + 1,
      time: record.time,
      preview,
    }));
  });
}

function historyReadError(code, cause) {
  const error = new Error(code);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function isBlob(value) {
  return typeof Blob === 'function' && value instanceof Blob;
}

export async function loadDenoiseHistoryOriginal(frame, {cloudHistory, onProgress = () => {}} = {}) {
  if (!frame?.record || !Number.isSafeInteger(frame.slot) || frame.slot < 0) {
    throw historyReadError('read-failed');
  }

  if (imageHistoryCloudFrame(frame.record, frame.slot)) {
    if (!cloudHistory?.ready) throw historyReadError('gallery-locked');

    onProgress({stage: 'cloud-original', done: 0, total: 1});
    let blob;
    try {
      blob = await cloudHistory.image(frame.record, frame.slot, 'original');
    } catch (cause) {
      const code = cause?.status === 401 || cause?.code === 'gallery-locked' ? 'gallery-locked' : 'read-failed';
      throw historyReadError(code, cause);
    }
    if (!isBlob(blob)) throw historyReadError('read-failed');
    onProgress({stage: 'cloud-original', done: 1, total: 1});
    return blob;
  }

  const blob = frame.record.images?.[frame.slot];
  if (!isBlob(blob)) throw historyReadError('read-failed');
  return blob;
}
