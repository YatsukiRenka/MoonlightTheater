import {initializeImageSettings, setModelOptions} from './image-settings.mjs';
import {t} from './i18n.mjs';
import {localizeAppError} from './app-errors.mjs';
import {initializeImageControls} from './image-controls.mjs';
import {mountImageDeck} from './image-deck.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';
import {imageOptionRatio} from './image-options.mjs';
import {imageEndpointIdentity, ImageJobQueue, sameImageEndpoint} from './image-jobs.mjs';
import {isImagePlateOnScreen, localizeImageJobError, mountImageJobView} from './image-job-view.mjs';
import {IMAGE_PREFERENCES_KEY, mutateImagePreferences, readImagePreferences, readImageSelection, saveImageSelection,
  selectedImageModel, selectedImageResource} from './image-preferences.mjs';
import {
  imageHistoryCloudFrame, mergeCloudImageHistory, readImageHistory, readImageHistoryRecord, releaseStagedCloudImageHistory,
  replaceImageHistoryWithCloud, saveImageJobHistory, stageCloudImageHistory,
} from './image-history.mjs';
import {imageHistoryByteLimit, onImageHistoryCapacityIncrease, readHistoryLimits} from './history-limits.mjs';
import {money} from './image-usage.mjs';
import {filterImageHistory, imageHistoryDesignation, reconcileImageHistoryCards} from './history-page.mjs';
import {
  API_RESOURCES_KEY, localizedAPIProviderName, localizedAPIResourceName,
  readAPIResources, removeAPIResource, saveAPIResource, verifyAPIResource,
} from './api-resources.mjs';
import {authorizeGoogle, currentGoogleToken, describeImageResources, generateImage} from './image-client.mjs';
import {safeExternalLink} from './image-url.mjs';
import {hasGeneratedPrompt} from './prompt-history.mjs';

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

export function updateImageResultDeck(entry, record, createDeck) {
  if (entry.deck) {
    entry.deck.updateRecord(record);
    return false;
  }
  entry.deck = createDeck();
  return true;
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

function renderMetrics(container, metrics) {
  if (!metrics) return;
  const formatted = value => value.toLocaleString('zh-HK');
  const tokens = metrics.tokens?.total;
  const cost = metrics.cost;
  const subtitle = t(cost?.source === 'reported' ? '接口返回'
    : cost?.upperBound ? '估算上限' : cost?.source === 'catalog' ? '接口目录估算' : '官方参考价估算');
  const extra = metrics.extraCharges && cost?.source !== 'reported' ? ' · ' + t('附加费用另计') : '';
  const parts = [
    [t('耗时'), t('{n} 秒', {n: (metrics.elapsed / 1000).toFixed(1)})],
    [t('Token 合计'), tokens == null ? t('接口未返回') : formatted(tokens)],
    [t('费用'), cost ? money(cost.value, cost.currency) + ' · ' + subtitle + extra : t('暂无可用估算')],
  ];
  const list = document.createElement('dl');
  for (const [label, value] of parts) {
    const item = document.createElement('div');
    const term = document.createElement('dt');
    term.textContent = label;
    const data = document.createElement('dd');
    data.textContent = value;
    item.append(term, data);
    list.append(item);
  }
  container.replaceChildren(list);
  container.hidden = false;
}

function imageLanguageLabel(language) {
  return t(language === 'en' ? '英语' : language === 'ja' ? '日语' : '中文');
}

function imageLanguageCode(language) {
  return language === 'en' ? 'en' : language === 'ja' ? 'ja' : 'zh-CN';
}

function refreshDetailsLanguage(container) {
  const summary = container.querySelector('details summary');
  if (summary) summary.textContent = t('模型附带文字');
  const sources = container.querySelector('.image-sources');
  if (sources?.firstChild?.nodeType === 3) sources.firstChild.nodeValue = t('Google 搜索来源');
}

function clearResultSlot(entry) {
  entry.deck?.dispose();
  if (entry.sourceURL) URL.revokeObjectURL(entry.sourceURL);
  entry.frameBlobs?.clear();
  entry.container.replaceChildren();
  entry.deck = entry.stage = entry.preview = entry.sourceImage = entry.sourceURL = entry.record = undefined;
  entry.frameBlobs = undefined;
  entry.historyRecord = entry.metrics = entry.details = undefined;
}

export function createImageResultSlots({gallery, empty, focusAnchor}) {
  const slots = new Map();

  function remove(id) {
    const entry = slots.get(id);
    if (!entry) return;
    if (entry.container.contains(document.activeElement)) focusAnchor()?.focus({preventScroll: true});
    clearResultSlot(entry);
    entry.container.remove();
    slots.delete(id);
    empty.hidden = slots.size > 0;
  }

  return {
    get: id => slots.get(id),
    values: () => slots.values(),
    mount(job) {
      const id = job.resultId;
      let entry = slots.get(id);
      if (!entry) {
        const container = document.createElement('article');
        container.className = 'image-result-entry';
        container.dataset.jobId = job.id;
        const requestedRatio = imageOptionRatio(undefined, job.snapshot.options, null);
        if (requestedRatio !== null) container.style.setProperty('--plate-ratio', String(requestedRatio));
        gallery.append(container);
        entry = {container, jobId: job.id, frameBlobs: new Map()};
        slots.set(id, entry);
        empty.hidden = true;
      }
      return entry;
    },
    remove,
    removeJob(jobId) {
      for (const [id, entry] of slots) {
        if (entry.jobId === jobId) remove(id);
      }
    },
  };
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

  return {update, cancel, remove};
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

export function initializeImages(getPrompt, cloud, {
  notify = () => {}, imageRating = () => null, imageRatings = imageRating, ratingForImage, onRateImage, canRate,
} = {}) {
  const byId = id => document.getElementById(id);
  const plate = byId('imageStudio');
  const form = byId('imageForm');
  const resourceSelect = byId('imageProvider');
  const model = byId('imageModel');
  const connect = byId('imageGoogle');
  const generate = byId('imageGenerate');
  const promptRequired = byId('imagePromptRequired');
  const connection = byId('imageConnection');
  const status = byId('imageStatus');
  const cloudStatus = byId('imageCloudStatus');
  const empty = byId('imageEmpty');
  const gallery = byId('imageGallery');
  const preview = byId('imagePreview');
  const previewContent = byId('imagePreviewAsset');
  const history = byId('imageRecords');
  const historyStatus = byId('imageHistoryStatus');

  const selection = readImageSelection();
  const controls = initializeImageControls(readImagePreferences(selection), change => mutateImagePreferences(change, selection));
  const ratingOptions = {ratingForImage, canRate, onRateImage: onRateImage && ((record, index, feedback) => {
    const changed = onRateImage(record, index, feedback);
    if (changed !== false) {
      imageRatingSync.refresh(record.id, index);
      refreshHistoryRating(record.id);
    }
    return changed;
  })};
  let availability;
  let authenticating = false;
  let resources = new Map();
  const authorizations = new Map();
  const pendingEndpointIdentities = new Map();
  let expiryTimer;
  const focusAnchor = () => generate.disabled ? byId('openStudioResource') : generate;
  const entries = createImageResultSlots({
    gallery, empty, focusAnchor,
  });
  const jobStates = new Map();
  const historyEntries = new Map();
  let historyRecords = [];
  let activePreview;
  let historyOpen = false;
  let historyRead = 0;
  let historyCriteria = {rating: '', query: ''};
  let uploadQueue = Promise.resolve();
  const queuedCloudUploads = new Set();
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
    plate, section: byId('imageQueue'), list: byId('imageJobs'),
    focusAnchor: () => {
      if (!generate.disabled) return generate;
      const heading = byId('imageQueueHeading');
      heading.tabIndex = -1;
      return heading;
    },
    elapsed: id => jobQueue.elapsed(id),
    cancel: id => jobQueue.cancel(id), retry: id => retryJob(id),
    confirmEndpointChange: id => retryJob(id, true),
    remove: id => {
      historySaver.cancel(id);
      pendingEndpointIdentities.delete(id);
      return jobQueue.remove(id);
    },
    onWaiting(id, waiting) {
      entries.get(jobStates.get(id)?.batchId)?.stage?.classList.toggle('is-waiting', waiting);
    },
  });

  const imageSettings = initializeImageSettings({
    verify: (provider, values, id) => verifyAPIResource(provider, values, {id, authorization: authorizations.get(id)}),
    async save(draft) {
      const saved = await saveAPIResource(draft);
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
  const studioResource = byId('openStudioResource');
  studioResource.onclick = () => openSetup(studioResource);

  function openSetup(opener, {onlyWhenEmpty = false} = {}) {
    if (!availability || (onlyWhenEmpty && availability.size)) return false;
    showStatus('');
    imageSettings.openAdd(opener, (message, error) => showStatus(message, error), {
      provider: availability.get(resourceSelect.value)?.provider ?? 'custom',
      onSaved({id, model: savedModel}) {
        selection.resourceId = id;
        selection.models[id] = savedModel;
        saveImageSelection(selection);
        resourceSelect.value = id;
        refreshControls();
        if (onlyWhenEmpty) plate.scrollIntoView({block: 'nearest'});
      },
    });
    return true;
  }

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

  function queueCloudUpload(record, staged, upload) {
    if (!cloud.enabled) {
      if (staged?.saved) void releaseStagedCloudImageHistory(record.id).catch(() => {});
      showCloudStatus(() => [t('自动同步已关闭。'), staged?.saved && t('本机已保留原图。')].filter(Boolean).join(' '));
      return;
    }
    const queued = {record, staged, upload};
    queuedCloudUploads.add(queued);
    uploadsPending++;
    showCloudStatus(staged?.overLimit ? () => t('本机历史已超过设置上限，新生成的原图已保留。') : '');
    uploadQueue = uploadQueue.then(async () => {
      if (!queuedCloudUploads.delete(queued)) return;
      const {record, staged, upload} = queued;
      let messages = [];
      let warning = false;
      let uploaded = false;
      try {
        const thin = await upload(record);
        uploaded = true;
        const replaced = staged?.saved && await replaceImageHistoryWithCloud(record, thin);
        const merged = !replaced && staged?.saved && await mergeCloudImageHistory([thin]);
        messages.push(() => t('图片已保存到云图库。'));
        if (merged?.removed) messages.push(() => t('移除了 {n} 批已有云端备份的本地缓存。', {n: merged.removed}));
      } catch (error) {
        if (error.code === 'cloud-sync-disabled') {
          messages = [() => t('自动同步已关闭。')];
        } else {
          messages = uploaded
            ? [() => `${t('图片已保存到云图库。')} ${t('暂时无法更新本机历史。')}`]
            : [() => `${t('云图库同步失败。')} ${localizeAppError(error)}`];
          warning = true;
        }
      } finally {
        if (staged?.saved) await releaseStagedCloudImageHistory(record.id).catch(() => {});
      }
      try {
        const local = await readImageHistory();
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
            ? '本机历史未写入。可在保存与备份中整理原图或调高上限，再同步缩略图。' : '本机生图历史已停用。'));
          warning = Boolean(limits.imageCount) || warning;
        } else {
          const available = Boolean(entries.get(record.id)?.record);
          messages.push(() => t('本机未保存这一批原图。')
            + (available ? ` ${t('可从当前生图结果下载。')}` : ''));
        }
      } catch {
        messages.push(() => t('暂时无法确认本机历史。'));
        warning = true;
      }
      if (historyOpen) void refreshHistorySnapshot();
      uploadsPending--;
      showCloudStatus(() => messages.map(message => message()).join(' '), warning);
    });
  }

  function cancelUnsavedCloudUpload(recordId) {
    for (const queued of queuedCloudUploads) {
      if (queued.record.id !== recordId || queued.staged?.saved) continue;
      queuedCloudUploads.delete(queued);
      queued.record = queued.staged = queued.upload = null;
      uploadsPending--;
      if (!uploadsPending) showCloudStatus('');
    }
  }

  cloud.onSettingsChange(() => {
    if (cloud.enabled || !queuedCloudUploads.size) return;
    for (const queued of queuedCloudUploads) {
      const {record, staged} = queued;
      if (staged?.saved) void releaseStagedCloudImageHistory(record.id).catch(() => {});
      queued.record = queued.staged = queued.upload = null;
    }
    uploadsPending -= queuedCloudUploads.size;
    queuedCloudUploads.clear();
    showCloudStatus(() => t('自动同步已关闭。'));
  });

  function updatePromptAvailability() {
    const resource = availability?.get(resourceSelect.value);
    const ready = resource?.provider === 'gemini-oauth' ? resource.connected : resource?.ready;
    const context = getPrompt();
    generate.disabled = !canGenerateImage(context, ready, model.value);
    promptRequired.textContent = t('请先生成提示词');
    promptRequired.hidden = hasGeneratedPrompt(context);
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
  }

  function closePreviewDeck() {
    if (!activePreview) return;
    const {deck, select} = activePreview;
    deck.dispose();
    select(deck.currentIndex);
    activePreview = undefined;
  }

  function openPreview({record, index, ratio, select}) {
    if (preview.open) return;
    closePreviewDeck();
    const deck = mountImageDeck(previewContent, record, {
      ...ratingOptions, preview: true, initialIndex: index, initialRatio: ratio, keyboardScope: preview, cloud,
    });
    activePreview = {deck, select, resultId: record.id};
    preview.showModal();
  }

  function renderDetails(container, record) {
    const children = [];
    if (record.text) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = t('模型附带文字');
      const text = document.createElement('p');
      text.textContent = record.text;
      details.append(summary, text);
      children.push(details);
    }
    if (record.sources?.length) {
      const sources = document.createElement('p');
      sources.className = 'image-sources';
      for (const {url, title} of record.sources) {
        const safeURL = safeExternalLink(url);
        if (!safeURL) continue;
        const link = document.createElement('a');
        link.href = safeURL.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = title;
        sources.append(link);
      }
      if (sources.children.length) {
        sources.prepend(t('Google 搜索来源'));
        children.push(sources);
      }
    }
    container.replaceChildren(...children);
    container.hidden = !children.length;
  }

  function develop(job) {
    const entry = entries.mount(job);
    if (!entry.stage) {
      entry.stage = document.createElement('div');
      entry.stage.className = 'image-developing';
      entry.stage.setAttribute('aria-busy', 'true');
      entry.preview = document.createElement('img');
      entry.preview.alt = t('生成中的图片预览');
      entry.preview.hidden = true;
      entry.stage.append(entry.preview);
      entry.container.append(entry.stage);
    }
    const frame = job.frames.find(part => part.status === 'running' && (part.partial || part.image));
    const image = frame?.partial ?? frame?.image;
    if (image && image !== entry.sourceImage) {
      if (entry.sourceURL) URL.revokeObjectURL(entry.sourceURL);
      entry.sourceImage = image;
      entry.sourceURL = URL.createObjectURL(imageBlob(image));
      entry.preview.src = entry.sourceURL;
      entry.preview.hidden = false;
    }
  }

  function jobResultRecord(job, historyRecord = null, frameBlobs = entries.get(job.resultId)?.frameBlobs ?? new Map()) {
    const result = job.result || {};
    const snapshot = job.snapshot;
    const images = new Map();
    if (historyRecord?.images?.length) {
      for (let slot = 0; slot < historyRecord.images.length; slot++) {
        const index = historyRecord.imageIndices?.[slot] ?? slot;
        images.set(index, {image: cacheImageFrameBlob(frameBlobs, index, historyRecord.images[slot]), partial: false});
      }
    }
    for (const frame of job.frames) {
      if (frame.status === 'completed' && frame.image) {
        images.set(frame.index, {image: cacheImageFrameBlob(frameBlobs, frame.index, frame.image, true), partial: false});
      } else if (frame.partial && job.status !== 'running') {
        images.set(frame.index, {image: cacheImageFrameBlob(frameBlobs, frame.index, frame.partial, true), partial: true});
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
      images: ordered.map(([, frame]) => frame.image),
      imageIndices: ordered.map(([index]) => index),
      partialIndices: ordered.filter(([, frame]) => frame.partial).map(([index]) => index),
      text: result.text ?? historyRecord?.text,
      sources: result.sources ?? historyRecord?.sources,
      cloud: historyRecord?.cloud && !historyRecord.cloud.imageIndices
        ? {...historyRecord.cloud, imageIndices: historyRecord.imageIndices
          ?? (historyRecord.images ?? []).map((_, index) => index)}
        : historyRecord?.cloud,
    };
  }

  function renderJobResult(job, historyRecord = null) {
    const existing = entries.get(job.resultId);
    if (historyRecord && existing) existing.historyRecord = historyRecord;
    const frameBlobs = existing?.frameBlobs ?? new Map();
    const record = jobResultRecord(job, historyRecord || existing?.historyRecord, frameBlobs);
    if (!record.images.length) return record;
    const entry = existing || entries.mount(job);
    entry.frameBlobs = frameBlobs;
    if (historyRecord) entry.historyRecord = historyRecord;

    let developing;
    const created = updateImageResultDeck(entry, record, () => {
      developing = job.status === 'running' ? entry.stage : undefined;
      developing?.remove();
      entry.container.replaceChildren();
      return mountImageDeck(entry.container, record, {
        ...ratingOptions, openPreview, develop: true, cloud,
      });
    });
    if (!created) {
      const previous = entry.record;
      if (JSON.stringify(previous?.metrics) !== JSON.stringify(record.metrics)) {
        entry.metrics.replaceChildren();
        entry.metrics.hidden = true;
        renderMetrics(entry.metrics, record.metrics);
      }
      if (previous?.text !== record.text || JSON.stringify(previous?.sources) !== JSON.stringify(record.sources)) {
        renderDetails(entry.details, record);
      }
      entry.record = record;
      if (job.status !== 'running') {
        entry.stage?.remove();
        if (entry.sourceURL) URL.revokeObjectURL(entry.sourceURL);
        entry.stage = entry.preview = entry.sourceImage = entry.sourceURL = undefined;
      }
      return record;
    }

    const metrics = document.createElement('div');
    metrics.className = 'image-metrics';
    metrics.hidden = true;
    renderMetrics(metrics, record.metrics);
    const details = document.createElement('div');
    renderDetails(details, record);
    entry.container.append(metrics, details);
    entry.record = record;
    entry.metrics = metrics;
    entry.details = details;
    if (developing) entry.container.append(developing);
    else {
      if (entry.sourceURL) URL.revokeObjectURL(entry.sourceURL);
      entry.stage = entry.preview = entry.sourceImage = entry.sourceURL = undefined;
    }
    return record;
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
    if ((local?.saved || local?.metadataSaved || local?.confirmedImageIndices?.length) && historyOpen) void refreshHistorySnapshot();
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

  function receiveJobUpdate({type, job, id, batchId: removedBatchId, finalPartial}) {
    if (type === 'remove') {
      const batchId = removedBatchId;
      if (activePreview?.resultId === batchId) {
        closePreviewDeck();
        if (preview.open) preview.close();
      }
      cancelUnsavedCloudUpload(batchId);
      pendingEndpointIdentities.delete(id);
      jobStates.delete(id);
      historySaver.remove(id);
      jobsView.remove(id);
      entries.removeJob(id);
      updateQueueBusy();
      void syncRemovedImageJobBatch({batchId, finalPartial}, {cloud, queueUpload: queueCloudUpload}).then(showCloudSaveError);
      return;
    }
    const recovered = type === 'recovered';
    if (recovered) void hydrateRecoveredHistory(job);
    else historySaver.update(job);
    if (['queued', 'running', 'completed'].includes(job.status)) pendingEndpointIdentities.delete(job.id);
    const previous = jobStates.get(job.id)?.status;
    const batchId = job.resultId;
    jobStates.set(job.id, {...jobStates.get(job.id), status: job.status, batchId});
    const message = jobMessage(job);
    const failed = job.status === 'failed';
    const rowMessage = job.status === 'partial' || (job.status === 'completed' && !job.result?.warning) ? '' : message;
    jobsView.update(job, rowMessage, failed || Boolean(job.result?.warning));
    const pauseReason = jobPauseReason(job);
    if (job.persistenceError) jobsView.warn(job.id, () => t('此任务无法在刷新后恢复。'));
    else if (pauseReason) jobsView.warn(job.id, pauseReason);
    else if (['queued', 'running'].includes(job.status) || jobStates.get(job.id).historyWarning) {
      jobsView.warn(job.id, jobStates.get(job.id).historyWarning || '');
    }
    updateQueueBusy();

    const record = renderJobResult(job);
    if (job.status === 'running') develop(job);
    else if (!record.images.length && previous === 'running') entries.remove(batchId);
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
    renderJobResult(latest, record);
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
    if (historyRecord) renderJobResult(latest, historyRecord);
    const replacement = endpointChanged || !latest.snapshot.resource
      ? {resource: latestResource, endpointIdentity: latestIdentity} : null;
    return jobQueue.retry(id, replacement);
  }
  function releaseHistory() {
    for (const {deck} of historyEntries.values()) deck.dispose();
    historyEntries.clear();
    historyRecords = [];
    history.replaceChildren();
  }

  function hideHistory() {
    historyOpen = false;
    historyRead++;
    releaseHistory();
  }

  function showHistory(criteria) {
    if (criteria) historyCriteria = {...historyCriteria, ...criteria};
    historyOpen = true;
    showHistoryStatus(() => t('正在读取生图记录…'), false, true);
    return refreshHistorySnapshot();
  }

  function updateHistoryEmpty() {
    showHistoryStatus(historyRecords.length
      ? history.childElementCount ? '' : () => t('没有符合筛选条件的生图记录。')
      : () => t('此浏览器还没有生图记录。'));
  }

  function applyHistorySnapshot(records) {
    historyRecords = records;
    const visible = filterImageHistory(records, {...historyCriteria, ratingForRecord: imageRatings});
    const visibleIds = new Set(visible.map(record => record.id));
    const focusedCardWillBeRemoved = [...historyEntries].some(([id, entry]) =>
      !visibleIds.has(id) && entry.card.contains(document.activeElement));
    reconcileImageHistoryCards(history, historyEntries, visible, mountHistoryCard, updateHistoryCard, updateHistoryRating);
    if (focusedCardWillBeRemoved) {
      byId('ratingFilter').querySelector('[aria-pressed="true"]')?.focus({preventScroll: true});
    }
    updateHistoryEmpty();
  }

  async function refreshHistorySnapshot() {
    if (!historyOpen) return;
    const read = ++historyRead;
    try {
      const records = await readImageHistory();
      if (read === historyRead) applyHistorySnapshot(records);
    } catch {
      if (read === historyRead) showHistoryStatus(() => t('无法读取此浏览器的生图记录。'), true);
    }
  }

  function refreshHistoryRating(id) {
    if (!historyOpen) return;
    const index = historyRecords.findIndex(record => record.id === id);
    if (index < 0) return;
    const record = historyRecords[index];
    const existing = historyEntries.get(id);
    const matches = filterImageHistory([record], {...historyCriteria, ratingForRecord: imageRatings}).length > 0;
    if (existing) updateHistoryRating(existing);
    if (matches && !existing?.card.isConnected) {
      const next = historyRecords.slice(index + 1).map(record => historyEntries.get(record.id)?.card)
        .find(card => card?.isConnected);
      history.insertBefore((existing ?? mountHistoryCard(record)).card, next ?? null);
    } else if (!matches && existing?.card.isConnected) {
      const hadFocus = existing.card.contains(document.activeElement);
      existing.card.remove();
      if (hadFocus) byId('ratingFilter').querySelector('[aria-pressed="true"]')?.focus({preventScroll: true});
    }
    updateHistoryEmpty();
  }

  function updateHistoryRating({record, rating}) {
    const feedback = imageRating(record);
    rating.textContent = feedback ? t(feedback.rating) : '';
    rating.hidden = !feedback;
  }

  function updateHistoryCard(entry, record = entry.record, refreshTranslations = false) {
    const previous = entry.record;
    const {title, date, metrics, summary, prompt, additional} = entry;
    entry.deck.updateRecord(record);
    title.textContent = imageHistoryDesignation(record) + ' · '
      + localizedAPIProviderName(record.provider) + ' · ' + record.model;
    if (Number.isFinite(record.time) && Math.abs(record.time) <= 8640000000000000) {
      const created = new Date(record.time);
      date.dateTime = created.toISOString();
      date.textContent = created.toLocaleString(document.documentElement.lang);
      date.hidden = false;
    } else {
      date.removeAttribute('datetime');
      date.hidden = true;
    }
    if (metrics && (refreshTranslations || JSON.stringify(previous.metrics) !== JSON.stringify(record.metrics))) {
      if (record.metrics) renderMetrics(metrics, record.metrics);
      else {
        metrics.replaceChildren();
        metrics.hidden = true;
      }
    }
    summary.textContent = t('查看生成时的提示词 · {language}', {language: imageLanguageLabel(record.language)});
    prompt.lang = imageLanguageCode(record.language);
    prompt.textContent = record.prompt;
    if (previous.text !== record.text || JSON.stringify(previous.sources) !== JSON.stringify(record.sources)) {
      renderDetails(additional, record);
    }
    if (refreshTranslations) refreshDetailsLanguage(additional);
  }

  function mountHistoryCard(record) {
    const card = document.createElement('article');
    card.className = 'image-history-plate';
    card.dataset.imageId = record.id;
    const title = document.createElement('h2');
    title.textContent = imageHistoryDesignation(record) + ' · '
      + localizedAPIProviderName(record.provider) + ' · ' + record.model;
    const date = document.createElement('time');
    if (Number.isFinite(record.time) && Math.abs(record.time) <= 8640000000000000) {
      const created = new Date(record.time);
      date.dateTime = created.toISOString();
      date.textContent = created.toLocaleString(document.documentElement.lang);
    } else date.hidden = true;
    const rating = document.createElement('span');
    rating.className = 'image-history-rating';
    updateHistoryRating({record, rating});
    const media = document.createElement('div');
    media.className = 'image-history-media';
    const thumbnails = document.createElement('div');
    thumbnails.className = 'image-history-thumbnails';
    const ratingContainer = document.createElement('div');
    ratingContainer.className = 'image-history-rating-controls';
    const deck = mountImageDeck(thumbnails, record, {
      compact: true, openPreview, cloud, ratingContainer, ...ratingOptions,
    });
    media.append(thumbnails, ratingContainer);
    const metrics = document.createElement('div');
    metrics.className = 'image-metrics';
    metrics.hidden = true;
    renderMetrics(metrics, record.metrics);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = t('查看生成时的提示词 · {language}', {language: imageLanguageLabel(record.language)});
    const prompt = document.createElement('pre');
    prompt.lang = imageLanguageCode(record.language);
    prompt.textContent = record.prompt;
    details.append(summary, prompt);
    const additional = document.createElement('div');
    renderDetails(additional, record);
    card.append(title, date, rating, media, metrics, details, additional);
    const entry = {record, card, title, date, rating, deck, metrics, summary, prompt, additional};
    historyEntries.set(record.id, entry);
    return entry;
  }

  function refreshLanguage() {
    imageSettings.refreshLanguage();
    refreshResourceOptions(availability ? [...availability.values()] : [], resourceSelect.value);
    refreshControls();
    controls.refreshLanguage();
    jobsView.refreshLanguage(job => job.status === 'completed' && !job.result?.warning ? '' : jobMessage(job));
    for (const entry of entries.values()) {
      entry.refreshRetentionLanguage?.();
      entry.deck?.refreshLanguage();
      if (entry.metrics) renderMetrics(entry.metrics, entry.record?.metrics);
      if (entry.details) refreshDetailsLanguage(entry.details);
      if (entry.preview) entry.preview.alt = t('生成中的图片预览');
    }
    activePreview?.deck.refreshLanguage();
    for (const entry of historyEntries.values()) {
      updateHistoryCard(entry, entry.record, true);
      updateHistoryRating(entry);
      entry.deck.refreshLanguage();
    }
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
  byId('closeImagePreview').onclick = () => preview.close();
  preview.onclose = () => { if (!preview.open) closePreviewDeck(); };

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
    const context = getPrompt();
    if (!hasGeneratedPrompt(context)) return;
    if (!context.prompt.trim()) {
      showStatus(() => t('请先填写完整提示词。'), true);
      return;
    }
    const selected = resources.get(resourceSelect.value);
    if (!selected) return;
    try {
      const inputs = controls.capture();
      showStatus('');
      jobQueue.enqueue({
        resourceId: selected.id, resource: selected,
        model: model.value, context, ...inputs,
      });
    } catch (error) {
      showStatus(() => localizeAppError(error), true);
    }
  };

  refreshAvailability();
  onImageHistoryCapacityIncrease(() => {
    for (const job of jobQueue.jobs) historySaver.update(job, {capacityRaised: true});
  });
  void jobQueue.restore().then(() => {
    if (jobQueue.restoreError) showStatus(() => t('无法恢复中断的生图任务。'), true);
  });
  window.addEventListener('storage', event => {
    if (event.key === IMAGE_PREFERENCES_KEY) controls.refreshPreferences(readImagePreferences(selection));
    else if (event.key === null || event.key === API_RESOURCES_KEY) refreshAvailability();
  });
  window.addEventListener('hashchange', () => {
    if (location.hash === '#settings') refreshAvailability();
  });
  return {showHistory, hideHistory, openSetup, refreshLanguage, updatePromptAvailability};
}

export function canGenerateImage(promptContext, resourceReady, modelId) {
  return Boolean(hasGeneratedPrompt(promptContext) && resourceReady && modelId);
}
