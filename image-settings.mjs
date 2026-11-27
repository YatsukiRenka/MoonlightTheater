import {setupDrawer} from './drawer.mjs';
import {
  apiProviderNames, canonicalAPIResourceName, localizedAPIProviderName, localizedAPIResourceName,
  normalizeAPIResourceConcurrency,
} from './api-resources.mjs';
import {localizeAppError} from './app-errors.mjs';
import {t, translateMixedLabel} from './i18n.mjs';
import {modelPrice, priceLabel} from './image-usage.mjs';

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

export function resourceEditorInitialFocus(row, providerInput, nameInput) {
  if (row) return nameInput;
  const trigger = providerInput.nextElementSibling;
  return trigger?.matches?.('button.fs-trigger') ? trigger : nameInput;
}

export function syncDrawnSelectDisabled(select) {
  const trigger = select.nextElementSibling;
  if (!trigger?.matches?.('button.fs-trigger')) return;
  if (select.disabled && document.activeElement === trigger) {
    const close = select.form?.closest('dialog')?.querySelector('.dialoghead .icon-btn');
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

export function resourceProviderChoice(row, provider) {
  return row?.provider || (Object.hasOwn(apiProviderNames, provider) ? provider : '');
}

export function initializeImageSettings({verify, save, remove, google}) {
  const byId = id => document.getElementById(id);
  const list = byId('apiResourceList');
  const empty = byId('apiResourceEmpty');
  const add = byId('addApiResource');
  const pageActions = add.parentElement;
  const table = byId('apiResourceTable');
  const connection = byId('resourceConnection');
  const listFeedback = byId('resourceFeedback');
  const dialog = byId('apiResourceEditor');
  const drawer = setupDrawer(dialog);
  const close = byId('closeApiResource');
  const form = byId('apiResourceForm');
  const fields = form.querySelector('[data-resource-fields]');
  const formFeedback = byId('apiResourceEditorFeedback');
  const nameInput = form.elements.namedItem('name');
  const providerInput = form.elements.namedItem('provider');
  const keyInput = form.elements.namedItem('key');
  const clearKey = form.elements.namedItem('clearKey');
  const format = form.elements.namedItem('format');
  const model = form.elements.namedItem('model');
  const concurrencyInput = form.elements.namedItem('concurrency');
  const price = form.querySelector('[data-price]');
  const verifyButton = form.querySelector('[data-verify]');
  const saveButton = form.querySelector('[type="submit"]');
  const verifyIndicator = verifyButton.querySelector('[data-busy-indicator]');
  const saveIndicator = saveButton.querySelector('[data-busy-indicator]');
  const origin = byId('oauthOrigin');
  const editsLabel = byId('customEditsLabel');
  const transportFields = ['clientId', 'project', 'url', 'format', 'modelsURL', 'editsURL'];
  const customFields = form.querySelector('[data-provider-fields="custom"]');
  const keyFields = form.querySelector('[data-provider-fields="key"]');
  const oauthFields = form.querySelector('[data-provider-fields="oauth"]');
  let rows;
  let operation;
  let editingId;
  let selectedModel = '';
  let verification;
  let connectionChanged = false;
  let saveFeedback = listFeedback;
  let afterSave;
  let confirmingDeleteId;
  let editingDefaultName;
  const feedbackMessages = new Map();

  origin.defaultValue = location.origin;
  const providerPlaceholder = new Option(t('选择接口类型'), '');
  providerPlaceholder.disabled = true;
  providerInput.append(providerPlaceholder, ...Object.keys(apiProviderNames).map(id => new Option(localizedAPIProviderName(id), id)));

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

  function resourceRow() {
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
    const editButton = action('', () => edit(item._resource));
    editButton.dataset.editResource = '';
    const googleButton = action('', () => {});
    const removeButton = action('', () => beginRemove(item._resource));
    removeButton.dataset.confirmRemove = '';
    const cancelButton = action('', () => cancelRemove(item._resource.id));
    cancelButton.hidden = true;
    actions.append(editButton, googleButton, removeButton, cancelButton);
    item.append(name, provider, models, status, actions);
    return item;
  }

  function updateResourceRow(item, row) {
    item._resource = row;
    item.dataset.resource = row.id;
    const [name, provider, models, status, actions] = item.children;
    const localizedName = localizedAPIResourceName(row);
    name.textContent = localizedName;
    provider.textContent = localizedAPIProviderName(row.provider);

    const modelName = document.createElement('span');
    modelName.className = 'resource-model-name';
    modelName.textContent = row.model || t('未配置');
    const modelCount = document.createElement('span');
    modelCount.className = 'resource-model-count';
    modelCount.textContent = row.models?.length
      ? t('{n} 个模型可用', {n: row.models.length})
      : t('验证后获取模型');
    models.replaceChildren(modelName, modelCount);

    const oauth = row.provider === 'gemini-oauth';
    status.className = 'resource-row-status';
    status.textContent = t(row.ready ? oauth ? (row.connected ? '已授权' : '待授权') : '可用' : '待验证');
    status.classList.toggle('resource-ready', row.ready && (!oauth || row.connected));

    const [editButton, googleButton, removeButton, cancelButton] = actions.children;
    const editLabel = t('编辑');
    editButton.textContent = editLabel;
    editButton.setAttribute('aria-label', t('编辑资源 {name}', {name: localizedName}));
    editButton.onclick = () => edit(row);
    googleButton.hidden = !oauth || !row.ready;
    googleButton.disabled = !row.ready;
    googleButton.textContent = t(row.connected ? '断开 Google 授权' : '连接 Google');
    googleButton.setAttribute('aria-label', googleButton.textContent + ' · ' + localizedName);
    googleButton.onclick = () => {
      if (operation) return;
      void run(listFeedback, 'google', async () => {
        const message = await google(row.id);
        if (message) feedback(listFeedback, message);
      });
    };
    const confirming = confirmingDeleteId === row.id;
    removeButton.textContent = t(confirming ? '确认移除' : '移除');
    removeButton.setAttribute('aria-label', t(confirming ? '确认移除资源 {name}' : '移除资源 {name}', {name: localizedName}));
    removeButton.onclick = () => beginRemove(row);
    cancelButton.hidden = !confirming;
    cancelButton.textContent = t('取消');
    cancelButton.setAttribute('aria-label', t('取消移除资源 {name}', {name: localizedName}));
    cancelButton.onclick = () => cancelRemove(row.id);
  }

  function renderList() {
    const state = resourceListState(rows);
    connection.hidden = state.available;
    connection.textContent = connection.hidden ? '' : t('浏览器未允许本站使用本地存储。');
    add.disabled = !state.available;
    empty.hidden = !state.empty;
    table.hidden = !state.tableVisible;
    pageActions.hidden = state.empty;
    const destination = state.empty ? empty : pageActions;
    if (add.parentElement !== destination) destination.append(add);
    const existing = new Map(Array.from(list.children, item => [item.dataset.resource, item]));
    const next = (rows || []).map(row => {
      const item = existing.get(row.id) ?? resourceRow();
      existing.delete(row.id);
      updateResourceRow(item, row);
      return item;
    });
    for (const item of existing.values()) item.remove();
    if (next.length !== list.children.length || next.some((item, index) => list.children[index] !== item)) {
      list.append(...next);
    }
  }

  function renderEditor() {
    const provider = providerInput.value;
    const row = editingId && rows?.find(item => item.id === editingId);
    const custom = provider === 'custom';
    const oauth = provider === 'gemini-oauth';
    const usesKey = custom || provider === 'openai' || provider === 'gemini';
    const fieldsDisabled = !Array.isArray(rows) || Boolean(editingId && !row) || operation?.kind === 'save';
    if (fieldsDisabled && fields.contains(document.activeElement)) close.focus({preventScroll: true});
    fields.disabled = fieldsDisabled;
    setDisabled(providerInput, Boolean(editingId));
    customFields.hidden = customFields.disabled = !custom;
    keyFields.hidden = keyFields.disabled = !usesKey;
    oauthFields.hidden = oauthFields.disabled = !oauth;
    editsLabel.hidden = !custom || format.value !== 'openai';
    form.elements.namedItem('editsURL').disabled = editsLabel.hidden;
    byId('customURLHelp').textContent = format.value === 'gemini'
      ? t('例如 {url}', {url: 'https://gateway.example/v1beta/models/{model}:generateContent'})
      : t('例如 {url}', {url: 'https://gateway.example/v1/images/generations'});
    byId('apiResourceKeyLabel').textContent = custom
      ? t('网关 API Key（选填）') : `${localizedAPIProviderName(provider)} ${t('API 密钥')}`;
    keyInput.placeholder = row?.hasSecret ? '******** · ' + t('留空保留') : '';
    keyInput.required = usesKey && !custom && !row?.hasSecret;
    clearKey.closest('label').hidden = clearKey.disabled = !custom || !row?.hasSecret;
    keyInput.disabled = !clearKey.disabled && clearKey.checked;

    const availableModels = verification?.models ?? (!connectionChanged && row?.ready ? row.models : []) ?? [];
    setModelOptions(model, availableModels, selectedModel, t(availableModels.length ? '请选择模型' : '验证后获取模型'));
    model.disabled = !availableModels.length;
    for (const select of form.querySelectorAll('select')) syncDrawnSelectDisabled(select);
    const verifyLabel = verifyButton.querySelector('[data-busy-label]');
    if (verifyLabel) verifyLabel.textContent = t(oauth ? '授权并获取模型' : '验证并获取模型');
    else verifyButton.textContent = t(oauth ? '授权并获取模型' : '验证并获取模型');
    setDisabled(verifyButton, Boolean(operation) || !provider);
    setBusy(verifyButton, operation?.kind === 'verify');
    if (verifyIndicator) verifyIndicator.hidden = operation?.kind !== 'verify' || !operation.indicatorVisible;
    const saveLabel = saveButton.querySelector('[data-busy-label]');
    if (saveLabel) saveLabel.textContent = t('保存资源');
    else saveButton.textContent = t('保存资源');
    setDisabled(saveButton, Boolean(operation) || !model.value);
    setBusy(saveButton, operation?.kind === 'save');
    setBusy(form, Boolean(operation));
    if (saveIndicator) saveIndicator.hidden = operation?.kind !== 'save' || !operation.indicatorVisible;
    price.hidden = !model.value;
    price.textContent = model.value ? priceLabel(modelPrice(provider, model.value, verification?.prices || row?.prices)) : '';
  }

  function render() {
    renderList();
    if (dialog.open) renderEditor();
  }

  function refreshLanguage() {
    for (const option of providerInput.options) {
      option.text = option.value ? localizedAPIProviderName(option.value) : t('选择接口类型');
    }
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

  function edit(row, opener = add, completion = listFeedback, {provider, onSaved} = {}) {
    if (operation) return;
    editingId = row?.id;
    verification = undefined;
    connectionChanged = false;
    saveFeedback = completion;
    afterSave = onSaved;
    selectedModel = row?.model || '';
    form.reset();
    editingDefaultName = row && canonicalAPIResourceName(row.name, row.provider) ? row.name : undefined;
    nameInput.value = row ? localizedAPIResourceName(row) : '';
    nameInput.dataset.defaultDisplay = editingDefaultName ? nameInput.value : '';
    providerInput.value = resourceProviderChoice(row, provider);
    concurrencyInput.value = String(normalizeAPIResourceConcurrency(row?.concurrency));
    for (const field of transportFields) form.elements.namedItem(field).value = row?.[field] || (field === 'format' ? 'openai' : '');
    translateMixedLabel(byId('apiResourceEditorTitle'), row ? '编辑 API 资源' : '添加 API 资源');
    feedback(formFeedback, '');
    renderEditor();
    const focus = resourceEditorInitialFocus(row, providerInput, nameInput);
    const openerId = row?.id;
    drawer.open(row ? () => resolveResourceOpener(list, openerId, add) : opener, focus);
  }

  function values() {
    const draft = Object.fromEntries(new FormData(form));
    delete draft.name;
    delete draft.provider;
    delete draft.concurrency;
    if (draft.clearKey) draft.clearKey = true;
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
      for (const field of transportFields) form.elements.namedItem(field).value = field === 'format' ? 'openai' : '';
      keyInput.value = '';
      clearKey.checked = false;
      selectedModel = '';
      invalidateConnection();
    } else if (target === model) selectedModel = model.value;
    else if (target !== nameInput && target !== concurrencyInput) invalidateConnection();
    renderEditor();
  };
  verifyButton.onclick = () => {
    if (!dialog.open || dialog.classList.contains('is-closing') || !form.reportValidity() || operation) return;
    const input = values();
    const provider = providerInput.value;
    const targetId = editingId;
    const snapshot = JSON.stringify(input);
    void run(formFeedback, 'verify', async current => {
      verification = undefined;
      const verified = await verify(provider, input, targetId);
      return () => {
        if (operation !== current || !dialog.open || dialog.classList.contains('is-closing')) return;
        if (editingId !== targetId || providerInput.value !== provider || JSON.stringify(values()) !== snapshot) {
          feedback(formFeedback, () => t('设置已更改，请重新验证'));
          return;
        }
        verification = verified;
        selectedModel = verified.models.includes(selectedModel) ? selectedModel : '';
        feedback(formFeedback, () => t('已获取 {n} 个模型。', {n: verified.models.length}));
      };
    });
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!dialog.open || dialog.classList.contains('is-closing') || saveButton.disabled || fields.disabled || operation) return;
    const resourceName = editingDefaultName && nameInput.value === nameInput.dataset.defaultDisplay
      ? editingDefaultName : nameInput.value.trim();
    const resource = {id: editingId, provider: providerInput.value, name: resourceName,
      values: values(), verification, concurrency: normalizeAPIResourceConcurrency(concurrencyInput.value)};
    const completion = saveFeedback;
    const onSaved = afterSave;
    void run(formFeedback, 'save', async current => {
      const saved = await save(resource);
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
  add.onclick = () => edit(undefined);
  close.onclick = () => drawer.close();

  function cancelRemove(id) {
    if (operation) return;
    confirmingDeleteId = undefined;
    renderList();
    const row = Array.from(list.children).find(item => item.dataset.resource === id);
    row?.querySelector('[data-confirm-remove]')?.focus();
  }

  function beginRemove(row) {
    if (operation) return;
    if (confirmingDeleteId !== row.id) {
      confirmingDeleteId = row.id;
      renderList();
      const item = Array.from(list.children).find(node => node.dataset.resource === row.id);
      item?.querySelector('[data-confirm-remove]')?.focus();
      return;
    }
    const rowIndex = rows.findIndex(item => item.id === row.id);
    const nextId = rows[rowIndex + 1]?.id ?? rows[rowIndex - 1]?.id;
    confirmingDeleteId = undefined;
    void run(listFeedback, 'remove', async () => {
      await remove(row.id);
      resolveResourceOpener(list, nextId, add)?.focus();
      feedback(listFeedback, () => t('已移除「{name}」。', {name: localizedAPIResourceName(row)}));
    });
  }

  dialog.addEventListener('close', () => {
    if (operation?.kind === 'verify' || operation?.kind === 'save') operation = undefined;
    keyInput.value = '';
    verification = undefined;
    editingId = undefined;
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

  return {
    openAdd(opener, completion, options) { if (Array.isArray(rows)) edit(undefined, opener, completion, options); },
    update(value) { rows = value; render(); },
    refreshLanguage,
  };
}
