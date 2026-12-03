import {AI_FILL_RESOURCE_CHANGED, aiFillModels, aiFillResources, prepareAIFillImage, requestAIFill, validateAIFillFile, validateAIFillInput} from './ai-fill-client.mjs';
import {DESIGN_API_RESOURCES_KEY, localizedAPIResourceName, readAPIResources} from '../images/api-resources.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {t} from '../ui/i18n.mjs';
import {setLiveRegionText} from '../ui/live-region.mjs';
import {getPastedImages, isDesktopImagePaste} from '../ui/image-paste.mjs';

export const AI_FILL_SELECTION_KEY = 'moonlight-ai-fill-selection-v1';
export const aiFillLibraryChanged = 'ai-fill-library-changed';
const aiFillModelRequired = 'ai-fill-model-required';

function selectedResourceIdentity(resource) {
  if (!resource) return undefined;
  return {
    id: resource.id,
    endpointIdentity: {...resource.endpointIdentity},
    key: resource.key,
    model: resource.model || '',
  };
}

function sameResourceIdentity(first, second) {
  if (!first || !second) return first === second;
  return first.id === second.id && first.key === second.key && first.model === second.model
    && Object.keys(first.endpointIdentity).length === Object.keys(second.endpointIdentity).length
    && Object.entries(first.endpointIdentity).every(([key, value]) => second.endpointIdentity[key] === value);
}

function changedResourceError() {
  return Object.assign(new Error(''), {code: AI_FILL_RESOURCE_CHANGED});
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
  const saved = readStoredAiFillSelection(storage);
  return {
    resourceId: typeof saved.resourceId === 'string' ? saved.resourceId : '',
    model: typeof saved.model === 'string' ? saved.model : '',
  };
}

function readStoredAiFillSelection(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(AI_FILL_SELECTION_KEY));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}

function isLegacyImageSelection(saved, storage) {
  return !Object.hasOwn(saved, 'models')
    && readAPIResources(storage).some(resource => resource.id === saved.resourceId);
}

function readAiFillModelChoice(resourceId, storage = globalThis.localStorage) {
  const saved = readStoredAiFillSelection(storage);
  const models = saved.models && typeof saved.models === 'object' && !Array.isArray(saved.models)
    ? saved.models : {};
  const choice = Object.hasOwn(models, resourceId) ? models[resourceId] : undefined;
  if (typeof choice === 'string') return {model: choice, manual: false, explicit: true};
  if (typeof choice?.model === 'string') {
    return {model: choice.model, manual: choice.manual === true, explicit: true};
  }
  if (saved.resourceId === resourceId && typeof saved.model === 'string' && saved.model
    && !isLegacyImageSelection(saved, storage)) {
    return {model: saved.model, manual: saved.manual === true, explicit: true};
  }
  return {model: '', manual: false, explicit: false};
}

function saveSelectedResource(resourceId, storage = globalThis.localStorage) {
  try {
    const previous = readStoredAiFillSelection(storage);
    const models = previous.models && typeof previous.models === 'object' && !Array.isArray(previous.models)
      ? previous.models : {};
    const choice = readAiFillModelChoice(resourceId, storage);
    storage.setItem(AI_FILL_SELECTION_KEY, JSON.stringify({
      resourceId,
      model: choice.explicit ? choice.model : '',
      manual: choice.explicit && choice.manual,
      models,
    }));
  } catch {}
}

export function saveAiFillSelection(resourceId, model, storage = globalThis.localStorage, manual = false) {
  try {
    const previous = readStoredAiFillSelection(storage);
    const models = Object.assign(Object.create(null), previous.models && typeof previous.models === 'object'
      && !Array.isArray(previous.models) ? previous.models : {});
    if (resourceId && model) models[resourceId] = {model, manual: manual === true};
    else if (resourceId) delete models[resourceId];
    storage.setItem(AI_FILL_SELECTION_KEY, JSON.stringify({
      resourceId,
      model,
      manual: manual === true,
      models,
    }));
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
    refreshActiveSelection = undefined;
    body.replaceChildren();
  }

  let refreshActiveSelection;
  function handleStorage(event) {
    if (event.key === DESIGN_API_RESOURCES_KEY || event.key === null) refreshActiveSelection?.();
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
    const saved = readStoredAiFillSelection(storage);
    const remembered = resources.find(item => item.id === saved.resourceId);
    let resourceId = remembered && !isLegacyImageSelection(saved, storage) ? remembered.id : resources[0]?.id;
    let expectedResourceIdentity = selectedResourceIdentity(resources.find(item => item.id === resourceId));
    let listedModels = [], selectedModel = '', manuallyChosen = false;
    let manuallyEnteredModel = false, modelOverride = false, resourceChangePending = false;
    let modelLookup = 0, loadingModels = Boolean(resourceId), modelsError;
    let file, busy = false, result, error;
    const modelId = () => (selectedModel || manualModel.value).trim();
    const rememberSelection = () => {
      if (!resourceId) return;
      if (modelOverride && modelId()) {
        saveAiFillSelection(resourceId, modelId(), storage, manuallyEnteredModel);
      } else {
        saveSelectedResource(resourceId, storage);
      }
    };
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

    async function loadModels(preference = {model: '', manual: false, explicit: false}, resourceDefault = '') {
      const lookup = ++modelLookup;
      const id = resourceId;
      listedModels = [];
      selectedModel = '';
      const preferredModel = preference.explicit ? preference.model : resourceDefault;
      manualModel.value = preferredModel;
      manuallyEnteredModel = preference.explicit && preference.manual;
      modelOverride = preference.explicit;
      manuallyChosen = false;
      loadingModels = true;
      modelsError = undefined;
      renderModels();
      try {
        const models = await getModels(id, {storage, signal: abort.signal});
        if (!isCurrent() || lookup !== modelLookup) return;
        listedModels = models;
        if (!manuallyChosen) {
          if (preference.explicit && (preference.manual || !models.includes(preference.model))) {
            manualModel.value = preference.model;
          } else if (preference.explicit && models.includes(preference.model)) {
            selectedModel = preference.model;
          } else if (models.includes(resourceDefault)) {
            selectedModel = resourceDefault;
          }
          if (!selectedModel && !preference.explicit) manualModel.value = resourceDefault;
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

    function handlePaste(event) {
      if (!dialog.open || form.hidden || busy || !isDesktopImagePaste(dialog.ownerDocument.defaultView)) return;
      const images = getPastedImages(event);
      if (!images.length) return;
      event.preventDefault();
      pickFile([images[0]]);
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
      if (resourceChangePending) {
        refreshSelection({acceptChangedResource: true});
        renderError(changedResourceError());
        return;
      }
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
          if (caught?.code === AI_FILL_RESOURCE_CHANGED) refreshSelection({acceptChangedResource: true});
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

    function refreshSelection({acceptChangedResource = false} = {}) {
      const previousResourceId = resourceId;
      const previousIdentity = expectedResourceIdentity;
      const previousModelChoice = {
        model: modelId(),
        manual: manuallyEnteredModel,
        explicit: modelOverride,
      };
      resources = getResources({storage});
      const selected = resources.find(item => item.id === previousResourceId) ?? resources[0];
      const nextIdentity = selectedResourceIdentity(selected);
      const identityChanged = !sameResourceIdentity(previousIdentity, nextIdentity);
      resourceId = selected?.id ?? '';
      if (acceptChangedResource || !identityChanged) {
        expectedResourceIdentity = nextIdentity;
        resourceChangePending = false;
        if (identityChanged && acceptChangedResource) {
          renderError(changedResourceError());
        } else if (resourceChangePending) {
          renderError();
        }
      } else {
        resourceChangePending = true;
        renderError(changedResourceError());
      }
      if (resourceId !== previousResourceId) saveSelectedResource(resourceId, storage);
      resource.replaceChildren(...resources.map(row => option(localizedAPIResourceName(row), row.id)));
      resource.value = resourceId;
      unavailable.hidden = Boolean(resources.length);
      form.hidden = !resources.length;
      if (resourceId) {
        if (identityChanged && acceptChangedResource) {
          const preference = previousModelChoice.explicit
            ? previousModelChoice : readAiFillModelChoice(resourceId, storage);
          void loadModels(preference, selected.model || '');
        }
      } else {
        modelLookup++;
        listedModels = [];
        selectedModel = '';
        manualModel.value = '';
        manuallyChosen = false;
        loadingModels = false;
        modelsError = undefined;
        renderModels();
      }
    }

    refreshActiveSelection = () => {
      if (isCurrent() && !result) refreshSelection();
    };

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
      const selected = resources.find(item => item.id === resourceId);
      expectedResourceIdentity = selectedResourceIdentity(selected);
      resourceChangePending = false;
      renderError();
      saveSelectedResource(resourceId, storage);
      if (resourceId) void loadModels(readAiFillModelChoice(resourceId, storage), selected?.model || '');
      else renderModels();
    };
    model.onchange = () => {
      selectedModel = model.value;
      manuallyChosen = true;
      modelOverride = Boolean(selectedModel);
      manuallyEnteredModel = false;
      manualField.hidden = Boolean(selectedModel);
      if (!selectedModel) manualModel.focus();
      rememberSelection();
    };
    manualModel.oninput = () => {
      manuallyChosen = true;
      manuallyEnteredModel = Boolean(manualModel.value.trim());
      modelOverride = manuallyEnteredModel;
      if (!modelOverride && resourceId) saveAiFillSelection(resourceId, '', storage);
    };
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
    dialog.ownerDocument.addEventListener('paste', handlePaste, {signal: abort.signal});
    if (resourceId) {
      const selected = resources.find(item => item.id === resourceId);
      void loadModels(readAiFillModelChoice(resourceId, storage), selected?.model || '');
    }
    else settings.focus();
  }

  function close() {
    if (!active) return;
    active.abort();
    closeDialog();
  }

  dialog.ownerDocument?.defaultView?.addEventListener('pagehide', close);
  dialog.ownerDocument?.defaultView?.addEventListener('storage', handleStorage);

  return {open, clear, close};
}
