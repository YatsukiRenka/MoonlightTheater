import {DENOISE_PRESETS, getFileLimitError, getImageLimitError, normalizeDenoiseParameters, denoisedFilename} from './helpers.mjs';
import {lang, t} from '../../ui/i18n.mjs';
import {icon} from '../../ui/icons.mjs';
import {isDesktopImagePaste} from '../../ui/image-paste.mjs';
import {COMPACT_QUERY} from '../../studio/studio-layout.mjs';

const acceptedTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const presetLabels = {gentle: '轻柔', recommended: '推荐', strong: '强力'};
const byteUnits = ['B', 'KB', 'MB', 'GB'];

function formatBytes(bytes, language) {
  if (!Number.isFinite(bytes) || bytes < 0) return t('0 {unit}', {unit: t('B', undefined, language)}, language);
  if (bytes < 1024) return `${bytes} ${t('B', undefined, language)}`;
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), byteUnits.length - 1);
  const value = bytes / 1024 ** unit;
  const locale = language === 'en' ? 'en' : language === 'ja' ? 'ja-JP' : 'zh-CN';
  return `${new Intl.NumberFormat(locale, {maximumFractionDigits: value < 10 ? 1 : 0}).format(value)} ${t(byteUnits[unit], undefined, language)}`;
}

function formatTime(value, language) {
  const date = typeof value === 'number' ? new Date(value) : new Date(value ?? '');
  if (!Number.isFinite(date.getTime())) return t('—', undefined, language);
  const locale = language === 'en' ? 'en' : language === 'ja' ? 'ja-JP' : 'zh-CN';
  return date.toLocaleString(locale);
}

function supportedImage(file) {
  if (acceptedTypes.has(file?.type)) return true;
  if (file?.type) return false;
  return /\.(png|jpe?g|webp)$/i.test(file?.name ?? '');
}

function displayHistoryLabel(frame, language) {
  const number = frame.record?.castNo ?? frame.record?.seed ?? frame.seed ?? frame.n ?? frame.slot + 1;
  return t('Nº {n} · {time}', {n: number, time: formatTime(frame.time ?? frame.record?.time, language)}, language);
}

function createElement(doc, tag, className, key) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (key) element.textContent = t(key);
  return element;
}

function createButton(doc, className, key) {
  const button = createElement(doc, 'button', className, key);
  button.type = 'button';
  return button;
}

function makeStatus(doc, className, role = 'status') {
  const element = createElement(doc, 'p', className);
  element.setAttribute('role', role);
  element.setAttribute('aria-live', role === 'alert' ? 'assertive' : 'polite');
  element.hidden = true;
  return element;
}

function errorKey(code) {
  return ({
    minimum: '图片边长至少需要 16 像素。',
    side: '图片每边不能超过 16,384 像素。',
    pixels: '图片总像素不能超过 16,777,216。',
    invalid: '无法读取这张图片，请换一个文件。',
    'file-size': '图片文件不能超过 1 GiB。',
  })[code] ?? '无法读取这张图片，请换一个文件。';
}

export function createDenoisePanel({
  root,
  readHistory = () => [],
  loadHistoryOriginal,
  saveProcessedImage = async () => {
    throw new Error('save-failed');
  },
  addReference = () => false,
  canAddReference = () => ({allowed: false, reason: t('没有可用的生图模型。')}),
} = {}) {
  if (!root?.ownerDocument) throw new TypeError('Denoise panel requires a mounted root element.');

  const doc = root.ownerDocument;
  const state = {
    opened: false,
    webGpuAvailable: false,
    checkingGpu: false,
    sourceLoading: false,
    sourceLoadKind: null,
    source: null,
    result: null,
    worker: null,
    running: false,
    saving: false,
    customized: false,
    ratio: 0.6,
    lambda: 0.001,
    view: 'compare',
    divider: 50,
    originalSize: false,
    gpuCheck: 0,
    historyBusy: false,
    historyReadToken: 0,
    sourceToken: 0,
    restoreStartFocus: false,
    lastProgress: null,
  };

  const refs = {};
  const panel = createElement(doc, 'section', 'denoise-panel');
  const stage = createElement(doc, 'figure', 'denoise-stage');
  const controls = createElement(doc, 'div', 'denoise-controls');
  panel.append(stage, controls);

  refs.viewControls = createElement(doc, 'div', 'denoise-view-controls');
  refs.viewControls.hidden = true;
  refs.viewControls.setAttribute('role', 'group');
  refs.viewControls.setAttribute('aria-label', t('结果显示方式'));
  refs.viewButtons = new Map();
  const views = [['compare', '对比'], ['original', '原图'], ['result', '结果']];
  for (const [view, key] of views) {
    const button = createButton(doc, 'pill sm denoise-view-button', key);
    button.dataset.view = view;
    button.setAttribute('aria-pressed', String(view === state.view));
    refs.viewButtons.set(view, button);
    refs.viewControls.append(button);
  }
  refs.originalSizeButton = createButton(doc, 'pill sm denoise-original-size', '原尺寸');
  refs.originalSizeButton.setAttribute('aria-pressed', 'false');
  refs.viewControls.append(refs.originalSizeButton);

  refs.stageViewport = createElement(doc, 'div', 'denoise-stage-viewport');
  refs.dropArea = createElement(doc, 'div', 'denoise-source-drop');
  const sourceActions = createElement(doc, 'div', 'denoise-source-actions');
  refs.importButton = createButton(doc, 'pill', '导入图片');
  refs.historyButton = createButton(doc, 'pill', '从生图历史选择');
  refs.fileInput = createElement(doc, 'input', 'denoise-file-input');
  refs.fileInput.type = 'file';
  refs.fileInput.accept = 'image/png,image/jpeg,image/webp';
  refs.fileInput.hidden = true;
  refs.fileInput.tabIndex = -1;
  sourceActions.append(refs.importButton, refs.historyButton, refs.fileInput);
  refs.sourceEmpty = createElement(doc, 'p', 'note denoise-source-empty', '拖放图片到这里，或粘贴图片');
  const pasteHintQueries = [
    doc.defaultView?.matchMedia?.('(pointer: fine)'),
    doc.defaultView?.matchMedia?.(COMPACT_QUERY),
  ].filter(Boolean);
  function updatePasteHint() {
    refs.sourceEmpty.hidden = !isDesktopImagePaste(doc.defaultView);
  }
  updatePasteHint();
  refs.dropArea.append(sourceActions, refs.sourceEmpty);
  refs.sourceImage = createElement(doc, 'img', 'denoise-source-preview');
  refs.sourceImage.alt = t('原图');
  refs.sourceImage.hidden = true;

  refs.compareStage = createElement(doc, 'div', 'denoise-compare-stage');
  refs.compareStage.hidden = true;
  refs.compareOriginal = createElement(doc, 'img', 'denoise-compare-image denoise-compare-original');
  refs.compareOriginal.alt = t('原图');
  refs.compareResult = createElement(doc, 'img', 'denoise-compare-image denoise-compare-output');
  refs.compareResult.alt = t('结果');
  refs.dividerLine = createElement(doc, 'span', 'denoise-divider-line');
  refs.dividerHandle = createElement(doc, 'span', 'denoise-divider-handle');
  refs.divider = createElement(doc, 'input', 'denoise-divider');
  refs.divider.type = 'range';
  refs.divider.min = '0';
  refs.divider.max = '100';
  refs.divider.step = '1';
  refs.divider.value = String(state.divider);
  refs.divider.setAttribute('aria-label', t('对比位置'));
  refs.divider.setAttribute('aria-valuetext', t('{n}%', {n: state.divider}));
  refs.compareStage.append(refs.compareOriginal, refs.compareResult, refs.dividerLine, refs.dividerHandle, refs.divider);
  refs.stageViewport.append(refs.dropArea, refs.sourceImage, refs.compareStage);

  refs.sourceError = makeStatus(doc, 'note denoise-source-error', 'alert');
  refs.sourceCaption = createElement(doc, 'figcaption', 'note denoise-source-caption');
  refs.sourceCaption.hidden = true;
  const sourceName = createElement(doc, 'span', 'denoise-source-name');
  const sourceMeta = createElement(doc, 'span', 'denoise-source-meta');
  refs.sourceCaption.append(sourceName, sourceMeta);
  stage.append(refs.viewControls, refs.stageViewport, refs.sourceError, refs.sourceCaption);

  const changeImage = createElement(doc, 'section', 'denoise-change-image');
  const changeImageHeading = createElement(doc, 'h2', 'label denoise-section-heading', '更换图片');
  changeImage.hidden = true;
  changeImage.append(changeImageHeading);

  const webGpuNotice = createElement(doc, 'p', 'note denoise-webgpu-notice', '此浏览器不支持 WebGPU，无法使用去噪。请使用新版 Chrome 或 Edge。');
  webGpuNotice.setAttribute('role', 'status');
  webGpuNotice.hidden = true;
  controls.append(changeImage, webGpuNotice);

  const settingsSection = createElement(doc, 'section', 'denoise-settings');
  const settingsHeading = createElement(doc, 'h2', 'label denoise-section-heading', '处理强度');
  settingsSection.append(settingsHeading);
  refs.presetGroup = createElement(doc, 'fieldset', 'denoise-preset-list');
  const presetLegend = createElement(doc, 'legend', 'vh', '处理强度');
  refs.presetGroup.append(presetLegend);
  refs.presetRadios = new Map();
  for (const preset of DENOISE_PRESETS) {
    const label = createElement(doc, 'label', 'denoise-preset');
    const input = createElement(doc, 'input');
    input.type = 'radio';
    input.name = 'denoise-preset';
    input.value = preset.id;
    input.checked = preset.id === 'recommended';
    const copy = createElement(doc, 'span', 'denoise-preset-copy');
    const name = createElement(doc, 'span', 'denoise-preset-name', presetLabels[preset.id]);
    const values = createElement(doc, 'span', 'denoise-preset-values', '{ratio}% · λ {lambda}');
    values.textContent = t('{ratio}% · λ {lambda}', {
      ratio: Math.round(preset.ratio * 100), lambda: preset.lambda.toFixed(4),
    });
    copy.append(name, values);
    label.append(input, copy);
    refs.presetRadios.set(preset.id, input);
    refs.presetGroup.append(label);
  }
  settingsSection.append(refs.presetGroup);

  refs.fineTune = createElement(doc, 'details', 'denoise-fine-tune');
  const fineSummary = createElement(doc, 'summary');
  refs.fineSummaryLabel = createElement(doc, 'span', '', '微调');
  const fineChevron = createElement(doc, 'i', 'icon');
  fineChevron.setAttribute('aria-hidden', 'true');
  fineChevron.innerHTML = icon('down');
  fineSummary.append(refs.fineSummaryLabel, fineChevron);
  const parameterFields = createElement(doc, 'div', 'denoise-parameter-fields');
  const ratioLabel = createElement(doc, 'label', 'field denoise-parameter');
  const ratioName = createElement(doc, 'span', 'field-label', '预缩比例');
  refs.ratioInput = createElement(doc, 'input');
  refs.ratioInput.type = 'number';
  refs.ratioInput.min = '30';
  refs.ratioInput.max = '100';
  refs.ratioInput.step = '5';
  refs.ratioInput.inputMode = 'numeric';
  refs.ratioInput.setAttribute('aria-label', t('预缩比例'));
  const ratioUnit = createElement(doc, 'span', 'denoise-parameter-unit', '%');
  ratioLabel.append(ratioName, refs.ratioInput, ratioUnit);

  const lambdaLabel = createElement(doc, 'label', 'field denoise-parameter');
  const lambdaName = createElement(doc, 'span', 'field-label', '平滑强度 λ');
  refs.lambdaInput = createElement(doc, 'input');
  refs.lambdaInput.type = 'number';
  refs.lambdaInput.min = '0';
  refs.lambdaInput.max = '0.005';
  refs.lambdaInput.step = '0.0001';
  refs.lambdaInput.inputMode = 'decimal';
  refs.lambdaInput.setAttribute('aria-label', t('平滑强度 λ'));
  lambdaLabel.append(lambdaName, refs.lambdaInput);
  parameterFields.append(ratioLabel, lambdaLabel);
  refs.fineTune.append(fineSummary, parameterFields);
  settingsSection.append(refs.fineTune);
  controls.append(settingsSection);

  const startRow = createElement(doc, 'div', 'denoise-start-row');
  refs.startButton = createButton(doc, 'pill primary denoise-start', '开始');
  refs.startButton.setAttribute('aria-describedby', 'denoise-start-reason');
  refs.startReason = createElement(doc, 'p', 'note denoise-start-reason', '请先导入图片或从生图历史中选择。');
  refs.startReason.id = 'denoise-start-reason';
  startRow.append(refs.startButton, refs.startReason);
  controls.append(startRow);

  refs.progressArea = createElement(doc, 'div', 'denoise-progress');
  refs.progressArea.hidden = true;
  refs.progressBar = createElement(doc, 'progress', 'denoise-progress-bar');
  refs.progressBar.setAttribute('aria-busy', 'false');
  refs.progressBar.setAttribute('aria-label', t('去噪进度'));
  refs.progressStatus = makeStatus(doc, 'note denoise-progress-status');
  refs.progressStatus.hidden = false;
  refs.cancelButton = createButton(doc, 'pill secondary denoise-cancel', '取消');
  refs.progressArea.append(refs.progressBar, refs.progressStatus, refs.cancelButton);
  controls.append(refs.progressArea);
  refs.runError = makeStatus(doc, 'note denoise-run-error', 'alert');
  controls.append(refs.runError);

  refs.resultActions = createElement(doc, 'div', 'denoise-result-actions');
  refs.resultActions.hidden = true;
  const resultButtons = createElement(doc, 'div', 'denoise-result-buttons');
  refs.downloadButton = createButton(doc, 'pill', '下载 PNG');
  refs.referenceButton = createButton(doc, 'pill', '用作参考图');
  refs.saveButton = createButton(doc, 'pill denoise-save-button', '保存到历史');
  refs.saveButton.hidden = true;
  refs.referenceReason = createElement(doc, 'p', 'note denoise-reference-reason');
  refs.referenceReason.hidden = true;
  refs.saveStatus = makeStatus(doc, 'note denoise-save-status');
  resultButtons.append(refs.downloadButton, refs.referenceButton, refs.saveButton);
  refs.resultActions.append(resultButtons, refs.referenceReason, refs.saveStatus);
  controls.append(refs.resultActions);

  refs.credits = createElement(doc, 'p', 'note denoise-credits');
  const creditTextNodes = [];
  const appendCreditText = key => {
    const span = createElement(doc, 'span', '', key);
    creditTextNodes.push([span, key]);
    refs.credits.append(span);
  };
  const appendCreditLink = (key, href) => {
    const anchor = createElement(doc, 'a', '', key);
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    creditTextNodes.push([anchor, key]);
    refs.credits.append(anchor);
  };
  appendCreditText('去噪方法来自 ');
  appendCreditLink('gpt-anime-denoise', 'https://github.com/CXP-2024/gpt-anime-denoise');
  appendCreditText('（CXP-2024 · ');
  appendCreditLink('B 站 hihihihi202', 'https://space.bilibili.com/3546568969947566');
  appendCreditText('），浏览器移植来自 ');
  appendCreditLink('GPT-anime-denoise-web', 'https://github.com/hhxki/GPT-anime-denoise-web');
  appendCreditText('（hhxki），超分模型 ');
  appendCreditLink('Real-ESRGAN', 'https://github.com/xinntao/Real-ESRGAN');
  appendCreditText('（Xintao Wang 等）。');
  controls.append(refs.credits);

  refs.historyDialog = createElement(doc, 'dialog', 'denoise-history-dialog');
  refs.historyTitle = createElement(doc, 'h2', 'label', '图片历史');
  refs.historyTitle.id = 'denoise-history-title';
  refs.historyDialog.setAttribute('aria-labelledby', refs.historyTitle.id);
  const historyHeader = createElement(doc, 'div', 'denoise-history-header');
  historyHeader.append(refs.historyTitle);
  refs.historyClose = createButton(doc, 'icon-btn', '关闭');
  refs.historyClose.setAttribute('aria-label', t('关闭'));
  refs.historyClose.title = t('关闭');
  historyHeader.append(refs.historyClose);
  refs.historyDialog.append(historyHeader);
  refs.historyEmpty = createElement(doc, 'p', 'note denoise-history-empty', '没有生图历史');
  refs.historyList = createElement(doc, 'ul', 'denoise-history-list');
  refs.historyList.setAttribute('aria-label', t('图片历史'));
  refs.historyStatus = makeStatus(doc, 'note denoise-history-status', 'alert');
  refs.historyDialog.append(refs.historyStatus, refs.historyEmpty, refs.historyList);
  doc.body.append(refs.historyDialog);

  root.replaceChildren(panel);

  let historyPreviewUrls = [];
  let sourceObjectUrl = null;
  let resultOriginalUrl = null;
  let resultOutputUrl = null;
  let workerRunToken = 0;
  const statusMessages = new WeakMap();

  function cleanHistoryPreviewUrls() {
    for (const url of historyPreviewUrls) URL.revokeObjectURL(url);
    historyPreviewUrls = [];
  }

  function setStatus(element, key, params, hidden = false) {
    statusMessages.set(element, {key, params, hidden});
    element.textContent = key ? t(key, params) : '';
    element.hidden = hidden || !key;
  }

  function updateStatusLanguage(element) {
    const message = statusMessages.get(element);
    if (message) setStatus(element, message.key, message.params, message.hidden);
  }

  function updateSourcePreview() {
    const source = state.source;
    if (source) {
      if (changeImage.hidden) {
        const focused = doc.activeElement;
        changeImage.hidden = false;
        changeImage.append(sourceActions);
        refs.importButton.classList.add('sm');
        refs.historyButton.classList.add('sm');
        if (sourceActions.contains(focused)) focused.focus();
      }
      refs.sourceImage.src = source.url;
      refs.sourceImage.alt = source.name;
      sourceName.textContent = source.name;
      sourceName.title = source.name;
      sourceMeta.textContent = t(' · {width} × {height} 像素 · {size}', {
        width: source.width, height: source.height, size: formatBytes(source.size, lang),
      });
    }
    updateStage();
    updateStartState();
  }

  function updateStage() {
    const hasSource = Boolean(state.source);
    const hasResult = state.result?.source === state.source;
    const showResult = hasResult && !state.running;
    const moveFocus = refs.viewControls.contains(doc.activeElement)
      || refs.compareStage.contains(doc.activeElement) || doc.activeElement === refs.stageViewport
      || (!hasResult && refs.resultActions.contains(doc.activeElement));
    stage.classList.toggle('is-empty', !hasSource);
    refs.dropArea.hidden = hasSource;
    refs.sourceImage.hidden = !hasSource || showResult;
    refs.sourceCaption.hidden = !hasSource;
    refs.viewControls.hidden = !showResult;
    refs.compareStage.hidden = !showResult;
    refs.resultActions.hidden = !hasResult;
    updateSaveAvailability();
    updateResultScale();
    if (!showResult && moveFocus && !refs.importButton.disabled) refs.importButton.focus();
  }

  function updateSaveAvailability() {
    const result = state.result;
    const canSave = Boolean(result && result.source === state.source && result.source.history?.record);
    refs.saveButton.hidden = !canSave;
    refs.saveButton.disabled = state.saving || !canSave;
    refs.saveButton.setAttribute('aria-busy', String(state.saving));
    if (!canSave) refs.saveStatus.hidden = true;
  }

  function setSaveStatus(key, error = false) {
    setStatus(refs.saveStatus, key);
    refs.saveStatus.setAttribute('role', error ? 'alert' : 'status');
    refs.saveStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
    refs.saveStatus.classList.toggle('is-error', error && Boolean(key));
  }

  function currentReferenceAvailability() {
    try {
      const state = canAddReference();
      return typeof state === 'boolean'
        ? {allowed: state, reason: state ? '' : t('当前生图模型不支持参考图。')}
        : {allowed: Boolean(state?.allowed), reason: String(state?.reason ?? '')};
    } catch {
      return {allowed: false, reason: t('当前生图模型不支持参考图。')};
    }
  }

  function updateReferenceAvailability() {
    const availability = currentReferenceAvailability();
    refs.referenceButton.disabled = !availability.allowed || !state.result;
    refs.referenceButton.title = availability.reason;
    refs.referenceButton.setAttribute('aria-describedby', 'denoise-reference-reason');
    refs.referenceReason.id = 'denoise-reference-reason';
    refs.referenceReason.textContent = availability.reason;
    refs.referenceReason.hidden = availability.allowed || !state.result;
  }

  function updateStartState() {
    const unavailable = !state.webGpuAvailable && !state.checkingGpu;
    const disabled = !state.source || state.sourceLoading || state.running || unavailable || state.checkingGpu;
    refs.startButton.disabled = disabled;
    if (state.checkingGpu) setStatus(refs.startReason, '正在检查 WebGPU…');
    else if (!state.webGpuAvailable) setStatus(refs.startReason, '此浏览器不支持 WebGPU，无法使用去噪。请使用新版 Chrome 或 Edge。');
    else if (state.sourceLoading) setStatus(refs.startReason, '正在读取图片…');
    else if (!state.source) setStatus(refs.startReason, '请先导入图片或从生图历史中选择。');
    else if (state.running) setStatus(refs.startReason, '正在去噪…');
    else setStatus(refs.startReason, null);
    webGpuNotice.hidden = state.webGpuAvailable || state.checkingGpu;
  }

  function updateSourceControls() {
    const disabled = state.running || state.sourceLoading;
    refs.importButton.disabled = disabled;
    refs.historyButton.disabled = disabled;
    refs.fileInput.disabled = disabled;
    refs.presetRadios.forEach(input => { input.disabled = disabled; });
    refs.ratioInput.disabled = disabled;
    refs.lambdaInput.disabled = disabled;
  }

  function updatePresetControls() {
    for (const input of refs.presetRadios.values()) input.checked = !state.customized && input.value === state.presetId;
    refs.fineSummaryLabel.textContent = state.customized ? t('{preset} · {name}', {preset: t('微调'), name: t('自定义')}) : t('微调');
    refs.ratioInput.value = String(Math.round(state.ratio * 100));
    refs.lambdaInput.value = state.lambda.toFixed(4);
  }

  function setParameters(ratio, lambda, {customized = state.customized} = {}) {
    const normalized = normalizeDenoiseParameters(ratio, lambda);
    state.ratio = normalized.ratio;
    state.lambda = normalized.lambda;
    state.customized = customized;
    state.presetId = customized ? null : DENOISE_PRESETS.find(preset => preset.ratio === normalized.ratio
      && preset.lambda === normalized.lambda)?.id ?? null;
    updatePresetControls();
  }

  function syncParameterInput() {
    state.customized = true;
    state.presetId = null;
    const ratioValue = Number(refs.ratioInput.value) / 100;
    const lambdaValue = Number(refs.lambdaInput.value);
    if (Number.isFinite(ratioValue) && Number.isFinite(lambdaValue)) {
      const normalized = normalizeDenoiseParameters(ratioValue, lambdaValue);
      state.ratio = normalized.ratio;
      state.lambda = normalized.lambda;
    }
    for (const input of refs.presetRadios.values()) input.checked = false;
    refs.fineSummaryLabel.textContent = t('{preset} · {name}', {preset: t('微调'), name: t('自定义')});
  }

  function commitParameterInput() {
    const ratioValue = Number(refs.ratioInput.value) / 100;
    const lambdaValue = Number(refs.lambdaInput.value);
    if (!Number.isFinite(ratioValue) || !Number.isFinite(lambdaValue)) {
      updatePresetControls();
      return;
    }
    setParameters(ratioValue, lambdaValue, {customized: true});
  }

  function setView(view) {
    state.view = view;
    for (const [key, button] of refs.viewButtons) button.setAttribute('aria-pressed', String(key === view));
    const compare = view === 'compare';
    refs.compareOriginal.hidden = view === 'result';
    refs.compareResult.hidden = view === 'original';
    refs.divider.hidden = !compare;
    refs.dividerLine.hidden = !compare;
    refs.dividerHandle.hidden = !compare;
    refs.compareStage.classList.toggle('is-comparing', compare);
    refs.originalSizeButton.disabled = !state.result || view === 'original';
    updateResultScale();
  }

  function updateResultScale() {
    const originalSize = state.originalSize && !refs.compareStage.hidden;
    refs.originalSizeButton.setAttribute('aria-pressed', String(state.originalSize));
    refs.stageViewport.dataset.originalSize = String(originalSize);
    if (originalSize) {
      refs.stageViewport.tabIndex = 0;
      refs.stageViewport.setAttribute('role', 'region');
      refs.stageViewport.setAttribute('aria-label', t('原尺寸'));
    } else {
      refs.stageViewport.removeAttribute('tabindex');
      refs.stageViewport.removeAttribute('role');
      refs.stageViewport.removeAttribute('aria-label');
    }
  }

  function revokeCompletedResult() {
    if (resultOriginalUrl) URL.revokeObjectURL(resultOriginalUrl);
    if (resultOutputUrl) URL.revokeObjectURL(resultOutputUrl);
    resultOriginalUrl = null;
    resultOutputUrl = null;
  }

  function updateResultPreview() {
    const {width, height} = state.result;
    refs.compareOriginal.src = resultOriginalUrl;
    refs.compareResult.src = resultOutputUrl;
    refs.compareStage.style.setProperty('--denoise-compare-position', `${state.divider}%`);
    refs.compareStage.style.setProperty('--denoise-image-width', `${width}px`);
    refs.compareStage.style.setProperty('--denoise-image-height', `${height}px`);
    refs.compareStage.style.setProperty('--denoise-image-ratio', String(width / height));
    setView(state.view);
    updateReferenceAvailability();
  }

  function byteProgress(done, total) {
    const complete = formatBytes(done, lang);
  return Number.isFinite(total) && total > 0
    ? t('{done} / {total}', {done: complete, total: formatBytes(total, lang)})
    : complete;
  }

  function showWorkerProgress(message) {
    state.lastProgress = message;
    refs.progressArea.hidden = false;
    refs.progressBar.setAttribute('aria-busy', 'true');
    refs.progressBar.hidden = false;
    const {stage, done = 0, total = 0} = message;
    if (stage === 'model') {
      setStatus(refs.progressStatus, '加载模型 {progress}', {progress: byteProgress(done, total)}, false);
      if (total > 0) {
        refs.progressBar.max = total;
        refs.progressBar.value = Math.min(done, total);
      } else refs.progressBar.removeAttribute('value');
    } else if (stage === 'super-resolution') {
      setStatus(refs.progressStatus, '超分 {done}/{total} 块', {done, total}, false);
      refs.progressBar.max = Math.max(1, total);
      refs.progressBar.value = Math.min(done, total);
    } else {
      setStatus(refs.progressStatus, '平滑');
      refs.progressBar.removeAttribute('value');
    }
  }

  function terminateWorker() {
    if (!state.worker) return;
    state.worker.terminate();
    state.worker = null;
  }

  function releaseIdleWorker() {
    const worker = state.worker;
    if (!worker) return;
    state.worker = null;
    const timer = setTimeout(() => worker.terminate(), 2000);
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    worker.onmessage = event => {
      if (event.data?.type === 'disposed') finish();
    };
    worker.onerror = finish;
    worker.onmessageerror = finish;
    try {
      worker.postMessage({type: 'dispose'});
    } catch {
      finish();
    }
  }

  function finishRun() {
    const restoreFocus = state.restoreStartFocus && doc.activeElement === refs.cancelButton;
    state.running = false;
    refs.progressArea.hidden = true;
    refs.progressBar.setAttribute('aria-busy', 'false');
    refs.progressBar.hidden = false;
    refs.progressBar.removeAttribute('value');
    updateSourceControls();
    updateStartState();
    updateStage();
    if (restoreFocus && state.opened && !refs.startButton.disabled) refs.startButton.focus();
    state.restoreStartFocus = false;
  }

  function stopRun({cancelled = false, terminate = true} = {}) {
    if (terminate) terminateWorker();
    workerRunToken += 1;
    if (!state.running) return;
    finishRun();
    if (cancelled) setStatus(refs.runError, '运行已取消。');
  }

  function workerErrorKey(code) {
    return ({
      'gpu-unavailable': '此浏览器不支持 WebGPU，无法使用去噪。请使用新版 Chrome 或 Edge。',
      'gpu-lost': 'GPU 设备已丢失，请重试。',
      'out-of-memory': '显存不足，请选择较小的图片或较低的预缩比例。',
      failed: '去噪失败，请重试。',
    })[code] ?? '去噪失败，请重试。';
  }

  function handleWorkerMessage(token, event) {
    if (token !== workerRunToken || !state.running) return;
    const message = event.data ?? {};
    if (message.type === 'progress') {
      showWorkerProgress(message);
      return;
    }
    if (message.type === 'result' && message.blob instanceof Blob) {
      const previousInput = state.sourceForRun;
      revokeCompletedResult();
      state.result = {
        blob: message.blob,
        width: message.width ?? previousInput.width,
        height: message.height ?? previousInput.height,
        source: previousInput,
        processing: state.processingForRun,
      };
      setSaveStatus(null);
      resultOriginalUrl = URL.createObjectURL(previousInput.blob);
      resultOutputUrl = URL.createObjectURL(message.blob);
      state.originalSize = false;
      setStatus(refs.runError, null);
      updateResultPreview();
      finishRun();
      return;
    }
    if (message.type === 'error') {
      terminateWorker();
      if (message.code === 'gpu-unavailable') {
        state.webGpuAvailable = false;
        updateStartState();
      }
      setStatus(refs.runError, workerErrorKey(message.code));
      finishRun();
    }
  }

  function run() {
    if (!state.source || state.sourceLoading || !state.webGpuAvailable || state.running) return;
    setStatus(refs.runError, null);
    state.lastProgress = null;
    state.restoreStartFocus = doc.activeElement === refs.startButton;
    state.running = true;
    state.sourceForRun = state.source;
    const {ratio, lambda} = state;
    state.processingForRun = {
      preset: state.customized ? 'custom' : state.presetId ?? 'custom',
      ratio,
      lambda,
    };
    refs.progressArea.hidden = false;
    refs.progressBar.setAttribute('aria-busy', 'true');
    refs.progressBar.removeAttribute('value');
    setStatus(refs.progressStatus, '加载模型');
    updateSourceControls();
    updateStartState();
    updateStage();
    if (state.restoreStartFocus) refs.cancelButton.focus();
    const token = ++workerRunToken;
    try {
      if (!state.worker) {
        state.worker = new Worker(new URL('./worker.mjs', import.meta.url), {type: 'module'});
      }
      const worker = state.worker;
      worker.onmessage = event => handleWorkerMessage(token, event);
      worker.onerror = () => {
        if (token !== workerRunToken || !state.running) return;
        terminateWorker();
        setStatus(refs.runError, '去噪失败，请重试。');
        finishRun();
      };
      worker.onmessageerror = () => {
        if (token !== workerRunToken || !state.running) return;
        terminateWorker();
        setStatus(refs.runError, '去噪失败，请重试。');
        finishRun();
      };
      worker.postMessage({type: 'run', file: state.source.blob, ratio, lambda});
    } catch {
      terminateWorker();
      setStatus(refs.runError, '去噪失败，请重试。');
      finishRun();
    }
  }

  async function decodeSource(blob, {name, history = null} = {}) {
    if (!(blob instanceof Blob) || !blob.size) throw Object.assign(new Error('invalid'), {code: 'invalid'});
    const fileLimitError = getFileLimitError(blob.size);
    if (fileLimitError) throw Object.assign(new Error(fileLimitError), {code: fileLimitError});
    const url = URL.createObjectURL(blob);
    const image = doc.createElement('img');
    image.decoding = 'async';
    image.src = url;
    try {
      await image.decode();
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      const limitError = getImageLimitError(width, height);
      if (limitError) throw Object.assign(new Error(limitError), {code: limitError});
      return {blob, url, width, height, size: blob.size, name, history};
    } catch (error) {
      URL.revokeObjectURL(url);
      if (error?.code) throw error;
      throw Object.assign(new Error('invalid'), {code: 'invalid', cause: error});
    }
  }

  function beginSourceLoad(kind) {
    const token = ++state.sourceToken;
    state.sourceLoading = true;
    state.sourceLoadKind = kind;
    updateSourceControls();
    updateStartState();
    return token;
  }

  function finishSourceLoad(token) {
    if (token !== state.sourceToken) return;
    state.sourceLoading = false;
    state.sourceLoadKind = null;
    updateSourceControls();
    updateStartState();
  }

  async function acceptBlob(blob, metadata, {token = beginSourceLoad('file'), errorTarget = refs.sourceError} = {}) {
    let source;
    try {
      source = await decodeSource(blob, metadata);
    } catch (error) {
      if (token === state.sourceToken) setStatus(errorTarget, errorKey(error.code));
      return false;
    } finally {
      finishSourceLoad(token);
    }
    if (token !== state.sourceToken || !state.opened
      || (errorTarget === refs.historyStatus && !refs.historyDialog.open)) {
      URL.revokeObjectURL(source.url);
      return false;
    }
    if (sourceObjectUrl) URL.revokeObjectURL(sourceObjectUrl);
    sourceObjectUrl = source.url;
    state.source = source;
    setSaveStatus(null);
    setStatus(refs.sourceError, null);
    if (errorTarget !== refs.sourceError) setStatus(errorTarget, null);
    updateSourcePreview();
    return true;
  }

  async function importFile(file) {
    if (!state.opened || state.running || !file) return false;
    const token = beginSourceLoad('file');
    if (!supportedImage(file)) {
      setStatus(refs.sourceError, '文件类型不受支持，请选择 PNG、JPEG 或 WebP。');
      finishSourceLoad(token);
      return false;
    }
    refs.fileInput.value = '';
    return acceptBlob(file, {name: file.name || t('图片'), history: null}, {token});
  }

  function clearHistoryRows() {
    cleanHistoryPreviewUrls();
    refs.historyList.replaceChildren();
  }

  function createHistoryThumbnail(frame) {
    const preview = frame.preview ?? frame.image ?? frame.record?.images?.[frame.slot];
    const img = createElement(doc, 'img', 'denoise-history-thumbnail');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.alt = '';
    if (preview instanceof Blob) {
      const url = URL.createObjectURL(preview);
      historyPreviewUrls.push(url);
      img.src = url;
    } else if (typeof preview === 'string') img.src = preview;
    return img;
  }

  function setHistoryBusy(busy) {
    state.historyBusy = busy;
    refs.historyList.querySelectorAll('button').forEach(button => { button.disabled = busy; });
    refs.historyClose.disabled = false;
    refs.historyList.hidden = busy || !refs.historyList.childElementCount;
    refs.historyEmpty.hidden = busy || Boolean(refs.historyList.childElementCount);
  }

  function renderHistoryFrames(frames) {
    clearHistoryRows();
    refs.historyEmpty.hidden = frames.length > 0;
    refs.historyList.hidden = !frames.length;
    for (const frame of frames) {
      const item = createElement(doc, 'li', 'denoise-history-item');
      const button = createButton(doc, 'denoise-history-choice');
      const label = displayHistoryLabel(frame, lang);
      const frameLabel = t('第 {n} 张生成的角色图', {n: frame.slot + 1});
      button._denoiseFrame = frame;
      button.setAttribute('aria-label', `${label} ${frameLabel}`);
      button.append(createHistoryThumbnail(frame));
      const caption = createElement(doc, 'span', 'denoise-history-caption', 'Nº {n} · {time}');
      caption.textContent = label;
      const position = createElement(doc, 'span', 'denoise-history-position', '第 {n} 张生成的角色图');
      position.textContent = frameLabel;
      button.append(caption, position);
      button.addEventListener('click', () => { void selectHistoryFrame(frame); });
      item.append(button);
      refs.historyList.append(item);
    }
  }

  async function selectHistoryFrame(frame) {
    if (state.historyBusy || state.running || typeof loadHistoryOriginal !== 'function') return;
    const token = ++state.historyReadToken;
    const sourceToken = beginSourceLoad('history');
    setHistoryBusy(true);
    setStatus(refs.historyStatus, '正在读取原图…');
    try {
      const blob = await loadHistoryOriginal(frame, {
        onProgress(progress = {}) {
          if (token !== state.historyReadToken || !refs.historyDialog.open) return;
          const amount = Number.isFinite(progress.done) && Number.isFinite(progress.total)
            ? `${progress.done}/${progress.total}` : '';
          setStatus(refs.historyStatus, progress.stage === 'cloud-original'
            ? '正在读取云端原图 {progress}' : '正在读取原图…', {progress: amount});
        },
      });
      if (token !== state.historyReadToken || !refs.historyDialog.open) return;
      const history = {
        record: frame.record,
        slot: frame.slot,
        seed: frame.seed ?? frame.record?.seed,
        n: frame.n ?? frame.slot + 1,
        displayNo: frame.record?.castNo ?? frame.record?.seed ?? frame.seed ?? frame.n,
      };
      const displayName = t('Nº {n}', {n: history.displayNo});
      const accepted = await acceptBlob(blob, {name: displayName, history}, {token: sourceToken, errorTarget: refs.historyStatus});
      if (accepted) refs.historyDialog.close();
    } catch (error) {
      if (token !== state.historyReadToken || !refs.historyDialog.open) return;
      const key = error?.code === 'gallery-locked'
        ? '云端图库已锁定，请在图库中解锁后重试。'
        : '读取图片历史原图失败，请重试。';
      setStatus(refs.historyStatus, key, undefined, false);
    } finally {
      if (token === state.historyReadToken) {
        setHistoryBusy(false);
        finishSourceLoad(sourceToken);
      }
    }
  }

  async function openHistoryPicker() {
    if (state.running) return;
    if (refs.historyDialog.open) {
      refs.historyClose.focus({preventScroll: true});
      return;
    }
    const token = ++state.historyReadToken;
    setStatus(refs.historyStatus, null);
    refs.historyDialog.showModal();
    refs.historyEmpty.hidden = true;
    refs.historyList.hidden = true;
    setStatus(refs.historyStatus, '正在读取生图历史…');
    try {
      const frames = await readHistory();
      if (token !== state.historyReadToken || !refs.historyDialog.open) return;
      renderHistoryFrames(Array.isArray(frames) ? frames : []);
      setStatus(refs.historyStatus, null);
    } catch {
      if (token !== state.historyReadToken || !refs.historyDialog.open) return;
      clearHistoryRows();
      refs.historyEmpty.hidden = true;
      refs.historyList.hidden = true;
      setStatus(refs.historyStatus, '读取生图历史失败，请稍后重试。');
    }
  }

  async function checkWebGpu() {
    const check = ++state.gpuCheck;
    const gpu = doc.defaultView?.navigator?.gpu ?? globalThis.navigator?.gpu;
    if (!gpu || typeof gpu.requestAdapter !== 'function') {
      state.checkingGpu = false;
      state.webGpuAvailable = false;
      updateStartState();
      return;
    }
    state.checkingGpu = true;
    updateStartState();
    try {
      const adapter = await gpu.requestAdapter();
      if (check !== state.gpuCheck || !state.opened) return;
      state.webGpuAvailable = Boolean(adapter);
    } catch {
      if (check !== state.gpuCheck || !state.opened) return;
      state.webGpuAvailable = false;
    }
    state.checkingGpu = false;
    updateStartState();
  }

  function downloadResult() {
    if (!state.result) return;
    const filename = denoisedFilename(state.result.source.name, state.result.source.history);
    const url = URL.createObjectURL(state.result.blob);
    const anchor = createElement(doc, 'a');
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    doc.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function useAsReference() {
    if (!state.result || !currentReferenceAvailability().allowed) return;
    const filename = denoisedFilename(state.result.source.name, state.result.source.history);
    const file = new File([state.result.blob], filename, {type: 'image/png'});
    await addReference(file);
  }

  async function saveResultToHistory() {
    const result = state.result;
    const history = result?.source.history;
    if (!history?.record || result.source !== state.source || state.saving) return;

    const sourceRecord = history.record;
    const frameIndex = sourceRecord.imageIndices?.[history.slot];
    const sourceFrameIndex = Number.isSafeInteger(frameIndex) && frameIndex >= 0 ? frameIndex : history.slot;
    state.saving = true;
    updateSaveAvailability();
    setSaveStatus(null);
    try {
      await saveProcessedImage(sourceRecord, sourceFrameIndex, result.blob, result.processing);
      if (state.result === result && state.source === result.source) setSaveStatus('已保存到历史。');
    } catch (error) {
      if (state.result === result && state.source === result.source) {
        setSaveStatus(error?.denoiseHistorySaveMessage ?? '保存到历史失败，请重试。', true);
      }
    } finally {
      state.saving = false;
      updateSaveAvailability();
    }
  }

  function updateLanguage() {
    webGpuNotice.textContent = t('此浏览器不支持 WebGPU，无法使用去噪。请使用新版 Chrome 或 Edge。');
    changeImageHeading.textContent = t('更换图片');
    refs.importButton.textContent = t('导入图片');
    refs.historyButton.textContent = t('从生图历史选择');
    refs.sourceEmpty.textContent = t('拖放图片到这里，或粘贴图片');
    refs.sourceImage.alt = state.source?.name ?? t('原图');
    settingsHeading.textContent = t('处理强度');
    presetLegend.textContent = t('处理强度');
    for (const preset of DENOISE_PRESETS) {
      const input = refs.presetRadios.get(preset.id);
      const label = input.parentElement.querySelector('.denoise-preset-name');
      const values = input.parentElement.querySelector('.denoise-preset-values');
      label.textContent = t(presetLabels[preset.id]);
      values.textContent = t('{ratio}% · λ {lambda}', {
        ratio: Math.round(preset.ratio * 100), lambda: preset.lambda.toFixed(4),
      });
    }
    ratioName.textContent = t('预缩比例');
    refs.ratioInput.setAttribute('aria-label', t('预缩比例'));
    lambdaName.textContent = t('平滑强度 λ');
    refs.lambdaInput.setAttribute('aria-label', t('平滑强度 λ'));
    refs.startButton.textContent = t('开始');
    refs.cancelButton.textContent = t('取消');
    refs.progressBar.setAttribute('aria-label', t('去噪进度'));
    refs.viewControls.setAttribute('aria-label', t('结果显示方式'));
    for (const [view, key] of views) {
      refs.viewButtons.get(view).textContent = t(key);
    }
    refs.originalSizeButton.textContent = t('原尺寸');
    refs.divider.setAttribute('aria-label', t('对比位置'));
    refs.divider.setAttribute('aria-valuetext', t('{n}%', {n: state.divider}));
    refs.compareOriginal.alt = t('原图');
    refs.compareResult.alt = t('结果');
    refs.downloadButton.textContent = t('下载 PNG');
    refs.referenceButton.textContent = t('用作参考图');
    refs.saveButton.textContent = t('保存到历史');
    refs.historyTitle.textContent = t('图片历史');
    refs.historyClose.textContent = t('关闭');
    refs.historyClose.setAttribute('aria-label', t('关闭'));
    refs.historyClose.title = t('关闭');
    refs.historyEmpty.textContent = t('没有生图历史');
    for (const [element, key] of creditTextNodes) element.textContent = t(key);
    if (state.source?.history) {
      state.source.name = t('Nº {n}', {n: state.source.history.displayNo});
    }
    if (state.result?.source?.history) {
      state.result.source.name = t('Nº {n}', {n: state.result.source.history.displayNo});
    }
    updateStatusLanguage(refs.sourceError);
    updateStatusLanguage(refs.runError);
    updateStatusLanguage(refs.historyStatus);
    updateStatusLanguage(refs.saveStatus);
    const saveStatusIsError = refs.saveStatus.classList.contains('is-error');
    refs.saveStatus.setAttribute('role', saveStatusIsError ? 'alert' : 'status');
    refs.saveStatus.setAttribute('aria-live', saveStatusIsError ? 'assertive' : 'polite');
    if (state.running && state.lastProgress) showWorkerProgress(state.lastProgress);
    else updateStatusLanguage(refs.progressStatus);
    updateSourcePreview();
    updatePresetControls();
    updateReferenceAvailability();
    updateStartState();
    if (refs.historyDialog.open) {
      const frames = [...refs.historyList.querySelectorAll('.denoise-history-choice')];
      frames.forEach(button => {
        const frame = button._denoiseFrame;
        if (frame) {
          const label = displayHistoryLabel(frame, lang);
          const frameLabel = t('第 {n} 张生成的角色图', {n: frame.slot + 1});
          button.setAttribute('aria-label', `${label} ${frameLabel}`);
          button.querySelector('.denoise-history-caption').textContent = label;
          button.querySelector('.denoise-history-position').textContent = frameLabel;
        }
      });
    }
  }

  refs.importButton.addEventListener('click', () => refs.fileInput.click());
  refs.fileInput.addEventListener('change', async () => {
    const restoreFocus = doc.activeElement === refs.importButton;
    await importFile(refs.fileInput.files?.[0]);
    if (restoreFocus && state.opened && doc.activeElement === doc.body && !refs.importButton.disabled) {
      refs.importButton.focus();
    }
  });
  refs.historyButton.addEventListener('click', () => { void openHistoryPicker(); });
  refs.historyClose.addEventListener('click', () => refs.historyDialog.close());
  refs.historyDialog.addEventListener('close', () => {
    state.historyReadToken += 1;
    state.historyBusy = false;
    if (state.sourceLoadKind === 'history') {
      state.sourceToken += 1;
      state.sourceLoading = false;
      state.sourceLoadKind = null;
      updateSourceControls();
      updateStartState();
    }
    cleanHistoryPreviewUrls();
  });
  refs.stageViewport.addEventListener('dragover', event => {
    if (!isDesktopImagePaste(doc.defaultView) || ![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
    event.preventDefault();
    if (state.running || state.sourceLoading) return;
    refs.stageViewport.classList.add('is-dragging');
  });
  refs.stageViewport.addEventListener('dragleave', event => {
    if (!refs.stageViewport.contains(event.relatedTarget)) refs.stageViewport.classList.remove('is-dragging');
  });
  refs.stageViewport.addEventListener('drop', event => {
    refs.stageViewport.classList.remove('is-dragging');
    if (!isDesktopImagePaste(doc.defaultView) || !event.dataTransfer?.files?.length) return;
    event.preventDefault();
    if (state.running || state.sourceLoading) return;
    const files = [...event.dataTransfer.files];
    const file = files.find(supportedImage);
    if (!file) {
      setStatus(refs.sourceError, '文件类型不受支持，请选择 PNG、JPEG 或 WebP。');
      return;
    }
    void importFile(file);
  });
  refs.presetRadios.forEach((input, id) => input.addEventListener('change', () => {
    if (!input.checked) return;
    const preset = DENOISE_PRESETS.find(item => item.id === id);
    if (!preset) return;
    setParameters(preset.ratio, preset.lambda, {customized: false});
  }));
  refs.ratioInput.addEventListener('input', syncParameterInput);
  refs.lambdaInput.addEventListener('input', syncParameterInput);
  refs.ratioInput.addEventListener('change', commitParameterInput);
  refs.lambdaInput.addEventListener('change', commitParameterInput);
  refs.startButton.addEventListener('click', run);
  refs.cancelButton.addEventListener('click', () => stopRun({cancelled: true}));
  refs.viewButtons.forEach((button, view) => button.addEventListener('click', () => setView(view)));
  refs.originalSizeButton.addEventListener('click', () => {
    state.originalSize = !state.originalSize;
    updateResultScale();
  });
  refs.divider.addEventListener('input', () => {
    state.divider = Number(refs.divider.value);
    refs.compareStage.style.setProperty('--denoise-compare-position', `${state.divider}%`);
    refs.divider.setAttribute('aria-valuetext', t('{n}%', {n: state.divider}));
  });
  refs.downloadButton.addEventListener('click', downloadResult);
  refs.referenceButton.addEventListener('click', () => { void useAsReference(); });
  refs.saveButton.addEventListener('click', () => { void saveResultToHistory(); });

  const preset = DENOISE_PRESETS.find(item => item.id === 'recommended') ?? DENOISE_PRESETS[0];
  if (preset) {
    state.ratio = preset.ratio;
    state.lambda = preset.lambda;
    state.presetId = preset.id;
  }
  updatePresetControls();
  updateStartState();
  updateStage();
  updateReferenceAvailability();

  return {
    open() {
      state.opened = true;
      pasteHintQueries.forEach(query => query.addEventListener('change', updatePasteHint));
      updatePasteHint();
      void checkWebGpu();
    },
    close() {
      state.opened = false;
      pasteHintQueries.forEach(query => query.removeEventListener('change', updatePasteHint));
      state.gpuCheck += 1;
      if (refs.historyDialog.open) refs.historyDialog.close();
      if (state.sourceLoading) {
        state.sourceToken += 1;
        state.sourceLoading = false;
        state.sourceLoadKind = null;
      }
      if (state.running) stopRun({terminate: true});
      else releaseIdleWorker();
      state.checkingGpu = false;
      updateSourceControls();
      updateStartState();
    },
    paste(file) {
      return importFile(file);
    },
    setLanguage() {
      updateLanguage();
    },
    updateReferenceAvailability,
  };
}
