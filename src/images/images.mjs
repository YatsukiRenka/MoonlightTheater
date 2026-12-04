import {initializeImageSettings, setModelOptions} from './image-settings.mjs';
import {t} from '../ui/i18n.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {initializeImageControls} from './image-controls.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';
import {mountImageFeed} from './image-feed.mjs';
import {createImageViewer} from './image-viewer.mjs';
import {createImageShareDialog} from './image-share-dialog.mjs';
import {downloadImageBlob, downloadImageOriginal, imageDownloadFilename, imageDownloadTimestamp, readImageOriginal} from './image-deck.mjs';
import {
  imageJobEndpointIdentity as imageEndpointIdentity, ImageJobQueue, migrateImageJobResultId, readImageJobStatuses,
  sameImageJobEndpoint as sameImageEndpoint,
} from './image-jobs.mjs';
import {isImagePlateOnScreen, localizeImageJobError, mountImageJobView} from './image-job-view.mjs';
import {IMAGE_PREFERENCES_KEY, mutateImagePreferences, readImagePreferences, readImageSelection, saveImageSelection,
  selectedImageModel, selectedImageResource} from './image-preferences.mjs';
import {
  deleteImageHistoryRecord, imageHistoryCloudFrame, mergeCloudImageHistory, readImageHistory, readImageHistoryDeletionSnapshot,
  readImageHistoryRecord, releaseStagedCloudImageHistory, replaceImageHistoryWithCloud, saveImageJobHistory, stageCloudImageHistory,
} from './image-history.mjs';
import {imageHistoryByteLimit, onImageHistoryCapacityIncrease, readHistoryLimits} from '../history/history-limits.mjs';
import {readImageHistoryMarker, withImageHistoryDeletionLock} from './image-storage.mjs';
import {filterImageHistory} from '../history/history-page.mjs';
import {CLOUD_ORIGINAL_LOCKED, downloadHistorySelection} from '../history/history-download.mjs';
import {
  API_RESOURCES_KEY, localizedAPIProviderName, localizedAPIResourceName,
  readAPIResources, removeAPIResource, saveAPIResource, verifyAPIResource,
} from './api-resources.mjs';
import {authorizeGoogle, currentGoogleToken, describeImageResources, generateImage} from './image-client.mjs';
import {hasGeneratedPrompt} from '../history/prompt-history.mjs';
import {imagePromptForJob} from './image-reference-prompt.mjs';
import {requestsTransparentBackground} from './image-options.mjs';
import {omitPromptBackground} from './prompt-background.mjs';

function imageBlob(image) {
  if (image instanceof Blob) return image;
  if (image?.blob instanceof Blob) return image.blob;
  if (image?.blob) return image.blob;
  return new Blob([
    Uint8Array.from(atob(image.base64), byte => byte.charCodeAt(0)),
  ], {type: image.mime});
}

export function cacheImageFrameBlob(cache, index, image, replace = false) {
  const cached = cache.get(index);
  if (cached && (!replace || cached.source === image)) return cached.blob;
  const blob = imageBlob(image);
  cache.set(index, {source: image, blob});
  return blob;
}

export function imageJobResultRecord(job, historyRecord = null, frameBlobs = new Map()) {
  const result = job.result || {};
  const snapshot = job.snapshot;
  const images = new Map();
  if (historyRecord?.images?.length) {
    for (let slot = 0; slot < historyRecord.images.length; slot++) {
      const index = historyRecord.imageIndices?.[slot] ?? slot;
      images.set(index, cacheImageFrameBlob(frameBlobs, index, historyRecord.images[slot]));
    }
  }
  for (const frame of job.frames) {
    if (frame.status === 'completed' && frame.image) {
      images.set(frame.index, cacheImageFrameBlob(frameBlobs, frame.index, frame.image, true));
    }
  }
  const ordered = [...images.entries()].sort(([first], [second]) => first - second);
  return {
    ...historyRecord,
    ...snapshot.context,
    id: job.resultId,
    model: result.model ?? historyRecord?.model ?? snapshot.model,
    provider: snapshot.resource?.provider ?? result.provider ?? snapshot.provider ?? historyRecord?.provider,
    time: job.endedAt ?? historyRecord?.time ?? Date.now(),
    metrics: result.metrics ?? historyRecord?.metrics,
    images: ordered.map(([, image]) => image),
    imageIndices: ordered.map(([index]) => index),
    text: result.text ?? historyRecord?.text,
    sources: result.sources ?? historyRecord?.sources,
    cloud: historyRecord?.cloud && !historyRecord.cloud.imageIndices
      ? {...historyRecord.cloud, imageIndices: historyRecord.imageIndices
        ?? (historyRecord.images ?? []).map((_, index) => index)}
      : historyRecord?.cloud,
  };
}

export async function dispatchImageJob(job, {getResource, getAuthorization = () => undefined, onUnauthorized, callbacks,
  request = generateImage}) {
  const {resourceId, model, options, references, editLayer, context, endpointIdentity} = job.snapshot;
  const retry = Boolean(job.retried);
  const current = getResource(resourceId);
  if (!current) throw new Error(t('此任务的接口已移除。'));
  const resource = (!retry && job.snapshot.resource) || current;
  if (retry && !sameImageEndpoint(endpointIdentity, resource)) {
    throw new Error(t('目标接口已更改。确认使用当前接口重试？'));
  }
  const {provider, config} = resource;
  const authorization = getAuthorization(job, resource);
  if (provider === 'gemini-oauth' && !authorization) throw new Error(t('请先完成 Google 授权。'));
  try {
    const result = await request({provider, model, prompt: context.prompt, options, references, editLayer},
      {[provider]: config}, authorization, callbacks);
    if (result.warningStatus === 401) onUnauthorized?.(authorization);
    return {...result, provider};
  } catch (error) {
    if (error.status === 401) onUnauthorized?.(authorization);
    throw error;
  }
}

function studioPromptForImage({prompt, language}, captured, getPromptSource) {
  const source = captured.editLayer?.type !== 'mask' && requestsTransparentBackground(captured.options)
    ? getPromptSource?.()
    : undefined;
  return source ? omitPromptBackground({...source, prompt, language}) : {prompt};
}

export function submitImageJob({context, resource, model}, {controls, jobQueue, showStatus, getMaskContentRows, getPromptSource}) {
  if (!hasGeneratedPrompt(context)) return;
  if (!controls.hasActiveMask() && !context.prompt.trim()) {
    showStatus(() => t('请先填写完整提示词。'), true);
    return;
  }
  if (!resource) return;

  try {
    const captured = controls.capture();
    const {prompt: studioPrompt} = studioPromptForImage(context, captured, getPromptSource);
    const prompt = imagePromptForJob(studioPrompt, context.language, captured, getMaskContentRows);
    if (prompt === null) {
      showStatus(() => t('请先选择要在涂抹区域里重画的内容。'), true);
      controls.focusMaskContent();
      return;
    }
    if (!prompt.trim()) {
      showStatus(() => t('请先填写完整提示词。'), true);
      return;
    }
    showStatus('');
    const {options, references, ratio, editLayer} = captured;
    return jobQueue.enqueue({
      resourceId: resource.id, resource, model, context: {...context, prompt}, options, references, ratio, editLayer,
      endpointIdentity: imageEndpointIdentity(resource),
      sessionOnlyEditLayer: controls.hasPaintedMask(),
    });
  } catch (error) {
    showStatus(() => localizeAppError(error), true);
  }
}

const historyTerminal = job => !['queued', 'running'].includes(job.status);

export function createImageJobHistorySaver({getJob, save, acknowledge, autoSync = () => false}) {
  const states = new Map();

  function cancel(id) {
    const state = states.get(id);
    if (!state) return;
    state.controller.abort();
    state.pending = null;
  }

  function remove(id) {
    cancel(id);
    states.delete(id);
  }

  async function flush(id, state, request) {
    if (state.pending !== request) return;
    state.pending = null;
    const {signal} = state.controller;
    const latest = getJob(id);
    if (signal.aborted || !latest || latest.removing || latest.originalsReleased) return;
    const {job, terminal, upload, frameArrival} = request;
    // Frames delivered together can finish the batch before this write starts.
    if (frameArrival && latest.frames.every(frame => frame.status === 'completed')) return;
    const indices = job.frames.filter(frame => frame.status === 'completed' && frame.image).map(frame => frame.index);
    let outcome;
    try { outcome = await save(job, {indices, terminal, upload, signal}); } catch {}
    if (signal.aborted || outcome?.cancelled) return;
    await acknowledge(id, outcome?.confirmedImageIndices ?? []);
  }

  function update(job, {recover = false, capacityRaised = false} = {}) {
    if (job.removing) return cancel(job.id);
    if (job.originalsReleased) return;
    const done = job.frames.filter(frame => frame.status === 'completed').length;
    let state = states.get(job.id);
    if (!state) {
      if (!done) return;
      state = {seenCount: 0, status: null, controller: new AbortController(), tail: Promise.resolve(), pending: null};
      states.set(job.id, state);
    }
    const terminal = historyTerminal(job);
    const ended = terminal && state.status !== job.status;
    const frameArrival = !terminal && done > state.seenCount && done < job.frames.length;
    state.status = job.status;
    state.seenCount = done;
    if (!done || !(recover || capacityRaised || ended || frameArrival)) return;
    if (state.controller.signal.aborted) state.controller = new AbortController();
    const upload = !recover && !job.recovered && ended && job.status === 'completed' && autoSync();
    const request = state.pending ?? {};
    Object.assign(request, {job, terminal, upload: request.upload || upload,
      frameArrival: (request.frameArrival ?? true) && frameArrival && !recover && !capacityRaised});
    if (!state.pending) {
      state.pending = request;
      const saving = state.tail.then(() => flush(job.id, state, request));
      state.tail = saving.catch(() => {});
    }
    return state.tail;
  }

  return {update, cancel, remove, whenIdle: id => states.get(id)?.tail};
}

const imageJobHistory = {
  read: readImageHistoryRecord,
  save: saveImageJobHistory,
  stage: stageCloudImageHistory,
  release: releaseStagedCloudImageHistory,
};

export async function saveImageJobBatch(record, {cloud, queueUpload, upload, terminal = true, signal,
  original = record, requireExisting = false, completedFrameIndices = original.imageIndices,
  limits = readHistoryLimits(), history = imageJobHistory}) {
  let send;
  let uploadError;
  const sync = upload && cloud.enabled && record.images.length > 0;
  const locked = sync && !cloud.ready;
  if (sync && !locked) {
    try {
      send = cloud.prepareUpload();
    } catch (error) {
      uploadError = error;
    }
  }
  if (signal?.aborted) return {};

  let local;
  let writeError;
  try {
    const persist = send && limits.imageCount ? history.stage : history.save;
    local = await persist(original, limits, {updateProviderFields: terminal, signal, completedFrameIndices, requireExisting});
  } catch (error) {
    writeError = error;
  }
  if (send) {
    if (!signal?.aborted && !local?.cancelled && !local?.missing) queueUpload(record, local, send);
    else if (local?.saved) await history.release(record.id).catch(() => {});
  }
  return {local, writeError, uploadError, locked};
}

export async function saveProcessedImage(sourceRecord, frameIndex, blob, {preset, ratio, lambda}, {
  cloud, queueUpload, refreshHistory, showCloudSaveError = () => {}, limits, history,
}) {
  const {id, prompt, model, provider, seed, language, castNo, castId, castSnapshot, text, sources} = sourceRecord;
  const record = {
    id: `denoise-${crypto.randomUUID()}`,
    time: Date.now(),
    images: [blob],
    imageIndices: [0],
    prompt, model, provider, seed, language, castNo, castId, castSnapshot, text, sources,
    processing: {kind: 'denoise', preset, ratio, lambda, source: {id, frameIndex}},
  };
  const outcome = await saveImageJobBatch(record, {cloud, queueUpload, upload: true, terminal: true, limits, history});
  const {local, writeError} = outcome;
  if (local?.saved || local?.removed) refreshHistory();
  showCloudSaveError(outcome);
  if (local?.saved) return record;
  const message = writeError ? '保存到历史失败，请重试。'
    : local?.disabled ? '本机生图历史已停用。可在保存与备份中启用。'
      : '本机历史容量已满。可在保存与备份中调高上限。';
  throw Object.assign(new Error(t(message), {cause: writeError}), {denoiseHistorySaveMessage: message});
}

export async function syncRemovedImageJobBatch({batchId, finalPartial}, {cloud, queueUpload, history = imageJobHistory}) {
  if (!finalPartial || !cloud.enabled || !cloud.ready) return {};
  try {
    const record = await history.read(batchId);
    if (!record) return {};
    const slots = record.images.flatMap((_, slot) => imageHistoryCloudFrame(record, slot) ? [] : [slot]);
    if (!slots.length) return {};
    const original = {...record, cloud: undefined, images: slots.map(slot => record.images[slot]),
      imageIndices: slots.map(slot => record.imageIndices?.[slot] ?? slot)};
    return await saveImageJobBatch(record, {cloud, queueUpload, history, original, requireExisting: true, upload: true});
  } catch (uploadError) {
    return {uploadError};
  }
}

export async function readImageHistoryForDisplay({readHistory = readImageHistory,
  readJobStatuses = readImageJobStatuses, jobIds = []} = {}) {
  const records = await readHistory();
  try {
    const statuses = await readJobStatuses([...new Set([...records.map(({id}) => id), ...jobIds])]);
    return {records, statuses};
  } catch {
    return {records, statuses: null};
  }
}

export async function deleteImageHistorySelection(records, {remove = deleteImageHistoryRecord} = {}) {
  const deleted = [];
  const changed = [];
  const failed = [];
  let markerChanged = false;
  for (const record of records) {
    const {id, label, mirrored} = record;
    try {
      const outcome = await remove(record);
      if (outcome.changed) changed.push(record);
      else if (outcome.deleted) {
        deleted.push(id);
        markerChanged ||= mirrored;
      }
    } catch (error) {
      markerChanged ||= Boolean(error?.markerSaved);
      failed.push({id, label, error});
    }
  }
  return {deleted, changed, failed, markerChanged};
}

export function createImageHistoryDeletion({waitForDeletionJob, hasActiveJob, jobQueue,
  withUploadsHeld = (_id, remove) => remove(), afterDelete = () => {}}) {
  async function readHistoryDeletionRequest(request) {
    const records = [];
    const skipped = [];
    const seen = new Set();
    for (const record of request.records) {
      const id = migrateImageJobResultId(record.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const label = record.label ?? record.castNo ?? record.seed;
      await waitForDeletionJob(id);
      let snapshot;
      try {
        snapshot = await readImageHistoryDeletionSnapshot(id);
      } catch (error) {
        skipped.push({id, label, error});
        continue;
      }
      if (hasActiveJob(id) || snapshot?.job && !snapshot.deletable) {
        skipped.push({id, label, reason: 'active'});
      } else if (snapshot?.deletable) {
        records.push({...snapshot, label});
      } else {
        skipped.push({id, label, reason: 'missing'});
      }
    }
    return {...request, records, skipped};
  }

  async function deleteHistoryImages(request) {
    const {deleted, changed, failed, markerChanged} = await deleteImageHistorySelection(request.records, {
      async remove(snapshot) {
        await waitForDeletionJob(snapshot.id);
        if (hasActiveJob(snapshot.id)) return {changed: true};
        return withUploadsHeld(snapshot.id, () => deleteImageHistoryRecord(snapshot, {
          removeJob: target => jobQueue.deleteFinishedResult(target),
        }));
      },
    });
    await afterDelete({deleted, failed, markerChanged});
    let current;
    if (changed.length) {
      current = await readHistoryDeletionRequest({...request, records: changed});
      failed.push(...current.skipped, ...current.records.map(({id, label}) => ({id, label, reason: 'changed'})));
      current.skipped = [];
    }
    return {deleted: deleted.length, failed, current};
  }

  return {readHistoryDeletionRequest, deleteHistoryImages};
}

export function selectedImageHistoryFrames(ids, records) {
  const selected = new Set(ids);
  const frames = [];
  for (const record of records) {
    if (!selected.has(record.id)) continue;
    const date = new Date(record.time ?? 0);
    if (!Number.isFinite(date.getTime())) date.setTime(0);
    for (let slot = 0; slot < record.images.length; slot++) {
      frames.push({record, slot, date});
    }
  }
  return frames;
}

export async function loadHistoryDownloadOriginal(record, slot, cloud, {signal} = {}) {
  signal?.throwIfAborted();
  const remote = imageHistoryCloudFrame(record, slot);
  if (remote && !cloud.ready) return CLOUD_ORIGINAL_LOCKED;
  try {
    return await readImageOriginal(record, slot, cloud, {signal});
  } catch (error) {
    signal?.throwIfAborted();
    if (remote && (!cloud.ready || error?.status === 401 || error?.code === 'gallery-locked')) return CLOUD_ORIGINAL_LOCKED;
    throw error;
  }
}

export function mountImageHistoryFeed({
  container, ratingForRecord, focusAnchor, onCountChange, viewerOptions, createViewer = createImageViewer,
  onDeleteRecord, canDeleteRecord, onSelect, onVisibleChange = () => {},
}) {
  let records = [];
  let criteria = {};
  let visible = [];
  const deferredRatings = new Map();
  const viewer = createViewer({
    ...viewerOptions,
    focusFallback: id => feed.getCard(id) ?? focusAnchor(),
    onClose() {
      if (!deferredRatings.size) return;
      deferredRatings.clear();
      render();
    },
  });
  const feed = mountImageFeed({
    container, focusAnchor, onDeleteRecord, canDeleteRecord, onToggleSelection: onSelect,
    onOpen: options => viewer.open(options),
  });

  function render() {
    visible = filterImageHistory(records, {
      ...criteria,
      ratingForRecord(record) {
        // Snapshot refreshes use pre-edit ratings until the viewer closes.
        return deferredRatings.has(record.id) ? deferredRatings.get(record.id) : ratingForRecord(record);
      },
    });
    const focusedTile = container.ownerDocument.activeElement;
    const hadTileFocus = container.contains(focusedTile);
    feed.update({jobs: [], history: visible});
    onVisibleChange(visible, criteria);
    if (hadTileFocus && !focusedTile.isConnected) focusAnchor()?.focus({preventScroll: true});
    onCountChange(records.length, visible.length);
    if (viewer.isOpen) viewer.update(feed.frames);
  }

  return {
    viewer,
    get visible() { return visible; },
    setSelection(selection) { feed.setSelection(selection); },
    update(nextRecords, nextCriteria) {
      if (criteria.rating !== nextCriteria.rating || criteria.query !== nextCriteria.query) deferredRatings.clear();
      records = nextRecords;
      criteria = nextCriteria;
      render();
    },
    refreshRating(id, previousRatings) {
      if (!criteria.rating || !records.some(record => record.id === id)) return;
      if (!viewer.isOpen) render();
      else if (!deferredRatings.has(id)) deferredRatings.set(id, previousRatings);
    },
    hide() {
      deferredRatings.clear();
      records = [];
      visible = [];
      viewer.close();
      feed.setSelection({mode: false, ids: []});
      feed.update({jobs: [], history: []});
    },
    refreshLanguage() {
      if (criteria.query && records.some(record => record.processing?.kind === 'denoise')) render();
      feed.refreshLanguage();
      viewer.refreshLanguage();
    },
  };
}

export function initializeImages(getPrompt, cloud, {
  notify = () => {}, getPresentationAspect = () => undefined, getMaskContentRows = () => [], getPromptSource,
  imageRatings = () => null, ratingForImage, onRateImage, canRate,
  shareContext,
  onDeleteRecord, onHistoryVisible, onHistorySelect,
  onRemoteHistoryChange = () => {}, onReferenceAvailabilityChange = () => {},
} = {}) {
  const byId = id => document.getElementById(id);
  const plate = byId('imageStudio');
  const drawer = byId('imageDrawer');
  const form = byId('imageForm');
  const resourceSelect = byId('imageProvider');
  const studioResource = byId('openStudioResource');
  const model = byId('imageModel');
  const connect = byId('imageGoogle');
  const generate = byId('imageGenerate');
  const promptRequired = byId('imagePromptRequired');
  const connection = byId('imageConnection');
  const status = byId('imageStatus');
  const cloudStatus = byId('imageCloudStatus');
  const feedContainer = byId('imageFeed');
  const feedStatus = byId('imageFeedStatus');
  const history = byId('imageRecords');
  const historyStatus = byId('imageHistoryStatus');

  const selection = readImageSelection();
  const controls = initializeImageControls(readImagePreferences(selection),
    change => mutateImagePreferences(change, selection), {getMaskContentRows, getBackgroundOmission});

  function getBackgroundOmission(captured) {
    const context = getPrompt();
    if (!hasGeneratedPrompt(context)) return;
    return studioPromptForImage(context, captured, getPromptSource).backgroundText;
  }

  const ratingOptions = {ratingForImage, canRate, onRateImage: onRateImage && ((record, index, feedback) => {
    const previousRatings = historyFeed.viewer.isOpen ? imageRatings(record) : undefined;
    const changed = onRateImage(record, index, feedback);
    if (changed !== false) {
      imageRatingSync.refresh(record.id, index);
      historyFeed.refreshRating(record.id, previousRatings);
    }
    return changed;
  })};
  let availability;
  let authenticating = false;
  let resources = new Map();
  const authorizations = new Map();
  const pendingEndpointIdentities = new Map();
  let expiryTimer;
  const jobStates = new Map();
  const jobRecords = new Map();
  const jobFrameBlobs = new Map();
  let feedHistory = [];
  let feedHistoryById = new Map();
  let feedJobStatuses = null;
  let historyJobStatuses = null;
  let feedRead = 0;
  let feedRefreshScheduled = false;
  let feedOpened = false;
  let historyChannel;
  try {
    if (typeof BroadcastChannel === 'function') historyChannel = new BroadcastChannel('moonlight-image-history');
  } catch {}
  let historyOpen = false;
  let historyRead = 0;
  let historyCriteria = {rating: '', query: ''};
  let uploadQueue = Promise.resolve();
  const failedCloudUploads = new Map();
  const cloudUploadListeners = new Set();
  const deletingImages = new Map();
  let cloudUploadRetryVersion = 0;
  const queuedCloudUploads = new Set();
  let activeCloudUpload;
  const cloudUploadCounts = new Map();
  let uploadsPending = 0;
  let statusMessage = '';
  let statusError = false;
  let cloudStatusMessage = '';
  let cloudStatusError = false;
  let historyStatusMessage = '';
  let historyStatusError = false;
  const jobQueue = new ImageJobQueue({
    run: runJob,
    canRun: canRunImageJob,
    concurrencyForResource: (id, requested) => resources.get(id)?.concurrency ?? requested ?? 1,
    onChange: receiveJobUpdate,
  });
  const historySaver = createImageJobHistorySaver({
    getJob: id => jobQueue.get(id), save: persistJobHistory,
    acknowledge: (id, indices) => jobQueue.acknowledgeSaved(id, indices),
    autoSync: () => cloud.enabled,
  });
  const jobsView = mountImageJobView({
    plate, container: feedContainer, messages: byId('imageJobMessages'),
    focusAnchor() {
      if (!generate.disabled) return generate;
      return !studioResource.hidden && !studioResource.disabled ? studioResource : drawer;
    },
    elapsed: id => jobQueue.elapsed(id),
    cancel: id => jobQueue.cancel(id), retry: id => retryJob(id),
    confirmEndpointChange: id => retryJob(id, true),
    onOpen: openFeedImage,
    onDeleteRecord,
    canDeleteRecord: (record, job) => canDeleteImage(record?.id ?? job.resultId, feedJobStatuses),
  });
  const imageShareDialog = shareContext && createImageShareDialog({
    document,
    getContext: shareContext,
    getLocation: () => document.defaultView?.location ?? globalThis.location,
  });
  const viewerOptions = {
    document, ...ratingOptions, cloud, onDeleteRecord,
    ...(imageShareDialog && {
      onShareImage: options => imageShareDialog.open(options),
      closeShareImage: owner => imageShareDialog.close(owner),
    }),
    isUploading: record => cloudUploadCounts.has(record?.id),
  };
  const viewer = createImageViewer({
    ...viewerOptions,
    canDeleteRecord: record => canDeleteImage(record.id, feedJobStatuses),
    focusFallback(id) {
      const card = feed.getCard(id);
      return card?.isConnected && !card.disabled && !card.closest('[hidden], [inert]') ? card : drawer;
    },
  });
  const feed = mountImageFeed({
    container: feedContainer, empty: byId('imageEmpty'), jobView: jobsView,
    focusAnchor: () => drawer, onDeleteRecord, canDeleteRecord: record => canDeleteImage(record.id, feedJobStatuses),
    onOpen: openFeedImage,
  });
  const historyFeed = mountImageHistoryFeed({
    container: history, ratingForRecord: imageRatings,
    viewerOptions: {...viewerOptions, canDeleteRecord: record => canDeleteImage(record.id, historyJobStatuses)},
    focusAnchor: () => byId('ratingFilter').querySelector('[aria-pressed="true"]'),
    onDeleteRecord, canDeleteRecord: record => canDeleteImage(record.id, historyJobStatuses),
    onSelect: onHistorySelect, onVisibleChange(records) {
      onHistoryVisible?.(records, historyJobStatuses !== null);
    },
    onCountChange(total, visible) {
      showHistoryStatus(total
        ? visible ? '' : () => t('没有符合筛选条件的生图记录。')
        : () => t('此浏览器还没有生图记录。'));
    },
  });
  historyChannel?.addEventListener('message', event => {
    if (Array.isArray(event.data?.deletions)) forgetDeletedImages(event.data.deletions);
    onRemoteHistoryChange();
    refreshFeedHistory();
    void refreshHistorySnapshot();
  });

  const imageSettings = initializeImageSettings({
    verify: (provider, values, id, signal) => verifyAPIResource(provider, values, {
      id, signal, authorization: authorizations.get(id),
    }),
    async save(draft) {
      const saved = await saveAPIResource(draft);
      if (!saved) return saved;
      if (saved.provider === 'gemini-oauth' && currentGoogleToken(draft.verification?.authorization, saved.config)) {
        authorizations.set(saved.id, draft.verification.authorization);
      }
      refreshAvailability();
      return {id: saved.id, name: saved.name, model: saved.config.model, concurrency: saved.concurrency};
    },
    async remove(id) {
      await removeAPIResource(id);
      authorizations.delete(id);
      delete selection.models[id];
      if (selection.resourceId === id) selection.resourceId = '';
      saveImageSelection(selection);
      refreshAvailability();
    },
    google: changeGoogle,
  });
  studioResource.onclick = () => {
    if (!availability) return;
    showStatus('');
    imageSettings.openAdd(studioResource, {
      provider: availability.get(resourceSelect.value)?.provider ?? 'custom',
      onSaved({id, model: savedModel}) {
        selection.resourceId = id;
        selection.models[id] = savedModel;
        saveImageSelection(selection);
        resourceSelect.value = id;
        refreshControls();
        byId('apiResourceEditor').addEventListener('close', () => {
          if (drawer.hidden) return;
          (resourceSelect.nextElementSibling?.matches('.fs-trigger')
            ? resourceSelect.nextElementSibling : resourceSelect).focus({preventScroll: true});
        }, {once: true});
      },
    });
  };

  function showStatus(message, error = false) {
    statusMessage = message;
    statusError = error;
    const text = typeof message === 'function' ? message() : message;
    status.textContent = text;
    status.setAttribute('role', error ? 'alert' : 'status');
    status.setAttribute('aria-live', error ? 'assertive' : 'polite');
    status.classList.toggle('image-error', error);
  }

  function showCloudStatus(message, error = false) {
    cloudStatusMessage = message;
    cloudStatusError = error;
    const text = typeof message === 'function' ? message() : message;
    const syncing = uploadsPending ? t('正在同步 {n} 批图片到云图库。', {n: uploadsPending}) : '';
    cloudStatus.textContent = syncing && text ? `${syncing} ${text}` : syncing + text;
    cloudStatus.setAttribute('role', error ? 'alert' : 'status');
    cloudStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
    cloudStatus.classList.toggle('image-error', error);
    cloudStatus.hidden = !cloudStatus.textContent;
  }

  function showHistoryStatus(message, error = false, busy = false) {
    historyStatusMessage = message;
    historyStatusError = error;
    historyStatus.textContent = typeof message === 'function' ? message() : message;
    historyStatus.setAttribute('role', error ? 'alert' : 'status');
    historyStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
    if (busy) history.setAttribute('aria-busy', 'true');
    else history.removeAttribute('aria-busy');
  }

  const jobEventListeners = new Set();

  function subscribeJobEvents(listener) {
    if (typeof listener !== 'function') throw new TypeError('Image job event listener must be a function.');
    jobEventListeners.add(listener);
    return () => jobEventListeners.delete(listener);
  }

  function emitJobEvent(event) {
    for (const listener of jobEventListeners) listener(event);
  }

  function renderFeed(jobs = jobQueue.jobs) {
    feed.update({jobs, history: feedHistory, records: jobRecords});
    if (viewer.isOpen) viewer.update(feed.frames);
  }

  function openFeedImage({jobId, record, frameIndex, opener}) {
    const selected = record ?? jobRecords.get(jobStates.get(jobId)?.batchId);
    if (selected) viewer.open({frames: feed.frames, record: selected, frameIndex, opener});
  }

  function refreshFeedHistory() {
    if ((!feedOpened && !jobStates.size) || feedRefreshScheduled) return;
    feedRefreshScheduled = true;
    const read = ++feedRead;
    queueMicrotask(async () => {
      feedRefreshScheduled = false;
      let snapshot;
      try {
        snapshot = await readImageHistoryForDisplay({jobIds: [...jobStates.values()].map(job => job.batchId)});
      } catch {
        if (read === feedRead) feedStatus.textContent = t('无法读取此浏览器的生图记录。');
        return;
      }
      if (read !== feedRead) return;
      const {records, statuses} = snapshot;
      feedStatus.textContent = '';
      feedJobStatuses = statuses;
      feedHistory = records;
      feedHistoryById = new Map(records.map(record => [record.id, record]));
      const jobs = jobQueue.jobs;
      for (const job of jobs) updateDisplayedJob(job);
      renderFeed(jobs);
    });
  }

  function announceFeedHistoryChange(deletions) {
    refreshFeedHistory();
    try { historyChannel?.postMessage(deletions ? {deletions} : 'changed'); } catch {}
  }

  function jobStateForResult(resultId) {
    for (const entry of jobStates) {
      if (entry[1].batchId === resultId) return entry;
    }
    return [];
  }

  function hasActiveJob(resultId) {
    const [, state] = jobStateForResult(resultId);
    return Boolean(state && (!historyTerminal(state) || !state.settled || state.removing));
  }

  async function waitForDeletionJob(resultId) {
    const [jobId, state] = jobStateForResult(resultId);
    if (!state || !historyTerminal(state)) return;
    await historySaver.whenIdle(jobId);
    await jobQueue.waitForResultWrites(resultId);
  }

  function canDeleteImage(id, statuses) {
    return statuses !== null && !hasActiveJob(id) && !['queued', 'running'].includes(statuses.get(migrateImageJobResultId(id)));
  }

  function forgetDeletedImages(deletions) {
    const deletedIds = new Set(deletions);
    viewer.closeDeletedRecords(deletedIds);
    historyFeed.viewer.closeDeletedRecords(deletedIds);
    feedHistory = feedHistory.filter(record => !deletedIds.has(record.id));
    for (const id of deletedIds) {
      cancelQueuedCloudUpload(id, {includeStaged: true});
      const [jobId] = jobStateForResult(id);
      if (jobId !== undefined) historySaver.cancel(jobId);
      feedHistoryById.delete(id);
      jobRecords.delete(id);
      jobFrameBlobs.delete(id);
      jobQueue.forgetDeletedResult(id);
    }
    renderFeed();
  }

  async function withUploadsHeld(id, remove) {
    // A queued upload for an unmirrored row has no persistent marker to consult.
    const uploads = [...queuedCloudUploads, activeCloudUpload].filter(item => item?.record.id === id);
    let settle;
    if (uploads.length) {
      const decision = new Promise(resolve => { settle = resolve; });
      for (const upload of uploads) upload.deletion = decision;
    }
    let removed = false;
    deletingImages.set(id, (deletingImages.get(id) ?? 0) + 1);
    try {
      const outcome = await remove();
      removed = outcome.deleted === true;
      return outcome;
    } finally {
      const remaining = deletingImages.get(id) - 1;
      if (remaining) deletingImages.set(id, remaining);
      else deletingImages.delete(id);
      settle?.(removed);
    }
  }

  async function refreshAfterImageDeletion({deleted, failed, markerChanged}) {
    const removedJobs = new Set(failed.filter(({error}) => error?.jobRemoved).map(({id}) => id));
    if (deleted.length) {
      forgetDeletedImages(deleted);
      announceFeedHistoryChange(deleted);
    } else if (markerChanged || removedJobs.size) {
      announceFeedHistoryChange();
    }
    if (removedJobs.size) {
      viewer.closeDeletedRecords(removedJobs);
      historyFeed.viewer.closeDeletedRecords(removedJobs);
      renderFeed();
    }
    if (deleted.length || removedJobs.size) await refreshHistorySnapshot();
  }

  const {readHistoryDeletionRequest, deleteHistoryImages} = createImageHistoryDeletion({
    waitForDeletionJob, hasActiveJob, jobQueue, withUploadsHeld, afterDelete: refreshAfterImageDeletion,
  });

  function downloadHistoryImages(ids, {signal, onProgress} = {}) {
    const frames = selectedImageHistoryFrames(ids, historyFeed.visible);
    return downloadHistorySelection(frames, {
      signal, onProgress,
      zipFilename: 'moonlight-images-' + imageDownloadTimestamp(new Date()) + '.zip',
      entryName: ({record, slot, date}, blob) => imageDownloadFilename(record, slot, blob.type, date),
      downloadZip: (blob, name) => downloadImageBlob(document, blob, name),
      async downloadSingle({record, slot}, {signal}) {
        try {
          await downloadImageOriginal(document, record, slot, cloud, {signal});
        } catch {
          if (!signal?.aborted) notify(() => t('有 {n} 张原图未能下载。', {n: 1}), 'error');
        }
      },
      loadOriginal: ({record, slot}, {signal}) => loadHistoryDownloadOriginal(record, slot, cloud, {signal}),
      notify: (tone, key, params) => notify(() => t(key, params), tone),
    });
  }

  function openFeed() {
    feedOpened = true;
    refreshFeedHistory();
  }

  function jobMessage(job) {
    if (job.status === 'failed') return () => localizeImageJobError(job);
    if (job.status === 'cancelled' && job.startedAt != null) return () => t('已发送的请求仍可能计费。');
    if (job.status === 'partial') return () => t('{done}/{total} 张完成', {
      done: job.frames.filter(frame => frame.status === 'completed').length, total: job.frames.length,
    });
    if (job.status !== 'completed') return '';
    return () => {
      const done = job.frames.filter(frame => frame.status === 'completed').length;
      let message = t('已生成 {n} 张图片。', {n: done}).trim();
      if (job.result?.warning) message += ' ' + t('后续请求未完成。').trim() + ' ' + localizeImageJobError(job, job.result.warning);
      return message;
    };
  }

  function jobCardMessage(job) {
    return job.status === 'partial' || (job.status === 'completed' && !job.result?.warning) ? '' : jobMessage(job);
  }

  function queueCloudUpload(record, staged, upload, retry) {
    if (!cloud.enabled) {
      if (staged?.saved) void releaseStagedCloudImageHistory(record.id).catch(() => {});
      showCloudStatus(() => [t('自动同步已关闭。'), staged?.saved && t('本机已保留原图。')].filter(Boolean).join(' '));
      return;
    }
    const queued = {record, staged, upload, retryVersion: cloudUploadRetryVersion};
    failedCloudUploads.delete(record.id);
    queuedCloudUploads.add(queued);
    cloudUploadCounts.set(record.id, (cloudUploadCounts.get(record.id) ?? 0) + 1);
    uploadsPending++;
    refreshViewerSyncState();
    showCloudStatus(staged?.overLimit ? () => t('本机历史已超过设置上限，新生成的原图已保留。') : '');
    uploadQueue = uploadQueue.then(async () => {
      if (!queuedCloudUploads.delete(queued)) return;
      activeCloudUpload = queued;
      const {record, staged, upload} = queued;
      let messages = [];
      let warning = false;
      let uploaded = false;
      let skipped = false;
      const hasHistoryRecord = staged?.saved || retry?.fromHistory;
      try {
        if (queued.deletion && await queued.deletion) skipped = true;
        else if (retry && !retry.canContinue()) {
          if (queued.retryVersion === cloudUploadRetryVersion) failedCloudUploads.set(record.id, retry.entry);
          skipped = true;
        } else {
          const thin = await upload(record);
          if (!thin || queued.deletion && await queued.deletion) skipped = true;
          else {
            uploaded = true;
            failedCloudUploads.delete(record.id);
            if (queued.retryVersion === cloudUploadRetryVersion) {
              for (const listener of cloudUploadListeners) listener(record.id);
            }
            const merged = hasHistoryRecord && await withImageHistoryDeletionLock(async () => {
              if (await readImageHistoryMarker(record.id)) return null;
              return await replaceImageHistoryWithCloud(record, thin) ? null : mergeCloudImageHistory([thin]);
            });
            messages.push(() => t('图片已保存到云图库。'));
            if (merged?.removed) messages.push(() => t('移除了 {n} 批已有云端备份的本地缓存。', {n: merged.removed}));
          }
        }
      } catch (error) {
        if (error.code === 'cloud-sync-disabled') {
          messages = [() => t('自动同步已关闭。')];
        } else {
          if (!uploaded && queued.retryVersion === cloudUploadRetryVersion) {
            for (const listener of cloudUploadListeners) listener(record.id, {id: record.id, error});
            if (!record.cloud && (hasHistoryRecord || jobRecords.has(record.id)) && cloud.enabled) {
              failedCloudUploads.set(record.id, {upload, signature: cloudUploadSignature(record), error});
            }
          }
          messages = uploaded
            ? [() => `${t('图片已保存到云图库。')} ${t('暂时无法更新本机历史。')}`]
            : [() => `${t('云图库同步失败。')} ${localizeAppError(error)}`];
          warning = true;
        }
      } finally {
        activeCloudUpload = undefined;
        if (staged?.saved) await releaseStagedCloudImageHistory(record.id).catch(() => {});
      }
      if (!skipped) try {
        const local = await readImageHistory();
        if (failedCloudUploads.size) {
          const retainedIds = new Set(local.map(item => item.id));
          for (const id of failedCloudUploads.keys()) {
            if (!retainedIds.has(id) && !jobRecords.has(id)) failedCloudUploads.delete(id);
          }
        }
        const limits = readHistoryLimits();
        const entry = local.find(item => item.id === record.id);
        if (entry) {
          if (!uploaded && !entry.cloud) messages.push(() => t('本机已保留原图。'));
          if (local.length > limits.imageCount || local.reduce((sum, item) => sum + item.size, 0) > imageHistoryByteLimit(limits)) {
            messages.push(() => t('本机历史已超过设置上限，可在保存与备份中整理原图或调高上限。'));
            warning = true;
          }
        } else if (uploaded) {
          messages.push(() => t(limits.imageCount
            ? '本机历史未写入。可在保存与备份中整理原图或调高上限，再同步预览图。' : '本机生图历史已停用。'));
          warning = Boolean(limits.imageCount) || warning;
        } else {
          const available = jobRecords.has(record.id);
          messages.push(() => t('本机未保存这一批原图。')
            + (available ? ` ${t('可从当前生图结果下载。')}` : ''));
        }
      } catch {
        messages.push(() => t('暂时无法确认本机历史。'));
        warning = true;
      }
      if (historyOpen) void refreshHistorySnapshot();
      announceFeedHistoryChange();
      releaseCloudUpload(record.id);
      refreshViewerSyncState();
      uploadsPending--;
      showCloudStatus(() => messages.map(message => message()).join(' '), warning);
    });
  }

  async function waitForCloudUploads() {
    let observed;
    do {
      observed = uploadQueue;
      await observed;
    } while (observed !== uploadQueue);
  }

  function discardCloudUploadRetries() {
    cloudUploadRetryVersion++;
    failedCloudUploads.clear();
  }

  function cancelQueuedCloudUpload(recordId, {includeStaged = false} = {}) {
    if (includeStaged) failedCloudUploads.delete(recordId);
    for (const queued of queuedCloudUploads) {
      if (queued.record.id !== recordId || (!includeStaged && queued.staged?.saved)) continue;
      queuedCloudUploads.delete(queued);
      releaseCloudUpload(queued.record.id);
      if (queued.staged?.saved) void releaseStagedCloudImageHistory(recordId).catch(() => {});
      queued.record = queued.staged = queued.upload = null;
      uploadsPending--;
      if (!uploadsPending) showCloudStatus('');
    }
    refreshViewerSyncState();
  }

  cloud.onSettingsChange(() => {
    if (cloud.enabled) return;
    discardCloudUploadRetries();
    if (!queuedCloudUploads.size) return;
    for (const queued of queuedCloudUploads) {
      const {record, staged} = queued;
      if (staged?.saved) void releaseStagedCloudImageHistory(record.id).catch(() => {});
      releaseCloudUpload(record.id);
      queued.record = queued.staged = queued.upload = null;
    }
    uploadsPending -= queuedCloudUploads.size;
    queuedCloudUploads.clear();
    showCloudStatus(() => t('自动同步已关闭。'));
    refreshViewerSyncState();
  });

  function releaseCloudUpload(recordId) {
    const count = cloudUploadCounts.get(recordId) ?? 0;
    if (count <= 1) cloudUploadCounts.delete(recordId);
    else cloudUploadCounts.set(recordId, count - 1);
  }

  function refreshViewerSyncState() {
    if (viewer.isOpen) viewer.refreshSyncState();
    if (historyFeed.viewer.isOpen) historyFeed.viewer.refreshSyncState();
  }

  function updatePromptAvailability() {
    const resource = availability?.get(resourceSelect.value);
    const ready = resource?.provider === 'gemini-oauth' ? resource.connected : resource?.ready;
    const context = getPrompt();
    generate.disabled = !canGenerateImage(context, ready, model.value);
    promptRequired.textContent = t('请先生成提示词');
    promptRequired.hidden = hasGeneratedPrompt(context);
    controls.setPresentationAspect(getPresentationAspect());
    controls.refreshMaskContent();
  }

  async function matchPresentationAspect(aspect) {
    if (!availability?.has(resourceSelect.value) || !model.value) return;
    try {
      const size = await controls.matchPresentationAspect(aspect);
      if (size) notify(() => t('图像尺寸已随展示形式调整为 {size}。', {size}));
    } catch (error) {
      notify(() => localizeAppError(error), 'error');
    }
  }

  function refreshControls() {
    const id = resourceSelect.value;
    const resource = availability?.get(id);
    const google = resource?.provider === 'gemini-oauth';
    const models = resource?.ready ? resource.models : [];
    const preferred = selection.models[id];
    const selected = selectedImageModel(resource, preferred);
    setModelOptions(model, models, selected, t('请先验证接口'));
    byId('imageAuth').hidden = !google || !resource.ready;
    connect.textContent = t(resource?.connected ? '断开 Google 授权' : '使用 Google 登录');
    resourceSelect.disabled = !availability?.size;
    byId('imageResourceChoice').hidden = !availability?.size;
    studioResource.hidden = Boolean(availability?.size);
    connect.disabled = authenticating;
    if (authenticating) {
      form.setAttribute('aria-busy', 'true');
      connect.setAttribute('aria-busy', 'true');
    } else {
      form.removeAttribute('aria-busy');
      connect.removeAttribute('aria-busy');
    }
    model.disabled = !models.length;
    updatePromptAvailability();
    updateModelControls();

    if (!availability) connection.textContent = t('浏览器未允许本站使用本地存储。');
    else if (!resource) connection.textContent = '';
    else if (!resource.ready) connection.textContent = t('请先验证接口');
    else if (google) connection.textContent = t(resource.connected
      ? '已授权 Google Cloud，使用此项目的 Vertex AI 配额。'
      : '请登录 Google 并授权 Vertex AI 调用。');
    else if (resource.provider === 'custom') connection.textContent = t(resource.format === 'gemini' ? 'Gemini 兼容协议' : 'OpenAI Images 兼容协议');
    else connection.textContent = '';
    connection.hidden = !connection.textContent;
  }

  function refreshResourceOptions(rows, preferred = selection.resourceId) {
    const labels = rows.map(({id, name, provider}) => {
      const resourceName = localizedAPIResourceName({name, provider});
      const providerName = localizedAPIProviderName(provider);
      return [id, resourceName === providerName ? providerName
        : t('{label}：{value}', {label: resourceName, value: providerName})];
    });
    const placeholderText = t('请先添加 API 资源');
    if (resourceSelect.options.length !== labels.length + 1 || resourceSelect.options[0]?.value !== ''
      || resourceSelect.options[0]?.text !== placeholderText
      || resourceSelect.options[0]?.disabled !== Boolean(labels.length) || labels.some(([id, label], index) => {
      const option = resourceSelect.options[index + 1];
      return option.value !== id || option.text !== label;
    })) {
      const placeholder = new Option(placeholderText, '');
      placeholder.disabled = Boolean(labels.length);
      resourceSelect.replaceChildren(placeholder, ...labels.map(([id, label]) => new Option(label, id)));
    }
    const selected = selectedImageResource(rows, preferred)?.id ?? '';
    if (resourceSelect.value !== selected) resourceSelect.value = selected;
  }

  function refreshAvailability() {
    let available;
    try {
      const rows = readAPIResources();
      resources = new Map(rows.map(row => [row.id, row]));
      available = rows.map(({id, provider, name, config, concurrency}) => {
        const authorization = authorizations.get(id);
        if (authorization && !currentGoogleToken(authorization, config)) authorizations.delete(id);
        const description = describeImageResources({[provider]: config}, authorizations.get(id));
        return {...description.resources[provider], ...description.providers[provider], id, provider, name, concurrency};
      });
    } catch { resources = new Map(); }
    for (const id of authorizations.keys()) if (!resources.has(id)) authorizations.delete(id);
    clearTimeout(expiryTimer);
    if (authorizations.size) {
      const expiry = Math.min(...Array.from(authorizations.values(), value => value.expires));
      expiryTimer = setTimeout(refreshAvailability, Math.max(0, expiry - Date.now()));
    }
    availability = available && new Map(available.map(row => [row.id, row]));
    const rows = available ?? [];
    refreshResourceOptions(rows);
    imageSettings.update(available);
    studioResource.disabled = !available;
    refreshControls();
    refreshJobPauseReasons();
    jobQueue.refresh();
  }

  function jobResource(job) {
    return (!job.retried && job.snapshot.resource) || resources.get(job.snapshot.resourceId);
  }

  function jobAuthorization(job, resource = jobResource(job)) {
    if ((resource?.provider ?? job.snapshot.provider) !== 'gemini-oauth') return undefined;
    const authorization = authorizations.get(job.snapshot.resourceId);
    return currentGoogleToken(authorization, resource?.config) ? authorization : null;
  }

  function canRunImageJob(job) {
    if (job.snapshot.provider !== 'gemini-oauth') return true;
    if (!resources.has(job.snapshot.resourceId)) return true;
    const resource = jobResource(job);
    // Dispatch reports endpoint changes; waiting for authorization cannot resolve them.
    if (job.retried && !sameImageEndpoint(job.snapshot.endpointIdentity, resource)) return true;
    return Boolean(resource && jobAuthorization(job, resource));
  }

  function jobPauseReason(job) {
    if (job.status !== 'queued' || job.snapshot.provider !== 'gemini-oauth') return '';
    const captured = job.snapshot.resource?.config;
    const current = resources.get(job.snapshot.resourceId);
    if (!current) return () => t('此任务的接口已移除。');
    if (job.retried && !sameImageEndpoint(job.snapshot.endpointIdentity, current)) {
      return () => t('目标接口已更改。确认使用当前接口重试？');
    }
    if (!job.retried && captured && (captured.project !== current.config.project || captured.clientId !== current.config.clientId)) {
      return () => t('此任务需要原项目的 Google 授权。');
    }
    return jobAuthorization(job) ? '' : () => t('请先完成 Google 授权。');
  }

  function refreshJobPauseReasons() {
    for (const job of jobQueue.jobs) {
      if (job.status === 'queued') jobsView.warn(job.id, jobPauseReason(job));
    }
  }

  function updateQueueBusy() {
    const isBusy = jobQueue.jobs.some(job => job.status === 'queued' || job.status === 'running');
    if (isBusy) generate.setAttribute('aria-busy', 'true');
    else generate.removeAttribute('aria-busy');
  }

  async function changeGoogle(id) {
    const resource = availability?.get(id);
    if (authenticating) throw new Error(t('请等待当前 Google 授权操作结束。'));
    if (resource?.provider !== 'gemini-oauth' || !resource.ready) return '';
    authenticating = true;
    refreshControls();
    try {
      if (resource.connected) {
        authorizations.delete(id);
        return () => t('已断开 Google 授权。');
      }
      authorizations.set(id, await authorizeGoogle(resources.get(id).config));
      return () => t('Google 授权成功。');
    } finally {
      authenticating = false;
      refreshAvailability();
    }
  }

  function updateModelControls() {
    const resource = availability?.get(resourceSelect.value);
    const provider = resource?.provider;
    controls.update(provider, provider === 'openai' ? 'openai' : provider === 'custom' ? resource.format : 'gemini',
      model.value, provider !== 'custom' || resource.supportsReferences);
    onReferenceAvailabilityChange();
  }

  function jobResultRecord(job, historyRecord = null, frameBlobs = jobFrameBlobs.get(job.resultId) ?? new Map()) {
    return imageJobResultRecord(job, historyRecord, frameBlobs);
  }

  function updateDisplayedJob(job, stored = feedHistoryById.get(job.resultId)) {
    const id = job.resultId;
    const storedFrames = new Set(stored?.imageIndices ?? stored?.images.map((_, index) => index));
    const durable = job.status === 'completed' && job.originalsReleased
      && (job.frames.every(frame => storedFrames.has(frame.index)) || !jobRecords.has(id));
    let record = stored;
    if (durable) {
      jobRecords.delete(id);
      jobFrameBlobs.delete(id);
    } else {
      const frameBlobs = jobFrameBlobs.get(id) ?? new Map();
      record = jobResultRecord(job, stored, frameBlobs);
      if (record.images.length) {
        jobRecords.set(id, record);
        jobFrameBlobs.set(id, frameBlobs);
      } else {
        jobRecords.delete(id);
        jobFrameBlobs.delete(id);
      }
    }
    jobsView.update(job, jobCardMessage(job), job.status === 'failed' || Boolean(job.result?.warning), record);
  }

  function showCloudSaveError({locked, uploadError}) {
    if (uploadError) showCloudStatus(() => `${t('云图库同步失败。')} ${localizeAppError(uploadError)}`, true);
    else if (locked) showCloudStatus(() => t('请在保存与备份中解锁 Google Drive。'), true);
  }

  async function persistJobHistory(job, {indices, terminal, upload, signal}) {
    const completed = job.frames.filter(frame => frame.status === 'completed');
    const record = {...jobResultRecord({...job, frames: completed}), expectedFrameCount: job.frames.length};
    if (!record.provider || signal.aborted) return;
    function warnCurrent(warning) {
      const state = jobStates.get(job.id);
      if (!state || state.batchId !== record.id || signal.aborted) return;
      state.historyWarning = warning;
      jobsView.warn(job.id, warning);
    }
    const outcome = await saveImageJobBatch(record, {cloud, queueUpload: queueCloudUpload, terminal, signal,
      upload: upload && indices.length === job.frames.length, completedFrameIndices: completed.map(frame => frame.index)});
    const {local, writeError} = outcome;
    const saved = local?.saved || local?.metadataSaved || local?.confirmedImageIndices?.length;
    if (saved && historyOpen) void refreshHistorySnapshot();
    if (saved || local?.removed) announceFeedHistoryChange();
    if (signal.aborted || local?.cancelled) return;
    if (writeError) {
      warnCurrent(() => t(' 此浏览器无法保存本次生图记录。可在保存与备份检查容量，或下载当前原图。').trim());
    } else if (indices.length && local?.disabled) warnCurrent(() => t('本机生图历史已停用。').trim());
    else if (indices.length && !local?.saved) {
      warnCurrent(() => t(' 本机历史容量已满。可等待正在上传的批次处理完毕、在保存与备份调高上限，或下载当前原图。').trim());
    } else if (indices.length) warnCurrent('');
    showCloudSaveError(outcome);
    return local;
  }

  function receiveJobUpdate({type, job, id, batchId: removedBatchId, finalPartial, historyDeleted}) {
    emitJobEvent({type, id, job: job ? {id: job.id, status: job.status} : null});
    if (type === 'remove') {
      const batchId = removedBatchId;
      cancelQueuedCloudUpload(batchId);
      pendingEndpointIdentities.delete(id);
      jobStates.delete(id);
      historySaver.remove(id);
      jobsView.remove(id);
      jobRecords.delete(batchId);
      jobFrameBlobs.delete(batchId);
      updateQueueBusy();
      if (!historyDeleted) {
        renderFeed();
        void syncRemovedImageJobBatch({batchId, finalPartial}, {cloud, queueUpload: queueCloudUpload}).then(showCloudSaveError);
      }
      return;
    }
    const recovered = type === 'recovered';
    if (recovered) void hydrateRecoveredHistory(job);
    else historySaver.update(job);
    if (['queued', 'running', 'completed'].includes(job.status)) pendingEndpointIdentities.delete(job.id);
    const previousState = jobStates.get(job.id);
    const previous = previousState?.status;
    const batchId = job.resultId;
    jobStates.set(job.id, {...previousState, status: job.status, batchId, removing: job.removing, settled: job.settled});
    const message = jobMessage(job);
    const failed = job.status === 'failed';
    updateDisplayedJob(job);
    const pauseReason = jobPauseReason(job);
    if (job.persistenceError) jobsView.warn(job.id, () => t('此任务无法在刷新后恢复。'));
    else if (pauseReason) jobsView.warn(job.id, pauseReason);
    else if (['queued', 'running'].includes(job.status) || jobStates.get(job.id).historyWarning) {
      jobsView.warn(job.id, jobStates.get(job.id).historyWarning || '');
    }
    updateQueueBusy();
    renderFeed();
    if (previousState && (historyTerminal(previousState) !== historyTerminal(job) || previousState.settled !== job.settled)) {
      if (historyOpen) void refreshHistorySnapshot();
      announceFeedHistoryChange();
    }

    if (!recovered && ['completed', 'partial', 'failed'].includes(job.status)
      && previous !== job.status && !isImagePlateOnScreen(plate)) {
      const seed = job.snapshot.context.castNo ?? job.snapshot.context.seed;
      notify(() => t('生图 · Nº {seed} · {message}', {
        seed, message: typeof message === 'function' ? message() : message,
      }),
        failed ? 'error' : job.status === 'partial' || job.result?.warning ? 'warning' : 'success');
    }
  }

  async function hydrateRecoveredHistory(job) {
    const record = await readImageHistoryRecord(job.resultId).catch(() => null);
    const latest = jobQueue.get(job.id);
    if (!latest || latest.removing) return;
    historySaver.update(latest, {recover: true});
    if (record && latest.status !== 'completed') {
      feedHistoryById.set(record.id, record);
      updateDisplayedJob(latest, record);
      renderFeed();
    }
    refreshFeedHistory();
  }
  function runJob(job, callbacks) {
    return dispatchImageJob(job, {
      getResource: id => readAPIResources().find(resource => resource.id === id),
      getAuthorization: jobAuthorization, callbacks,
      onUnauthorized(authorization) {
        const {resourceId} = job.snapshot;
        if (!authorization || authorizations.get(resourceId) !== authorization) return;
        authorizations.delete(resourceId);
        refreshAvailability();
      },
    });
  }

  async function retryJob(id, confirmed = false) {
    const job = jobQueue.get(id);
    if (!job || !['failed', 'cancelled', 'interrupted', 'partial'].includes(job.status)) return false;
    const resource = resources.get(job.snapshot.resourceId);
    if (!resource) {
      jobsView.warn(id, () => t('此任务的接口已移除。'));
      return false;
    }
    jobsView.warn(id, '');

    const initialIdentity = imageEndpointIdentity(resource);
    const endpointChanged = !sameImageEndpoint(job.snapshot.endpointIdentity, resource);
    let presentedIdentity;
    if (endpointChanged) {
      if (!confirmed) {
        pendingEndpointIdentities.set(id, initialIdentity);
        jobsView.requireEndpointConfirmation(id);
        return false;
      }
      presentedIdentity = pendingEndpointIdentities.get(id);
      if (!sameImageEndpoint(presentedIdentity, resource)) {
        pendingEndpointIdentities.set(id, initialIdentity);
        jobsView.requireEndpointConfirmation(id);
        return false;
      }
    }

    const historyRecord = job.frames.some(frame => frame.status === 'completed' && !frame.image)
      ? await readImageHistoryRecord(job.resultId).catch(() => null) : null;

    const latest = jobQueue.get(id);
    const latestResource = resources.get(job.snapshot.resourceId);
    if (!latest || latest.removing || latest.resultId !== job.resultId || latest.status !== job.status || !latestResource) return false;
    const latestIdentity = imageEndpointIdentity(latestResource);
    if (!sameImageEndpoint(initialIdentity, latestResource)
      || (endpointChanged && !sameImageEndpoint(presentedIdentity, latestResource))) {
      pendingEndpointIdentities.set(id, latestIdentity);
      jobsView.requireEndpointConfirmation(id);
      return false;
    }

    pendingEndpointIdentities.delete(id);
    jobsView.clearEndpointConfirmation(id);
    if (historyRecord) {
      feedHistoryById.set(historyRecord.id, historyRecord);
      updateDisplayedJob(latest, historyRecord);
    }
    const replacement = endpointChanged || !latest.snapshot.resource
      ? {resource: latestResource, endpointIdentity: latestIdentity} : null;
    return jobQueue.retry(id, replacement);
  }

  function hideHistory() {
    historyOpen = false;
    historyRead++;
    historyFeed.hide();
  }

  function showHistory(criteria) {
    if (criteria) historyCriteria = {...historyCriteria, ...criteria};
    historyOpen = true;
    showHistoryStatus(() => t('正在读取生图记录…'), false, true);
    return refreshHistorySnapshot();
  }

  async function refreshHistorySnapshot() {
    if (!historyOpen) return;
    const read = ++historyRead;
    try {
      const {records, statuses} = await readImageHistoryForDisplay();
      if (read === historyRead) {
        historyJobStatuses = statuses;
        historyFeed.update(records, historyCriteria);
      }
    } catch {
      if (read === historyRead) showHistoryStatus(() => t('无法读取此浏览器的生图记录。'), true);
    }
  }

  function refreshLanguage() {
    imageSettings.refreshLanguage();
    refreshResourceOptions(availability ? [...availability.values()] : [], resourceSelect.value);
    refreshControls();
    controls.refreshLanguage();
    jobsView.refreshLanguage(jobCardMessage);
    feed.refreshLanguage();
    viewer.refreshLanguage();
    imageShareDialog?.refreshLanguage();
    if (feedStatus.textContent) feedStatus.textContent = t('无法读取此浏览器的生图记录。');
    historyFeed.refreshLanguage();
    showStatus(statusMessage, statusError);
    showCloudStatus(cloudStatusMessage, cloudStatusError);
    showHistoryStatus(historyStatusMessage, historyStatusError, history.hasAttribute('aria-busy'));
  }

  resourceSelect.onchange = () => {
    selection.resourceId = resourceSelect.value;
    saveImageSelection(selection);
    refreshControls();
  };
  model.onchange = () => {
    selection.models[resourceSelect.value] = model.value;
    saveImageSelection(selection);
    updateModelControls();
  };
  connect.onclick = async () => {
    const id = resourceSelect.value;
    try {
      const message = await changeGoogle(id);
      showStatus(message || '');
    } catch (error) {
      showStatus(() => localizeAppError(error), true);
    }
  };

  form.noValidate = true;
  form.onsubmit = event => {
    event.preventDefault();
    if (generate.disabled) return;
    submitImageJob({context: getPrompt(), resource: resources.get(resourceSelect.value), model: model.value},
      {controls, jobQueue, showStatus, getMaskContentRows, getPromptSource});
  };

  refreshAvailability();
  onImageHistoryCapacityIncrease(() => {
    for (const job of jobQueue.jobs) historySaver.update(job, {capacityRaised: true});
  });
  void jobQueue.restore().then(() => {
    if (jobQueue.restoreError) showStatus(() => t('无法恢复中断的生图任务。'), true);
  });
  window.addEventListener('storage', event => {
    if (event.key === IMAGE_PREFERENCES_KEY) controls.refreshPreferences(() => readImagePreferences(selection));
    else if (event.key === null || event.key === API_RESOURCES_KEY) refreshAvailability();
  });
  window.addEventListener('hashchange', () => {
    if (location.hash === '#settings' || location.hash === '#historyBackup') refreshAvailability();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refreshFeedHistory();
    void refreshHistorySnapshot();
  });
  return {showHistory, hideHistory, refreshLanguage, updatePromptAvailability, matchPresentationAspect,
    deleteHistoryImages, downloadHistoryImages, readHistoryDeletionRequest,
    drainCloudUploads: canContinue => drainCloudUploads({
      waitForUploads: waitForCloudUploads, failedUploads: failedCloudUploads, readRecord: imageJobHistory.read,
      readJobRecord: id => jobRecords.get(id),
      watchUploads(listener) {
        cloudUploadListeners.add(listener);
        return () => cloudUploadListeners.delete(listener);
      },
      canContinue: () => cloud.enabled && canContinue(), isDeleting: id => deletingImages.has(id), queueUpload: queueCloudUpload,
    }),
    discardCloudUploadRetries,
    refreshBackgroundOmission: controls.refreshBackgroundOmission,
    historyRecords: () => historyFeed.visible,
    setHistorySelection: selection => historyFeed.setSelection(selection),
    getJobs: () => jobQueue.jobs,
    addReference: file => controls.addReference(file),
    referenceAvailability: () => controls.referenceAvailability(),
    saveProcessedImage: (sourceRecord, frameIndex, blob, processing) => saveProcessedImage(
      sourceRecord, frameIndex, blob, processing, {
        cloud, queueUpload: queueCloudUpload, showCloudSaveError,
        refreshHistory() {
          if (historyOpen) void refreshHistorySnapshot();
          announceFeedHistoryChange();
        },
      }),
    subscribeJobEvents,
    openFeed, closeOverlays() {
      controls.closePainter();
      controls.closeMaskContent();
      viewer.close();
      historyFeed.viewer.close();
    }, announceFeedHistoryChange};
}

export function canGenerateImage(promptContext, resourceReady, modelId) {
  return Boolean(hasGeneratedPrompt(promptContext) && resourceReady && modelId);
}

export async function drainCloudUploads({waitForUploads, failedUploads, readRecord, readJobRecord = () => null,
  canContinue, isDeleting, queueUpload, watchUploads = () => () => {}}) {
  const failures = new Map();
  const stopWatching = watchUploads((id, failure) => {
    if (failure) failures.set(id, failure);
    else failures.delete(id);
  });
  try {
    await waitForUploads();
    // Keep only the signature and original account/consent binding between attempts.
    for (const [id, entry] of [...failedUploads]) {
      if (!canContinue()) break;
      let stored;
      let readFailed = false;
      try { stored = await readRecord(id); }
      catch { readFailed = true; }
      if (!canContinue()) break;
      if (isDeleting(id) || failedUploads.get(id) !== entry) continue;
      const record = stored ?? readJobRecord(id);
      if (!record && readFailed) {
        failures.set(id, {id, error: entry.error});
        continue;
      }
      if (!record || record.cloud || cloudUploadSignature(record) !== entry.signature) {
        failedUploads.delete(id);
        continue;
      }
      queueUpload(record, null, entry.upload, {entry, canContinue, fromHistory: Boolean(stored)});
    }
    await waitForUploads();
    return {failedUploads: [...failures.values()]};
  } finally {
    stopWatching();
  }
}

export function cloudUploadSignature(record) {
  const frames = record.images.map((image, index) => [record.imageIndices?.[index] ?? index, image.type, image.size]);
  return JSON.stringify([record.time, frames]);
}
