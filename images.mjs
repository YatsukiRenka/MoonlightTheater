import {initializeImageSettings, setModelOptions} from './image-settings.mjs';
import {t} from './i18n.mjs';
import {localizeAppError} from './app-errors.mjs';
import {initializeImageControls} from './image-controls.mjs';
import {mountImageDeck} from './image-deck.mjs';
import {imageOptionRatio} from './image-options.mjs';
import {imageEndpointIdentity, imageJobResultId, ImageJobQueue, sameImageEndpoint} from './image-jobs.mjs';
import {isImagePlateOnScreen, mountImageJobView} from './image-job-view.mjs';
import {IMAGE_PREFERENCES_KEY, mutateImagePreferences, readImagePreferences, readImageSelection, saveImageSelection,
  selectedImageModel, selectedImageResource} from './image-preferences.mjs';
import {
  imageHistoryContainsOriginals, mergeCloudImageHistory, readImageHistory, releaseStagedCloudImageHistory,
  replaceImageHistoryWithCloud, saveImageHistory, stageCloudImageHistory,
} from './image-history.mjs';
import {imageHistoryByteLimit, readHistoryLimits} from './history-limits.mjs';
import {money} from './image-usage.mjs';
import {filterImageHistory, imageHistoryDesignation, reconcileImageHistoryCards} from './history-page.mjs';
import {
  API_RESOURCES_KEY, localizedAPIProviderName, localizedAPIResourceName,
  readAPIResources, removeAPIResource, saveAPIResource, verifyAPIResource,
} from './api-resources.mjs';
import {authorizeGoogle, currentGoogleToken, describeImageResources, generateImage} from './image-client.mjs';
import {safeExternalLink} from './image-url.mjs';

function imageBlob(image) {
  return image.blob || new Blob([
    Uint8Array.from(atob(image.base64), byte => byte.charCodeAt(0)),
  ], {type: image.mime});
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
  entry.container.replaceChildren();
  entry.deck = entry.stage = entry.preview = entry.sourceImage = entry.sourceURL = entry.record = undefined;
  entry.metrics = entry.details = undefined;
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
      const id = imageJobResultId(job);
      let entry = slots.get(id);
      if (!entry) {
        for (const [previousId, previous] of slots) {
          if (previous.jobId === job.id && !previous.refreshRetentionLanguage) remove(previousId);
        }
        const container = document.createElement('article');
        container.className = 'image-result-entry';
        container.dataset.jobId = job.id;
        const requestedRatio = imageOptionRatio(undefined, job.snapshot.options, null);
        if (requestedRatio !== null) container.style.setProperty('--plate-ratio', String(requestedRatio));
        gallery.append(container);
        entry = {container, jobId: job.id};
        slots.set(id, entry);
        empty.hidden = true;
      }
      return entry;
    },
    prepareRetry(job) {
      const id = imageJobResultId(job);
      const entry = slots.get(id);
      if (!entry || entry.saved || !job.frames.some(frame => frame.image)) return;
      const note = document.createElement('p');
      note.className = 'note';
      const label = document.createElement('span');
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.className = 'link';
      discard.onclick = () => remove(id);
      entry.refreshRetentionLanguage = () => {
        label.textContent = t('此批原图来自之前的尝试，尚未保存。');
        discard.textContent = t('丢弃未保存的结果');
      };
      entry.refreshRetentionLanguage();
      note.append(label, ' ', discard);
      entry.container.prepend(note);
    },
    markSaved(id) {
      const entry = slots.get(id);
      if (!entry) return;
      if (entry.refreshRetentionLanguage) remove(id);
      else entry.saved = true;
    },
    remove,
    removeJob(jobId) {
      for (const [id, entry] of slots) {
        if (entry.jobId === jobId && !entry.refreshRetentionLanguage) remove(id);
      }
    },
  };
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
    if (changed !== false) queueMicrotask(() => refreshHistoryRating(record.id));
    return changed;
  })};
  let availability;
  let authenticating = false;
  let resources = new Map();
  const authorizations = new Map();
  const pendingEndpointIdentities = new Map();
  let expiryTimer;
  const focusAnchor = () => generate.disabled ? byId('openStudioResource') : generate;
  const entries = createImageResultSlots({gallery, empty, focusAnchor});
  const jobStates = new Map();
  const historyEntries = new Map();
  const historySaveOperations = new Map();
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
    beforeRetry: preserveJobImagesBeforeRetry,
    concurrencyForResource: (id, requested) => resources.get(id)?.concurrency ?? requested ?? 1,
    onChange: receiveJobUpdate,
  });
  const jobsView = mountImageJobView({
    plate, section: byId('imageQueue'), list: byId('imageJobs'),
    focusAnchor,
    elapsed: id => jobQueue.elapsed(id),
    cancel: id => jobQueue.cancel(id), retry: id => retryJob(id),
    confirmEndpointChange: id => retryJob(id, true),
    remove: id => { pendingEndpointIdentities.delete(id); return jobQueue.remove(id); },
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
    if (job.status === 'failed') return () => localizeAppError(job.error);
    if (job.status === 'cancelled' && job.startedAt != null) return () => t('已发送的请求仍可能计费。');
    if (job.status !== 'completed') return '';
    return () => {
      let message = t('已生成 {n} 张图片。', {n: job.result.images.length}).trim();
      if (job.result.warning) message += ' ' + t('后续请求未完成。').trim() + ' ' + localizeAppError(job.result.warning);
      return message;
    };
  }

  function queueCloudUpload(record, staged, upload) {
    if (!cloud.enabled) {
      if (staged?.saved) void releaseStagedCloudImageHistory(record.id).catch(() => {});
      showCloudStatus(() => [t('自动同步已关闭。'), staged?.saved && t('本机已保留原图。')].filter(Boolean).join(' '));
      return;
    }
    const queued = {record, staged};
    queuedCloudUploads.add(queued);
    uploadsPending++;
    showCloudStatus(staged?.overLimit ? () => t('本机历史已超过设置上限，新生成的原图已保留。') : '');
    uploadQueue = uploadQueue.then(async () => {
      if (!queuedCloudUploads.delete(queued)) return;
      let messages = [];
      let warning = false;
      let uploaded = false;
      try {
        const thin = await upload(record);
        uploaded = true;
        entries.markSaved(record.id);
        const replaced = staged?.saved && await replaceImageHistoryWithCloud(record, thin);
        const merged = !replaced && await mergeCloudImageHistory([thin]);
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

  cloud.onSettingsChange(() => {
    if (cloud.enabled || !queuedCloudUploads.size) return;
    for (const {record, staged} of queuedCloudUploads) {
      if (staged?.saved) void releaseStagedCloudImageHistory(record.id).catch(() => {});
    }
    uploadsPending -= queuedCloudUploads.size;
    queuedCloudUploads.clear();
    showCloudStatus(() => t('自动同步已关闭。'));
  });

  function refreshControls() {
    const id = resourceSelect.value;
    const resource = availability?.get(id);
    const google = resource?.provider === 'gemini-oauth';
    const ready = google ? resource.connected : resource?.ready;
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
    generate.disabled = !ready || !model.value;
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
    return job.snapshot.resource ?? resources.get(job.snapshot.resourceId);
  }

  function jobAuthorization(job, resource = jobResource(job)) {
    if ((resource?.provider ?? job.snapshot.provider) !== 'gemini-oauth') return undefined;
    const authorization = authorizations.get(job.snapshot.resourceId);
    return currentGoogleToken(authorization, resource?.config) ? authorization : null;
  }

  function canRunImageJob(job) {
    if (job.snapshot.provider !== 'gemini-oauth') return true;
    return Boolean(jobResource(job) && jobAuthorization(job));
  }

  function jobPauseReason(job) {
    if (job.status !== 'queued' || job.snapshot.provider !== 'gemini-oauth') return '';
    const captured = job.snapshot.resource?.config;
    const current = resources.get(job.snapshot.resourceId);
    if (!current) return () => t('此任务的接口已移除。');
    if (captured && (captured.project !== current.config.project || captured.clientId !== current.config.clientId)) {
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
      preview: true, initialIndex: index, initialRatio: ratio, keyboardScope: preview, cloud,
    });
    activePreview = {deck, select};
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
      clearResultSlot(entry);
      entry.stage = document.createElement('div');
      entry.stage.className = 'image-developing';
      entry.stage.setAttribute('aria-busy', 'true');
      entry.preview = document.createElement('img');
      entry.preview.alt = t('生成中的图片预览');
      entry.preview.hidden = true;
      entry.stage.append(entry.preview);
      entry.container.append(entry.stage);
    }
    const parts = job.frames;
    const image = parts.find(frame => frame.partial && !frame.image)?.partial ?? parts.find(frame => frame.image)?.image;
    if (image && image !== entry.sourceImage) {
      if (entry.sourceURL) URL.revokeObjectURL(entry.sourceURL);
      entry.sourceImage = image;
      entry.sourceURL = URL.createObjectURL(imageBlob(image));
      entry.preview.src = entry.sourceURL;
      entry.preview.hidden = false;
    }
  }

  function renderJobResult(job) {
    const entry = entries.mount(job);
    clearResultSlot(entry);
    const record = jobResultRecord(job);
    entry.deck = mountImageDeck(entry.container, record, {
      ...ratingOptions, openPreview, develop: true,
    });
    entry.record = record;
    const metrics = document.createElement('div');
    metrics.className = 'image-metrics';
    metrics.hidden = true;
    renderMetrics(metrics, record.metrics);
    const details = document.createElement('div');
    renderDetails(details, record);
    entry.container.append(metrics, details);
    entry.metrics = metrics;
    entry.details = details;
    return record;
  }

  function jobResultRecord(job) {
    const {result, snapshot} = job;
    return {
      ...snapshot.context,
      id: imageJobResultId(job), model: result.model ?? snapshot.model,
      provider: snapshot.resource?.provider ?? result.provider ?? snapshot.provider, time: job.endedAt ?? Date.now(),
      metrics: result.metrics, images: result.images.map(imageBlob),
      imageIndices: result.images.map((image, index) => image.index ?? index),
      partialIndices: result.images.filter(image => image.partial).map(image => image.index),
      text: result.text, sources: result.sources,
    };
  }

  async function preserveJobImagesBeforeRetry(job) {
    const id = imageJobResultId(job);
    const hasFinishedImages = job.frames.some(frame => frame.image) && job.result?.images?.length;
    if (hasFinishedImages && job.status === 'interrupted') {
      const record = entries.get(id)?.record ?? jobResultRecord(job);
      const {saved, warning} = await saveJobHistory(job, record, {preserveOnly: true});
      if (!saved) {
        jobsView.warn(job.id, warning || (() => t('本机未保存这一批原图。')));
        return false;
      }
    } else if (hasFinishedImages) {
      await historySaveOperations.get(id)?.catch(() => {});
    }
    entries.prepareRetry(job);
    return true;
  }

  function saveJobHistory(job, record, options = {}) {
    const id = String(record.id);
    const pending = historySaveOperations.get(id);
    if (pending) return pending;
    const saving = Promise.resolve().then(() => persistJobHistory(job, record, options));
    historySaveOperations.set(id, saving);
    const clear = () => {
      if (historySaveOperations.get(id) === saving) historySaveOperations.delete(id);
    };
    saving.then(({saved}) => {
      if (saved) entries.markSaved(id);
      clear();
    }, clear);
    return saving;
  }

  async function persistJobHistory(job, record, {preserveOnly = false} = {}) {
    const final = record.imageIndices.flatMap((index, slot) => record.partialIndices.includes(index) ? [] : [slot]);
    if (!final.length || !record.provider) return {saved: false, warning: ''};
    const original = {
      ...record, images: final.map(slot => record.images[slot]), imageIndices: final.map(slot => record.imageIndices[slot]),
    };
    const autoSync = cloud.enabled;
    let upload;
    let local;
    let warning = '';
    function warnCurrent() {
      if (jobStates.get(job.id)?.batchId === record.id) jobsView.warn(job.id, warning);
    }
    try {
      const existing = preserveOnly && (await readImageHistory()).find(item => item.id === original.id);
      if (existing) {
        const durable = await imageHistoryContainsOriginals(original, existing);
        if (durable) return {saved: true, warning: ''};
        warning = t(' 此浏览器无法保存本次生图记录。可在保存与备份检查容量，或下载当前原图。').trim();
        warnCurrent();
        return {saved: false, warning};
      }
      upload = !preserveOnly && autoSync && cloud.ready ? cloud.prepareUpload() : undefined;
      local = await (upload ? stageCloudImageHistory(original) : saveImageHistory(original));
      if (!local.saved) {
        const existing = (await readImageHistory()).find(item => item.id === original.id);
        if (existing) {
          if (await imageHistoryContainsOriginals(original, existing)) return {saved: true, warning: ''};
          warning = t(' 此浏览器无法保存本次生图记录。可在保存与备份检查容量，或下载当前原图。').trim();
          warnCurrent();
          return {saved: false, warning};
        }
      }
      if (local.saved && historyOpen) void refreshHistorySnapshot();
      if (!local.saved && !local.disabled && !upload) {
        warning = t(' 本机历史容量已满。可等待正在上传的批次处理完毕、在保存与备份调高上限，或下载当前原图。').trim();
        warnCurrent();
      }
    } catch {
      warning = t(' 此浏览器无法保存本次生图记录。可在保存与备份检查容量，或下载当前原图。').trim();
      warnCurrent();
    }
    if (upload) queueCloudUpload(original, local, upload);
    else if (!preserveOnly && autoSync) showCloudStatus(() => t('请在保存与备份中解锁 Google Drive。'), true);
    else if (!uploadsPending) showCloudStatus('');
    return {saved: Boolean(local?.saved), warning};
  }

  function receiveJobUpdate({type, job, id}) {
    if (type === 'remove') {
      pendingEndpointIdentities.delete(id);
      jobStates.delete(id);
      jobsView.remove(id);
      entries.removeJob(id);
      updateQueueBusy();
      return;
    }
    if (job.status !== 'interrupted') pendingEndpointIdentities.delete(job.id);
    const previous = jobStates.get(job.id)?.status;
    const batchId = imageJobResultId(job);
    jobStates.set(job.id, {status: job.status, batchId});
    if (job.status === 'running') develop(job);
    const result = job.result;
    const failed = job.status === 'failed';
    const message = jobMessage(job);
    jobsView.update(job, job.status === 'completed' && !result.warning ? '' : message, failed || Boolean(result?.warning));
    if (job.persistenceError) jobsView.warn(job.id, () => t('此任务无法在刷新后恢复。'));
    else if (job.retryError) jobsView.warn(job.id, () => localizeAppError(job.retryError));
    const pauseReason = jobPauseReason(job);
    if (pauseReason) jobsView.warn(job.id, pauseReason);
    else if (!job.persistenceError && !job.retryError && ['queued', 'running'].includes(job.status)) jobsView.warn(job.id, '');
    updateQueueBusy();
    if (previous === job.status) return;
    if (job.status === 'running' && !job.persistenceError) jobsView.warn(job.id, '');
    else if (result?.images?.length) {
      const record = renderJobResult(job);
      if (job.status !== 'interrupted') void saveJobHistory(job, record);
    } else if (previous === 'running') entries.remove(batchId);
    if ((job.status === 'completed' || failed) && !isImagePlateOnScreen(plate)) {
      const seed = job.snapshot.context.castNo ?? job.snapshot.context.seed;
      notify(() => t('生图 · Nº {seed} · {message}', {
        seed, message: typeof message === 'function' ? message() : message,
      }), failed ? 'error' : result.warning ? 'warning' : 'success');
    }
  }

  async function runJob(job, callbacks) {
    const {resourceId, model, options, references, editLayer, context} = job.snapshot;
    const resource = jobResource(job);
    if (!resource) throw new Error(t('此任务的接口已移除。'));
    const {provider, config} = resource;
    const authorization = jobAuthorization(job, resource);
    if (provider === 'gemini-oauth' && !authorization) throw new Error(t('请先完成 Google 授权。'));
    try {
      const result = await generateImage({provider, model, prompt: context.prompt, options, references, editLayer},
        {[provider]: config}, authorization, callbacks);
      if (result.warningStatus === 401) clearRejectedAuthorization();
      return {...result, provider};
    } catch (error) {
      if (error.status === 401) clearRejectedAuthorization();
      throw error;
    }

    function clearRejectedAuthorization() {
      if (!authorization || authorizations.get(resourceId) !== authorization) return;
      authorizations.delete(resourceId);
      refreshAvailability();
    }
  }

  function retryJob(id, confirmed = false) {
    const job = jobQueue.get(id);
    if (!job) return false;
    if (job.status !== 'interrupted' || job.snapshot.resource) return jobQueue.retry(id);
    const resource = resources.get(job.snapshot.resourceId);
    if (!resource) {
      jobsView.warn(id, () => t('此任务的接口已移除。'));
      return false;
    }
    jobsView.warn(id, '');

    const currentIdentity = imageEndpointIdentity(resource);
    if (!sameImageEndpoint(job.snapshot.endpointIdentity, resource)) {
      if (!confirmed) {
        pendingEndpointIdentities.set(id, currentIdentity);
        jobsView.requireEndpointConfirmation(id);
        return false;
      }
      const presentedIdentity = pendingEndpointIdentities.get(id);
      if (!sameImageEndpoint(presentedIdentity, resource)) {
        pendingEndpointIdentities.set(id, currentIdentity);
        jobsView.requireEndpointConfirmation(id);
        return false;
      }
      pendingEndpointIdentities.delete(id);
      jobsView.clearEndpointConfirmation(id);
      return jobQueue.retry(id, {
        resource,
        endpointIdentity: currentIdentity,
      });
    }
    pendingEndpointIdentities.delete(id);
    jobsView.clearEndpointConfirmation(id);
    return jobQueue.retry(id, {
      resource,
      endpointIdentity: currentIdentity,
    });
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
    const thumbnails = document.createElement('div');
    const deck = mountImageDeck(thumbnails, record, {compact: true, openPreview, cloud, ...ratingOptions});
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
    card.append(title, date, rating, thumbnails, metrics, details, additional);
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
  return {showHistory, hideHistory, openSetup, refreshLanguage};
}
