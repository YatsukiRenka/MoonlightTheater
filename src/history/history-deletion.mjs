import {localizeAppError} from '../app-errors.mjs';
import {t} from '../ui/i18n.mjs';
import {setLiveRegionText} from '../ui/live-region.mjs';

const changedMessage = '这组图像刚刚发生了变化，请再确认一次。';

export function describeHistoryDeletion({kind, records, batch = false}) {
  if (kind === 'prompt') {
    return batch ? t('删除 {n} 条提示词记录？', {n: records.length}) : t('删除这条提示词记录？');
  }
  const n = records.reduce((total, record) => total + record.historyCount, 0);
  if (batch) return t('删除 {groups} 组生图记录（共 {n} 张）？', {groups: records.length, n});
  return n ? t('删除这组图像（{n} 张）？', {n}) : t('删除这条生图记录？');
}

function historyDeletionError(error) {
  if (error?.jobRemoved) return t('任务记录已移除，图像仍保留在历史中，请再删除一次。');
  if (error?.code === 'image-deletion-storage-error') return t('无法读取或写入云端隐藏标记，本次未删除图像。');
  if (error?.code === 'image-job-delete-failed') return t('无法删除任务记录，历史图像仍保留。');
  if (error?.code === 'image-history-delete-failed') return t('本地图像删除失败，图像仍保留在历史中。');
  return localizeAppError(error);
}

function failedDeletionText({reason, error}) {
  if (reason === 'active') return t('任务仍在排队或运行中。');
  if (reason === 'missing') return t('所选内容已不存在（0 项）。');
  if (reason === 'changed') return t(changedMessage);
  return historyDeletionError(error);
}

export function renderHistoryDeletion({title, body, request, busy = false, result, requestChanged = false,
  onCancel, onConfirm}) {
  const document = body.ownerDocument;
  const form = document.createElement('form');
  form.className = 'history-deletion-form';
  form.setAttribute('aria-busy', String(busy));
  const canConfirm = request.records.length > 0 && (!result || requestChanged);
  title.textContent = result && !canConfirm ? t('删除结果')
    : canConfirm ? describeHistoryDeletion(request) : t('所选内容已不存在（0 项）。');

  function note(message, role) {
    const paragraph = document.createElement('p');
    paragraph.className = role === 'alert' ? 'note is-error' : 'note';
    if (role) paragraph.setAttribute('role', role);
    paragraph.textContent = message;
    form.append(paragraph);
    return paragraph;
  }

  if (result) {
    note(t('已删除 {deleted} 项，跳过 {skipped} 项。', {deleted: result.deleted, skipped: result.failed.length}), 'status');
    for (const failure of result.failed) {
      note(t('{record}：{reason}', {record: failure.label ?? failure.id, reason: failedDeletionText(failure)}), 'alert');
    }
  }
  if (canConfirm) {
    if (request.kind === 'image') {
      const jobCount = request.records.reduce((total, record) => total + record.jobOnlyCount, 0);
      if (jobCount) note(t('另有 {n} 张未进入历史的图片也会一并删除。', {n: jobCount}));
      if (request.records.some(record => record.previewOnly)) note(t('这组任务没有已保存的图片，将移除任务记录。'));
    }
    if (request.kind === 'image' && request.records.some(record => record.mirrored)) {
      note(t('云端备份中的副本会保留，可在设置的“保存与备份”中恢复；如需清空云端，请在 Google Drive 中处理。'));
    } else {
      note(t('删除后无法恢复。'));
    }
    note(t('已导出的历史备份文件不受影响。'));
  }

  const progress = busy && note(t('正在删除本地记录…'), 'status');
  if (progress) progress.tabIndex = -1;
  const actions = document.createElement('div');
  actions.className = 'history-deletion-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'pill';
  cancel.dataset.mode = 'history-delete-cancel';
  cancel.autofocus = true;
  cancel.disabled = busy;
  cancel.textContent = t(result && !canConfirm ? '关闭' : '取消');
  if (requestChanged) cancel.setAttribute('aria-describedby', 'history-deletion-changed');
  cancel.onclick = onCancel;
  actions.append(cancel);
  if (canConfirm) {
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'pill history-delete-confirm';
    confirm.disabled = busy;
    confirm.textContent = t('删除');
    confirm.onclick = onConfirm;
    actions.append(confirm);
  }
  form.onsubmit = event => event.preventDefault();
  form.append(actions);
  body.replaceChildren(form);
  return progress || cancel;
}

export function openHistoryDeletion(initialRequest, {dialog, title, body, closeButton, show, shown,
  clearError, onError, restoreFocus, deletePrompts, deleteImages}) {
  if ((!initialRequest.records.length && !initialRequest.skipped?.length) || dialog.open) return Promise.resolve(false);
  const document = body.ownerDocument;
  const status = document.createElement('p');
  status.id = 'history-deletion-changed';
  status.className = 'note history-deletion-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const content = document.createElement('div');
  body.replaceChildren(status, content);

  const {kind, opener} = initialRequest;
  let request = initialRequest;
  let result = request.records.length ? undefined : {deleted: 0, failed: request.skipped};
  const imageFailures = new Map();
  let imageDeleted = 0;
  let initialFocus, settle;
  let busy = false, closed = false, deleted = false, requestChanged = false;
  const completion = new Promise(resolve => { settle = resolve; });
  const previousClosedBy = dialog.getAttribute('closedby');

  function preventBusyClose(event) { if (busy) event.preventDefault(); }
  function setBusy(value) {
    busy = value;
    closeButton.disabled = value;
    if (value) dialog.setAttribute('closedby', 'none');
    else if (previousClosedBy === null) dialog.removeAttribute('closedby');
    else dialog.setAttribute('closedby', previousClosedBy);
  }
  function finish() {
    settle(deleted);
    queueMicrotask(() => { if (!dialog.open) restoreFocus(opener); });
  }
  function render() {
    initialFocus = renderHistoryDeletion({title, body: content, request, busy, requestChanged, result,
      onCancel: () => dialog.close(), onConfirm: submit});
    setLiveRegionText(status, requestChanged ? t(changedMessage) : '');
  }
  function askAgain(current) {
    request = current;
    requestChanged = true;
  }
  async function submit() {
    if (busy || !request.records.length) return;
    setBusy(true);
    requestChanged = false;
    result = undefined;
    clearError();
    render();
    initialFocus.focus({preventScroll: true});
    try {
      if (kind === 'prompt') {
        const current = await deletePrompts(request);
        if (current) { askAgain(current); return; }
        deleted = true;
      } else {
        const outcome = await deleteImages(request);
        imageDeleted += outcome.deleted;
        deleted ||= imageDeleted > 0;
        for (const {id} of request.records) imageFailures.delete(id);
        for (const failure of [...(request.skipped ?? []), ...outcome.failed]) imageFailures.set(failure.id, failure);
        const failed = [...imageFailures.values()];
        if (outcome.current) {
          if (request.batch || (!outcome.current.records.length && failed.length)) {
            result = {deleted: imageDeleted, failed};
          }
          askAgain(outcome.current);
          return;
        }
        if (request.batch) { result = {deleted: imageDeleted, failed}; return; }
        if (failed.length) {
          onError(() => failedDeletionText(failed[0]), shown(render));
          return;
        }
      }
      if (deleted && shown(render)) dialog.close();
    } catch (error) {
      onError(() => historyDeletionError(error), shown(render));
    } finally {
      setBusy(false);
      if (closed) finish();
      if (shown(render) && dialog.open) {
        render();
        initialFocus.focus({preventScroll: true});
      }
    }
  }
  dialog.addEventListener('cancel', preventBusyClose);
  dialog.addEventListener('close', () => {
    dialog.removeEventListener('cancel', preventBusyClose);
    closed = true;
    if (!busy) finish();
  }, {once: true});
  show(render, opener);
  initialFocus.focus({preventScroll: true});
  return completion;
}
