import {setupDrawer} from '../ui/drawer.mjs';
import {
  API_RESOURCES_KEY, DESIGN_API_RESOURCES_KEY, apiProviderNames, canonicalAPIResourceName,
  designAPIProviderNames, designResourceFormat, localizedAPIProviderName, localizedAPIResourceName,
  normalizeAPIResourceConcurrency, readAPIResources, readDesignAPIResources, removeDesignAPIResource,
  saveDesignAPIResource, verifyDesignAPIResource,
} from './api-resources.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {t, translateMixedLabel} from '../ui/i18n.mjs';
import {modelPrice, priceLabel} from './image-usage.mjs';
import {seedreamModels} from './image-providers.mjs';

const seedreamOtherModel = '__other_model__';

export function seedreamModelOptionRows(ids, placeholder, otherLabel) {
  return [
    {value: '', text: placeholder, disabled: Boolean(ids.length)},
    ...ids.map(id => ({value: id, text: id, disabled: false})),
    {value: seedreamOtherModel, text: otherLabel, disabled: false},
  ];
}

export function setModelOptions(select, ids, value, placeholder) {
  const options = select.options;
  const empty = options[0];
  if (options.length !== ids.length + 1 || empty?.value !== '' || empty.text !== placeholder
    || empty.disabled !== Boolean(ids.length) || ids.some((id, index) => options[index + 1].value !== id)) {
    const first = new Option(placeholder, '');
    first.disabled = Boolean(ids.length);
    select.replaceChildren(first, ...ids.map(id => new Option(id, id)));
  }
  const choice = ids.includes(value) ? value : '';
  if (select.value !== choice) select.value = choice;
}

export function setSeedreamModelOptions(select, ids, value, manual, placeholder, otherLabel) {
  const options = seedreamModelOptionRows(ids, placeholder, otherLabel).map(({value, text, disabled}) => {
    const option = new Option(text, value);
    option.disabled = disabled;
    return option;
  });
  if (select.options.length !== options.length || options.some((option, index) => {
    const current = select.options[index];
    return current?.value !== option.value || current.text !== option.text || current.disabled !== option.disabled;
  })) select.replaceChildren(...options);
  const choice = manual ? seedreamOtherModel : ids.includes(value) ? value : '';
  if (select.value !== choice) select.value = choice;
}

export function resourceEditorInitialFocus(row, providerInput, nameInput) {
  if (row) return nameInput;
  const trigger = providerInput.nextElementSibling;
  return trigger?.matches?.('button.fs-trigger') ? trigger : nameInput;
}

export function syncDrawnSelectDisabled(select) {
  const trigger = select.nextElementSibling;
  if (!trigger?.matches?.('button.fs-trigger')) return;
  if (select.disabled && document.activeElement === trigger) {
    const dialog = select.form?.closest('dialog');
    const close = dialog?.querySelector('.dialoghead .icon-btn, .drawer-head .icon-btn');
    close?.focus({preventScroll: true});
  }
  trigger.disabled = select.disabled;
}

export function resolveResourceOpener(list, id, add) {
  if (!id) return add;
  const row = Array.from(list.children).find(item => item.dataset.resource === id);
  return row?.querySelector('[data-edit-resource]') ?? add;
}

export function resourceListState(rows) {
  const available = Array.isArray(rows);
  const empty = available && rows.length === 0;
  return {available, empty, tableVisible: available && !empty};
}

export function resourceProviderChoice(row, provider, kind = 'image') {
  return row?.provider || (Object.hasOwn(providerNames(kind), provider) ? provider : '');
}

export function matchingImageKeyResources(resources, designProvider) {
  if (!['openai', 'gemini'].includes(designProvider) || !Array.isArray(resources)) return [];
  return resources.filter(resource => resource?.provider === designProvider
    && typeof resource.config?.key === 'string' && Boolean(resource.config.key));
}

export function imageKeyReuseOptions(resources, designProvider) {
  return matchingImageKeyResources(resources, designProvider).map(resource => ({
    id: resource.id,
    name: localizedAPIResourceName(resource),
  }));
}

export function designKeyReuseVisible(kind, options) {
  return kind === 'design' && Array.isArray(options) && options.length > 0;
}

export function imageKeyForDesignResource(resources, resourceId, designProvider) {
  return matchingImageKeyResources(resources, designProvider)
    .find(resource => resource.id === resourceId)?.config.key || '';
}

export function applyImageResourceKey(keyInput, resources, resourceId, designProvider) {
  const key = imageKeyForDesignResource(resources, resourceId, designProvider);
  if (!key) return false;
  keyInput.value = key;
  return true;
}

export function designResourceUsesManualModel(provider, modelsURL) {
  return typeof provider === 'string' && provider.startsWith('custom-')
    && typeof modelsURL === 'string' && !modelsURL.trim();
}

function rowConfig(row) {
  return row?.config && typeof row.config === 'object' ? row.config : row || {};
}

function rowValue(row, field) {
  const config = rowConfig(row);
  return typeof config[field] === 'string' ? config[field] : typeof row?.[field] === 'string' ? row[field] : '';
}

function rowModels(row) {
  const models = Array.isArray(row?.models) ? row.models : rowConfig(row).models;
  return Array.isArray(models) ? models.filter(model => typeof model === 'string') : [];
}

function rowHasSecret(row) {
  return typeof row?.hasSecret === 'boolean' ? row.hasSecret : Boolean(rowConfig(row).key);
}

function rowReady(row, kind) {
  if (typeof row?.ready === 'boolean') return row.ready;
  if (kind === 'image' && row?.provider === 'gemini-oauth') return Boolean(row.connected && row.model);
  return Boolean(rowValue(row, 'model') && rowHasSecret(row));
}

function providerNames(kind) {
  return kind === 'design' ? designAPIProviderNames : apiProviderNames;
}

export function initializeImageSettings({verify, save, remove, google}) {
  const byId = id => document.getElementById(id);
  const connection = byId('resourceConnection');
  const dialog = byId('apiResourceEditor');
  const drawer = setupDrawer(dialog);
  const close = byId('closeApiResource');
  const form = byId('apiResourceForm');
  const fields = form.querySelector('[data-resource-fields]');
  const formFeedback = byId('apiResourceEditorFeedback');
  const nameInput = form.elements.namedItem('name');
  const providerInput = form.elements.namedItem('provider');
  const providerCompatibilityNote = byId('imageProviderCompatibilityNote');
  const keyInput = form.elements.namedItem('key');
  const clearKey = form.elements.namedItem('clearKey');
  const reuseImageKey = form.elements.namedItem('reuseImageKey');
  const format = form.elements.namedItem('format');
  const model = form.elements.namedItem('model');
  const manualModel = form.elements.namedItem('manualModel');
  const manualModelField = byId('resourceManualModelField');
  const modelSelectField = byId('resourceModelSelectField');
  const modelListURL = form.elements.namedItem('modelsURL');
  const regionField = byId('imageRegionField');
  const regionLabel = byId('imageRegionLabel');
  const regionInput = form.elements.namedItem('region');
  const seedreamVerificationNote = byId('seedreamVerificationNote');
  const concurrencyInput = form.elements.namedItem('concurrency');
  const concurrencyField = byId('imageConcurrencyField');
  const price = form.querySelector('[data-price]');
  const verifyButton = form.querySelector('[data-verify]');
  const saveButton = form.querySelector('[type="submit"]');
  const verifyIndicator = verifyButton.querySelector('[data-busy-indicator]');
  const saveIndicator = saveButton.querySelector('[data-busy-indicator]');
  const origin = byId('oauthOrigin');
  const editsLabel = byId('customEditsLabel');
  const customFields = form.querySelector('[data-provider-fields="custom"]');
  const keyFields = form.querySelector('[data-provider-fields="key"]');
  const oauthFields = form.querySelector('[data-provider-fields="oauth"]');
  const customEndpointLegend = byId('customEndpointLegend');
  const imageFormatField = byId('imageFormatField');
  const customURLLabel = byId('customURLLabel');
  const customURLHelp = byId('customURLHelp');
  const modelsURLHelp = byId('modelsURLHelp');
  const keyReuseField = byId('designKeyReuseField');
  const sections = {
    design: {
      rows: readDesignRows(), list: byId('designResourceList'),
      empty: byId('designResourceEmpty'), table: byId('designResourceTable'),
      add: byId('addDesignResource'), feedback: byId('designResourceFeedback'),
    },
    image: {
      rows: undefined, list: byId('apiResourceList'),
      empty: byId('apiResourceEmpty'), table: byId('apiResourceTable'),
      add: byId('addApiResource'), feedback: byId('resourceFeedback'),
    },
  };
  const transportFields = ['clientId', 'project', 'url', 'format', 'modelsURL', 'editsURL', 'region'];
  const transportDefault = (field, provider) => ({format: 'openai', region: provider === 'dashscope' ? 'cn' : 'intl'})[field] ?? '';
  let operation;
  let editingKind = 'image';
  let editingId;
  let selectedModel = '';
  let seedreamManualModel = false;
  let verification;
  let connectionChanged = false;
  let saveFeedback = sections.image.feedback;
  let afterSave;
  let confirmingDelete;
  let editingDefaultName;
  const feedbackMessages = new Map();

  origin.defaultValue = location.origin;

  function readDesignRows() {
    try {
      return readDesignAPIResources().map(({config = {}, ...row}) => {
        const {key, ...safeConfig} = config;
        return {...row, hasSecret: Boolean(key), config: safeConfig};
      });
    } catch { return undefined; }
  }

  function feedback(element, message, error = false) {
    if (typeof element === 'function') {
      element(message, error);
      return;
    }
    feedbackMessages.set(element, {message, error});
    element.textContent = typeof message === 'function' ? message() : message;
    element.classList.toggle('image-error', error);
    element.setAttribute('aria-live', error ? 'assertive' : 'polite');
  }

  function setDisabled(element, disabled) {
    if (disabled && !element.disabled && document.activeElement === element) close.focus({preventScroll: true});
    element.disabled = disabled;
  }

  function setBusy(element, busy) {
    if (busy) element.setAttribute('aria-busy', 'true');
    else element.removeAttribute('aria-busy');
  }

  function action(label, handler, accessibleLabel = label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.textContent = label;
    button.setAttribute('aria-label', accessibleLabel);
    button.onclick = handler;
    return button;
  }

  function resourceRow(kind) {
    const section = sections[kind];
    const item = document.createElement('tr');
    item.className = 'resource-row';
    item.setAttribute('role', 'row');
    const name = document.createElement('th');
    name.className = 'resource-row-name';
    name.scope = 'row';
    name.setAttribute('role', 'rowheader');
    const provider = document.createElement('td');
    provider.className = 'resource-row-provider';
    const models = document.createElement('td');
    models.className = 'resource-row-models';
    const status = document.createElement('td');
    status.className = 'resource-row-status';
    const actions = document.createElement('td');
    actions.className = 'resource-row-actions';
    for (const cell of [provider, models, status, actions]) cell.setAttribute('role', 'cell');
    const editButton = action('', () => edit(item._resource, section.add, section.feedback, {kind}));
    editButton.dataset.editResource = '';
    const googleButton = action('', () => {});
    const removeButton = action('', () => {});
    removeButton.dataset.confirmRemove = '';
    const cancelButton = action('', () => cancelRemove(item._resource.id, kind));
    cancelButton.hidden = true;
    actions.append(editButton, googleButton, removeButton, cancelButton);
    item.append(name, provider, models, status, actions);
    return item;
  }

  function updateResourceRow(item, row, kind) {
    item._resource = row;
    item.dataset.resource = row.id;
    const [name, provider, models, status, actions] = item.children;
    const localizedName = localizedAPIResourceName(row);
    name.textContent = localizedName;
    provider.textContent = localizedAPIProviderName(row.provider);

    const modelName = document.createElement('span');
    modelName.className = 'resource-model-name';
    modelName.textContent = rowValue(row, 'model') || t('未配置');
    const savedModels = rowModels(row);
    const modelCount = document.createElement('span');
    modelCount.className = 'resource-model-count';
    modelCount.textContent = savedModels.length
      ? t('{n} 个模型可用', {n: savedModels.length})
      : t('验证后获取模型');
    models.replaceChildren(modelName, modelCount);

    const oauth = kind === 'image' && row.provider === 'gemini-oauth';
    const ready = rowReady(row, kind);
    status.className = 'resource-row-status';
    status.textContent = t(ready ? oauth ? (row.connected ? '已授权' : '待授权') : '可用' : '待验证');
    status.classList.toggle('resource-ready', ready && (!oauth || row.connected));

    const [editButton, googleButton, removeButton, cancelButton] = actions.children;
    editButton.textContent = t('编辑');
    editButton.setAttribute('aria-label', t('编辑资源 {name}', {name: localizedName}));
    editButton.onclick = () => edit(row, sections[kind].add, sections[kind].feedback, {kind});
    googleButton.hidden = !oauth || !row.ready;
    googleButton.disabled = !row.ready;
    googleButton.textContent = t(row.connected ? '断开 Google 授权' : '连接 Google');
    googleButton.setAttribute('aria-label', googleButton.textContent + ' · ' + localizedName);
    googleButton.onclick = () => {
      if (kind !== 'image' || operation) return;
      void run(sections[kind].feedback, 'google', async () => {
        const message = await google(row.id);
        if (message) feedback(sections[kind].feedback, message);
        return () => {};
      });
    };
    const confirming = confirmingDelete?.kind === kind && confirmingDelete.id === row.id;
    removeButton.textContent = t(confirming ? '确认移除' : '移除');
    removeButton.setAttribute('aria-label', t(confirming ? '确认移除资源 {name}' : '移除资源 {name}', {name: localizedName}));
    removeButton.onclick = () => beginRemove(row, kind);
    cancelButton.hidden = !confirming;
    cancelButton.textContent = t('取消');
    cancelButton.setAttribute('aria-label', t('取消移除资源 {name}', {name: localizedName}));
    cancelButton.onclick = () => cancelRemove(row.id, kind);
  }

  function renderConnection() {
    const available = Object.values(sections).every(section => Array.isArray(section.rows));
    connection.hidden = available;
    connection.textContent = available ? '' : t('浏览器未允许本站使用本地存储。');
  }

  function renderList(kind) {
    const section = sections[kind];
    const state = resourceListState(section.rows);
    section.add.disabled = !state.available;
    section.empty.hidden = !state.empty;
    section.table.hidden = !state.tableVisible;
    const existing = new Map(Array.from(section.list.children, item => [item.dataset.resource, item]));
    const next = (section.rows || []).map(row => {
      const item = existing.get(row.id) ?? resourceRow(kind);
      existing.delete(row.id);
      updateResourceRow(item, row, kind);
      return item;
    });
    for (const item of existing.values()) item.remove();
    if (next.length !== section.list.children.length || next.some((item, index) => section.list.children[index] !== item)) {
      section.list.append(...next);
    }
  }

  function providerOptions(kind) {
    const names = providerNames(kind);
    const previous = providerInput.value;
    const placeholder = new Option(t('选择接口类型'), '');
    placeholder.disabled = true;
    const options = [placeholder, ...Object.keys(names).map(id => new Option(localizedAPIProviderName(id), id))];
    if (providerInput.options.length !== options.length || options.some((option, index) => {
      const current = providerInput.options[index];
      return current?.value !== option.value || current.text !== option.text || current.disabled !== option.disabled;
    })) providerInput.replaceChildren(...options);
    providerInput.value = Object.hasOwn(names, previous) ? previous : '';
    return names;
  }

  function readReusableImageResources(provider) {
    try { return matchingImageKeyResources(readAPIResources(), provider); }
    catch { return []; }
  }

  function syncReusableImageOptions(provider) {
    const resources = imageKeyReuseOptions(readReusableImageResources(provider), provider);
    const previous = reuseImageKey.value;
    const options = [new Option(t('选择生图接口'), '')];
    options[0].disabled = Boolean(resources.length);
    options.push(...resources.map(row => new Option(row.name, row.id)));
    const current = resources.some(row => row.id === previous) ? previous : '';
    if (reuseImageKey.options.length !== options.length || options.some((option, index) => {
      const existing = reuseImageKey.options[index];
      return existing?.value !== option.value || existing.text !== option.text || existing.disabled !== option.disabled;
    })) reuseImageKey.replaceChildren(...options);
    reuseImageKey.value = current;
    const visible = designKeyReuseVisible(editingKind, resources);
    reuseImageKey.disabled = !visible;
    keyReuseField.hidden = !visible;
    syncDrawnSelectDisabled(reuseImageKey);
    return resources;
  }

  function isManualModelMode(kind, provider) {
    return kind === 'design' && designResourceUsesManualModel(provider, modelListURL.value);
  }

  function renderEditor() {
    const kind = editingKind;
    const section = sections[kind];
    const provider = providerInput.value;
    providerCompatibilityNote.hidden = kind !== 'image';
    const row = editingId && section.rows?.find(item => item.id === editingId);
    const imageCustom = kind === 'image' && provider === 'custom';
    const designCustom = kind === 'design' && provider.startsWith('custom-');
    const custom = imageCustom || designCustom;
    const oauth = kind === 'image' && provider === 'gemini-oauth';
    const minimax = kind === 'image' && provider === 'minimax';
    const seedream = kind === 'image' && provider === 'seedream';
    const dashscope = kind === 'image' && provider === 'dashscope';
    const novelai = kind === 'image' && provider === 'novelai';
    const designManualModel = isManualModelMode(kind, provider);
    const manualModelMode = designManualModel || (seedream && seedreamManualModel);
    const usesKey = kind === 'design' ? Object.hasOwn(designAPIProviderNames, provider)
      : Object.hasOwn(apiProviderNames, provider) && !oauth;
    const fieldsDisabled = !Array.isArray(section.rows) || Boolean(editingId && !row) || operation?.kind === 'save';
    const secretAvailable = rowHasSecret(row);
    if (fieldsDisabled && fields.contains(document.activeElement)) close.focus({preventScroll: true});
    fields.disabled = fieldsDisabled;
    setDisabled(providerInput, Boolean(editingId));
    customFields.hidden = customFields.disabled = !custom;
    keyFields.hidden = keyFields.disabled = !usesKey;
    oauthFields.hidden = oauthFields.disabled = !oauth;
    regionField.hidden = regionInput.disabled = !minimax && !dashscope;
    if (minimax || dashscope) {
      regionLabel.textContent = dashscope ? t('地域') : t('站点');
      const labels = dashscope ? [['cn', t('北京')], ['intl', t('新加坡')]]
        : [['intl', t('国际站')], ['cn', t('中国站')]];
      if (labels.some(([id, label], index) => regionInput.options[index]?.value !== id || regionInput.options[index]?.text !== label)) {
        const selected = regionInput.value || transportDefault('region', provider);
        regionInput.replaceChildren(...labels.map(([id, label]) => new Option(label, id)));
        regionInput.value = selected;
      }
    }
    seedreamVerificationNote.hidden = !seedream;
    concurrencyField.hidden = kind === 'design';
    concurrencyInput.disabled = kind === 'design';
    imageFormatField.hidden = imageFormatField.querySelector('select').disabled = !imageCustom;
    customEndpointLegend.textContent = t(kind === 'design' ? '自定义文本接口' : '自定义接口');
    customURLLabel.textContent = t(kind === 'design' ? '文本接口完整地址' : '完整接口地址');
    editsLabel.hidden = !imageCustom || format.value !== 'openai';
    form.elements.namedItem('editsURL').disabled = editsLabel.hidden;
    const customFormat = kind === 'design' ? designResourceFormat(provider) : format.value;
    const exampleURL = kind === 'design'
      ? customFormat === 'gemini' ? 'https://gateway.example/v1beta/models/{model}:generateContent'
        : 'https://gateway.example/v1/chat/completions'
      : customFormat === 'gemini' ? 'https://gateway.example/v1beta/models/{model}:generateContent'
        : 'https://gateway.example/v1/images/generations';
    customURLHelp.textContent = custom ? t('例如 {url}', {url: exampleURL}) : '';
    modelsURLHelp.textContent = t(kind === 'design' ? '留空时手动输入模型 ID' : '留空则从生图接口推导');
    byId('apiResourceKeyLabel').textContent = kind === 'design'
      ? `${localizedAPIProviderName(provider)} ${t('API 密钥')}`
      : imageCustom ? t('网关 API Key（选填）') : novelai ? t('NovelAI 持久 API 令牌')
        : `${localizedAPIProviderName(provider)} ${t('API 密钥')}`;
    keyInput.placeholder = secretAvailable ? '******** · ' + t('留空保留') : '';
    keyInput.required = usesKey && (kind === 'design' || !imageCustom) && !secretAvailable;
    clearKey.closest('label').hidden = clearKey.disabled = !imageCustom || !secretAvailable;
    keyInput.disabled = !clearKey.disabled && clearKey.checked;
    syncReusableImageOptions(provider);

    manualModelField.hidden = !manualModelMode;
    manualModel.disabled = !manualModelMode;
    manualModel.required = manualModelMode;
    modelSelectField.hidden = designManualModel;
    const savedModelList = rowModels(row);
    const modelListReady = kind === 'image' ? row?.ready : rowReady(row, kind);
    const availableModels = verification?.models
      ?? (!connectionChanged && modelListReady ? savedModelList : []);
    const modelPlaceholder = t(availableModels.length || seedream ? '请选择模型' : '验证后获取模型');
    if (seedream) {
      setSeedreamModelOptions(model, seedreamModels, selectedModel, seedreamManualModel,
        modelPlaceholder, t('其他模型 ID'));
    } else {
      setModelOptions(model, availableModels, selectedModel, modelPlaceholder);
    }
    model.disabled = designManualModel || (!seedream && !availableModels.length);
    if (manualModel.value !== selectedModel) manualModel.value = selectedModel;
    for (const select of form.querySelectorAll('select')) syncDrawnSelectDisabled(select);
    const verifyLabel = verifyButton.querySelector('[data-busy-label]');
    const verifyText = designManualModel ? '检查手动模型设置' : oauth ? '授权并获取模型' : '验证并获取模型';
    if (verifyLabel) verifyLabel.textContent = t(verifyText);
    else verifyButton.textContent = t(verifyText);
    verifyButton.hidden = seedream;
    setDisabled(verifyButton, Boolean(operation) || !provider || seedream);
    setBusy(verifyButton, operation?.kind === 'verify');
    if (verifyIndicator) verifyIndicator.hidden = operation?.kind !== 'verify' || !operation.indicatorVisible;
    const saveLabel = saveButton.querySelector('[data-busy-label]');
    if (saveLabel) saveLabel.textContent = t('保存资源');
    else saveButton.textContent = t('保存资源');
    const chosenModel = manualModelMode ? manualModel.value.trim() : model.value;
    const needsDesignCheck = kind === 'design' && (!row || connectionChanged);
    setDisabled(saveButton, Boolean(operation) || !chosenModel || (needsDesignCheck && !verification));
    setBusy(saveButton, operation?.kind === 'save');
    setBusy(form, Boolean(operation));
    if (saveIndicator) saveIndicator.hidden = operation?.kind !== 'save' || !operation.indicatorVisible;
    price.hidden = kind === 'design' || seedream || novelai || !model.value;
    price.textContent = !price.hidden ? priceLabel(modelPrice(provider, model.value, verification?.prices || row?.prices)) : '';
  }

  function render() {
    renderConnection();
    renderList('design');
    renderList('image');
    if (dialog.open) renderEditor();
  }

  function refreshLanguage() {
    providerOptions(editingKind);
    if (editingDefaultName && nameInput.value === nameInput.dataset.defaultDisplay) {
      nameInput.value = localizedAPIResourceName({provider: providerInput.value, name: editingDefaultName});
      nameInput.dataset.defaultDisplay = nameInput.value;
    }
    render();
    for (const [element, {message, error}] of feedbackMessages) {
      if (element.isConnected !== false) feedback(element, message, error);
    }
  }

  async function run(element, kind, work) {
    if (operation) return;
    const current = {kind};
    operation = current;
    feedback(element, '');
    render();
    let finish;
    let failure;
    let failed = false;
    if (kind === 'verify' || kind === 'save') {
      current.waitTimer = setTimeout(() => {
        if (operation !== current) return;
        current.indicatorVisible = true;
        current.indicatorShownAt = performance.now();
        feedback(element, () => t(kind === 'verify' ? '正在验证并获取模型…' : '正在保存资源…'));
        renderEditor();
      }, 300);
    }
    try {
      finish = await work(current);
    } catch (error) {
      failed = true;
      failure = error;
    }
    clearTimeout(current.waitTimer);
    if (operation === current && current.indicatorVisible) {
      const visibleFor = performance.now() - current.indicatorShownAt;
      if (visibleFor < 600) await new Promise(resolve => setTimeout(resolve, 600 - visibleFor));
    }
    if (failed) {
      if (operation === current) feedback(element, () => localizeAppError(failure), true);
    } else if (typeof finish === 'function') {
      finish();
    }
    if (operation === current && !dialog.classList.contains('is-closing')) {
      operation = undefined;
      render();
    }
  }

  function edit(row, opener, completion, options = {}) {
    if (operation) return;
    const kind = options.kind || 'image';
    const section = sections[kind];
    editingKind = kind;
    editingId = row?.id;
    verification = undefined;
    connectionChanged = kind === 'design' && !row;
    saveFeedback = completion || section.feedback;
    afterSave = options.onSaved;
    selectedModel = row ? rowValue(row, 'model') : '';
    seedreamManualModel = false;
    form.reset();
    providerOptions(kind);
    editingDefaultName = row && canonicalAPIResourceName(row.name, row.provider) ? row.name : undefined;
    nameInput.value = row ? localizedAPIResourceName(row) : '';
    nameInput.dataset.defaultDisplay = editingDefaultName ? nameInput.value : '';
    providerInput.value = resourceProviderChoice(row, options.provider, kind);
    seedreamManualModel = providerInput.value === 'seedream' && Boolean(selectedModel)
      && !seedreamModels.includes(selectedModel);
    concurrencyInput.value = String(normalizeAPIResourceConcurrency(row?.concurrency));
    for (const field of transportFields) {
      const value = row ? rowValue(row, field) : '';
      form.elements.namedItem(field).value = value || transportDefault(field, providerInput.value);
    }
    reuseImageKey.value = '';
    const heading = row ? kind === 'design' ? '编辑设计接口' : '编辑 API 资源'
      : kind === 'design' ? '添加设计接口' : '添加 API 资源';
    translateMixedLabel(byId('apiResourceEditorTitle'), heading);
    feedback(formFeedback, '');
    renderEditor();
    const focus = resourceEditorInitialFocus(row, providerInput, nameInput);
    const openerId = row?.id;
    drawer.open(row ? () => resolveResourceOpener(section.list, openerId, section.add) : opener || section.add, focus);
  }

  function values() {
    const draft = Object.fromEntries(new FormData(form));
    delete draft.name;
    delete draft.provider;
    delete draft.concurrency;
    delete draft.reuseImageKey;
    delete draft.manualModel;
    if (draft.clearKey) draft.clearKey = true;
    else delete draft.clearKey;
    if (isManualModelMode(editingKind, providerInput.value)
      || (editingKind === 'image' && providerInput.value === 'seedream' && seedreamManualModel)) {
      draft.model = manualModel.value.trim();
    }
    return draft;
  }

  function invalidateConnection() {
    verification = undefined;
    connectionChanged = true;
    feedback(formFeedback, '');
  }

  form.oninput = event => {
    if (operation?.kind === 'save') return;
    const {target} = event;
    if (target === nameInput) {
      if (editingDefaultName && nameInput.value !== nameInput.dataset.defaultDisplay) editingDefaultName = undefined;
    } else if (target === providerInput) {
      for (const field of transportFields) {
        form.elements.namedItem(field).value = transportDefault(field, providerInput.value);
      }
      keyInput.value = '';
      clearKey.checked = false;
      reuseImageKey.value = '';
      selectedModel = '';
      seedreamManualModel = false;
      invalidateConnection();
    } else if (target === reuseImageKey) {
      if (applyImageResourceKey(keyInput, readReusableImageResources(providerInput.value), reuseImageKey.value, providerInput.value)) {
        invalidateConnection();
      }
    } else if (target === model) {
      if (editingKind === 'image' && providerInput.value === 'seedream') {
        seedreamManualModel = model.value === seedreamOtherModel;
        selectedModel = seedreamManualModel ? '' : model.value;
        manualModel.value = '';
      } else {
        selectedModel = model.value;
      }
    } else if (target === manualModel) {
      selectedModel = manualModel.value;
      if (isManualModelMode(editingKind, providerInput.value)) invalidateConnection();
    } else if (target !== concurrencyInput) {
      if (target === keyInput) reuseImageKey.value = '';
      invalidateConnection();
    }
    renderEditor();
  };

  verifyButton.onclick = () => {
    if (!dialog.open || dialog.classList.contains('is-closing') || !form.reportValidity() || operation) return;
    const input = values();
    const kind = editingKind;
    const provider = providerInput.value;
    const targetId = editingId;
    const snapshot = JSON.stringify(input);
    const manualMode = isManualModelMode(kind, provider);
    void run(formFeedback, 'verify', async current => {
      verification = undefined;
      const verified = kind === 'design'
        ? await verifyDesignAPIResource(provider, input, {id: targetId})
        : await verify(provider, input, targetId);
      return () => {
        if (operation !== current || !dialog.open || dialog.classList.contains('is-closing')) return;
        if (editingKind !== kind || editingId !== targetId || providerInput.value !== provider || JSON.stringify(values()) !== snapshot) {
          feedback(formFeedback, () => t('设置已更改，请重新验证'));
          return;
        }
        verification = verified;
        selectedModel = verified.models.includes(selectedModel) ? selectedModel : '';
        feedback(formFeedback, () => t(manualMode ? '已检查手动模型设置。' : '已获取 {n} 个模型。', {n: verified.models.length}));
      };
    });
  };

  form.onsubmit = event => {
    event.preventDefault();
    if (!dialog.open || dialog.classList.contains('is-closing') || saveButton.disabled || fields.disabled || operation) return;
    const kind = editingKind;
    const resourceName = editingDefaultName && nameInput.value === nameInput.dataset.defaultDisplay
      ? editingDefaultName : nameInput.value.trim();
    const resource = {id: editingId, provider: providerInput.value, name: resourceName,
      values: values(), verification, concurrency: normalizeAPIResourceConcurrency(concurrencyInput.value)};
    const completion = saveFeedback;
    const onSaved = afterSave;
    void run(formFeedback, 'save', async current => {
      const saved = kind === 'design'
        ? await saveDesignAPIResource(resource)
        : await save(resource);
      if (kind === 'design') {
        sections.design.rows = readDesignRows();
        renderConnection();
        renderList('design');
      }
      return () => {
        feedback(completion, () => t('已保存「{name}」。', {
          name: localizedAPIResourceName({provider: resource.provider, name: saved?.name || resource.name})
            || localizedAPIProviderName(resource.provider),
        }));
        onSaved?.(saved);
        if (operation === current && dialog.open && editingId === resource.id) drawer.close();
      };
    });
  };

  for (const [kind, section] of Object.entries(sections)) {
    section.add.onclick = () => edit(undefined, section.add, section.feedback, {kind});
  }
  close.onclick = () => drawer.close();

  function cancelRemove(id, kind) {
    if (operation) return;
    confirmingDelete = undefined;
    renderList(kind);
    const section = sections[kind];
    const row = Array.from(section.list.children).find(item => item.dataset.resource === id);
    row?.querySelector('[data-confirm-remove]')?.focus();
  }

  function beginRemove(row, kind) {
    if (operation) return;
    const section = sections[kind];
    if (confirmingDelete?.kind !== kind || confirmingDelete.id !== row.id) {
      confirmingDelete = {kind, id: row.id};
      renderList(kind);
      const item = Array.from(section.list.children).find(node => node.dataset.resource === row.id);
      item?.querySelector('[data-confirm-remove]')?.focus();
      return;
    }
    const rowIndex = section.rows.findIndex(item => item.id === row.id);
    const nextId = section.rows[rowIndex + 1]?.id ?? section.rows[rowIndex - 1]?.id;
    confirmingDelete = undefined;
    void run(section.feedback, 'remove', async () => {
      if (kind === 'design') {
        await removeDesignAPIResource(row.id);
        section.rows = readDesignRows();
        renderConnection();
        renderList('design');
      } else {
        await remove(row.id);
      }
      resolveResourceOpener(section.list, nextId, section.add)?.focus();
      feedback(section.feedback, () => t('已移除「{name}」。', {name: localizedAPIResourceName(row)}));
      return () => {};
    });
  }

  dialog.addEventListener('close', () => {
    if (operation?.kind === 'verify' || operation?.kind === 'save') operation = undefined;
    keyInput.value = '';
    reuseImageKey.value = '';
    verification = undefined;
    editingId = undefined;
    editingKind = 'image';
    connectionChanged = false;
    afterSave = undefined;
  });
  byId('copyOAuthOrigin').onclick = async () => {
    try {
      await navigator.clipboard.writeText(origin.value);
      feedback(formFeedback, () => t('已复制 JavaScript 来源。'));
    } catch {
      origin.focus();
      origin.select();
      feedback(formFeedback, () => t('已选中 JavaScript 来源，可手动复制。'));
    }
  };

  globalThis.addEventListener?.('storage', event => {
    if (event.key === DESIGN_API_RESOURCES_KEY || event.key === API_RESOURCES_KEY || event.key === null) {
      sections.design.rows = readDesignRows();
      render();
    }
  });

  render();
  return {
    openAdd(opener, completion, options) {
      if (Array.isArray(sections.image.rows)) edit(undefined, opener, completion, {...options, kind: 'image'});
    },
    update(value) { sections.image.rows = value; render(); },
    refreshLanguage,
  };
}
