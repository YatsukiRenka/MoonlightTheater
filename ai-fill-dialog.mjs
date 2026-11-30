import {AI_FILL_RESOURCE_CHANGED, aiFillModels, aiFillResources, prepareAIFillImage, requestAIFill, validateAIFillFile, validateAIFillInput} from './ai-fill-client.mjs';
import {localizedAPIResourceName} from './api-resources.mjs';
import {localizeAppError} from './app-errors.mjs';
import {t} from './i18n.mjs';
import {setLiveRegionText} from './live-region.mjs';

export const AI_FILL_SELECTION_KEY = 'moonlight-ai-fill-selection-v1';
export const aiFillLibraryChanged = 'ai-fill-library-changed';
const aiFillModelRequired = 'ai-fill-model-required';

function selectedResourceIdentity(resource) {
  if (!resource) return undefined;
  return {
    id: resource.id,
    endpointIdentity: {...resource.endpointIdentity},
    key: resource.key,
  };
}

function dialogErrorMessage(error) {
  const messages = {
    [aiFillLibraryChanged]: '设计库已更改，请重新填写。',
    [AI_FILL_RESOURCE_CHANGED]: '所选接口配置已更改，请重新提交。',
    [aiFillModelRequired]: '请先选择助手模型或输入模型 ID。',
    'ai-fill-refused': '模型拒绝了这次请求。',
    'ai-fill-incomplete': '回答被截断，请重试或改用其他模型。',
  };
  return Object.hasOwn(messages, error?.code) ? t(messages[error.code]) : undefined;
}

export function readAiFillSelection(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(AI_FILL_SELECTION_KEY));
    return {
      resourceId: typeof saved?.resourceId === 'string' ? saved.resourceId : '',
      model: typeof saved?.model === 'string' ? saved.model : '',
    };
  } catch {
    return {resourceId: '', model: ''};
  }
}

export function saveAiFillSelection(resourceId, model, storage = globalThis.localStorage) {
  try {
    storage.setItem(AI_FILL_SELECTION_KEY, JSON.stringify({resourceId, model}));
  } catch {}
}

export function mountAiFillDialog({
  dialog, template, title, body, status, showDialog, closeDialog,
  getLibrary, preparePreview, describePreview, apply, addReference, storage,
}, {getResources = aiFillResources, getModels = aiFillModels, prepareImage = prepareAIFillImage, request = requestAIFill} = {}) {
  let active;

  function clear() {
    if (!active) return;
    active.abort();
    active = undefined;
    body.replaceChildren();
  }

  function open(opener) {
    if (dialog.open) return;
    clear();
    const abort = new AbortController();
    active = abort;
    const isCurrent = () => active === abort && dialog.open;
    const fragment = template.content.cloneNode(true);
    const find = name => fragment.querySelector('#aiFill' + name);
    const translated = [...fragment.querySelectorAll('[data-i18n]')];
    const unavailable = find('Unavailable');
    const form = find('Form');
    const fields = find('Fields');
    const resource = find('Resource');
    const model = find('Model');
    const manualField = find('ManualField');
    const manualModel = find('ManualModel');
    const modelStatus = find('ModelStatus');
    const description = find('Description');
    const picture = find('Picture');
    const inputFile = find('File');
    const chooseFile = find('ChooseFile');
    const removeFile = find('RemoveFile');
    const filename = find('FileName');
    const useReference = find('UseReference');
    const progress = find('Progress');
    const submit = find('Submit');
    const cancel = find('Cancel');
    const review = find('Review');
    const empty = find('Empty');
    const rows = find('Rows');
    const applyButton = find('Apply');
    const dismiss = find('Dismiss');
    const settings = unavailable.querySelector('a');
    let resources = getResources({storage});
    const saved = readAiFillSelection(storage);
    let resourceId = resources.find(item => item.id === saved.resourceId)?.id ?? resources[0]?.id;
    let expectedResourceIdentity = selectedResourceIdentity(resources.find(item => item.id === resourceId));
    let listedModels = [], selectedModel = '', manuallyChosen = false;
    let modelLookup = 0, loadingModels = Boolean(resourceId), modelsError;
    let file, busy = false, result, error;
    const modelId = () => (selectedModel || manualModel.value).trim();
    const rememberSelection = () => saveAiFillSelection(resourceId, modelId(), storage);
    const option = (text, value) => {
      const element = body.ownerDocument.createElement('option');
      element.textContent = text;
      element.value = value;
      return element;
    };

    function renderError(value) {
      error = value;
      const message = dialogErrorMessage(error);
      setLiveRegionText(status, error ? message ?? localizeAppError(error, {
        profile: getLibrary().profile,
        describeDrawFailure: true,
      }) : '');
    }

    function renderModels() {
      model.replaceChildren(...listedModels.map(id => option(id, id)), option(t('输入模型 ID'), ''));
      model.value = selectedModel;
      manualField.hidden = Boolean(selectedModel);
      const message = loadingModels ? t('正在读取助手模型…') : modelsError
        ? localizeAppError(modelsError) : listedModels.length ? '' : t('没有列出可用的助手模型。可直接输入模型 ID。');
      setLiveRegionText(modelStatus, message);
      modelStatus.hidden = !message;
    }

    async function loadModels(preferred = '') {
      const lookup = ++modelLookup;
      const id = resourceId;
      listedModels = [];
      selectedModel = '';
      manualModel.value = preferred;
      manuallyChosen = false;
      loadingModels = true;
      modelsError = undefined;
      renderModels();
      try {
        const models = await getModels(id, {storage, signal: abort.signal});
        if (!isCurrent() || lookup !== modelLookup) return;
        listedModels = models;
        if (!manuallyChosen) {
          selectedModel = models.includes(preferred) ? preferred : models[0] ?? '';
        }
      } catch (caught) {
        if (!isCurrent() || lookup !== modelLookup) return;
        modelsError = caught;
      } finally {
        if (isCurrent() && lookup === modelLookup) {
          loadingModels = false;
          renderModels();
        }
      }
    }

    function renderPicture() {
      filename.hidden = !file;
      setLiveRegionText(filename, file?.name ?? '');
      removeFile.hidden = !file;
      useReference.disabled = !file;
      if (!file) useReference.checked = false;
    }

    function pickFile(files) {
      if (busy || !files.length) return;
      try {
        if (files.length !== 1) throw Error('可选择或拖入一张 PNG、JPEG 或 WebP 图片。');
        validateAIFillFile(files[0]);
        file = files[0];
        renderPicture();
        renderError();
      } catch (caught) {
        renderError(caught);
      }
    }

    function renderReview() {
      const details = describePreview(result.preview);
      rows.replaceChildren(...details.map(({label, value, type, note}) => {
        const item = body.ownerDocument.createElement('li');
        const heading = body.ownerDocument.createElement('strong');
        const kind = body.ownerDocument.createElement('span');
        heading.textContent = value ? t('{label}：{value}', {label, value}) : label;
        kind.className = 'note';
        kind.textContent = [type, note].filter(Boolean).join(' · ');
        item.append(heading, ' · ', kind);
        return item;
      }));
      rows.hidden = !details.length;
      empty.hidden = Boolean(details.length);
    }

    function showResult(preview, answer, library) {
      result = {preview, answer, library};
      renderReview();
      form.hidden = true;
      review.hidden = false;
      review.focus();
    }

    function setBusy(next) {
      busy = next;
      fields.disabled = next;
      submit.setAttribute('aria-busy', String(next));
      progress.hidden = !next;
      setLiveRegionText(progress, next ? t('正在填写角色设定…') : '');
      submit.disabled = next;
    }

    async function run(event) {
      event.preventDefault();
      if (busy) return;
      const model = modelId();
      const selectedResourceId = resourceId;
      const selectedIdentity = expectedResourceIdentity;
      const text = description.value.trim();
      const currentFile = file;
      const library = getLibrary();
      try {
        if (!model) throw Object.assign(new Error(''), {code: aiFillModelRequired});
        validateAIFillInput({image: currentFile, description: text});
        rememberSelection();
        renderError();
        cancel.focus({preventScroll: true});
        setBusy(true);
        const signal = abort.signal;
        const image = currentFile ? await prepareImage(currentFile, {signal}) : null;
        if (!isCurrent()) return;
        const answer = await request({
          resourceId: selectedResourceId,
          model,
          profile: library.profile,
          description: text,
          image,
          signal,
          expectedResourceIdentity: selectedIdentity,
        }, {storage});
        if (!isCurrent()) return;
        showResult(preparePreview(answer, library), answer, library);
      } catch (caught) {
        if (isCurrent()) {
          if (caught?.code === AI_FILL_RESOURCE_CHANGED) refreshSelection(modelId());
          renderError(caught);
        }
      } finally {
        if (isCurrent()) setBusy(false);
      }
    }

    function applyResult() {
      if (!isCurrent() || !result) return;
      try {
        const latest = preparePreview(result.answer, result.library, result.preview);
        if (latest !== result.preview) {
          showResult(latest, result.answer, result.library);
          renderError('角色或设计库设置已更改，请检查更新后的结果。');
          return;
        }
        apply(latest);
        const reference = useReference.checked ? file : null;
        cancelDialog();
        if (reference) addReference(reference);
      } catch (caught) {
        if (caught?.code === aiFillLibraryChanged) {
          result = undefined;
          review.hidden = true;
          form.hidden = false;
          submit.focus();
        }
        renderError(caught);
      }
    }

    function cancelDialog() {
      abort.abort();
      closeDialog();
    }

    function refreshSelection(preferredModel) {
      resources = getResources({storage});
      const selected = resources.find(item => item.id === resourceId) ?? resources[0];
      resourceId = selected?.id ?? '';
      expectedResourceIdentity = selectedResourceIdentity(selected);
      resource.replaceChildren(...resources.map(row => option(localizedAPIResourceName(row), row.id)));
      resource.value = resourceId;
      unavailable.hidden = Boolean(resources.length);
      form.hidden = !resources.length;
      if (resourceId) {
        void loadModels(preferredModel);
      } else {
        modelLookup++;
        listedModels = [];
        selectedModel = '';
        manualModel.value = preferredModel;
        manuallyChosen = false;
        loadingModels = false;
        modelsError = undefined;
        renderModels();
      }
    }

    function render() {
      title.textContent = t('AI 填写');
      for (const element of translated) element.textContent = t(element.dataset.i18n);
      resource.replaceChildren(...resources.map(row => option(localizedAPIResourceName(row), row.id)));
      resource.value = resourceId ?? '';
      renderModels();
      renderError(error);
      if (busy) setLiveRegionText(progress, t('正在填写角色设定…'));
      if (result) renderReview();
    }

    resource.onchange = () => {
      resourceId = resource.value;
      expectedResourceIdentity = selectedResourceIdentity(resources.find(item => item.id === resourceId));
      renderError();
      void loadModels();
      rememberSelection();
    };
    model.onchange = () => {
      selectedModel = model.value;
      manuallyChosen = true;
      manualField.hidden = Boolean(selectedModel);
      if (!selectedModel) manualModel.focus();
      rememberSelection();
    };
    manualModel.oninput = () => { manuallyChosen = true; };
    manualModel.onchange = rememberSelection;
    inputFile.onchange = () => {
      pickFile(inputFile.files);
      inputFile.value = '';
    };
    chooseFile.onclick = () => inputFile.click();
    removeFile.onclick = () => {
      file = undefined;
      renderPicture();
      renderError();
      chooseFile.focus();
    };
    picture.ondragover = event => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      picture.classList.toggle('is-dragging', !busy);
    };
    picture.ondragleave = event => {
      if (!picture.contains(event.relatedTarget)) picture.classList.remove('is-dragging');
    };
    picture.ondrop = event => {
      event.preventDefault();
      picture.classList.remove('is-dragging');
      pickFile(event.dataTransfer?.files ?? []);
    };
    form.onsubmit = run;
    cancel.onclick = dismiss.onclick = cancelDialog;
    applyButton.onclick = applyResult;
    settings.onclick = cancelDialog;
    unavailable.hidden = Boolean(resources.length);
    form.hidden = !resources.length;
    body.replaceChildren(fragment);
    showDialog(render, opener);
    if (resourceId) void loadModels(saved.resourceId === resourceId ? saved.model : '');
    else settings.focus();
  }

  function close() {
    if (!active) return;
    active.abort();
    closeDialog();
  }

  dialog.ownerDocument?.defaultView?.addEventListener('pagehide', close);

  return {open, clear, close};
}
