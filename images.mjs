import {initializeImageSettings, setModelOptions} from './image-settings.mjs';
import {t} from './i18n.mjs';
import {localizeAppError} from './app-errors.mjs';
import {initializeImageControls} from './image-controls.mjs';
import {mountImageDeck} from './image-deck.mjs';
import {
  mergeCloudImageHistory, readImageHistory, releaseStagedCloudImageHistory, replaceImageHistoryWithCloud,
  saveImageHistory, stageCloudImageHistory,
} from './image-history.mjs';
import {imageHistoryByteLimit, readHistoryLimits} from './history-limits.mjs';
import {money} from './image-usage.mjs';
import {filterImageHistory, imageHistorySearchText} from './history-page.mjs';
import {
  apiProviderNames, readAPIResources, removeAPIResource, saveAPIResource, verifyAPIResource,
} from './api-resources.mjs';
import {authorizeGoogle, currentGoogleToken, describeImageResources, generateImage} from './image-client.mjs';
import {safeExternalLink} from './image-url.mjs';

const preferenceKey = 'moonlight-image-preferences';

function readPreferences() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(preferenceKey));
    if (saved && saved.models && typeof saved.models === 'object' && !Array.isArray(saved.models)) {
      const resourceId = typeof saved.resourceId === 'string' ? saved.resourceId
        : Object.hasOwn(apiProviderNames, saved.provider) ? saved.provider : '';
      const settings = saved.settings && typeof saved.settings === 'object' ? saved.settings : {};
      return {resourceId, models: saved.models, settings, aspect: saved.aspect};
    }
  } catch {}
  return {resourceId: '', models: {}, settings: {}};
}

function imageBlob(image) {
  return image.blob || new Blob([
    Uint8Array.from(atob(image.base64), byte => byte.charCodeAt(0)),
  ], {type: image.mime});
}

function dimensionsRatio(image) {
  const {width, height} = image ?? {};
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) return width / height;
}

async function decodeImageRatio(blob) {
  if (!blob || typeof createImageBitmap !== 'function') return 1;
  try {
    const bitmap = await createImageBitmap(blob);
    const ratio = dimensionsRatio(bitmap);
    bitmap.close();
    return ratio ?? 1;
  } catch {
    return 1;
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

export function initializeImages(getPrompt, cloud, {onResult = () => {}, imageRating = () => null} = {}) {
  const byId = id => document.getElementById(id);
  const form = byId('imageForm');
  const resourceSelect = byId('imageProvider');
  const model = byId('imageModel');
  const connect = byId('imageGoogle');
  const generate = byId('imageGenerate');
  const connection = byId('imageConnection');
  const status = byId('imageStatus');
  const cloudStatus = byId('imageCloudStatus');
  const metricsBox = byId('imageMetrics');
  const empty = byId('imageEmpty');
  const gallery = byId('imageGallery');
  const resultDetails = byId('imageResultDetails');
  const partial = byId('imagePartial');
  const partialAsset = byId('imagePartialAsset');
  const preview = byId('imagePreview');
  const previewContent = byId('imagePreviewAsset');
  const history = byId('imageRecords');
  const historyStatus = byId('imageHistoryStatus');

  const preferences = readPreferences();
  const controls = initializeImageControls(preferences.settings, savePreferences, preferences.aspect);
  let availability;
  let busy = false;
  let resources = new Map();
  const authorizations = new Map();
  let expiryTimer;
  let galleryDeck;
  let currentResultId;
  let galleryRenderToken = 0;
  let historyDecks = [];
  let activePreview;
  let partialURL;
  let historyOpen = false;
  let historyRead = 0;
  let historyCriteria = {rating: '', query: ''};
  let uploadQueue = Promise.resolve();
  let uploadsPending = 0;

  const imageSettings = initializeImageSettings({
    verify: (provider, values, id) => verifyAPIResource(provider, values, {id, authorization: authorizations.get(id)}),
    async save(draft) {
      const saved = await saveAPIResource(draft);
      if (saved.provider === 'gemini-oauth' && currentGoogleToken(draft.verification?.authorization, saved.config)) {
        authorizations.set(saved.id, draft.verification.authorization);
      }
      refreshAvailability();
      return {id: saved.id, name: saved.name};
    },
    async remove(id) {
      await removeAPIResource(id);
      authorizations.delete(id);
      delete preferences.models[id];
      if (preferences.resourceId === id) preferences.resourceId = '';
      savePreferences();
      refreshAvailability();
    },
    google: changeGoogle,
  });
  const studioResource = byId('openStudioResource');
  studioResource.onclick = () => imageSettings.openAdd(studioResource, status);

  function savePreferences() {
    try { sessionStorage.setItem(preferenceKey, JSON.stringify(preferences)); } catch {}
  }

  function showStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('image-error', error);
  }

  function showCloudStatus(message, error = false) {
    cloudStatus.textContent = (uploadsPending ? t('正在同步 {n} 批图片到云图库。', {n: uploadsPending}) : '') + message;
    cloudStatus.classList.toggle('image-error', error);
    cloudStatus.hidden = !cloudStatus.textContent;
  }

  function queueCloudUpload(record, staged, upload) {
    uploadsPending++;
    showCloudStatus(staged?.overLimit ? t('本机历史已超过设置上限，新生成的原图已保留。') : '');
    uploadQueue = uploadQueue.then(async () => {
      let message = t('图片已保存到云图库。');
      let warning = false;
      let uploaded = false;
      try {
        const thin = await upload(record);
        uploaded = true;
        const replaced = staged?.saved && await replaceImageHistoryWithCloud(record, thin);
        if (!replaced) await mergeCloudImageHistory([thin]);
      } catch (error) {
        message = uploaded ? message + t('暂时无法更新本机历史。') : t('云图库同步失败。') + localizeAppError(error);
        warning = true;
      } finally {
        if (staged?.saved) await releaseStagedCloudImageHistory(record.id);
      }
      try {
        const local = await readImageHistory();
        const limits = readHistoryLimits();
        const entry = local.find(item => item.id === record.id);
        if (entry) {
          if (!uploaded && !entry.cloud) message += t('本机已保留原图。');
          if (local.length > limits.imageCount || local.reduce((sum, item) => sum + item.size, 0) > imageHistoryByteLimit(limits)) {
            message += t('本机历史已超过设置上限，可在保存与备份中整理原图或调高上限。');
            warning = true;
          }
        } else if (uploaded) {
          message += t(limits.imageCount ? '本机历史未写入。可在保存与备份中整理原图或调高上限，再同步缩略图。' : '本机生图历史已停用。');
          warning = Boolean(limits.imageCount) || warning;
        } else {
          message += t('本机未保存这一批原图。')
            + (currentResultId === record.id ? t('可从当前生图结果下载。') : '');
        }
      } catch {
        message += t('暂时无法确认本机历史。');
        warning = true;
      }
      if (historyOpen) void showHistory();
      uploadsPending--;
      showCloudStatus(message, warning);
    });
  }

  function refreshControls() {
    const id = resourceSelect.value;
    const resource = availability?.get(id);
    const google = resource?.provider === 'gemini-oauth';
    const ready = google ? resource.connected : resource?.ready;
    const models = resource?.ready ? resource.models : [];
    const preferred = preferences.models[id];
    const selected = models.includes(preferred) ? preferred : resource?.model || '';
    setModelOptions(model, models, selected, t('请先验证接口'));
    byId('imageAuth').hidden = !google || !resource.ready;
    connect.textContent = t(resource?.connected ? '断开 Google 授权' : '使用 Google 登录');
    resourceSelect.disabled = busy || !availability?.size;
    connect.disabled = busy;
    model.disabled = busy || !models.length;
    generate.disabled = busy || !ready || !model.value;
    updateModelControls();

    if (!availability) connection.textContent = t('浏览器未允许本站使用本地存储。');
    else if (!resource) connection.textContent = t('请在「设置」中添加 API 资源。');
    else if (!resource.ready) connection.textContent = t('请先在「设置」中验证此接口并选择模型。');
    else if (google) connection.textContent = t(resource.connected
      ? '已授权 Google Cloud，使用此项目的 Vertex AI 配额。'
      : '请登录 Google 并授权 Vertex AI 调用。');
    else if (resource.provider === 'custom') connection.textContent = t(resource.format === 'gemini' ? 'Gemini 兼容协议' : 'OpenAI Images 兼容协议');
    else connection.textContent = '';
  }

  function refreshAvailability() {
    let available;
    try {
      const rows = readAPIResources();
      resources = new Map(rows.map(row => [row.id, row]));
      available = rows.map(({id, provider, name, config}) => {
        const authorization = authorizations.get(id);
        if (authorization && !currentGoogleToken(authorization, config)) authorizations.delete(id);
        const description = describeImageResources({[provider]: config}, authorizations.get(id));
        return {...description.resources[provider], ...description.providers[provider], id, provider, name};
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
    const labels = rows.map(({id, name, provider}) => [id, name === apiProviderNames[provider] ? t(name) : name + ' · ' + t(apiProviderNames[provider])]);
    if (resourceSelect.options.length !== labels.length + 1 || labels.some(([id, label], index) => {
      const option = resourceSelect.options[index + 1];
      return option.value !== id || option.text !== label;
    })) {
      const placeholder = new Option(t('请在设置中添加 API 资源'), '');
      placeholder.disabled = Boolean(labels.length);
      resourceSelect.replaceChildren(placeholder, ...labels.map(([id, label]) => new Option(label, id)));
    }
    resourceSelect.value = availability?.has(preferences.resourceId) ? preferences.resourceId
      : (rows.find(row => row.ready) ?? rows[0])?.id ?? '';
    imageSettings.update(available);
    studioResource.disabled = !available;
    refreshControls();
  }

  async function changeGoogle(id) {
    const resource = availability?.get(id);
    if (busy) throw new Error(t('请等待当前生图或授权操作结束。'));
    if (resource?.provider !== 'gemini-oauth' || !resource.ready) return '';
    busy = true;
    refreshControls();
    try {
      if (resource.connected) {
        authorizations.delete(id);
        return t('已断开 Google 授权。');
      }
      authorizations.set(id, await authorizeGoogle(resources.get(id).config));
      return t('Google 授权成功。');
    } finally {
      busy = false;
      refreshAvailability();
    }
  }

  function updateModelControls() {
    const resource = availability?.get(resourceSelect.value);
    const provider = resource?.provider;
    controls.update(provider, provider === 'openai' ? 'openai' : provider === 'custom' ? resource.format : 'gemini',
      model.value, busy, provider !== 'custom' || resource.supportsReferences);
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

  async function renderImages(record, castId) {
    const renderToken = ++galleryRenderToken;
    const firstImage = record.images[0];
    const initialRatio = await decodeImageRatio(firstImage);
    if (renderToken !== galleryRenderToken) return;
    const deck = mountImageDeck(gallery, record, {openPreview, initialRatio});
    galleryDeck?.dispose();
    galleryDeck = deck;
    currentResultId = record.id;
    clearPartial();
    empty.hidden = true;
    gallery.hidden = false;
    renderMetrics(metricsBox, record.metrics);
    renderDetails(resultDetails, record);
    onResult(record, {castId});
  }

  function showPartial(image) {
    URL.revokeObjectURL(partialURL);
    partialURL = URL.createObjectURL(imageBlob(image));
    partialAsset.src = partialURL;
    partial.hidden = false;
    empty.hidden = true;
    gallery.hidden = true;
  }

  function clearPartial() {
    if (!partialURL) return;
    partial.hidden = true;
    partialAsset.removeAttribute('src');
    URL.revokeObjectURL(partialURL);
    partialURL = undefined;
    gallery.hidden = !gallery.children.length;
    empty.hidden = !gallery.hidden;
  }

  function releaseHistory() {
    historyDecks.forEach(deck => deck.dispose());
    historyDecks = [];
    history.replaceChildren();
  }

  function hideHistory() {
    historyOpen = false;
    historyRead++;
    releaseHistory();
  }

  async function showHistory(criteria) {
    if (criteria) historyCriteria = {...historyCriteria, ...criteria};
    historyOpen = true;
    const read = ++historyRead;
    historyStatus.textContent = t('正在读取生图记录…');
    let records;
    try {
      records = await readImageHistory();
    } catch {
      if (read === historyRead) historyStatus.textContent = t('无法读取此浏览器的生图记录。');
      return;
    }
    if (read !== historyRead) return;
    releaseHistory();
    const filtered = filterImageHistory(records, {
      ...historyCriteria,
      searchText: record => imageHistorySearchText(record),
      ratingForRecord: imageRating,
    });
    historyStatus.textContent = records.length
      ? filtered.length ? '' : t('没有符合筛选条件的生图记录。')
      : t('此浏览器还没有生图记录。');
    for (const record of filtered) {
      const card = document.createElement('article');
      card.className = 'image-history-plate';
      card.dataset.imageId = record.id;
      const title = document.createElement('h2');
      title.textContent = `Nº ${record.seed} · `
        + t(apiProviderNames[record.provider] || record.provider) + ' · ' + record.model;
      const date = document.createElement('time');
      if (Number.isFinite(record.time) && Math.abs(record.time) <= 8640000000000000) {
        const created = new Date(record.time);
        date.dateTime = created.toISOString();
        date.textContent = created.toLocaleString(document.documentElement.lang);
      } else date.hidden = true;
      const feedback = imageRating(record);
      const rating = document.createElement('span');
      rating.className = 'image-history-rating';
      rating.textContent = feedback ? t(feedback.rating) : '';
      rating.hidden = !feedback;
      const thumbnails = document.createElement('div');
      historyDecks.push(mountImageDeck(thumbnails, record, {compact: true, openPreview, cloud}));
      const metrics = document.createElement('div');
      metrics.className = 'image-metrics';
      metrics.hidden = true;
      renderMetrics(metrics, record.metrics);
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = t('查看生成时的提示词 · {language}', {language: record.language === 'en' ? 'EN' : t('中文')});
      const prompt = document.createElement('pre');
      prompt.textContent = record.prompt;
      details.append(summary, prompt);
      const additional = document.createElement('div');
      renderDetails(additional, record);
      card.append(title, date, rating, thumbnails, metrics, details, additional);
      history.append(card);
    }
  }

  resourceSelect.onchange = () => {
    preferences.resourceId = resourceSelect.value;
    savePreferences();
    refreshControls();
  };
  model.onchange = () => {
    preferences.models[resourceSelect.value] = model.value;
    savePreferences();
    updateModelControls();
  };
  byId('closeImagePreview').onclick = () => preview.close();
  preview.onclose = () => { if (!preview.open) closePreviewDeck(); };

  connect.onclick = async () => {
    try {
      showStatus(await changeGoogle(resourceSelect.value));
    } catch (error) {
      showStatus(localizeAppError(error), true);
    }
  };

  form.noValidate = true;
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || generate.disabled) return;
    const {castId, ...context} = getPrompt();
    if (!context.prompt.trim()) {
      showStatus(t('请先填写完整提示词。'), true);
      return;
    }
    const selected = resources.get(resourceSelect.value);
    if (!selected) return;
    const {id, provider: selectedProvider, config, name} = selected;
    const authorization = authorizations.get(id);
    let inputs;
    try { inputs = controls.capture(); } catch (error) { showStatus(localizeAppError(error), true); return; }
    busy = true;
    refreshControls();
    form.classList.add('image-pending');
    showStatus(t('正在通过 {name} 生成图片…', {name}));
    try {
      const result = await generateImage({
        provider: selectedProvider, model: model.value, prompt: context.prompt, ...inputs,
      }, {[selectedProvider]: config}, authorization, {
        onPartial: showPartial,
        onProgress(index, total) {
          if (total > 1) showStatus(t('正在通过 {name} 生图 · 请求 {index} / {total}', {name, index, total}));
        },
      });
      const record = {
        ...context, id: crypto.randomUUID(), model: result.model, provider: selectedProvider, time: Date.now(), metrics: result.metrics,
        images: result.images.map(imageBlob), text: result.text, sources: result.sources,
      };
      if (result.warningStatus === 401 && authorizations.get(id) === authorization) authorizations.delete(id);
      const rendering = renderImages(record, castId);
      const completed = t('已生成 {n} 张图片。', {n: record.images.length})
        + (result.warning ? t(' 后续请求未完成。') + result.warning : '');
      const autoSync = cloud.enabled;
      const upload = autoSync && cloud.ready ? cloud.prepareUpload() : undefined;
      const saving = upload ? stageCloudImageHistory(record) : saveImageHistory(record);
      void saving.catch(() => {});
      await rendering;
      showStatus(completed, Boolean(result.warning));
      let local;
      try {
        local = await saving;
        if (local.saved && historyOpen) void showHistory();
        if (!local.saved && !local.disabled && !upload) showStatus(completed
          + t(' 本机历史容量已满。可等待正在上传的批次处理完毕、在保存与备份调高上限，或下载当前原图。'), true);
      } catch {
        showStatus(completed + t(' 此浏览器无法保存本次生图记录。可在保存与备份检查容量，或下载当前原图。'), true);
      }
      if (upload) queueCloudUpload(record, local, upload);
      else if (autoSync) showCloudStatus(t('请在保存与备份中解锁 Google Drive。'), true);
      else if (!uploadsPending) showCloudStatus('');
    } catch (error) {
      showStatus(localizeAppError(error), true);
      if (error.status === 401 && authorizations.get(id) === authorization) authorizations.delete(id);
    } finally {
      clearPartial();
      busy = false;
      form.classList.remove('image-pending');
      refreshAvailability();
    }
  };

  refreshAvailability();
  window.addEventListener('storage', refreshAvailability);
  window.addEventListener('hashchange', () => {
    if (location.hash === '#settings') refreshAvailability();
  });
  return {showHistory, hideHistory};
}
