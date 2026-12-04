import {feedbackForImageResult, feedbackForTarget, feedbacksForImageResult, filterPromptHistory, matchesLegacyImagePrompt, promptHistorySearchText} from './prompt-history.mjs';
import {t} from '../ui/i18n.mjs';

export {filterPromptHistory, promptHistorySearchText};

function normalized(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

function includesQuery(value, query) {
  return !query || normalized(value).includes(query);
}

export function imageHistorySearchText(record, language) {
  return [record.number, imageHistoryDesignation(record), record.seed, record.model, record.provider, record.prompt, record.text,
    record.processing?.kind === 'denoise' ? t('去噪', undefined, language) : undefined]
    .filter(value => value !== undefined && value !== null).join(' ');
}

export function imageHistoryDesignation(record) {
  const number = typeof record.castNo === 'string' ? record.castNo : '';
  return number.startsWith('Nº ') ? number : `Nº ${number || record.seed || ''}`;
}

export function filterImageHistory(records, {
  rating = '',
  query = '',
  searchText = imageHistorySearchText,
  ratingForRecord = record => feedbackForTarget(record, 'image'),
} = {}) {
  const needle = normalized(query);
  return records.filter(record => {
    if (rating) {
      const feedback = ratingForRecord(record);
      const feedbacks = Array.isArray(feedback) ? feedback : [feedback];
      if (!feedbacks.some(item => item?.rating === rating)) return false;
    }
    return !needle || includesQuery(searchText(record), needle);
  });
}

export function findImageRatings(promptRecords, imageRecord) {
  if (!imageRecord?.id) return [];
  const indexed = new Map();
  const candidates = [];
  let exact;
  for (const record of promptRecords) {
    if (imageRecord.castId && record.id !== imageRecord.castId) continue;
    for (const feedback of feedbacksForImageResult(record, imageRecord.id)) {
      if (!indexed.has(feedback.imageIndex)) indexed.set(feedback.imageIndex, feedback);
    }
    const feedback = feedbackForTarget(record, 'image', imageRecord.id);
    if (feedback?.imageResultId === imageRecord.id) exact ??= feedback;
    if (imageRecord.castId) continue;
    // Older feedback did not store the image result ID. Match only an unambiguous cast.
    if (feedback && !feedback.imageResultId && matchesLegacyImagePrompt(record, imageRecord)) candidates.push(feedback);
  }
  if (indexed.size) return [...indexed.values()];
  if (exact) return [exact];
  return candidates.length === 1 ? candidates : [];
}

export function findImageRating(promptRecords, imageRecord, imageIndex) {
  if (!imageRecord?.id) return null;
  if (imageIndex !== undefined) {
    for (const record of promptRecords) {
      if (imageRecord.castId && record.id !== imageRecord.castId) continue;
      const feedback = feedbackForImageResult(record, imageRecord.id, imageIndex);
      if (feedback) return feedback;
    }
    const legacy = findImageRatings(promptRecords, imageRecord);
    return legacy.find(feedback => feedback.imageIndex === undefined || feedback.imageIndex === imageIndex) ?? null;
  }
  return findImageRatings(promptRecords, imageRecord)
    .reduce((latest, feedback) => !latest || feedback.time > latest.time ? feedback : latest, null);
}

function asHistoryId(value) {
  return value === undefined || value === null ? '' : String(value);
}

function historyIds(records) {
  return [...new Set([...records].map(value => typeof value === 'string' ? value : asHistoryId(value?.id)).filter(Boolean))];
}

function setRowSelected(checkbox, selected) {
  checkbox.checked = selected;
  const row = checkbox.closest?.('tr');
  if (row) row.setAttribute('aria-selected', String(selected));
}

/** Update only controls whose selection changed. */
export function patchPromptHistorySelection(checkboxes, selectedIds, changedIds) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  for (const id of changedIds || []) {
    const checkbox = checkboxes.get(asHistoryId(id));
    if (checkbox) setRowSelected(checkbox, selected.has(asHistoryId(id)));
  }
}

export function renderPromptHistory(container, records, {
  describe = () => ({}),
  locale,
  selectionMode = false,
  selectedIds = new Set(),
  onToggleSelection = () => {},
  onDelete,
} = {}) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const checkboxes = new Map();
  const rows = records.map(record => {
    const description = describe(record) ?? {};
    const row = document.createElement('tr');
    row.className = 'history-ledger-row';
    row.setAttribute('role', 'row');
    row.dataset.historyId = asHistoryId(record.id);

    const number = description.number ?? `Nº ${record.seed}${record.variant ? `·${record.variant}` : ''}`;
    appendRowHeading(row, number);
    if (selectionMode) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'history-selection-checkbox';
      checkbox.setAttribute('aria-label', t('选择 Nº {n}', {n: number.replace(/^Nº\s*/u, '')}));
      checkbox.checked = selected.has(asHistoryId(record.id));
      checkbox.addEventListener('click', event => {
        event.stopPropagation();
        onToggleSelection(asHistoryId(record.id), checkbox.checked, {shiftKey: event.shiftKey});
      });
      checkboxes.set(asHistoryId(record.id), checkbox);
      const selectionCell = document.createElement('td');
      selectionCell.className = 'history-selection-cell';
      selectionCell.setAttribute('role', 'cell');
      selectionCell.addEventListener('click', event => event.stopPropagation());
      const hitArea = document.createElement('label');
      hitArea.className = 'history-selection-hit-area';
      hitArea.append(checkbox);
      selectionCell.append(hitArea);
      row.insertBefore(selectionCell, row.firstElementChild ?? row.children[0] ?? null);
      row.setAttribute('aria-selected', String(checkbox.checked));
      row.addEventListener('click', event => {
        if (event.target?.closest?.('button, input, a, [role="button"]')) return;
        onToggleSelection(asHistoryId(record.id), !checkbox.checked, {shiftKey: event.shiftKey});
      });
    }
    appendCell(row, description.character ?? '', '', 'history-ledger-character');
    appendCell(row, description.style ?? '', '绘制画风', 'history-ledger-style');

    const time = document.createElement('time');
    if (Number.isFinite(record.time) && Math.abs(record.time) <= 8640000000000000) {
      const date = new Date(record.time);
      time.dateTime = date.toISOString();
      const activeLocale = locale || document.documentElement.lang;
      const fullTime = date.toLocaleString(activeLocale);
      const datedTime = document.createElement('span');
      datedTime.className = 'history-time-full';
      datedTime.textContent = date.toLocaleString(activeLocale, {
        month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
      });
      const clockTime = document.createElement('span');
      clockTime.className = 'history-time-compact';
      clockTime.textContent = date.toLocaleTimeString(activeLocale, {
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      });
      time.setAttribute('aria-label', fullTime);
      time.setAttribute('title', fullTime);
      time.append(datedTime, clockTime);
    }
    appendCell(row, time, '', 'history-ledger-time');

    const feedback = feedbackForTarget(record, 'design');
    appendCell(row, feedback ? t(feedback.rating) : t('未评价'), '评价', 'history-ledger-rating');

    const actions = document.createElement('div');
    actions.className = 'history-row-actions';
    if (!selectionMode) {
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'link history-restore';
      restore.dataset.restore = record.id;
      restore.textContent = t('恢复');
      actions.append(restore);
      if (onDelete) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'link history-delete';
        remove.dataset.deletePrompt = record.id;
        remove.setAttribute('aria-label', t('删除'));
        remove.textContent = t('删除');
        remove.addEventListener('click', () => onDelete(record, remove));
        actions.append(remove);
      }
    }
    appendCell(row, actions, '', 'history-ledger-actions-cell');
    return row;
  });
  container.replaceChildren(...rows);
  const table = container.closest?.('.history-ledger');
  table?.classList?.toggle('is-managing', selectionMode);
  const selectionHeading = table?.querySelector?.('.history-ledger-selection-heading');
  if (selectionHeading) selectionHeading.hidden = !selectionMode;
  return checkboxes;
}

/** Mount the shared history selection controls and keep selection state separate from row rendering. */
export function mountHistoryManagement({
  container,
  toolbar,
  document: doc = globalThis.document,
  onChange = () => {},
  onDelete = () => {},
  onRate = () => {},
  onDownload = () => {},
} = {}) {
  if (!container || !toolbar || !doc) throw new TypeError('History management requires a container, toolbar, and document.');

  const manageButton = managementButton(doc, 'pill history-manage-button', '管理');
  manageButton.setAttribute('aria-controls', 'historyBatchToolbar');
  manageButton.setAttribute('aria-expanded', 'false');
  const cloudSyncButton = doc.createElement('button');
  cloudSyncButton.type = 'button';
  cloudSyncButton.className = 'pill history-cloud-sync-button';
  cloudSyncButton.id = 'syncHistoryCloudGallery';
  cloudSyncButton.hidden = true;
  const cloudSyncSpinner = doc.createElement('span');
  cloudSyncSpinner.className = 'drive-login-spinner';
  cloudSyncSpinner.setAttribute('aria-hidden', 'true');
  cloudSyncSpinner.dataset.cloudSyncSpinner = '';
  cloudSyncSpinner.hidden = true;
  const cloudSyncLabel = doc.createElement('span');
  cloudSyncLabel.dataset.cloudSyncLabel = '';
  cloudSyncLabel.textContent = t('立即同步');
  cloudSyncButton.append(cloudSyncSpinner, cloudSyncLabel);
  const actions = doc.createElement('div');
  actions.className = 'history-control-actions';
  actions.append(manageButton, cloudSyncButton);
  toolbar.append(actions);
  let cloudSyncEnabled = false;

  function updateCloudSyncVisibility() {
    cloudSyncButton.hidden = !cloudSyncEnabled || kind !== 'image';
    actions.hidden = manageButton.hidden && cloudSyncButton.hidden;
  }

  const bar = doc.createElement('div');
  bar.id = 'historyBatchToolbar';
  bar.className = 'history-batch-toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', t('批量管理'));
  bar.hidden = true;

  const count = doc.createElement('span');
  count.className = 'history-batch-count';
  count.setAttribute('role', 'status');
  count.setAttribute('aria-live', 'polite');
  count.setAttribute('aria-atomic', 'true');

  const selectAllButton = managementButton(doc, 'secondary', '全选');
  const clearSelectionButton = managementButton(doc, 'secondary', '取消全选');
  const deleteButton = managementButton(doc, 'copy history-batch-delete', '删除所选');
  const doneButton = managementButton(doc, 'secondary', '完成');
  const ratingGroup = doc.createElement('div');
  ratingGroup.className = 'history-batch-ratings';
  ratingGroup.setAttribute('role', 'group');
  ratingGroup.setAttribute('aria-label', t('评价为'));
  const ratingLabel = doc.createElement('span');
  ratingLabel.textContent = t('评价为');
  const rateButtons = new Map();
  for (const rating of ['喜欢', '一般', '不喜欢']) {
    const button = managementButton(doc, 'pill sm', rating);
    button.addEventListener('click', () => onRate({kind: 'prompt', ids: [...selectedIds], rating}));
    rateButtons.set(rating, button);
    ratingGroup.append(button);
  }
  const clearRatingButton = managementButton(doc, 'link', '清除评价');
  clearRatingButton.addEventListener('click', () => onRate({kind: 'prompt', ids: [...selectedIds], rating: null}));
  ratingGroup.prepend(ratingLabel);

  const downloadButton = managementButton(doc, 'secondary', '下载所选');
  downloadButton.setAttribute('aria-busy', 'false');
  const cancelDownloadButton = managementButton(doc, 'secondary', '取消');
  cancelDownloadButton.hidden = true;
  const downloadStatus = doc.createElement('span');
  downloadStatus.className = 'history-batch-download-status';
  downloadStatus.setAttribute('role', 'status');
  downloadStatus.setAttribute('aria-live', 'polite');
  downloadStatus.setAttribute('aria-atomic', 'true');
  const downloadProgressBar = doc.createElement('progress');
  downloadProgressBar.className = 'history-batch-download-progress';
  downloadProgressBar.setAttribute('aria-hidden', 'true');
  downloadProgressBar.hidden = true;
  const downloadActions = doc.createElement('div');
  downloadActions.className = 'history-batch-download-actions';
  downloadActions.append(downloadButton, cancelDownloadButton, downloadStatus, downloadProgressBar);
  bar.append(count, selectAllButton, clearSelectionButton, deleteButton, ratingGroup, clearRatingButton, downloadActions, doneButton);
  toolbar.parentElement.insertBefore(bar, toolbar.nextSibling);

  let active = false;
  let kind = 'prompt';
  let imageDeleteAvailable = false;
  let visibleIds = [];
  let visibleContext;
  let selectedIds = new Set();
  let anchorId = '';
  let escapeListening = false;
  let downloadController;
  let downloadCancelled = false;
  let downloadProgress;
  let preservedImageSelection;
  let restoreDownloadFocusOnFinish = false;
  let downloadSelectionCount = 0;

  function isBatchDownload() {
    return Boolean(downloadController) && (downloadSelectionCount >= 2 || downloadProgress?.total >= 2);
  }

  function isPacking() {
    return Boolean(downloadController) && !downloadCancelled && downloadProgress?.total >= 2;
  }

  function updateToolbar() {
    const selected = [...selectedIds];
    const downloadPending = Boolean(downloadController);
    const packing = isPacking();
    count.textContent = t('已选 {n} 项', {n: selected.length});
    selectAllButton.disabled = packing || !visibleIds.length || visibleIds.every(id => selectedIds.has(id));
    clearSelectionButton.disabled = packing || !selected.length;
    deleteButton.disabled = packing || !selected.length;
    for (const button of rateButtons.values()) button.disabled = packing || !selected.length;
    clearRatingButton.disabled = packing || !selected.length;
    downloadButton.disabled = downloadPending || !selected.length;
    doneButton.disabled = packing;
    downloadButton.textContent = packing
      ? t('正在打包 {done} / {total}', downloadProgress)
      : t(downloadButton.dataset.label);
    downloadButton.setAttribute('aria-busy', String(packing));
    downloadStatus.textContent = packing ? t('正在打包 {done} / {total}', downloadProgress) : '';
    downloadProgressBar.max = packing ? downloadProgress.total : 1;
    downloadProgressBar.value = packing ? downloadProgress.done : 0;
    downloadProgressBar.hidden = !packing;
    cancelDownloadButton.hidden = !packing;
    ratingGroup.hidden = kind !== 'prompt';
    clearRatingButton.hidden = kind !== 'prompt';
    downloadButton.hidden = kind !== 'image';
    downloadActions.hidden = kind !== 'image';
    deleteButton.hidden = kind === 'image' && !imageDeleteAvailable;
    manageButton.hidden = active;
    manageButton.setAttribute('aria-expanded', String(active));
    updateCloudSyncVisibility();
    bar.hidden = !active;
    container.classList?.toggle('is-managing', active);
  }

  function emit(reason, addedIds = [], removedIds = []) {
    updateToolbar();
    const selected = [...selectedIds];
    onChange({reason, active, kind, selectedIds: selected, addedIds: [...addedIds], removedIds: [...removedIds]});
  }

  function replaceSelection(next, reason = 'selection') {
    const addedIds = [...next].filter(id => !selectedIds.has(id));
    const removedIds = [...selectedIds].filter(id => !next.has(id));
    if (!addedIds.length && !removedIds.length && reason === 'selection') return;
    selectedIds = next;
    emit(reason, addedIds, removedIds);
  }

  function restorePreservedImageSelection() {
    if (kind !== 'image' || !preservedImageSelection) return false;
    selectedIds = new Set(preservedImageSelection.ids);
    active = preservedImageSelection.active;
    preservedImageSelection = undefined;
    anchorId = '';
    setEscapeListening(active);
    return true;
  }

  function setKind(nextKind) {
    if (!['prompt', 'image'].includes(nextKind)) throw new TypeError('Unknown history management kind.');
    if (nextKind === kind) return;
    const wasActive = active;
    if (wasActive) exit({focus: false});
    kind = nextKind;
    imageDeleteAvailable = nextKind === 'prompt';
    if (!wasActive) emit('context');
  }

  function setDeleteAvailable(available) {
    imageDeleteAvailable = Boolean(available);
    updateToolbar();
  }

  function updateVisible(recordsOrIds, contextKey, nextKind = kind) {
    const nextIds = historyIds(recordsOrIds || []);
    const preservedContext = nextKind === 'image' ? preservedImageSelection?.context : undefined;
    const previousContext = preservedContext === undefined ? visibleContext : preservedContext;
    const contextChanged = previousContext !== undefined && contextKey !== undefined && previousContext !== contextKey;
    setKind(nextKind);
    let restoredImageSelection = false;
    if (nextKind === 'image' && preservedImageSelection) {
      if (contextChanged) preservedImageSelection = undefined;
      else if (nextIds.length) restoredImageSelection = restorePreservedImageSelection();
    }
    visibleContext = contextKey ?? nextIds.join('\u0000');
    visibleIds = nextIds;
    if (contextChanged) {
      anchorId = '';
      if (downloadController && kind === 'image') {
        updateToolbar();
        return;
      }
      replaceSelection(new Set(), 'context');
      return;
    }
    if (nextKind === 'image' && preservedImageSelection) {
      updateToolbar();
      return;
    }
    const allowed = new Set(visibleIds);
    const nextSelected = new Set([...selectedIds].filter(id => allowed.has(id)));
    if (downloadController && kind === 'image' && !nextIds.length) {
      updateToolbar();
      return;
    }
    if (nextSelected.size !== selectedIds.size) replaceSelection(nextSelected, 'context');
    else if (restoredImageSelection) emit('context');
    else updateToolbar();
  }

  function enter(nextKind = kind, {focus: restoreFocus = true} = {}) {
    setKind(nextKind);
    active = true;
    setEscapeListening(true);
    anchorId = '';
    selectedIds = new Set();
    emit('enter');
    if (restoreFocus) focus({first: true});
  }

  function exit({focus: restoreFocus = true} = {}) {
    restoreDownloadFocusOnFinish = false;
    if (isBatchDownload() && kind === 'image' && active) {
      preservedImageSelection = {ids: new Set(selectedIds), active, context: visibleContext};
      if (!downloadController.signal.aborted) {
        downloadCancelled = true;
        downloadController.abort();
      }
    }
    if (!active && !selectedIds.size) {
      setEscapeListening(false);
      if (restoreFocus) focus();
      return;
    }
    active = false;
    setEscapeListening(false);
    anchorId = '';
    replaceSelection(new Set(), 'exit');
    if (restoreFocus) focus();
  }

  function toggle(idValue, checked, {shiftKey = false} = {}) {
    if (!active) return;
    if (isPacking()) {
      emit('selection');
      return;
    }
    const id = asHistoryId(idValue);
    const index = visibleIds.indexOf(id);
    if (!id || index < 0) return;
    const next = new Set(selectedIds);
    const shouldSelect = checked === undefined ? !next.has(id) : Boolean(checked);
    if (shiftKey && anchorId && visibleIds.includes(anchorId)) {
      const from = visibleIds.indexOf(anchorId);
      const start = Math.min(from, index);
      const end = Math.max(from, index);
      for (const rangeId of visibleIds.slice(start, end + 1)) {
        if (shouldSelect) next.add(rangeId);
        else next.delete(rangeId);
      }
    } else if (shouldSelect) next.add(id);
    else next.delete(id);
    anchorId = id;
    replaceSelection(next);
  }

  function selectAll() {
    if (isPacking()) {
      emit('selection');
      return;
    }
    replaceSelection(new Set(visibleIds));
  }

  function clearSelection() {
    if (isPacking()) {
      emit('selection');
      return;
    }
    replaceSelection(new Set());
  }

  function blockImageSelectionDuringPacking(event) {
    if (!isPacking() || !event.target?.closest?.('#imageHistory input[type="checkbox"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
  }

  manageButton.addEventListener('click', () => enter());
  selectAllButton.addEventListener('click', selectAll);
  clearSelectionButton.addEventListener('click', clearSelection);
  deleteButton.addEventListener('click', () => {
    if (deleteButton.hidden || deleteButton.disabled) return;
    onDelete({kind, ids: [...selectedIds]});
  });
  function cancelDownload({restoreFocus = false} = {}) {
    if (!isBatchDownload() || downloadController.signal.aborted) return false;
    restoreDownloadFocusOnFinish = restoreFocus && doc.activeElement === cancelDownloadButton;
    downloadCancelled = true;
    downloadController.abort();
    updateToolbar();
    return true;
  }

  async function downloadSelected() {
    if (downloadController || kind !== 'image' || !selectedIds.size) return;
    const controller = new AbortController();
    const ids = [...selectedIds];
    const contextAtStart = visibleContext;
    downloadController = controller;
    downloadSelectionCount = ids.length;
    downloadCancelled = false;
    downloadProgress = undefined;
    restoreDownloadFocusOnFinish = false;
    updateToolbar();
    let completed = false;
    try {
      await onDownload({kind: 'image', ids}, {
        signal: controller.signal,
        onProgress(progress) {
          if (controller.signal.aborted || downloadController !== controller) return;
          downloadProgress = {
            done: Number.isFinite(progress?.done) ? progress.done : 0,
            total: Number.isFinite(progress?.total) ? progress.total : 0,
          };
          updateToolbar();
        },
      });
      completed = true;
    } catch {
      // The download callback owns user-facing errors. Abort is a normal cancellation path.
    } finally {
      if (downloadController === controller) {
        const clearChangedContext = completed && !controller.signal.aborted && active && kind === 'image'
          && contextAtStart !== visibleContext;
        const restoreFocus = restoreDownloadFocusOnFinish && active && kind === 'image';
        downloadController = undefined;
        downloadSelectionCount = 0;
        downloadCancelled = false;
        downloadProgress = undefined;
        restoreDownloadFocusOnFinish = false;
        if (clearChangedContext) replaceSelection(new Set(), 'context');
        else updateToolbar();
        if (restoreFocus) downloadButton.focus?.({preventScroll: true});
      }
    }
  }

  downloadButton.addEventListener('click', () => { void downloadSelected(); });
  cancelDownloadButton.addEventListener('click', () => { cancelDownload({restoreFocus: true}); });
  doneButton.addEventListener('click', () => exit());
  container.addEventListener?.('click', blockImageSelectionDuringPacking, true);

  function refreshLanguage() {
    for (const button of [manageButton, selectAllButton, clearSelectionButton, deleteButton, doneButton, ...rateButtons.values(), clearRatingButton, downloadButton, cancelDownloadButton]) {
      button.textContent = t(button.dataset.label);
    }
    bar.setAttribute('aria-label', t('批量管理'));
    ratingGroup.setAttribute('aria-label', t('评价为'));
    ratingLabel.textContent = t('评价为');
    updateToolbar();
  }

  function focus({first = false} = {}) {
    const target = active ? (first && !selectAllButton.disabled ? selectAllButton : doneButton) : manageButton;
    target.focus?.({preventScroll: true});
    return target;
  }

  function handleEscape(event) {
    if (!active || event.key !== 'Escape' || doc.querySelector?.('dialog[open], [role="dialog"][aria-modal="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    exit();
  }

  function setEscapeListening(shouldListen) {
    if (shouldListen === escapeListening) return;
    if (shouldListen) doc.addEventListener?.('keydown', handleEscape);
    else doc.removeEventListener?.('keydown', handleEscape);
    escapeListening = shouldListen;
  }

  // Build translated labels once after all controls exist.
  refreshLanguage();

  return {
    manageButton,
    cloudSyncButton,
    setCloudSyncEnabled(enabled) {
      cloudSyncEnabled = enabled;
      updateCloudSyncVisibility();
    },
    bar,
    count,
    buttons: {selectAll: selectAllButton, clearSelection: clearSelectionButton, delete: deleteButton, done: doneButton, rate: rateButtons, clearRating: clearRatingButton, download: downloadButton, cancelDownload: cancelDownloadButton},
    get active() { return active; },
    get kind() { return kind; },
    get selectedIds() { return new Set(selectedIds); },
    get visibleIds() { return [...visibleIds]; },
    enter,
    exit,
    setKind,
    updateVisible,
    setDeleteAvailable,
    toggle,
    selectAll,
    clearSelection,
    cancelDownload,
    refreshLanguage,
    focus,
    dispose() {
      setEscapeListening(false);
      container.removeEventListener?.('click', blockImageSelectionDuringPacking, true);
    },
  };
}

function managementButton(doc, className, label) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = className;
  button.dataset.label = label;
  button.textContent = t(label);
  return button;
}

function appendCell(row, value, mobileLabel, className) {
  const cell = document.createElement('td');
  cell.setAttribute('role', 'cell');
  if (className) cell.className = className;
  if (mobileLabel) {
    cell.className = 'history-ledger-meta';
    const label = document.createElement('span');
    label.className = 'history-ledger-label';
    label.setAttribute('aria-hidden', 'true');
    label.textContent = t(mobileLabel);
    const text = document.createElement('span');
    text.className = 'history-ledger-value';
    text.textContent = value;
    text.title = value;
    cell.append(label, text);
  } else if (value instanceof Node) cell.append(value);
  else cell.textContent = String(value ?? '');
  row.append(cell);
}

function appendRowHeading(row, value) {
  const heading = document.createElement('th');
  heading.scope = 'row';
  heading.setAttribute('role', 'rowheader');
  const text = String(value ?? '');
  heading.setAttribute('aria-label', text);
  heading.setAttribute('title', text);
  const prefix = /^Nº ?/u.exec(text);
  const identifier = text.slice(prefix?.[0].length ?? 0);
  heading.className = prefix && /^[0-9A-Fa-f]{8}$/u.test(identifier)
    ? 'history-ledger-number-standard'
    : 'history-ledger-number-wrappable';
  const content = document.createElement('span');
  content.className = 'history-ledger-heading-content';
  if (prefix) {
    const designation = document.createElement('span');
    designation.className = 'history-ledger-designation';
    const mark = prefix[0].trimEnd();
    designation.textContent = mark;
    content.append(designation, document.createTextNode(text.slice(mark.length)));
  } else {
    content.textContent = text;
  }
  heading.append(content);
  row.append(heading);
}
