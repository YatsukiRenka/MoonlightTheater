import {createTrackedCloudImageStore as createCloudImageStore, importCloudGalleryKey, isCloudGalleryBaseKey} from './cloud-image-store.mjs';
import {cloudGalleryKeyStorage} from './cloud-gallery-key-storage.mjs';
import {makeImageRenditions} from '../images/image-renditions.mjs';
import {imageHistoryCanGrow, imageHistoryCloudFrame, imageHistoryIsCloudCache, mergeCloudImageHistory,
  readImageHistory, replaceImageHistoryCloudCaches, replaceImageHistoryWithCloud} from '../images/image-history.mjs';
import {readImageHistoryMarker, readImageHistoryMarkers, withImageHistoryDeletionLock} from '../images/image-storage.mjs';
import {migrateImageJobResultId} from '../images/image-jobs.mjs';
import {readImageJobStatus} from '../images/image-jobs.mjs';
import {imageHistoryByteLimit, readHistoryLimits} from '../history/history-limits.mjs';
import {t} from '../ui/i18n.mjs';
import {withWriteLock} from '../history/storage-locks.mjs';

const modeKey = 'moonlight-history-cloud-gallery';
const validInterval = value => Number.isInteger(value) && value >= 1 && value <= 1440;

export async function mergeUnmarkedImageHistory(records, {
  readMarkers = readImageHistoryMarkers,
  mergeHistory = mergeCloudImageHistory,
  withCommitLock = withImageHistoryDeletionLock,
} = {}) {
  return withCommitLock(async () => {
    const markers = await readMarkers();
    const markedIds = new Set(markers.map(marker => marker.id));
    const visibleRecords = records.filter(record => !markedIds.has(migrateImageJobResultId(record.id)));
    return mergeHistory(visibleRecords);
  });
}

export function createCloudHistory({storage, events = globalThis.window,
  makeStore = createCloudImageStore, makeRenditions = makeImageRenditions,
  readHistory = readImageHistory, replaceHistoryWithCloud = replaceImageHistoryWithCloud,
  readJobStatus = readImageJobStatus, keyStorage = cloudGalleryKeyStorage} = {}) {
  if (!storage) {
    try { storage = globalThis.localStorage; } catch {}
  }
  let store;
  let baseKey;
  let remembered = false;
  let operationVersion = 0;
  let keyRevision = 0;
  let rememberRevision = 0;
  let rememberChoice = false;
  let keyStorageQueue = Promise.resolve();
  const listeners = new Set();

  function queueKeyStorage(action) {
    const request = keyStorageQueue.then(action, action);
    keyStorageQueue = request.catch(() => {});
    return request;
  }

  function forgetBaseKey() {
    baseKey = undefined;
    remembered = false;
    keyRevision++;
    return queueKeyStorage(() => keyStorage.delete()).then(() => true, () => false);
  }

  async function restoreRememberedKey() {
    const revision = keyRevision;
    let key;
    try { key = await queueKeyStorage(() => keyStorage.read()); }
    catch { return false; }
    if (revision !== keyRevision) return remembered;
    if (!isCloudGalleryBaseKey(key)) {
      if (key !== undefined) queueKeyStorage(() => keyStorage.delete()).catch(() => {});
      remembered = false;
      return false;
    }
    baseKey = key;
    remembered = true;
    return true;
  }

  async function remember(value) {
    rememberChoice = Boolean(value);
    rememberRevision++;
    const revision = ++keyRevision;
    if (!value) {
      remembered = false;
      try { await queueKeyStorage(() => keyStorage.delete()); return true; }
      catch { return false; }
    }
    const key = baseKey;
    if (!key) return true;
    try {
      await queueKeyStorage(() => keyStorage.write(key));
      if (revision !== keyRevision || baseKey !== key) return true;
      remembered = true;
      return true;
    } catch {
      if (revision !== keyRevision || baseKey !== key) return true;
      if (revision === keyRevision && baseKey === key) remembered = false;
      return false;
    }
  }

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
    if (await readImageHistoryMarker(record.id)) return null;
    if (store !== session) throw new Error(t('云图库连接已变更。'));
    const indices = record.imageIndices?.length === record.images?.length
      ? record.imageIndices : record.images.map((_, index) => index);
    const renditions = [];
    for (let slot = 0; slot < record.images.length; slot++) {
      const reference = imageHistoryCloudFrame(record, slot);
      const image = reference ? await session.getImage(reference.cloud, reference.slot, 'original') : record.images[slot];
      renditions.push(await makeRenditions(image));
    }
    checkConsent();
    if (store !== session) throw new Error(t('云图库连接已变更。'));
    const generatedAt = Number.isFinite(record.time) ? Math.max(Date.now(), record.time + 1) : Date.now();
    const uploadOptions = record.cloud ? {generatedAt} : undefined;
    const cloud = {...await session.putBatch({...record, imageIndices: indices}, renditions, uploadOptions), imageIndices: indices};
    if (cloud.skipped) return null;
    if (store !== session) throw new Error(t('云图库连接已变更。'));
    const previous = record.cloud;
    const clouds = previous ? [previous, ...(Array.isArray(previous.additional) ? previous.additional : [])] : [];
    const [primary, ...additional] = clouds;
    const mergedCloud = primary ? {...primary, additional: [...additional, cloud]} : cloud;
    return {...record, images: renditions.map(image => image.preview), cloud: mergedCloud};
  }

  return {
    get ready() { return Boolean(store); },
    get resumable() { return Boolean(baseKey); },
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
    async unlock(auth, passphrase, confirmation, {remember: shouldRemember = false} = {}) {
      const operation = ++operationVersion;
      const preferenceRevision = rememberRevision;
      let key;
      try { key = await importCloudGalleryKey(passphrase); }
      catch (error) { if (operation !== operationVersion) return undefined; throw error; }
      if (operation !== operationVersion) return undefined;
      const candidate = makeStore(auth, key);
      let result;
      try { result = await candidate.probePassword(); }
      catch (error) { if (operation !== operationVersion) return undefined; throw error; }
      if (operation !== operationVersion) return undefined;
      if (result === 'invalid') throw new Error(t('此口令无法解锁现有云图库。'));
      if (result === 'empty' && passphrase !== confirmation) throw new Error(t('首次使用云图库，请再输入一次相同的口令。'));
      const keepOnDevice = preferenceRevision === rememberRevision ? shouldRemember : rememberChoice;
      const revision = ++keyRevision;
      baseKey = key;
      store = candidate;
      remembered = false;
      if (keepOnDevice) {
        try {
          await queueKeyStorage(() => keyStorage.write(key));
          if (operation === operationVersion && revision === keyRevision && baseKey === key) remembered = true;
        } catch {
          if (operation !== operationVersion || revision !== keyRevision || baseKey !== key) return undefined;
          if (operation === operationVersion && revision === keyRevision && baseKey === key) remembered = false;
          return {rememberFailed: true};
        }
      }
    },
    async relink(auth) {
      const key = baseKey;
      if (!key) return undefined;
      const operation = ++operationVersion;
      let candidate;
      let result;
      try {
        candidate = makeStore(auth, key);
        result = await candidate.probePassword();
      } catch (error) {
        if (operation !== operationVersion) return undefined;
        throw error;
      }
      if (operation !== operationVersion || baseKey !== key) return undefined;
      if (result === 'invalid') {
        store = undefined;
        await forgetBaseKey();
        if (operation !== operationVersion) return undefined;
        return {status: 'invalid'};
      }
      store = candidate;
      return {status: result};
    },
    remember,
    restoreRememberedKey,
    detach() {
      operationVersion++;
      store = undefined;
    },
    lock() {
      operationVersion++;
      store = undefined;
      return forgetBaseKey();
    },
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
      const originals = [];
      let skippedGrowing = 0;
      for (const record of await readHistory()) {
        if (!record.images?.length || imageHistoryIsCloudCache(record)) continue;
        if (await imageHistoryCanGrow(record, readJobStatus)) {
          skippedGrowing++;
          continue;
        }
        originals.push(record);
      }
      let replaced = 0;
      for (const record of originals) {
        onProgress(replaced, originals.length);
        try {
          const thin = await transfer(record);
          if (!thin) continue;
          if (await replaceHistoryWithCloud(record, thin, readHistoryLimits(), readJobStatus)) replaced++;
        } catch (error) {
          const failure = new Error(t('已将 {n} 批换为预览图。本次遇到错误，余下本地原图继续保留。', {n: replaced}), {cause: error});
          failure.status = error.status ?? error.cause?.status;
          throw failure;
        }
      }
      return {replaced, skippedGrowing};
    },
    async restore(onProgress) {
      const session = connected();
      const limits = readHistoryLimits();
      const local = await readHistory();
      const originals = local.filter(record => !imageHistoryIsCloudCache(record));
      let slots = limits.imageCount - originals.length;
      let bytes = imageHistoryByteLimit(limits) - originals.reduce((total, record) => total + record.size, 0);
      if (!limits.imageCount) {
        return {...await mergeUnmarkedImageHistory([]), upgraded: 0, unavailable: 0, limited: true};
      }
      const {records, skipped} = await session.listBatches({limit: limits.imageCount});
      const localById = new Map(local.map(record => [record.id, record]));
      const rankedById = new Map(records.map(record => [record.id, record]));
      for (const record of local) {
        if (!rankedById.has(record.id) && record.images.some((_, slot) => imageHistoryCloudFrame(record, slot))) {
          rankedById.set(record.id, record);
        }
      }
      const ranked = [...rankedById.values()]
        .sort((a, b) => b.time - a.time || a.id.localeCompare(b.id, 'en'));
      const selected = [];
      let limited = false;
      for (const record of ranked) {
        const localRecord = localById.get(record.id);
        const renditionCount = record.cloud.renditions.length;
        const imageIndices = Array.isArray(record.cloud.imageIndices)
          ? record.cloud.imageIndices.length === renditionCount ? record.cloud.imageIndices : []
          : record.imageIndices?.length === renditionCount
            && record.imageIndices.every(index => Number.isSafeInteger(index) && index >= 0)
            ? record.imageIndices
            : record.cloud.renditions.map((_, index) => index);
        const localIndices = new Set(localRecord
          ? localRecord.imageIndices ?? localRecord.images.map((_, index) => index) : []);
        const missingSlots = imageIndices.map((index, slot) => Number.isSafeInteger(index) && index >= 0 && !localIndices.has(index) ? slot : -1)
          .filter(slot => slot >= 0);
        if (!localRecord && !missingSlots.length) continue;
        const cachedRecord = localRecord && imageHistoryIsCloudCache(localRecord);
        const cachedBytes = cachedRecord ? localRecord.size : 0;
        const slotCost = !localRecord || cachedRecord ? 1 : 0;
        const upgrades = [];
        if (localRecord) {
          for (let slot = 0; slot < localRecord.images.length; slot++) {
            const frame = imageHistoryCloudFrame(localRecord, slot);
            const details = frame?.cloud.renditions[frame.slot]?.details;
            const image = localRecord.images[slot];
            const thumbnail = details?.thumbnail;
            const preview = details?.preview;
            if (!thumbnail || !preview || (image.size === preview.bytes && image.type === preview.mime)) continue;
            if (image.size === thumbnail.bytes && image.type === thumbnail.mime) upgrades.push({slot, frame, preview});
          }
        }
        if (slots < slotCost || cachedBytes > bytes) {
          limited = true;
          continue;
        }
        let remainingBytes = bytes - cachedBytes;
        let selectedMissingSlots = missingSlots;
        const addedBytes = missingSlots.reduce((total, slot) => total + record.cloud.renditions[slot].details.preview.bytes, 0);
        if (addedBytes > remainingBytes) {
          limited = true;
          selectedMissingSlots = [];
          if (!localRecord) continue;
        } else {
          remainingBytes -= addedBytes;
        }
        const selectedUpgrades = [];
        for (const upgrade of upgrades) {
          const increase = upgrade.preview.bytes - localRecord.images[upgrade.slot].size;
          if (increase > remainingBytes) {
            limited = true;
            continue;
          }
          remainingBytes -= increase;
          selectedUpgrades.push(upgrade);
        }
        slots -= slotCost;
        bytes = remainingBytes;
        if (selectedMissingSlots.length || selectedUpgrades.length) {
          selected.push({record, missingSlots: selectedMissingSlots, imageIndices, localRecord,
            upgrades: selectedUpgrades});
        }
      }
      const restored = [];
      const pendingUpgrades = [];
      const unavailableBatches = new Set();
      let completed = 0;
      for (const candidate of selected) {
        onProgress(completed, selected.length);
        try {
          const successfulUpgrades = [];
          if (candidate.upgrades.length) {
            const settled = await Promise.allSettled(candidate.upgrades.map(async upgrade =>
              session.getImage(upgrade.frame.cloud, upgrade.frame.slot, 'preview')));
            for (let index = 0; index < settled.length; index++) {
              const result = settled[index];
              if (result.status === 'rejected') {
                if (result.reason?.status === 401) throw result.reason;
                unavailableBatches.add(candidate.record.id);
                continue;
              }
              successfulUpgrades.push({slot: candidate.upgrades[index].slot, image: result.value});
            }
          }
          if (successfulUpgrades.length) {
            const images = [...candidate.localRecord.images];
            for (const upgrade of successfulUpgrades) images[upgrade.slot] = upgrade.image;
            pendingUpgrades.push({originalRecord: candidate.localRecord,
              replacementRecord: {...candidate.localRecord, images}});
          }
          if (candidate.missingSlots.length) {
            const images = await Promise.all(candidate.missingSlots.map(slot => session.getImage(candidate.record.cloud, slot, 'preview')));
            const cloud = {...candidate.record.cloud, imageIndices: candidate.imageIndices};
            restored.push({...candidate.record, images,
              imageIndices: candidate.missingSlots.map(slot => candidate.imageIndices[slot]), cloud});
          }
        } catch (error) {
          if (error.status === 401) throw error;
          unavailableBatches.add(candidate.record.id);
        }
        completed++;
      }
      if (store !== session) throw new Error(t('云图库连接已变更，请重新合并。'));
      const result = await mergeUnmarkedImageHistory(restored);
      let upgraded = 0;
      if (pendingUpgrades.length) {
        try {
          const persisted = await withImageHistoryDeletionLock(async () => {
            const markers = await readImageHistoryMarkers();
            const markedIds = new Set(markers.map(marker => marker.id));
            const visible = pendingUpgrades.filter(candidate => !markedIds.has(migrateImageJobResultId(candidate.originalRecord.id)));
            if (!visible.length) return {visible, outcomes: []};
            return {visible, outcomes: await replaceImageHistoryCloudCaches(visible)};
          });
          for (let index = 0; index < persisted.outcomes.length; index++) {
            const outcome = persisted.outcomes[index];
            if (outcome.limited) limited = true;
            upgraded += outcome.replaced;
            if (outcome.unavailable) unavailableBatches.add(persisted.visible[index].originalRecord.id);
          }
        } catch {
          for (const candidate of pendingUpgrades) unavailableBatches.add(candidate.originalRecord.id);
        }
      }
      return {...result, upgraded, limited: limited || result.skipped > 0, unavailable: skipped + unavailableBatches.size};
    },
  };
}
