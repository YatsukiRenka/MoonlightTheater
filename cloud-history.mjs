import {createCloudImageStore} from './cloud-image-store.mjs';
import {makeImageRenditions} from './image-renditions.mjs';
import {imageHistoryCloudFrame, imageHistoryIsCloudCache, imageHistoryNeedsFrames, mergeCloudImageHistory,
  readImageHistory, replaceImageHistoryWithCloud} from './image-history.mjs';
import {imageHistoryByteLimit, readHistoryLimits} from './history-limits.mjs';
import {t} from './i18n.mjs';
import {withWriteLock} from './storage-locks.mjs';

const modeKey = 'moonlight-history-cloud-gallery';
const validInterval = value => Number.isInteger(value) && value >= 1 && value <= 1440;

export function createCloudHistory({storage, events = globalThis.window,
  makeStore = createCloudImageStore, makeRenditions = makeImageRenditions,
  readHistory = readImageHistory, replaceHistoryWithCloud = replaceImageHistoryWithCloud} = {}) {
  if (!storage) {
    try { storage = globalThis.localStorage; } catch {}
  }
  let store;
  const listeners = new Set();

  function readSettings() {
    try {
      const saved = JSON.parse(storage.getItem(modeKey));
      if (saved && validInterval(saved.interval)) {
        return {enabled: saved.enabled === true, interval: saved.interval, consentId: saved.consentId ?? ''};
      }
    } catch {}
    return {enabled: false, interval: 15, consentId: ''};
  }

  function settingsChanged() {
    for (const listener of listeners) listener();
  }

  events?.addEventListener('storage', event => {
    if ((event.key === modeKey || event.key === null) && (!event.storageArea || event.storageArea === storage)) settingsChanged();
  });

  function connected() {
    if (!store) throw new Error(t('请先在保存与备份中连接并解锁 Google Drive。'));
    return store;
  }

  async function transfer(record, session = connected(), checkConsent = () => {}) {
    checkConsent();
    if (store !== session) throw new Error(t('云图库连接已变更。'));
    const renditions = [];
    for (const image of record.images) renditions.push(await makeRenditions(image));
    checkConsent();
    if (store !== session) throw new Error(t('云图库连接已变更。'));
    const cloud = await session.putBatch(record, renditions);
    if (store !== session) throw new Error(t('云图库连接已变更。'));
    return {...record, images: renditions.map(image => image.thumbnail), cloud};
  }

  return {
    get ready() { return Boolean(store); },
    get enabled() { return readSettings().enabled; },
    get interval() { return readSettings().interval; },
    onSettingsChange(listener) { listeners.add(listener); },
    async configure(change) {
      await withWriteLock(modeKey, () => {
        const previous = readSettings();
        const {enabled, interval} = {...previous, ...change};
        if (!validInterval(interval)) throw new Error(t('同步间隔需填写 1 到 1440 分钟。'));
        const consentId = enabled ? (previous.enabled ? previous.consentId : crypto.randomUUID()) : '';
        storage.setItem(modeKey, JSON.stringify({enabled, interval, consentId}));
      });
      settingsChanged();
    },
    async unlock(auth, passphrase, confirmation) {
      const candidate = makeStore(auth, passphrase);
      const result = await candidate.probePassword();
      if (result === 'invalid') throw new Error(t('此口令无法解锁现有云图库。'));
      if (result === 'empty' && passphrase !== confirmation) throw new Error(t('首次使用云图库，请再输入一次相同的口令。'));
      store = candidate;
    },
    lock() { store = undefined; },
    prepareUpload() {
      const session = connected();
      const consent = readSettings();
      const checkConsent = () => {
        const latest = readSettings();
        if (!consent.enabled || !latest.enabled || latest.consentId !== consent.consentId) {
          throw Object.assign(new Error(t('自动同步已关闭。')), {code: 'cloud-sync-disabled'});
        }
      };
      return record => transfer(record, session, checkConsent);
    },
    image(record, index, tier) {
      const frame = imageHistoryCloudFrame(record, index);
      return frame ? connected().getImage(frame.cloud, frame.slot, tier) : Promise.resolve(record.images[index]);
    },
    async optimize(onProgress) {
      connected();
      const originals = (await readHistory()).filter(record => !record.cloud && !imageHistoryNeedsFrames(record));
      let replaced = 0;
      for (const record of originals) {
        onProgress(replaced, originals.length);
        try {
          if (await replaceHistoryWithCloud(record, await transfer(record))) replaced++;
        } catch (error) {
          const failure = new Error(t('已将 {n} 批换为缩略图。本次遇到错误，余下本地原图继续保留。', {n: replaced}), {cause: error});
          failure.status = error.status ?? error.cause?.status;
          throw failure;
        }
      }
      return {replaced};
    },
    async restore(onProgress) {
      const session = connected();
      const limits = readHistoryLimits();
      const local = await readHistory();
      const originals = local.filter(record => !imageHistoryIsCloudCache(record));
      let slots = limits.imageCount - originals.length;
      let bytes = imageHistoryByteLimit(limits) - originals.reduce((total, record) => total + record.size, 0);
      if (slots <= 0 || bytes <= 0) {
        return {...await mergeCloudImageHistory([]), unavailable: 0, limited: true};
      }
      const {records, skipped} = await session.listBatches({limit: limits.imageCount});
      const cached = new Set(local.map(record => record.id));
      const ranked = [...local.filter(imageHistoryIsCloudCache), ...records.filter(record => !cached.has(record.id))]
        .sort((a, b) => b.time - a.time || a.id.localeCompare(b.id, 'en'));
      const selected = [];
      let limited = false;
      for (const record of ranked) {
        const localRecord = cached.has(record.id);
        const size = localRecord ? record.size : record.cloud.renditions
          .reduce((total, image) => total + image.details.thumbnail.bytes, 0);
        if (!slots || size > bytes) {
          limited ||= !localRecord;
          continue;
        }
        if (!localRecord) selected.push(record);
        slots--;
        bytes -= size;
      }
      const restored = [];
      let failed = 0;
      for (const record of selected) {
        onProgress(restored.length + failed, selected.length);
        try {
          const images = await Promise.all(record.cloud.renditions.map((_, index) => session.getImage(record.cloud, index, 'thumbnail')));
          restored.push({...record, images});
        } catch (error) {
          if (error.status === 401) throw error;
          failed++;
        }
      }
      if (store !== session) throw new Error(t('云图库连接已变更，请重新合并。'));
      const result = await mergeCloudImageHistory(restored);
      return {...result, limited: limited || result.skipped > 0, unavailable: skipped + failed};
    },
  };
}
