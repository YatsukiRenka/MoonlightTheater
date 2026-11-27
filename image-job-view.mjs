import {t} from './i18n.mjs';
import {localizeAppError} from './app-errors.mjs';
import {imageUpstreamErrorMessage} from './image-client.mjs';

export function localizeImageJobError(job, message = job.error) {
  return imageUpstreamErrorMessage(job.result?.warningStatus) ?? localizeAppError(message);
}

const labels = {
  queued: '排队中', running: '生成中', completed: '已完成', failed: '失败',
  partial: '部分完成', cancelled: '已取消', interrupted: '已中断',
};
const active = status => status === 'queued' || status === 'running';
const retryable = status => ['partial', 'failed', 'cancelled', 'interrupted'].includes(status);
const waitDelay = 300;

export function formatImageJobElapsed(ms) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function imageJobProgress(progress) {
  if (!progress || !(progress.total > 0)) return null;
  const {current, total, fraction} = progress;
  if (Number.isFinite(fraction)) return Math.max(0, Math.min(1, fraction));
  return current > 1 ? (current - 1) / total : null;
}

export function isImagePlateOnScreen(plate) {
  if (document.hidden || !plate.getClientRects().length) return false;
  const {top, bottom, left, right} = plate.getBoundingClientRect();
  return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth;
}

export function mountImageJobView({plate, section, list, focusAnchor, cancel, retry, confirmEndpointChange = () => {},
  remove, elapsed, onWaiting}) {
  const rows = new Map();
  let timer;

  function create(job) {
    const row = document.createElement('li');
    row.className = 'image-job';
    row.dataset.jobId = job.id;
    row.tabIndex = -1;
    const header = document.createElement('div');
    header.className = 'image-job-header';
    const cast = document.createElement('span');
    cast.className = 'image-job-cast';
    cast.textContent = `Nº ${job.snapshot.context.castNo ?? job.snapshot.context.seed}`;
    const model = document.createElement('span');
    model.textContent = job.snapshot.model;
    const status = document.createElement('strong');
    status.className = 'image-job-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const time = document.createElement('time');
    const actions = document.createElement('div');
    actions.className = 'image-job-actions';
    let endpointConfirmation = false;
    let removeConfirmation = false;
    let view;
    function requestRemoval() {
      view.removalHandoff = true;
      try {
        const result = remove(job.id);
        if (result === false) view.removalHandoff = false;
        return result;
      } catch (error) {
        view.removalHandoff = false;
        throw error;
      }
    }
    const buttons = [
      ['取消', cancel], ['重试', retry], ['移除', remove], ['丢弃', remove], ['保留', remove],
    ].map(([label, handler]) => {
      const button = document.createElement('button');
      button.className = 'link';
      button.type = 'button';
      button.textContent = t(label);
      button.onclick = () => handler(job.id);
      actions.append(button);
      return button;
    });
    buttons[1].onclick = () => {
      if (view.retryPending) return;
      view.retryPending = true;
      buttons[1].disabled = true;
      let result;
      try {
        result = endpointConfirmation ? confirmEndpointChange(job.id) : retry(job.id);
      } catch (error) {
        result = Promise.reject(error);
      }
      if (!result || typeof result.then !== 'function') {
        view.retryPending = false;
        viewAPI.update(view.job, view.message, view.error);
        return;
      }
      return Promise.resolve(result)
        .catch(() => {})
        .finally(() => {
          view.retryPending = false;
          if (rows.get(job.id) === view) viewAPI.update(view.job, view.message, view.error);
        });
    };
    buttons[2].onclick = () => {
      if (!view.job.hasUnsavedFrames) {
        requestRemoval();
        return;
      }
      removeConfirmation = true;
      viewAPI.update(view.job, view.message, view.error);
      buttons[4].focus({preventScroll: true});
    };
    buttons[3].onclick = requestRemoval;
    buttons[4].onclick = () => {
      removeConfirmation = false;
      viewAPI.update(view.job, view.message, view.error);
    };
    row.onkeydown = event => {
      if (event.key === 'Escape' && !buttons[0].hidden) {
        event.preventDefault();
        cancel(job.id);
      }
    };
    header.append(cast, model, status, time, actions);
    const frames = document.createElement('ol');
    frames.className = 'image-job-frames';
    frames.setAttribute('aria-label', t('各张图片状态'));
    const detail = document.createElement('p');
    detail.className = 'note';
    detail.setAttribute('role', 'status');
    detail.setAttribute('aria-live', 'polite');
    detail.hidden = true;
    const removeNotice = document.createElement('span');
    removeNotice.className = 'note';
    removeNotice.setAttribute('role', 'status');
    removeNotice.setAttribute('aria-live', 'polite');
    removeNotice.textContent = t('未保存的原图将被丢弃。');
    removeNotice.hidden = true;
    actions.append(removeNotice);
    const warning = document.createElement('p');
    warning.className = 'note';
    warning.setAttribute('role', 'status');
    warning.setAttribute('aria-live', 'polite');
    warning.hidden = true;
    const progress = document.createElement('div');
    progress.className = 'image-job-progress';
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', t('生图进度'));
    progress.hidden = true;
    row.append(header, detail, frames, warning, progress);
    list.append(row);
    view = {row, status, time, buttons, frames, detail, warning, progress, waiting: false, job,
      get endpointConfirmation() { return endpointConfirmation; },
      set endpointConfirmation(value) { endpointConfirmation = value; },
      get removeConfirmation() { return removeConfirmation; },
      set removeConfirmation(value) { removeConfirmation = value; },
      removeNotice, removalHandoff: false,
      message: '', error: false, warningMessage: '', retryPending: false};
    rows.set(job.id, view);
    return view;
  }

  function updateWait(view, now = Date.now()) {
    const {job, progress, time, frames} = view;
    const waiting = job.status === 'running' && now - job.startedAt >= waitDelay;
    if (view.waiting !== waiting) {
      view.waiting = waiting;
      onWaiting(job.id, waiting);
    }
    progress.hidden = !waiting;
    const frameLabels = job.frames.length > 1 ? job.frames.map((frame, i) => t('第 {n} 张 · {status}', {
      n: Number.isInteger(frame.index) ? frame.index + 1 : i + 1,
      status: t(frame.partial && frame.status !== 'running' ? '部分结果'
        : frame.status === 'running' && !waiting ? labels.queued : labels[frame.status]),
    })) : [];
    if (frameLabels.join('\n') !== [...frames.children].map(node => node.textContent).join('\n')) {
      frames.replaceChildren(...frameLabels.map(label => Object.assign(document.createElement('li'), {textContent: label})));
    }
    frames.hidden = !frameLabels.length;
    const ms = elapsed(job.id) ?? 0;
    const label = formatImageJobElapsed(ms);
    if (time.textContent !== label) {
      time.dateTime = `PT${Math.floor(ms / 1000)}S`;
      time.textContent = label;
    }
    time.setAttribute('aria-label', t('已用时间 {time}', {time: label}));
  }

  function schedule() {
    clearTimeout(timer);
    const now = Date.now();
    const visible = isImagePlateOnScreen(plate);
    plate.classList.toggle('is-on-screen', visible);
    if (!visible) return;
    let delay = Infinity;
    for (const view of rows.values()) {
      if (!active(view.job.status)) continue;
      updateWait(view, now);
      delay = Math.min(delay, 1000);
      if (view.job.status === 'running' && !view.waiting) {
        delay = Math.min(delay, Math.max(1, waitDelay - (now - view.job.startedAt)));
      }
    }
    if (Number.isFinite(delay)) timer = setTimeout(schedule, delay);
  }

  if (typeof IntersectionObserver === 'function') new IntersectionObserver(schedule).observe(plate);
  else {
    window.addEventListener('scroll', schedule, {passive: true});
    window.addEventListener('resize', schedule);
  }
  document.addEventListener('visibilitychange', schedule);

  function removeRow(id) {
    const view = rows.get(id);
    if (!view) return;
    let preserveSectionForFocus = false;
    if (view.removalHandoff || view.row.contains(document.activeElement)) {
      const nextAction = view.row.nextElementSibling?.querySelector('button:not([hidden]):not([disabled])');
      const fallback = focusAnchor();
      preserveSectionForFocus = !nextAction && Boolean(fallback && section.contains(fallback));
      if (preserveSectionForFocus) section.hidden = false;
      (nextAction ?? fallback)?.focus({preventScroll: true});
    }
    view.removalHandoff = false;
    view.row.remove();
    rows.delete(id);
    section.hidden = !rows.size && !preserveSectionForFocus;
    schedule();
  }

  section.addEventListener('focusout', event => {
    if (!rows.size && !section.contains(event.relatedTarget)) section.hidden = true;
  });

  const viewAPI = {
    update(job, message = '', error = false) {
      const view = rows.get(job.id) ?? create(job);
      const {row, status, buttons, frames, detail, progress} = view;
      const changed = status.dataset.state !== job.status;
      if (view.job.removing && !job.removing) view.removalHandoff = false;
      view.job = job;
      view.message = message;
      view.error = error;
      status.textContent = t(labels[job.status]);
      frames.setAttribute('aria-label', t('各张图片状态'));
      progress.setAttribute('aria-label', t('生图进度'));
      buttons[0].textContent = t('取消');
      buttons[2].textContent = t('移除');
      buttons[3].textContent = t('丢弃');
      buttons[4].textContent = t('保留');
      if (changed) {
        if (!retryable(job.status)) view.endpointConfirmation = false;
        status.dataset.state = job.status;
        row.classList.toggle('is-complete', job.status === 'completed');
      }
      if (!job.hasUnsavedFrames || job.status === 'running') view.removeConfirmation = false;
      const focused = buttons.find(button => button === document.activeElement);
      buttons[0].hidden = !active(job.status);
      buttons[1].hidden = !retryable(job.status);
      buttons[2].hidden = job.status === 'running' || view.removeConfirmation;
      buttons[3].hidden = !view.removeConfirmation;
      buttons[4].hidden = !view.removeConfirmation;
      view.removeNotice.hidden = !view.removeConfirmation;
      if (focused?.hidden) {
        const nextFocus = focused === buttons[4] ? buttons[2]
          : focused === buttons[2] && view.removeConfirmation ? buttons[4]
            : buttons.find(button => !button.hidden && !button.disabled) ?? row;
        nextFocus.focus({preventScroll: true});
      }
      buttons[1].textContent = t(view.endpointConfirmation ? '确认使用当前接口' : '重试');
      buttons[0].disabled = Boolean(job.removing);
      buttons[1].disabled = Boolean(view.retryPending || job.removing);
      const removeDisabled = job.removing || (job.status === 'cancelled' && job.settled === false);
      buttons[2].disabled = removeDisabled;
      buttons[3].disabled = removeDisabled;
      buttons[4].disabled = Boolean(job.removing);
      const partialDone = job.frames.filter(frame => frame.status === 'completed').length;
      const partialReasons = job.status === 'partial'
        ? job.frames.flatMap((frame, index) => {
          if (frame.status === 'completed') return [];
          const frameIndex = Number.isInteger(frame.index) ? frame.index + 1 : index + 1;
          if (frame.errorCode === 'missing-image') return [t('第 {index} 张未返回图片', {index: frameIndex})];
          if (frame.errorCode === 'interrupted') return [t('第 {index} 张因页面重载中断', {index: frameIndex})];
          const reason = frame.error ?? job.error;
          return reason ? [localizeImageJobError(job, reason)] : [t('第 {index} 张生成失败', {index: frameIndex})];
        })
        : [];
      const messageText = typeof message === 'function' ? message() : message;
      const partialMessage = job.status === 'partial'
        ? t('{done}/{total} 张完成', {done: partialDone, total: job.frames.length})
          + (partialReasons.length ? t('。') + partialReasons.join(' ') : '')
          + (error && messageText ? ` ${messageText}` : '')
        : '';
      const endpointMessage = view.endpointConfirmation ? t('目标接口已更改。确认使用当前接口重试？') : '';
      const detailMessage = job.status === 'partial'
        ? [partialMessage, endpointMessage].filter(Boolean).join(' ')
        : endpointMessage || (job.status === 'failed' ? message || localizeImageJobError(job) : message);
      const detailText = typeof detailMessage === 'function' ? detailMessage() : detailMessage;
      detail.textContent = detailText;
      detail.hidden = !detailText;
      detail.classList.toggle('image-error', error || job.status === 'failed');
      detail.setAttribute('role', error || job.status === 'failed' ? 'alert' : 'status');
      detail.setAttribute('aria-live', error || job.status === 'failed' ? 'assertive' : 'polite');
      const fraction = imageJobProgress(job.progress);
      if (fraction === null) {
        progress.removeAttribute('aria-valuenow');
        progress.style.removeProperty('--job-progress');
      } else {
        progress.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
        progress.style.setProperty('--job-progress', String(fraction));
      }
      updateWait(view);
      section.hidden = false;
      if (changed) schedule();
    },
    warn(id, message) {
      const warning = rows.get(id)?.warning;
      if (!warning) return;
      const view = rows.get(id);
      view.warningMessage = message;
      warning.textContent = typeof message === 'function' ? message() : message;
      warning.hidden = !warning.textContent;
    },
    requireEndpointConfirmation(id) {
      const view = rows.get(id);
      if (!view || !retryable(view.job.status)) return false;
      view.endpointConfirmation = true;
      viewAPI.update(view.job, view.message, view.error);
      return true;
    },
    clearEndpointConfirmation(id) {
      const view = rows.get(id);
      if (!view || !view.endpointConfirmation) return;
      view.endpointConfirmation = false;
      viewAPI.update(view.job, view.message, view.error);
    },
    refreshLanguage(messageForJob = (_job, view) => view.message) {
      for (const view of rows.values()) {
        viewAPI.update(view.job, messageForJob(view.job, view), view.error);
        view.warning.textContent = typeof view.warningMessage === 'function'
          ? view.warningMessage() : view.warningMessage;
        view.warning.hidden = !view.warning.textContent;
      }
    },
    remove: removeRow,
  };
  return viewAPI;
}
