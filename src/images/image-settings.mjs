import {setupDrawer} from '../ui/drawer.mjs';
import {
  API_RESOURCES_KEY, DESIGN_API_RESOURCES_KEY, apiProviderNames, canonicalAPIResourceName,
  designAPIProviderNames, designResourceFormat, localizedAPIProviderName, localizedAPIResourceName,
  normalizeAPIResourceConcurrency, readAPIResources, readDesignAPIResources, removeDesignAPIResource,
  saveDesignAPIResource, verifyDesignAPIResource,
} from './api-resources.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {t, translateMixedLabel} from '../ui/i18n.mjs';
import {bindFieldCommit, createSaveFeedback} from '../ui/settings-save.mjs';
import {ResourceFieldError} from './image-client.mjs';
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
  const drawer = setupDrawer(dialog, {onDismiss: dismissEditor});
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
  const doneButton = byId('doneApiResource');
  const verifyIndicator = verifyButton.querySelector('[data-busy-indicator]');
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
  const connectionInputs = [...transportFields.map(name => form.elements.namedItem(name)), keyInput, clearKey];
  const metadataInputs = [nameInput, concurrencyInput];
  const editableInputs = [...metadataInputs, ...connectionInputs, reuseImageKey, model, manualModel];
  const fieldFeedback = createSaveFeedback();
  const transportDefault = (field, provider) => ({format: 'openai', region: provider === 'dashscope' ? 'cn' : 'intl'})[field] ?? '';
  let operation;
  let session;
  let verificationTask;
  let pendingWrite;
  let editingKind = 'image';
  let editingId;
  let selectedModel = '';
  let seedreamManualModel = false;
  let verification;
  let committed = new Map();
  let savedFields = new Map();
  let connectionRevision = 0;
  let modelRevision = 0;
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
    const editButton = action('', () => edit(item._resource, section.add, {kind}));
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
    editButton.onclick = () => edit(row, sections[kind].add, {kind});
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
    return kind === 'design' && designResourceUsesManualModel(provider, committed.get(modelListURL) ?? modelListURL.value);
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
    const fieldsDisabled = !Array.isArray(section.rows) || Boolean(editingId && !row);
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
    const availableModels = verification?.proof.models ?? (connectionChanges().length ? [] : rowModels(row));
    const modelPlaceholder = t(availableModels.length || seedream ? '请选择模型' : '验证后获取模型');
    if (seedream) {
      setSeedreamModelOptions(model, seedreamModels, selectedModel, seedreamManualModel,
        modelPlaceholder, t('其他模型 ID'));
    } else {
      setModelOptions(model, availableModels, selectedModel, modelPlaceholder);
    }
    model.disabled = designManualModel || (!seedream && !availableModels.length);
    for (const select of form.querySelectorAll('select')) syncDrawnSelectDisabled(select);
    const verifyLabel = verifyButton.querySelector('[data-busy-label]');
    const verifyText = designManualModel ? '检查手动模型设置' : oauth ? '授权并获取模型' : '验证并获取模型';
    if (verifyLabel) verifyLabel.textContent = t(verifyText);
    else verifyButton.textContent = t(verifyText);
    verifyButton.hidden = seedream;
    setDisabled(verifyButton, Boolean(operation || verificationTask) || !provider || seedream);
    setBusy(verifyButton, Boolean(verificationTask));
    setBusy(form, Boolean(verificationTask));
    if (verifyIndicator) verifyIndicator.hidden = !verificationTask?.indicatorVisible;
    price.hidden = kind === 'design' || seedream || novelai || !model.value;
    price.textContent = !price.hidden ? priceLabel(modelPrice(provider, model.value, verification?.proof.prices || row?.prices)) : '';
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
      const previous = nameInput.value;
      nameInput.value = localizedAPIResourceName({provider: providerInput.value, name: editingDefaultName});
      nameInput.dataset.defaultDisplay = nameInput.value;
      if (committed.get(nameInput) === previous) committed.set(nameInput, nameInput.value);
      if (savedFields.get(nameInput) === previous) savedFields.set(nameInput, nameInput.value);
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
    try {
      finish = await work(current);
    } catch (error) {
      failed = true;
      failure = error;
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

  function editorHeading() {
    const heading = editingId ? editingKind === 'design' ? '编辑设计接口' : '编辑 API 资源'
      : editingKind === 'design' ? '添加设计接口' : '添加 API 资源';
    translateMixedLabel(byId('apiResourceEditorTitle'), heading);
  }

  function fieldValue(field) {
    return field.type === 'checkbox' ? field.checked : field.value.trim();
  }

  function editorIsOpen(target = session) {
    return target === session && dialog.open && !dialog.classList.contains('is-closing');
  }

  function activeConnectionInputs() {
    return connectionInputs.filter(field => !field.matches(':disabled'));
  }

  function connectionChanges() {
    const candidates = [...activeConnectionInputs(), reuseImageKey];
    if (isManualModelMode(editingKind, providerInput.value)) candidates.push(manualModel);
    return candidates.filter(field => committed.get(field) !== savedFields.get(field));
  }

  function writeError(field, error) {
    if (error instanceof ResourceFieldError) {
      field = error.field === 'model' && !manualModel.disabled
        ? manualModel : form.elements.namedItem(error.field) ?? field;
    }
    fieldFeedback.invalid(field);
    const message = typeof error === 'function' ? error : () => localizeAppError(error);
    feedback(formFeedback, message, true);
    feedback(sections[editingKind].feedback, message, true);
  }

  function cancelVerification() {
    verificationTask?.controller.abort();
    clearTimeout(verificationTask?.timer);
    verificationTask = undefined;
  }

  function invalidateConnection() {
    cancelVerification();
    verification = undefined;
    connectionRevision++;
    feedback(formFeedback, '');
    feedback(sections[editingKind].feedback, '');
  }

  function edit(row, opener, options = {}) {
    if (operation) return;
    const kind = options.kind || 'image';
    const section = sections[kind];
    session = {commits: new Set(), savedModelRevision: modelRevision, touched: false};
    editingKind = kind;
    editingId = row?.id;
    invalidateConnection();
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
    committed.clear();
    manualModel.value = isManualModelMode(kind, providerInput.value) || seedreamManualModel ? selectedModel : '';
    committed = new Map([...editableInputs, providerInput].map(field => [field, fieldValue(field)]));
    savedFields = new Map(committed);
    for (const field of editableInputs) fieldFeedback.clear(field);
    editorHeading();
    renderEditor();
    committed.set(model, model.value);
    savedFields.set(model, model.value);
    const focus = resourceEditorInitialFocus(row, providerInput, nameInput);
    const openerId = row?.id;
    drawer.open(row ? () => resolveResourceOpener(section.list, openerId, section.add) : opener || section.add, focus);
  }

  function connectionValues() {
    return Object.fromEntries(activeConnectionInputs().map(field => [field.name, committed.get(field)]));
  }

  function currentModelField() {
    return isManualModelMode(editingKind, providerInput.value) || seedreamManualModel ? manualModel : model;
  }

  function modelChanged(field = currentModelField()) {
    return Boolean(selectedModel && committed.get(field) === selectedModel
      && (modelRevision !== session.savedModelRevision || savedFields.get(field) !== selectedModel));
  }

  function resetCredentials(requested) {
    for (const [field, empty] of [[keyInput, ''], [clearKey, false], [reuseImageKey, '']]) {
      if (!requested.has(field) || committed.get(field) !== requested.get(field)) continue;
      if (fieldValue(field) === requested.get(field)) {
        if (field.type === 'checkbox') field.checked = empty;
        else field.value = empty;
      }
      committed.set(field, empty);
      savedFields.set(field, empty);
    }
  }

  function persist(trigger, {input, verified, metadataFields} = {}) {
    const metadataOnly = Boolean(metadataFields);
    const target = session;
    const id = editingId;
    const revision = connectionRevision;
    const choiceRevision = modelRevision;
    const provider = providerInput.value;
    const kind = editingKind;
    const chosenModel = selectedModel;
    const modelField = currentModelField();
    const changesModel = modelChanged(modelField);
    const retainModel = Boolean(id && !metadataOnly && !changesModel);
    const changed = metadataInputs.filter(field => !id || metadataFields?.includes(field)
      || committed.get(field) !== savedFields.get(field));
    if (!metadataOnly) {
      changed.push(...connectionChanges());
      if (!id || changesModel) changed.push(modelField);
    }
    const requested = new Map(changed.map(field => [field, committed.get(field)]));
    const name = requested.get(nameInput);
    const resourceName = editingDefaultName && name === nameInput.dataset.defaultDisplay ? editingDefaultName : name;
    const currentConnection = () => revision === connectionRevision && choiceRevision === modelRevision;
    const sameEditor = () => editorIsOpen(target) && providerInput.value === provider;
    const sameMetadata = () => metadataInputs.every(field => !requested.has(field) || committed.get(field) === requested.get(field));
    const shouldWrite = () => sameEditor() && sameMetadata() && (metadataOnly || currentConnection());
    let supersededMetadata = false;
    const shouldWriteSnapshot = () => {
      if (sameEditor() && currentConnection() && !sameMetadata()) supersededMetadata = true;
      return shouldWrite();
    };

    const write = (pendingWrite ?? Promise.resolve()).then(async () => {
      if (!shouldWriteSnapshot()) return false;
      const proof = verification === verified ? verified?.proof : undefined;
      if (verified && !proof && !editingId) return false;
      const resource = {
        id: editingId, provider, name: resourceName, metadataOnly, retainModel, shouldWrite: shouldWriteSnapshot,
        values: metadataOnly ? undefined : {...input, model: chosenModel},
        verification: proof,
        concurrency: requested.has(concurrencyInput) ? normalizeAPIResourceConcurrency(requested.get(concurrencyInput)) : undefined,
      };
      const saved = kind === 'design' ? await saveDesignAPIResource(resource) : await save(resource);
      if (!saved) {
        if (shouldWrite() && retainModel && proof) chooseModel();
        return false;
      }
      if (kind === 'design') sections.design.rows = readDesignRows();
      if (!editorIsOpen(target) || providerInput.value !== provider) {
        render();
        return true;
      }
      const created = !editingId;
      editingId = saved.id;
      if (!metadataOnly) {
        target.savedModelRevision = choiceRevision;
        target.writeFailed = false;
      }
      if (!metadataOnly && verification === verified) verification = undefined;
      const hasOtherError = metadataOnly && editableInputs.some(field =>
        !requested.has(field) && field.getAttribute('aria-invalid') === 'true');
      if (!hasOtherError) {
        feedback(formFeedback, '');
        feedback(sections[kind].feedback, '');
      }
      for (const [field, value] of requested) {
        if (savedFields.get(field) === value) continue;
        savedFields.set(field, value);
        if (fieldValue(field) === value && (field !== nameInput || value)) {
          fieldFeedback.saved(field === clearKey ? keyInput : field);
        }
      }
      if (requested.has(nameInput) && fieldValue(nameInput) === name) {
        nameInput.value = localizedAPIResourceName({provider, name: saved.name});
        committed.set(nameInput, nameInput.value);
        savedFields.set(nameInput, nameInput.value);
        editingDefaultName = canonicalAPIResourceName(saved.name, provider) ? saved.name : undefined;
        nameInput.dataset.defaultDisplay = editingDefaultName ? nameInput.value : '';
      }
      if (!metadataOnly) resetCredentials(requested);
      if (retainModel && currentConnection()) {
        selectedModel = rowValue(saved, 'model');
        seedreamManualModel = provider === 'seedream' && Boolean(selectedModel) && !seedreamModels.includes(selectedModel);
        if (isManualModelMode(kind, provider) || seedreamManualModel) {
          if (fieldValue(manualModel) === committed.get(manualModel)) manualModel.value = selectedModel;
          committed.set(manualModel, selectedModel);
          savedFields.set(manualModel, selectedModel);
        }
      }
      if (created) {
        editorHeading();
        afterSave?.(saved);
      }
      render();
      if (retainModel && currentConnection()) {
        committed.set(model, model.value);
        savedFields.set(model, model.value);
      }
      return true;
    }).catch(error => {
      if (shouldWrite()) {
        if (!id) target.writeFailed = !(error instanceof ResourceFieldError);
        writeError(trigger, error);
      }
      return false;
    }).finally(() => {
      if (pendingWrite === write) pendingWrite = undefined;
    });
    pendingWrite = write;
    if (metadataOnly) return write;
    return write.then(saved => {
      if (!saved && sameEditor() && currentConnection() && (supersededMetadata || !sameMetadata())) {
        return persist(trigger, {input, verified});
      }
      return saved;
    });
  }

  function chooseModel() {
    selectedModel = '';
    committed.set(model, '');
    renderEditor();
    feedback(formFeedback, () => t('请选择模型'));
  }

  async function verifyConnection(trigger, input) {
    cancelVerification();
    const target = session;
    const kind = editingKind;
    const provider = providerInput.value;
    const targetId = editingId;
    const controller = new AbortController();
    const current = {controller};
    const canApply = () => verificationTask === current && editorIsOpen(target) && editingId === targetId;
    verification = undefined;
    verificationTask = current;
    feedback(formFeedback, '');
    current.timer = setTimeout(() => {
      if (!canApply()) return;
      current.indicatorVisible = true;
      current.indicatorShownAt = performance.now();
      feedback(formFeedback, () => t('正在验证并获取模型…'));
      renderEditor();
    }, 300);
    renderEditor();
    let proof;
    let failure;
    try {
      proof = kind === 'design'
        ? await verifyDesignAPIResource(provider, input, {id: targetId, signal: controller.signal})
        : await verify(provider, input, targetId, controller.signal);
    } catch (error) {
      failure = error;
    }
    clearTimeout(current.timer);
    if (canApply() && current.indicatorVisible) {
      const remaining = 600 - (performance.now() - current.indicatorShownAt);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
    }
    if (!canApply()) {
      if (verificationTask === current) {
        verificationTask = undefined;
        if (editorIsOpen(target)) renderEditor();
      }
      return false;
    }
    verificationTask = undefined;
    if (failure) {
      writeError(trigger ?? connectionChanges().at(-1), failure);
      renderEditor();
      return false;
    }
    verification = {proof, input};
    if (targetId || (provider !== 'gemini-oauth' && proof.models.includes(selectedModel))) {
      renderEditor();
      return persist(trigger, {input, verified: verification});
    }
    chooseModel();
    return false;
  }

  function checkRequiredFields(trigger, reportMissing) {
    const provider = providerInput.value;
    const required = [...activeConnectionInputs(), manualModel].filter(field => field.required && !committed.get(field));
    if (required.length) {
      const invalid = reportMissing ? required[0] : required.includes(trigger) ? trigger : undefined;
      const geminiFormat = provider === 'custom-gemini' || (provider === 'custom' && format.value === 'gemini');
      const urlError = editingKind === 'design'
        ? geminiFormat ? '请填写包含 models/{model}:generateContent 的外部 Gemini 对话接口地址。' : '请填写外部 HTTPS chat/completions 接口或本机回环 HTTP 地址。'
        : geminiFormat ? '请填写包含 /models/{model}:generateContent 的外部 Gemini 接口地址。' : '请填写外部 HTTPS 接口或本机回环 HTTP 地址。';
      const errorKeys = {
        key: provider === 'novelai' ? '请填写 NovelAI 持久 API 令牌。' : '请填写有效的 API Key。',
        manualModel: '请填写有效的模型 ID。',
        url: urlError,
        project: '请填写有效的 Google Cloud 项目 ID 或项目编号。',
        clientId: '请填写 Google Cloud 的 Web 应用 Client ID。',
      };
      if (invalid) writeError(invalid, () => t(errorKeys[invalid.name]));
      return false;
    }
    return true;
  }

  function commitModelOrConnection(trigger, {explicit = false, reportMissing = false} = {}) {
    const provider = providerInput.value;
    if (!provider || verificationTask) return;
    // A proof for a new resource cannot be used once the first write assigns its ID.
    if (!editingId && pendingWrite && !explicit) {
      const target = session;
      const revision = connectionRevision;
      const chosenModel = selectedModel;
      return pendingWrite.then(() => (
        editorIsOpen(target) && revision === connectionRevision && chosenModel === selectedModel
          ? commitModelOrConnection(trigger, {reportMissing}) : false
      ));
    }
    if (!checkRequiredFields(trigger, explicit || reportMissing)) return;
    const input = connectionValues();
    if (isManualModelMode(editingKind, provider)) input.model = selectedModel;
    if (verification && !explicit) {
      if (selectedModel) return persist(trigger, {input: verification.input, verified: verification});
      return;
    }
    if (editingKind === 'image' && provider === 'seedream') {
      if (selectedModel) return persist(trigger, {input});
      return;
    }
    const needsVerification = explicit || !editingId || connectionChanges().length;
    if (needsVerification) {
      if (provider !== 'gemini-oauth' || explicit) return verifyConnection(trigger, input);
      feedback(formFeedback, () => t('请先验证当前接口配置并获取模型。'));
    } else if (modelChanged()) {
      return persist(trigger, {input});
    } else if (pendingWrite) {
      // A write may have reached storage just before this edit returned to the old baseline.
      const target = session;
      const revision = connectionRevision;
      return pendingWrite.then(() => {
        if (editorIsOpen(target) && revision === connectionRevision && (connectionChanges().length || modelChanged())) {
          return commitModelOrConnection(trigger);
        }
      });
    }
  }

  function captureDraft(trigger) {
    const changes = new Map();
    for (const field of editableInputs) {
      if (field.matches(':disabled')) continue;
      const value = fieldValue(field);
      // A catalog refresh can temporarily show an empty model; users cannot select its placeholder.
      if (value !== committed.get(field) && (field !== model || value)) changes.set(field, value);
    }
    if (changes.size) {
      session.touched = true;
      session.writeFailed = false;
    }
    const fields = new Set(changes.keys());
    if (trigger && !trigger.matches(':disabled') && trigger.getAttribute('aria-invalid') === 'true') fields.add(trigger);
    for (const [field, value] of changes) committed.set(field, value);
    for (const field of fields) fieldFeedback.clear(field);
    if (fields.has(nameInput) && !committed.get(nameInput) && editingId) {
      nameInput.value = savedFields.get(nameInput);
      committed.set(nameInput, nameInput.value);
    }
    if (changes.has(model)) {
      modelRevision++;
      const value = committed.get(model);
      const other = value === seedreamOtherModel;
      if (other || seedreamManualModel) {
        seedreamManualModel = other;
        committed.set(manualModel, '');
        manualModel.value = '';
      }
      selectedModel = other ? '' : value;
    } else if (fields.has(manualModel)) {
      modelRevision++;
      selectedModel = committed.get(manualModel);
    }
    const designManual = isManualModelMode(editingKind, providerInput.value);
    if (fields.has(reuseImageKey) && trigger !== keyInput) {
      const reuse = committed.get(reuseImageKey);
      if (applyImageResourceKey(keyInput, readReusableImageResources(providerInput.value), reuse)) {
        committed.set(keyInput, fieldValue(keyInput));
      }
    } else if (fields.has(keyInput)) {
      reuseImageKey.value = '';
      committed.set(reuseImageKey, '');
    }
    if (fields.has(clearKey) && committed.get(clearKey)) {
      keyInput.value = '';
      committed.set(keyInput, '');
    }
    if (fields.has(modelListURL) && designManual && !fields.has(manualModel)) {
      manualModel.value = selectedModel;
      committed.set(manualModel, selectedModel);
    }
    if ([...fields].some(field => connectionInputs.includes(field) || field === reuseImageKey
      || (field === manualModel && designManual))) {
      invalidateConnection();
      if (editingId && !selectedModel && !connectionChanges().length) {
        const row = sections[editingKind].rows?.find(item => item.id === editingId);
        selectedModel = rowValue(row, 'model');
        committed.set(model, selectedModel);
      }
    }
    return [...fields];
  }

  function commitDraft(trigger, {explicit = false, finish = false} = {}) {
    if (!editorIsOpen()) return;
    const target = session;
    const changed = captureDraft(trigger);
    const source = changed.includes(trigger) ? trigger : changed.at(-1);
    let work;
    if (!explicit && changed.length && changed.every(field => metadataInputs.includes(field)) && (editingId || pendingWrite)) {
      if (!editingId) {
        const values = changed.map(field => committed.get(field));
        work = pendingWrite.then(() => {
          if (!editorIsOpen(target) || changed.some((field, index) => committed.get(field) !== values[index])) return;
          if (!editingId) return commitModelOrConnection(source, {reportMissing: finish});
          if (changed.some(field => committed.get(field) !== savedFields.get(field))) {
            return persist(source, {metadataFields: changed});
          }
        });
      } else if (pendingWrite || changed.some(field => committed.get(field) !== savedFields.get(field))) {
        work = persist(source, {metadataFields: changed});
      } else if (!editableInputs.some(field => field.getAttribute('aria-invalid') === 'true')) {
        feedback(formFeedback, '');
        feedback(sections[editingKind].feedback, '');
      }
    } else if (changed.length || explicit || (finish && !editingId && target.touched && !target.commits.size)) {
      if (changed.length) renderEditor();
      work = commitModelOrConnection(source, {explicit, reportMissing: finish});
    }
    if (!work) return;
    const committing = work.finally(() => target.commits.delete(committing));
    target.commits.add(committing);
    return committing;
  }

  for (const field of editableInputs) {
    bindFieldCommit(field, {
      readValue: () => fieldValue(field),
      getSavedValue: () => (field.getAttribute('aria-invalid') === 'true' ? savedFields : committed).get(field),
      commit: () => commitDraft(field),
      onUnchanged: () => commitDraft(field),
    });
  }
  form.addEventListener('input', event => {
    if (editorIsOpen() && editableInputs.includes(event.target)) session.touched = true;
  });
  providerInput.onchange = () => {
    if (!editorIsOpen() || editingId || committed.get(providerInput) === providerInput.value) return;
    committed.set(providerInput, providerInput.value);
    for (const name of transportFields) {
      const field = form.elements.namedItem(name);
      field.value = transportDefault(name, providerInput.value);
    }
    keyInput.value = '';
    clearKey.checked = false;
    reuseImageKey.value = '';
    manualModel.value = '';
    selectedModel = '';
    seedreamManualModel = false;
    for (const field of [...connectionInputs, reuseImageKey, model, manualModel]) {
      fieldFeedback.clear(field);
      committed.set(field, fieldValue(field));
      savedFields.set(field, fieldValue(field));
    }
    invalidateConnection();
    renderEditor();
    committed.set(model, model.value);
    savedFields.set(model, model.value);
  };
  verifyButton.onclick = () => {
    if (editorIsOpen() && !operation && !verificationTask) return commitDraft(undefined, {explicit: true});
  };
  form.onsubmit = event => event.preventDefault();

  async function finishDismissal(target) {
    const previousFeedback = feedbackMessages.get(formFeedback);
    const active = document.activeElement;
    const focused = active && editableInputs.find(field => field === active
      || (field.tagName === 'SELECT' && field.nextElementSibling === active));
    commitDraft(focused, {finish: target.keepIncomplete});
    let waited = false;
    while (target.commits.size) {
      waited = true;
      await Promise.all(target.commits);
      if (!editorIsOpen(target)) return;
      commitDraft();
    }
    const currentFeedback = feedbackMessages.get(formFeedback);
    const message = currentFeedback?.message;
    if (editingId) {
      if ((waited || currentFeedback !== previousFeedback) && message) return;
    } else {
      if (target.writeFailed) return;
      if (target.keepIncomplete && target.touched) {
        if (!message && checkRequiredFields(undefined, true)) {
          feedback(formFeedback, () => t(providerInput.value ? '请选择模型' : '请选择一个有效的接口。'));
        }
        return;
      }
    }
    drawer.close();
  }

  function dismissEditor(keepIncomplete = false) {
    if (!editorIsOpen()) return;
    const target = session;
    target.keepIncomplete = keepIncomplete;
    target.dismissal ??= finishDismissal(target).finally(() => { target.dismissal = undefined; });
    return target.dismissal;
  }
  doneButton.onclick = () => dismissEditor(true);

  for (const [kind, section] of Object.entries(sections)) {
    section.add.onclick = () => edit(undefined, section.add, {kind});
  }
  close.onclick = () => dismissEditor();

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
    if (dialog.open) return;
    cancelVerification();
    for (const field of editableInputs) fieldFeedback.clear(field);
    keyInput.value = '';
    reuseImageKey.value = '';
    verification = undefined;
    editingId = undefined;
    editingKind = 'image';
    committed.clear();
    savedFields.clear();
    session = undefined;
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
    openAdd(opener, options) {
      if (Array.isArray(sections.image.rows)) edit(undefined, opener, {...options, kind: 'image'});
    },
    update(value) { sections.image.rows = value; render(); },
    refreshLanguage,
  };
}
