import {icon} from '../ui/icons.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {lang, t} from '../ui/i18n.mjs';
import {imageAspectMatch, imageCapabilities, imageOptionFields, imageOptionRatio, prepareImageOptions, validateReferenceImages} from './image-options.mjs';
import {
  availableMaskRedrawRows, maskRedrawSummary, mountMaskRedrawContent, normalizeMaskRedrawSelection,
} from './mask-redraw-content.mjs';
import {
  applyImagePreset, deleteImagePreset, renameImagePreset, resolveImagePreference, saveImagePreset,
  setReferenceCharacterPrompt, updateImagePreference,
} from './image-preferences.mjs';
import {openMaskPainter} from './mask-painter.mjs';
import {COMPACT_QUERY} from '../studio/studio-layout.mjs';
import {getPastedImages, isDesktopImagePaste} from '../ui/image-paste.mjs';

const nonTextInputTypes = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit',
]);

const presentationAspectLabels = {landscape: '横图', portrait: '竖图', square: '方图'};
const presentationAspectActions = {landscape: '改用横图尺寸', portrait: '改用竖图尺寸', square: '改用方图尺寸'};

export function imagePresentationAspectNoteModel(aspect, mismatch) {
  if (!Object.hasOwn(presentationAspectLabels, aspect) || !mismatch) {
    return {hidden: true, message: '', action: ''};
  }

  const displayAspect = value => {
    const label = t(presentationAspectLabels[value]);
    return lang === 'en' ? label.toLowerCase() : label;
  };
  const presentation = displayAspect(aspect);
  let message;
  if (mismatch.currentAspect) {
    message = t('当前展示形式是{presentation}，所选尺寸是{selected}。', {
      presentation,
      selected: displayAspect(mismatch.currentAspect),
    });
  } else {
    message = t('当前展示形式是{presentation}，所选尺寸方向无法确定。', {presentation});
  }

  return {
    hidden: false,
    message,
    action: mismatch.option ? t(presentationAspectActions[aspect]) : '',
  };
}

const presetErrors = {
  'preset-name-required': '请填写预设名称。',
  'preset-name-exists': '此预设名称已使用。',
  'preset-not-found': '找不到此预设。',
};

export function initializeImageControls(initialPreferences, mutate, {
  openMaskPainterImpl = openMaskPainter,
  getMaskContentRows = () => [],
  getBackgroundOmission = () => undefined,
} = {}) {
  const byId = id => document.getElementById(id);
  const advanced = byId('imageAdvanced');
  const size = byId('imageShapeField');
  const count = byId('imageCountField');
  const adjustments = byId('imageAdjustments');
  const advancedFields = byId('imageAdvancedFields');
  const note = byId('imageAdvancedNote');
  const backgroundOmissionNote = byId('imageBackgroundOmissionNote');
  const backgroundOmissionStatus = byId('imageBackgroundOmissionStatus');
  const presentationNote = byId('imagePresentationAspectNote');
  const presentationMessage = byId('imagePresentationAspectMessage');
  const usePresentationAspect = byId('imageUsePresentationAspect');
  const picker = byId('imageReferences');
  const referencePickerDefaultAccept = picker.accept;
  const add = byId('imageAddReference');
  const paint = byId('imagePaintMask');
  const paintAdvanced = byId('imagePaintMaskAdvanced');
  const repaint = byId('imageRepaintMask');
  const maskContentLauncher = byId('imageMaskRedrawContent');
  const maskContentDialog = byId('imageMaskContentDialog');
  const maskContentDialogClose = byId('imageMaskContentClose');
  const painterMaskContent = byId('imageMaskContentPainter');
  const referenceMaskContent = byId('imageMaskContentReference');
  const painterMaskContentDetails = byId('imageMaskContentDetails');
  const painterMaskContentSummary = byId('imageMaskContentSummary');
  const painterMaskContentValidation = byId('imageMaskContentValidation');
  const painterMaskContentFinish = byId('imageMaskContentFinish');
  const cancelPainted = byId('imageCancelPaintedMask');
  const painterDialog = byId('imageMaskPainter');
  const referenceControls = byId('imageReferenceControls');
  const imageDrawer = byId('imageDrawer');
  const referenceCharacterPrompt = byId('imageReferenceCharacter');
  const referenceCharacterMaskNote = byId('imageReferenceCharacterMaskNote');
  const referenceCharacterLabel = referenceCharacterPrompt?.closest('label');
  const list = byId('imageReferenceList');
  const notice = byId('imageReferenceStatus');
  const referenceMessage = byId('imageReferenceMessage');
  const layerShortcut = byId('imageEditLayerShortcut');
  const layer = byId('imageEditLayer');
  const layerType = byId('imageEditType');
  const layerFile = byId('imageLayerFile');
  const layerLabel = byId('imageLayerLabel');
  const paintedMaskLabel = byId('imagePaintedMaskLabel');
  const layerNote = byId('imageLayerNote');
  const preset = byId('imagePreset');
  const presetName = byId('imagePresetName');
  const presetStatus = byId('imagePresetStatus');
  const selectPreset = byId('applyImagePreset');
  const savePreset = byId('saveImagePreset');
  const renamePreset = byId('renameImagePreset');
  const deletePreset = byId('deleteImagePreset');
  let preferences = initialPreferences;
  let caps;
  let key = '';
  let canAttach = false;
  let referenceAvailabilityMessage = '';
  const items = [];
  let paintedStrokes = null;
  let painterSession = null;
  let current = {};
  let presetStatusMessage = '';
  let presetStatusError = false;
  let noticeMessage = '';
  let presentationAspect;
  let presentationVersion = 0;
  let aspectMatchRequest = 0;
  let manualSizeRevision = 0;
  let latestChange = 0;
  let pendingChanges = 0;
  let deferredPreferences = null;
  let maskContentRows = [];
  let maskContentSelection = {rowIds: [], text: ''};

  function hasActiveMask() {
    return layerType.value === 'mask' && Boolean(layerFile.files[0]);
  }

  function hasMaskContentSelection() {
    return Boolean(maskContentSelection.rowIds.length || maskContentSelection.text.trim());
  }

  function renderMaskContentSummary() {
    const summary = maskRedrawSummary(maskContentSelection, maskContentRows, t);
    for (const target of [maskContentLauncher, painterMaskContentSummary]) {
      if (target && target.textContent !== summary) target.textContent = summary;
    }
  }

  function setPainterContentValidation(visible) {
    if (!painterMaskContentValidation) return;
    painterMaskContentValidation.textContent = visible ? t('请先选择要在涂抹区域里重画的内容。') : '';
    painterMaskContentValidation.hidden = !visible;
  }

  const maskContentViews = [painterMaskContent, referenceMaskContent]
    .filter(Boolean)
    .map(root => mountMaskRedrawContent(root, {
      t,
      onChange(selection) {
        maskContentSelection = normalizeMaskRedrawSelection(selection, maskContentRows);
        for (const view of maskContentViews) view.setSelection(maskContentSelection);
        renderMaskContentSummary();
        if (hasMaskContentSelection()) setPainterContentValidation(false);
      },
    }));

  function refreshMaskContent() {
    if (!hasActiveMask() && !painterSession) return;
    maskContentRows = availableMaskRedrawRows(getMaskContentRows());
    maskContentSelection = normalizeMaskRedrawSelection(maskContentSelection, maskContentRows);
    for (const view of maskContentViews) {
      view.setRows(maskContentRows);
      view.setSelection(maskContentSelection);
    }
    renderMaskContentSummary();
    if (painterMaskContentValidation && !painterMaskContentValidation.hidden) {
      setPainterContentValidation(!hasMaskContentSelection());
    }
  }

  function resetMaskContent() {
    maskContentSelection = {rowIds: [], text: ''};
    for (const view of maskContentViews) view.setSelection(maskContentSelection);
    renderMaskContentSummary();
    setPainterContentValidation(false);
  }

  function restoreMaskContentFocus() {
    const drawer = byId('imageDrawer');
    let target;
    if (drawer?.hidden) target = byId('openImageDrawer') ?? byId('generatePrompt');
    else if (maskContentLauncher?.hidden) target = add.disabled ? referenceControls : add;
    target?.focus();
  }

  function closeMaskContent({restoreFocus = false} = {}) {
    if (!maskContentDialog?.open) return;
    maskContentDialog.close();
    if (restoreFocus) queueMicrotask(restoreMaskContentFocus);
  }

  const compactPainterViewport = globalThis.matchMedia?.(COMPACT_QUERY);
  compactPainterViewport?.addEventListener?.('change', event => {
    if (!painterDialog?.open || !painterMaskContentDetails) return;
    painterMaskContentDetails.open = !event.matches;
  });

  if (referenceCharacterPrompt) referenceCharacterPrompt.checked = preferences.referenceCharacterPrompt;

  function control(field, disabled = false) {
    const label = document.createElement('label');
    label.className = 'settinglabel';
    label.textContent = field.label;
    const input = document.createElement(field.values ? 'select' : 'input');
    input.name = field.key;
    input.disabled = disabled;
    if (field.values) {
      input.append(...field.values.map(([value, title]) => new Option(title, value)));
      if (field.values.some(([value]) => value === current[field.key])) input.value = current[field.key];
    } else {
      Object.assign(input, {type: 'number', min: field.min, max: field.max, step: field.step, value: current[field.key] ?? ''});
    }
    input.oninput = () => {
      if (disabled) return;
      if (['size', 'aspectRatio', 'width', 'height'].includes(field.key)) manualSizeRevision++;
      const modelKey = key, capabilities = caps, option = input.value;
      const change = latest => updateImagePreference(latest, modelKey, field.key, option, capabilities);
      preferences = change(preferences);
      refreshValues();
      void commitChange(change).then(result => {
        if (!result) return;
        if (result.optionsChanged) renderCurrentSettings({keepFocusedValue: true});
        refreshPresetChoices();
      }).catch(showPresetError);
    };
    if (['size', 'output_format', 'mimeType'].includes(field.key)) {
      input.onchange = () => {
        if (field.key === 'size' && input.value === 'custom') advanced.open = true;
        renderSettings();
        const updated = field.key === 'size' ? size.querySelector('select') : advancedFields.elements.namedItem(field.key);
        queueMicrotask(() => (updated?.parentElement?.querySelector('.fs-trigger') ?? updated)?.focus({preventScroll: true}));
      };
    } else if (['n', 'partial_images', 'search'].includes(field.key)) {
      input.onchange = renderNotes;
    } else if (!field.values) {
      input.onchange = () => { input.value = current[field.key] ?? ''; };
    }
    if (field.key === 'background' && backgroundOmissionNote) {
      input.setAttribute('aria-describedby', backgroundOmissionNote.id);
    }
    label.append(input);
    return label;
  }

  function refreshBackgroundOmission() {
    if (!backgroundOmissionNote) return;
    const type = layerType.value;
    const file = layerFile.files[0];
    const wording = backgroundOmissionNote.parentElement === advancedFields
      ? getBackgroundOmission({
        options: {...current},
        editLayer: type && file ? {type, file} : undefined,
      })
      : undefined;
    const message = typeof wording === 'string' && wording.trim()
      ? t('透明背景：发送时会省略提示词中的背景描述「{text}」。', {text: wording})
      : '';
    if (backgroundOmissionNote.textContent !== message) backgroundOmissionNote.textContent = message;
    backgroundOmissionNote.hidden = !message;
    if (backgroundOmissionStatus && backgroundOmissionStatus.textContent !== message) {
      backgroundOmissionStatus.textContent = message;
    }
  }

  function refreshValues() {
    const resolved = caps ? resolveImagePreference(preferences, key, caps, items.length > 0) : {values: {}, adjusted: []};
    current = resolved.values;
    refreshBackgroundOmission();
    const fields = caps ? imageOptionFields(caps, current, items.length > 0) : [];
    const changes = resolved.adjusted.map(({key, label, to}) => {
      const field = fields.find(field => field.key === key);
      const value = field?.values?.find(([value]) => value === String(to))?.[1] ?? to ?? t('不适用');
      return t('{label}：{value}', {label: label ?? field?.label ?? key, value});
    });
    adjustments.textContent = changes.length ? t('已调整：{changes}', {changes: changes.join(t('、'))}) : '';
    adjustments.hidden = !changes.length;
    renderPresentationAspectNote();
  }

  function renderPresentationAspectNote() {
    const mismatch = imageAspectMatch(caps, current, presentationAspect);
    const model = imagePresentationAspectNoteModel(presentationAspect, mismatch);
    presentationNote.hidden = model.hidden;
    presentationMessage.textContent = model.message;
    usePresentationAspect.hidden = !model.action;
    usePresentationAspect.textContent = model.action;
  }

  function setPresentationAspect(aspect) {
    const nextAspect = Object.hasOwn(presentationAspectLabels, aspect) ? aspect : undefined;
    if (nextAspect !== presentationAspect) presentationVersion++;
    presentationAspect = nextAspect;
    renderPresentationAspectNote();
  }

  function focusSizeControl() {
    const target = size.querySelector('.fs-trigger') ?? size.querySelector('select');
    target?.focus({preventScroll: true});
  }

  async function applyPresentationAspect(aspect, {focusAfter = false} = {}) {
    setPresentationAspect(aspect);
    const aspectRevision = presentationVersion;
    const sizeRevision = manualSizeRevision;
    const requestedAspect = presentationAspect;
    const modelKey = key;
    const modelCaps = caps;
    const initialMatch = imageAspectMatch(modelCaps, current, requestedAspect);
    if (!modelKey || !modelCaps || !initialMatch?.option) {
      if (focusAfter) focusSizeControl();
      return undefined;
    }

    const request = ++aspectMatchRequest;
    preferences = updateImagePreference(preferences, modelKey, initialMatch.option.key,
      initialMatch.option.value, modelCaps);
    renderCurrentSettings();
    if (focusAfter) focusSizeControl();

    let appliedOption;
    const change = latest => {
      appliedOption = undefined;
      if (request !== aspectMatchRequest
        || sizeRevision !== manualSizeRevision || modelKey !== key || modelCaps !== caps) return latest;

      const latestValues = resolveImagePreference(latest, modelKey, modelCaps, items.length > 0).values;
      const latestMatch = imageAspectMatch(modelCaps, latestValues, requestedAspect);
      if (!latestMatch?.option) return latest;

      const option = latestMatch.option;
      if (Object.is(latestValues[option.key], option.value)) return latest;
      appliedOption = option;
      return updateImagePreference(latest, modelKey, option.key, option.value, modelCaps);
    };

    try {
      const result = await commitChange(change);
      if (!result) return undefined;
      renderCurrentSettings();
      if (!appliedOption || request !== aspectMatchRequest || aspectRevision !== presentationVersion
        || sizeRevision !== manualSizeRevision || modelKey !== key || modelCaps !== caps) return undefined;
      const committedValues = resolveImagePreference(result.preferences, modelKey, modelCaps, items.length > 0).values;
      if (!Object.is(committedValues[appliedOption.key], appliedOption.value)) return undefined;
      return String(appliedOption.value).replace(/x/i, '×');
    } finally {
      renderPresentationAspectNote();
    }
  }

  function renderSettings() {
    advanced.hidden = !caps;
    picker.accept = Array.isArray(caps?.referenceMimeTypes) && caps.referenceMimeTypes.length
      ? caps.referenceMimeTypes.join(',') : referencePickerDefaultAccept;
    if (referenceCharacterLabel) referenceCharacterLabel.hidden = !items.length;
    layer.hidden = !canAttach || caps?.supportsMask === false || caps?.format !== 'openai';
    refreshValues();
    const none = (label, value = '—') => ({key: '', label: t(label), values: [['', value]]});
    if (!caps) {
      size.replaceChildren(control(none('尺寸与方向'), true));
      count.replaceChildren(control(none('数量'), true));
      advancedFields.replaceChildren();
      backgroundOmissionNote?.removeAttribute('data-column');
      renderEditLayer();
      return;
    }
    const [sizeField, ...fields] = imageOptionFields(caps, current, items.length > 0);
    const countField = fields.find(field => field.key === 'n');
    size.replaceChildren(control(sizeField));
    count.replaceChildren(countField ? control({...countField, label: t('数量')}) : control(none('数量', '1'), true));
    const optionFields = fields.filter(field => field !== countField);
    const optionControls = optionFields.map(field => control(field));
    const backgroundIndex = optionFields.findIndex(field => field.key === 'background');
    if (backgroundIndex >= 0 && backgroundOmissionNote) {
      const rowEnd = Math.min(optionControls.length, backgroundIndex + 2 - backgroundIndex % 2);
      optionControls.splice(rowEnd, 0, backgroundOmissionNote);
      if (backgroundIndex % 2) backgroundOmissionNote.setAttribute('data-column', 'right');
      else backgroundOmissionNote.removeAttribute('data-column');
    } else {
      backgroundOmissionNote?.removeAttribute('data-column');
    }
    advancedFields.replaceChildren(...optionControls);
    const modes = ['', 'mask', ...(caps.modern ? ['markup'] : [])];
    const selectedType = layer.hidden || !items.length ? '' : layerType.value;
    const selected = modes.includes(selectedType) ? selectedType : '';
    if (!selected) layerFile.value = '';
    layerType.replaceChildren(...modes.map(value => new Option(t({mask: '遮罩', markup: '标注', '': '关闭'}[value]), value)));
    layerType.value = selected;
    renderEditLayer();
    renderNotes();
  }

  function renderEditLayer() {
    layerType.disabled = layer.hidden || !items.length;
    const showUpload = !layerType.disabled && Boolean(layerType.value);
    layerLabel.hidden = !showUpload;
    layerFile.disabled = !showUpload;
    paint.hidden = layerType.disabled;
    paintAdvanced.hidden = layerType.disabled;
    paintedMaskLabel.hidden = !paintedStrokes;
    if (paintedStrokes) paintedMaskLabel.textContent = t('已使用涂抹的遮罩');
    if (layer.hidden) layerNote.textContent = '';
    else if (!items.length) layerNote.textContent = t('先添加参考图，才能限定修改区域。');
    else if (showUpload) layerNote.textContent = t('遮罩或标注图须与第一张参考图尺寸一致。');
    else layerNote.textContent = t('不需要遮罩也能使用参考图。只在想限定修改区域时才用。');
    if (hasActiveMask()) refreshMaskContent();
    renderReferenceStatus();
    refreshBackgroundOmission();
  }

  function renderNotes() {
    const notes = [];
    if (caps.provider === 'seedream' || caps.format === 'gemini'
      || (current.partial_images && !['svg', 'gif'].includes(current.output_format))) {
      if (Number(current.n) > 1) notes.push(t('多张图会分次请求，各次分别计费。'));
    }
    if (current.search && caps.search.includes(current.search)) notes.push(t('Google 搜索可能另外计费。'));
    if (caps.v26 && ['svg', 'gif'].includes(current.output_format)) notes.push(t('SVG 和 GIF 需要供应商开放对应权限。'));
    note.textContent = notes.join(' ');
    note.hidden = !notes.length;
  }

  function showPresetStatus(message = '', error = false) {
    presetStatusMessage = message;
    presetStatusError = error;
    presetStatus.textContent = typeof message === 'function' ? message() : message;
    presetStatus.classList.toggle('image-error', error);
    presetStatus.hidden = !presetStatus.textContent;
  }

  function updatePresetActions() {
    const name = presetName.value.trim();
    const saved = preferences.presets.some(entry => entry.name === name);
    selectPreset.disabled = !preset.value;
    savePreset.disabled = !name || saved;
    renamePreset.disabled = !preset.value || !name || saved;
    deletePreset.disabled = !preset.value;
  }

  function renderPresets(selected = '') {
    preset.replaceChildren(new Option(t('选择预设'), ''), ...preferences.presets.map(({name}) => new Option(name, name)));
    preset.value = preferences.presets.some(entry => entry.name === selected) ? selected : '';
    preset.disabled = !preferences.presets.length;
    presetName.value = preset.value;
    updatePresetActions();
  }

  function refreshPresetChoices() {
    const names = preferences.presets.map(({name}) => name);
    if (Array.from(preset.options).slice(1).map(option => option.value).join('\u0000') === names.join('\u0000')) return;
    const draft = presetName.value;
    renderPresets(preset.value);
    presetName.value = draft;
    updatePresetActions();
  }

  function showPresetError(error) {
    showPresetStatus(() => presetErrors[error.code] ? t(presetErrors[error.code]) : localizeAppError(error), true);
  }

  function adoptPreferences(latest) {
    preferences = latest;
    if (referenceCharacterPrompt) referenceCharacterPrompt.checked = preferences.referenceCharacterPrompt;
  }

  function refreshAdoptedPreferences(latest) {
    adoptPreferences(latest);
    renderCurrentSettings({keepFocusedValue: true});
    refreshPresetChoices();
  }

  async function commitChange(change) {
    const sequence = ++latestChange;
    pendingChanges++;
    try {
      const result = await mutate(change);
      if (sequence !== latestChange) return null;
      const optionsChanged = JSON.stringify(result.preferences.base) !== JSON.stringify(preferences.base)
        || JSON.stringify(result.preferences.overrides) !== JSON.stringify(preferences.overrides);
      adoptPreferences(result.preferences);
      if (!result.saved) showPresetStatus(() => t('浏览器存储空间不足，当前修改仅在本页保留'), true);
      return {...result, optionsChanged};
    } finally {
      pendingChanges--;
      if (!pendingChanges && deferredPreferences) {
        const readLatest = deferredPreferences;
        deferredPreferences = null;
        refreshAdoptedPreferences(readLatest());
      }
    }
  }

  async function changePreset(change, message, selected) {
    try {
      const result = await commitChange(change);
      if (!result) return false;
      renderPresets(selected);
      if (result.saved) showPresetStatus(() => t(message));
      return true;
    } catch (error) {
      showPresetError(error);
      return false;
    }
  }

  function renderCurrentSettings({keepFocusedValue = false} = {}) {
    const active = document.activeElement;
    const fields = [size, count, advancedFields].flatMap(container => [...container.querySelectorAll('input, select')]);
    const field = fields.find(input => input === active || input.nextElementSibling === active);
    const draft = field?.value;
    renderSettings();
    if (!field) return;
    const replacement = [size, count, advancedFields].flatMap(container => [...container.querySelectorAll('input, select')])
      .find(input => input.name === field.name);
    if (!replacement) return;
    if (keepFocusedValue && replacement.type === 'number') replacement.value = draft;
    queueMicrotask(() => (replacement.nextElementSibling?.matches('.fs-trigger')
      ? replacement.nextElementSibling : replacement).focus({preventScroll: true}));
  }

  preset.onchange = () => { presetName.value = preset.value; updatePresetActions(); showPresetStatus(); };
  presetName.oninput = updatePresetActions;
  presetName.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  selectPreset.onclick = async () => {
    const name = preset.value;
    if (await changePreset(latest => applyImagePreset(latest, name), '已应用预设', name)) {
      renderCurrentSettings();
      if (current.size === 'custom') advanced.open = true;
    }
  };
  savePreset.onclick = async () => {
    const name = presetName.value.trim();
    if (await changePreset(latest => saveImagePreset(latest, name), '已保存预设', name)
      && document.activeElement === savePreset) selectPreset.focus();
  };
  renamePreset.onclick = async () => {
    const name = presetName.value.trim(), previous = preset.value;
    if (await changePreset(latest => renameImagePreset(latest, previous, name), '已重命名预设', name)
      && document.activeElement === renamePreset) selectPreset.focus();
  };
  deletePreset.onclick = async () => {
    const name = preset.value;
    if (await changePreset(latest => deleteImagePreset(latest, name), '已删除预设', '')
      && document.activeElement === deletePreset) presetName.focus();
  };
  renderPresets();

  function showNotice(message = '') {
    noticeMessage = message;
    return renderReferenceStatus();
  }

  function renderReferenceStatus() {
    const noticeText = typeof noticeMessage === 'function' ? noticeMessage() : noticeMessage;
    const message = noticeText || (referenceAvailabilityMessage && t(referenceAvailabilityMessage));
    const showUploadedLayer = !paintedStrokes && !advanced.open && !layerType.disabled
      && Boolean(layerType.value && layerFile.files[0]);
    const activeMask = hasActiveMask();
    const languageNote = caps?.provider === 'novelai' && lang !== 'en'
      ? t('NovelAI 对英文提示词效果最好，可将页面语言切换为英文后再生成提示词。') : '';
    const text = [message, languageNote, paintedStrokes || showUploadedLayer || activeMask ? t('已启用局部编辑。') : '']
      .filter(Boolean).join(' ');
    if (referenceMessage.textContent !== text) referenceMessage.textContent = text;
    if (referenceCharacterPrompt) {
      referenceCharacterPrompt.disabled = activeMask;
      if (activeMask) referenceCharacterPrompt.setAttribute('aria-describedby', 'imageReferenceCharacterMaskNote');
      else referenceCharacterPrompt.removeAttribute('aria-describedby');
    }
    if (referenceCharacterMaskNote) referenceCharacterMaskNote.hidden = !activeMask;
    layerShortcut.hidden = !showUploadedLayer;
    if (maskContentLauncher) maskContentLauncher.hidden = !activeMask;
    renderMaskContentSummary();
    repaint.hidden = !paintedStrokes;
    cancelPainted.hidden = !paintedStrokes;
    notice.hidden = !text;
    return message;
  }

  function clearEditLayer() {
    closeMaskContent({restoreFocus: true});
    layerType.value = '';
    layerFile.value = '';
    paintedStrokes = null;
    resetMaskContent();
  }

  function closePainter() {
    const session = painterSession;
    painterSession = null;
    session?.close?.();
    if (!hasActiveMask()) resetMaskContent();
    return session?.opener;
  }

  function startPainting(opener) {
    const first = items[0];
    if (!first || layerType.disabled || painterSession) return;
    const strokes = paintedStrokes ?? [];
    const session = {opener};
    painterSession = session;
    refreshMaskContent();
    opener.focus({preventScroll: true});
    setPainterContentValidation(false);
    if (painterMaskContentDetails) painterMaskContentDetails.open = !compactPainterViewport?.matches;
    session.close = openMaskPainterImpl({
      dialog: painterDialog,
      file: first.file,
      strokes,
      t,
      canComplete() {
        if (hasMaskContentSelection()) return true;
        if (painterMaskContentDetails) painterMaskContentDetails.open = true;
        setPainterContentValidation(true);
        painterMaskContentValidation?.focus();
        return false;
      },
      onComplete(result) {
        if (painterSession !== session || items[0] !== first) return;
        painterSession = null;
        if (result) {
          const transfer = new DataTransfer();
          transfer.items.add(result.file);
          layerFile.files = transfer.files;
          layerType.value = 'mask';
          paintedStrokes = result.strokes;
        } else clearEditLayer();
        noticeMessage = '';
        renderEditLayer();
        if (opener.hidden) paint.focus({preventScroll: true});
      },
      onClose() {
        if (painterSession === session) painterSession = null;
        if (!hasActiveMask()) resetMaskContent();
      },
    });
  }

  function updateReferenceLabels() {
    add.title = t(referenceAvailabilityMessage || '添加参考图片');
    Array.from(list.querySelectorAll('button')).forEach((remove, index) => {
      remove.setAttribute('aria-label', t('移除参考图片 {n}', {n: index + 1}));
    });
  }

  function renderReferences() {
    add.disabled = !canAttach || (caps && items.length >= caps.maxReferences);
    list.hidden = !items.length;
    list.replaceChildren(...items.map(({file, url}, index) => {
      const item = document.createElement('li');
      const image = document.createElement('img');
      image.src = url;
      image.alt = file.name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'image-remove-reference';
      remove.innerHTML = icon('x');
      remove.onclick = () => {
        URL.revokeObjectURL(url);
        items.splice(index, 1);
        const droppedMask = index === 0 && Boolean(paintedStrokes);
        if (droppedMask) clearEditLayer();
        else if (index === 0) {
          if (hasActiveMask()) resetMaskContent();
          layerFile.value = '';
        }
        noticeMessage = droppedMask ? () => t('第一张参考图已更换，已取消局部编辑。') : '';
        renderSettings();
        renderReferences();
        if (index === 0) closePainter();
        const nextRemove = list.querySelectorAll('button')[index] || list.querySelector('button');
        const fallback = add.disabled ? (notice.hidden ? referenceControls : notice) : add;
        const focusTarget = nextRemove || fallback;
        focusTarget?.focus();
      };
      item.append(image, remove);
      return item;
    }));
    updateReferenceLabels();
  }

  function referenceUnavailableReason() {
    return caps && canAttach ? '' : referenceAvailabilityMessage || '请选择模型';
  }

  function addReferenceFiles(selected) {
    if (!selected.length) return {added: false, error: false, message: renderReferenceStatus()};
    if (referenceUnavailableReason()) {
      const message = showNotice(() => t(referenceUnavailableReason()));
      return {added: false, error: true, message};
    }
    try {
      validateReferenceImages([...items.map(item => item.file), ...selected], caps);
      items.push(...selected.map(file => ({file, url: URL.createObjectURL(file)})));
      const message = showNotice(() => t('已添加 {n} 张参考图。', {n: items.length}));
      renderSettings();
      renderReferences();
      return {added: true, error: false, message};
    } catch (error) {
      const message = showNotice(() => localizeAppError(error));
      return {added: false, error: true, message};
    }
  }

  function isTextEntry(target) {
    let currentTarget = target;
    while (currentTarget) {
      const tagName = currentTarget.tagName?.toUpperCase();
      if (tagName === 'TEXTAREA' || currentTarget.isContentEditable) return true;
      if (tagName === 'INPUT' && !nonTextInputTypes.has((currentTarget.type || 'text').toLowerCase())) return true;
      currentTarget = currentTarget.parentElement;
    }
    return false;
  }

  function clipboardHasText(event) {
    const clipboard = event.clipboardData;
    const textTypes = Array.from(clipboard?.types ?? []).filter(type => type.startsWith('text/'));
    if (typeof clipboard?.getData !== 'function') return textTypes.length > 0;
    return ['text/plain', 'text/html', ...textTypes].some(type => clipboard.getData(type));
  }

  function hasOpenModalDialog() {
    const ownerDocument = referenceControls?.ownerDocument;
    return Array.from(ownerDocument?.querySelectorAll?.('dialog[open]') ?? []).some(dialog => {
      try {
        return dialog.matches(':modal');
      } catch {
        return true;
      }
    });
  }

  function canReceiveDesktopImages() {
    return isDesktopImagePaste(referenceControls?.ownerDocument?.defaultView)
      && imageDrawer && !imageDrawer.hidden && !imageDrawer.inert && !hasOpenModalDialog();
  }

  referenceControls?.ownerDocument?.addEventListener?.('paste', event => {
    if (event.defaultPrevented || !canReceiveDesktopImages()) return;
    const images = getPastedImages(event);
    if (!images.length || (isTextEntry(event.target) && clipboardHasText(event))) return;
    event.preventDefault();
    addReferenceFiles(images);
  });

  referenceControls?.addEventListener?.('dragover', event => {
    if (!canReceiveDesktopImages() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    referenceControls.classList.toggle('is-dragging', true);
  });
  referenceControls?.addEventListener?.('dragleave', event => {
    if (!referenceControls.contains?.(event.relatedTarget)) referenceControls.classList.remove('is-dragging');
  });
  referenceControls?.addEventListener?.('drop', event => {
    referenceControls.classList.remove('is-dragging');
    if (!canReceiveDesktopImages() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length) addReferenceFiles(files);
  });

  add.onclick = () => picker.click();
  picker.onchange = () => {
    const selected = [...picker.files];
    picker.value = '';
    addReferenceFiles(selected);
  };
  referenceCharacterPrompt?.addEventListener('change', () => {
    const enabled = referenceCharacterPrompt.checked;
    const change = latest => setReferenceCharacterPrompt(latest, enabled);
    preferences = change(preferences);
    void commitChange(change).catch(showPresetError);
  });
  if (maskContentLauncher && maskContentDialog?.showModal) {
    maskContentLauncher.addEventListener('click', () => {
      if (hasActiveMask() && !maskContentDialog.open) maskContentDialog.showModal();
    });
  }
  maskContentDialogClose?.addEventListener('click', () => maskContentDialog?.close());
  painterMaskContentFinish?.addEventListener('click', () => {
    if (!compactPainterViewport?.matches || !painterMaskContentDetails) return;
    painterMaskContentDetails.open = false;
    painterMaskContentSummary?.focus({preventScroll: true});
  });
  usePresentationAspect.onclick = () => applyPresentationAspect(presentationAspect, {focusAfter: true})
    .catch(showPresetError);
  layerType.onchange = () => {
    paintedStrokes = null;
    layerFile.value = '';
    resetMaskContent();
    renderEditLayer();
  };
  layerFile.onchange = () => {
    paintedStrokes = null;
    if (layerType.value === 'mask' && !layerFile.files[0]) resetMaskContent();
    renderEditLayer();
  };
  paint.onclick = () => startPainting(paint);
  paintAdvanced.onclick = () => startPainting(paintAdvanced);
  repaint.onclick = () => startPainting(repaint);
  cancelPainted.onclick = () => {
    if (!paintedStrokes) return;
    clearEditLayer();
    renderEditLayer();
    paint.focus({preventScroll: true});
  };
  advanced.addEventListener('toggle', renderReferenceStatus);
  layerShortcut.onclick = () => {
    advanced.open = true;
    const trigger = layerType.nextElementSibling;
    (trigger?.matches('.fs-trigger') ? trigger : layerType).focus();
    renderReferenceStatus();
  };

  return {
    refreshPreferences(readLatest) {
      if (pendingChanges) {
        deferredPreferences = readLatest;
        return;
      }
      refreshAdoptedPreferences(readLatest());
    },
    setPresentationAspect,
    matchPresentationAspect(aspect) { return applyPresentationAspect(aspect); },
    refreshLanguage() {
      const active = document.activeElement;
      const fields = [size, count, advancedFields].flatMap(container =>
        Array.from(container.querySelectorAll('input, select')));
      const activeSelect = fields.find(field => field === active || field.nextElementSibling === active);
      const activeName = activeSelect?.name;
      const drawnSelect = activeSelect && active !== activeSelect;
      const drafts = new Map(fields.map(field => [field.name, field.value]));
      const selectedPreset = preset.value;
      const presetNameDraft = presetName.value;

      renderSettings();
      const refreshedFields = [size, count, advancedFields].flatMap(container =>
        Array.from(container.querySelectorAll('input, select')));
      for (const field of refreshedFields) {
        if (!drafts.has(field.name)) continue;
        const draft = drafts.get(field.name);
        if (field.tagName !== 'SELECT' || Array.from(field.options).some(option => option.value === draft)) {
          field.value = draft;
        }
      }
      renderPresets(selectedPreset);
      presetName.value = presetNameDraft;
      updatePresetActions();
      updateReferenceLabels();
      refreshMaskContent();
      showPresetStatus(presetStatusMessage, presetStatusError);

      if (activeName) queueMicrotask(() => {
        const field = [size, count, advancedFields].flatMap(container =>
          Array.from(container.querySelectorAll('input, select'))).find(candidate => candidate.name === activeName);
        const target = drawnSelect ? field?.nextElementSibling ?? field : field;
        target?.focus({preventScroll: true});
      });
    },
    update(provider, format, model, supportsReferences) {
      const next = model ? provider + ':' + format + ':' + model : '';
      const selectionChanged = next !== key;
      const nextCaps = selectionChanged ? (next ? imageCapabilities(provider, format, model) : null) : caps;
      const nextCanAttach = Boolean(next && supportsReferences && nextCaps?.maxReferences > 0);
      const availabilityChanged = nextCanAttach !== canAttach;
      if (!selectionChanged && !availabilityChanged && size.childElementCount) return;
      if (selectionChanged) {
        key = next;
        caps = nextCaps;
      }
      if (selectionChanged || !nextCanAttach) clearEditLayer();
      canAttach = nextCanAttach;
      referenceAvailabilityMessage = next && !canAttach
        ? provider === 'custom' && format === 'openai'
          ? '请在设置中配置参考图接口'
          : '当前模型不支持参考图。'
        : '';
      if (selectionChanged || availabilityChanged) showNotice();
      renderSettings();
      if (current.size === 'custom') advanced.open = true;
      renderReferences();
      if (selectionChanged || availabilityChanged) {
        const opener = closePainter();
        if (opener?.hidden) (paint.hidden ? referenceControls : paint).focus({preventScroll: true});
      }
    },
    hasPaintedMask() { return Boolean(paintedStrokes); },
    hasActiveMask,
    closePainter,
    focusMaskContent() { maskContentLauncher?.focus(); },
    refreshMaskContent,
    refreshBackgroundOmission,
    closeMaskContent,
    capture() {
      const references = items.map(item => item.file);
      if (references.length && !canAttach) {
        throw new Error(caps?.maxReferences === 0 ? t('当前模型不支持参考图。')
          : t('当前接口未配置参考图编辑地址。请配置地址或移除参考图。'));
      }
      const type = layerType.value;
      const file = layerFile.files[0];
      if (type && !file) throw new Error(t('请选择要上传的透明 PNG。'));
      validateReferenceImages(references, caps, {requireMinimum: true});
      prepareImageOptions(caps, current, references.length > 0);
      return {options: {...current}, references, ratio: imageOptionRatio(caps, current),
        referenceCharacterPrompt: preferences.referenceCharacterPrompt,
        editLayer: type && file ? {type, file} : undefined,
        ...(type === 'mask' && file ? {maskContent: normalizeMaskRedrawSelection(maskContentSelection, maskContentRows)} : {})};
    },
    addReference(file) { return addReferenceFiles([file]); },
    referenceAvailability() {
      const reason = referenceUnavailableReason();
      return {allowed: !reason, reason: t(reason)};
    },
  };
}
