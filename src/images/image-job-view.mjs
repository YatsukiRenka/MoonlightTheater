import {t} from '../ui/i18n.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {imageUpstreamErrorMessage} from './image-client.mjs';
import {imageFrameSourceKey} from './image-deck.mjs';
import {imageFeedTileAccessibleName} from './image-feed.mjs';
import {imageOptionRatio} from './image-options.mjs';

export function localizeImageJobError(job, message = job.error) {
  return imageUpstreamErrorMessage(job.result?.warningStatus, job.snapshot?.provider) ?? localizeAppError(message);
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
  return String(Math.floor(seconds / 60)).padStart(2, '0')
    + ':' + String(seconds % 60).padStart(2, '0');
}

export function imageJobProgress(progress) {
  if (!progress || !(progress.total > 0)) return null;
  const {current, total, fraction} = progress;
  if (Number.isFinite(fraction)) return Math.max(0, Math.min(1, fraction));
  return current > 1 ? (current - 1) / total : null;
}

export function isImagePlateOnScreen(plate) {
  if (!plate || document.hidden || !plate.getClientRects().length) return false;
  const {top, bottom, left, right} = plate.getBoundingClientRect();
  return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth;
}

function imageBlob(image) {
  if (typeof Blob === 'function' && image instanceof Blob) return image;
  if (typeof Blob === 'function' && image?.blob instanceof Blob) return image.blob;
  if (image?.blob) return image.blob;
  if (!image?.base64 || typeof atob !== 'function') return null;
  return new Blob([
    Uint8Array.from(atob(image.base64), byte => byte.charCodeAt(0)),
  ], {type: image.mime || ''});
}

function messageText(message) {
  return typeof message === 'function' ? message() : message || '';
}

function candidatesFor(job, record) {
  const images = new Map();
  const partialIndices = new Set(record?.partialIndices ?? []);
  for (let index = 0; index < (record?.images?.length ?? 0); index++) {
    const frameIndex = record.imageIndices?.[index] ?? index;
    const image = record.images[index];
    if (image) images.set(frameIndex, {
      index: frameIndex,
      source: image,
      partial: partialIndices.has(frameIndex),
      completed: !partialIndices.has(frameIndex),
    });
  }
  for (let position = 0; position < (job.frames?.length ?? 0); position++) {
    const frame = job.frames[position];
    const index = Number.isInteger(frame.index) ? frame.index : position;
    if (frame.status === 'completed' && frame.image && !images.has(index)) {
      images.set(index, {index, source: frame.image, partial: false, completed: true});
    } else if (frame.partial && !images.has(index)) {
      images.set(index, {index, source: frame.partial, partial: true, completed: false});
    }
  }
  return [...images.values()].sort((first, second) => first.index - second.index);
}

function sameNodes(container, nodes) {
  return container.children.length === nodes.length
    && nodes.every((node, index) => container.children[index] === node);
}

export function mountImageJobView({
  plate, container, messages, onOpen = () => {}, focusAnchor = () => container,
  cancel, retry, confirmEndpointChange = () => {}, remove, onDeleteRecord, canDeleteRecord = () => true,
  elapsed = () => 0,
}) {
  const feed = container;
  if (!feed) throw new TypeError('An image feed container is required.');

  function recordForDeletion(view) {
    return view.record ?? {id: view.job.resultId ?? view.job.id, images: [], imageIndices: []};
  }

  function canDeleteJob(view) {
    const {job} = view;
    return Boolean(onDeleteRecord)
      && ['partial', 'failed', 'cancelled', 'interrupted', 'completed'].includes(job.status)
      && !(job.status === 'cancelled' && job.settled === false)
      && !job.removing
      && canDeleteRecord(recordForDeletion(view), job);
  }
  const rows = new Map();
  const topWarnings = new Map();
  const pendingWarnings = new Map();
  const visibilityTarget = plate ?? feed;
  let timer;
  let observer;

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function setMessage(element, message) {
    const value = messageText(message);
    setText(element, value);
    element.hidden = !value;
  }

  function revokeFrameImage(frameImage) {
    if (!frameImage.transferred && frameImage.url) URL.revokeObjectURL(frameImage.url);
  }

  // The tile takes the shape that was asked for until a picture arrives with its own.
  function updateStackLayout(view) {
    const front = view.stack.children[0] || view.previewHost.children[0];
    const ratio = front?.naturalWidth > 0 && front.naturalHeight > 0
      ? front.naturalWidth + ' / ' + front.naturalHeight
      : String(imageOptionRatio(null, view.job.snapshot?.options, 1));
    view.node.style.setProperty('--job-aspect-ratio', ratio);
  }

  function renderTopWarning(view) {
    if (!messages) return;
    const value = messageText(view.warningMessage);
    let warning = topWarnings.get(view.job.id);
    if (!value) {
      warning?.remove();
      topWarnings.delete(view.job.id);
      messages.hidden = messages.children.length === 0;
      return;
    }
    if (!warning) {
      warning = document.createElement('p');
      warning.className = 'note image-job-message';
      warning.dataset.jobId = view.job.id;
      warning.setAttribute('role', 'status');
      warning.setAttribute('aria-live', 'polite');
      topWarnings.set(view.job.id, warning);
      messages.append(warning);
    }
    setText(warning, value);
    messages.hidden = false;
  }

  function renderWarning(view) {
    if (view.promoted && messages) {
      view.warning.hidden = true;
      renderTopWarning(view);
      return;
    }
    if (messages && topWarnings.has(view.job.id)) {
      topWarnings.get(view.job.id).remove();
      topWarnings.delete(view.job.id);
      messages.hidden = messages.children.length === 0;
    }
    setMessage(view.warning, view.warningMessage);
  }

  function syncFrameImages(view) {
    const candidates = candidatesFor(view.job, view.record);
    const wanted = new Set();
    for (const candidate of candidates) {
      const blob = imageBlob(candidate.source);
      if (!blob) continue;
      wanted.add(candidate.index);
      const source = candidate.partial ? candidate.source
        : imageFrameSourceKey(view.record, candidate.index, blob) ?? candidate.source;
      let frameImage = view.frameImages.get(candidate.index);
      if (!frameImage) {
        const img = document.createElement('img');
        img.className = 'image-job-frame';
        img.alt = t('第 {n} 张生成的角色图', {n: candidate.index + 1});
        img.decoding = 'async';
        img.draggable = false;
        img.dataset.frameIndex = String(candidate.index);
        img.addEventListener('load', () => {
          if (view) updateStackLayout(view);
        });
        frameImage = {
          index: candidate.index, source, blob, url: URL.createObjectURL(blob),
          img, partial: candidate.partial, completed: candidate.completed, transferred: false,
        };
        img.src = frameImage.url;
        view.frameImages.set(candidate.index, frameImage);
      } else if (frameImage.source !== source) {
        revokeFrameImage(frameImage);
        frameImage.source = source;
        frameImage.blob = blob;
        frameImage.url = URL.createObjectURL(blob);
        frameImage.transferred = false;
        frameImage.img.src = frameImage.url;
        frameImage.partial = candidate.partial;
        frameImage.completed = candidate.completed;
      } else {
        frameImage.partial = candidate.partial;
        frameImage.completed = candidate.completed;
      }
    }
    for (const [index, frameImage] of view.frameImages) {
      if (wanted.has(index)) continue;
      revokeFrameImage(frameImage);
      frameImage.img.remove();
      view.frameImages.delete(index);
    }
    renderFrameImages(view);
  }

  function renderFrameImages(view) {
    const status = view.job.status;
    const completed = [...view.frameImages.values()]
      .filter(frameImage => frameImage.completed && !frameImage.partial)
      .sort((first, second) => first.index - second.index);
    const stackFrames = status === 'partial' || status === 'completed' ? completed.slice(0, 4) : [];
    const stackNodes = stackFrames.map((frameImage, position) => {
      frameImage.img.style.setProperty('--job-image-position', String(position));
      frameImage.img.style.setProperty('--job-image-block-offset', `${position * .125}rem`);
      frameImage.img.style.setProperty('--job-image-offset', `${position * .625}rem`);
      frameImage.img.style.setProperty('--job-image-trailing', `${Math.max(0, stackFrames.length - position - 1) * .625}rem`);
      return frameImage.img;
    });
    if (!sameNodes(view.stack, stackNodes)) view.stack.replaceChildren(...stackNodes);
    view.stack.hidden = !stackNodes.length;
    view.count.textContent = completed.length > 4 ? t('×{n}', {n: completed.length}) : '';
    view.count.hidden = completed.length <= 4;
    const firstImage = stackFrames[0];
    view.stack.setAttribute('aria-label', firstImage
      ? t('第 {n} 张 · {status}', {n: firstImage.index + 1, status: t('已完成')})
      : '');

    const preview = status === 'running'
      ? [...view.frameImages.values()].filter(frameImage => frameImage.partial)
        .sort((first, second) => second.index - first.index)[0]
      : null;
    const previewNodes = preview ? [preview.img] : [];
    if (!sameNodes(view.previewHost, previewNodes)) view.previewHost.replaceChildren(...previewNodes);
    updateStackLayout(view);
    view.previewHost.hidden = !preview;

    view.plate.hidden = false;
    view.plate.dataset.state = status;
    view.mark.hidden = status !== 'running';
    view.node.classList.toggle('is-running', status === 'running');
  }

  function frameStatusLabels(view, waiting) {
    return (view.job.frames ?? []).map((frame, index) => {
      const status = frame.partial && frame.status !== 'running' ? '部分结果'
        : frame.status === 'running' && !waiting ? labels.queued : labels[frame.status];
      return t('第 {n} 张 · {status}', {
        n: Number.isInteger(frame.index) ? frame.index + 1 : index + 1,
        status: t(status || '失败'),
      });
    });
  }

  function updateWait(view, now = Date.now()) {
    const job = view.job;
    const waiting = job.status === 'running' && Number.isFinite(job.startedAt)
      && now - job.startedAt >= waitDelay;
    view.waiting = waiting;
    view.progress.hidden = !waiting;
    view.plate.setAttribute('aria-busy', String(job.status === 'running'));
    const frameLabels = frameStatusLabels(view, waiting);
    const oldFrameLabels = [...view.frames.children].map(node => node.textContent);
    if (frameLabels.join('\n') !== oldFrameLabels.join('\n')) {
      view.frames.replaceChildren(...frameLabels.map(label => {
        const item = document.createElement('li');
        item.textContent = label;
        return item;
      }));
    }
    view.frames.hidden = !frameLabels.length;

    const ms = elapsed(job.id) ?? 0;
    const label = formatImageJobElapsed(ms);
    if (view.time.textContent !== label) {
      view.time.dateTime = 'PT' + Math.floor(ms / 1000) + 'S';
      view.time.textContent = label;
    }
    view.time.hidden = job.startedAt == null;
    view.time.setAttribute('aria-label', t('已用时间 {time}', {time: label}));
    const fraction = imageJobProgress(job.progress);
    if (fraction === null) {
      view.progress.removeAttribute('aria-valuenow');
      view.progress.style.removeProperty('--job-progress');
    } else {
      view.progress.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
      view.progress.style.setProperty('--job-progress', String(fraction));
    }
  }

  function schedule() {
    clearTimeout(timer);
    const now = Date.now();
    const visible = isImagePlateOnScreen(visibilityTarget);
    visibilityTarget.classList?.toggle('is-on-screen', visible);
    if (!visible) return;
    let delay = Infinity;
    for (const view of rows.values()) {
      if (!active(view.job.status) || view.promoted) continue;
      updateWait(view, now);
      delay = Math.min(delay, 1000);
      if (view.job.status === 'running' && !view.waiting) {
        delay = Math.min(delay, Math.max(1, waitDelay - (now - view.job.startedAt)));
      }
    }
    if (Number.isFinite(delay)) timer = setTimeout(schedule, delay);
  }

  if (typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(schedule);
    observer.observe(visibilityTarget);
  } else {
    window.addEventListener('scroll', schedule, {passive: true});
    window.addEventListener('resize', schedule);
  }
  document.addEventListener('visibilitychange', schedule);

  function create(job) {
    const node = document.createElement('article');
    node.className = 'image-job-card';
    node.dataset.jobId = job.id;
    if (job.resultId) node.dataset.batchId = job.resultId;
    node.tabIndex = -1;
    node.setAttribute('aria-label', imageFeedTileAccessibleName({
      castNo: job.snapshot?.context?.castNo,
      seed: job.snapshot?.context?.seed,
      model: job.snapshot?.model,
      time: job.createdAt,
    }));
    const header = document.createElement('div');
    header.className = 'image-job-card-header';
    const status = document.createElement('strong');
    status.className = 'image-job-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const plate = document.createElement('div');
    plate.className = 'image-job-plate';
    const stack = document.createElement('button');
    stack.className = 'image-job-stack';
    stack.type = 'button';
    stack.hidden = true;
    stack.addEventListener('click', () => {
      const first = [...view.frameImages.values()]
        .filter(frameImage => frameImage.completed && !frameImage.partial)
        .sort((firstImage, secondImage) => firstImage.index - secondImage.index)[0];
      if (first) onOpen({jobId: job.id, frameIndex: first.index, opener: stack});
    });
    const previewHost = document.createElement('div');
    previewHost.className = 'image-job-preview';
    const mark = document.createElement('span');
    mark.className = 'image-job-mark';
    mark.setAttribute('aria-hidden', 'true');
    const time = document.createElement('time');
    time.className = 'image-job-time';
    header.append(time, status, mark);
    const count = document.createElement('span');
    count.className = 'image-job-count';
    count.hidden = true;
    const progress = document.createElement('div');
    progress.className = 'image-job-progress';
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', t('生图进度'));
    progress.hidden = true;
    plate.append(stack, previewHost, count, progress, header);

    const detail = document.createElement('p');
    detail.className = 'image-job-detail note';
    detail.setAttribute('role', 'status');
    detail.setAttribute('aria-live', 'polite');
    detail.hidden = true;
    const frames = document.createElement('ol');
    frames.className = 'image-job-frames vh';
    frames.setAttribute('aria-label', t('各张图片状态'));
    frames.hidden = true;
    const warning = document.createElement('p');
    warning.className = 'image-job-warning note';
    warning.setAttribute('role', 'status');
    warning.setAttribute('aria-live', 'polite');
    warning.hidden = true;
    const removeNotice = document.createElement('p');
    removeNotice.className = 'image-job-discard-note note';
    removeNotice.setAttribute('role', 'status');
    removeNotice.setAttribute('aria-live', 'polite');
    removeNotice.textContent = t('未保存的原图将被丢弃。');
    removeNotice.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'image-job-actions';
    const overlay = document.createElement('div');
    overlay.className = 'image-job-overlay';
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
    function requestRecordDeletion() {
      if (!canDeleteJob(view) || view.deletePending) return;
      view.removalHandoff = true;
      view.deletePending = true;
      buttons[2].disabled = true;
      const refresh = () => {
        view.removalHandoff = false;
        view.deletePending = false;
        if (rows.get(view.job.id) === view) viewAPI.update(view.job, view.message, view.error, view.record);
      };
      let result;
      try {
        result = onDeleteRecord({
          record: recordForDeletion(view),
          jobId: view.job.id,
          opener: buttons[2],
        });
      } catch (error) {
        refresh();
        throw error;
      }
      if (!result || typeof result.then !== 'function') {
        if (result === true || result === false) refresh();
        return result;
      }
      return Promise.resolve(result).then(value => {
        refresh();
        return value;
      }, error => {
        refresh();
        throw error;
      });
    }
    const buttons = ['取消', '重试', '移除', '丢弃', '保留'].map(label => {
      const button = document.createElement('button');
      button.className = 'pill sm';
      button.type = 'button';
      button.textContent = t(label);
      actions.append(button);
      return button;
    });
    buttons[0].addEventListener('click', () => cancel(job.id));
    buttons[1].addEventListener('click', () => {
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
    });
    buttons[2].addEventListener('click', () => {
      if (onDeleteRecord) {
        return requestRecordDeletion();
      }
      if (!view.job.hasUnsavedFrames) {
        requestRemoval();
        return;
      }
      removeConfirmation = true;
      viewAPI.update(view.job, view.message, view.error);
      buttons[4].focus({preventScroll: true});
    });
    buttons[3].addEventListener('click', requestRemoval);
    buttons[4].addEventListener('click', () => {
      removeConfirmation = false;
      viewAPI.update(view.job, view.message, view.error);
    });
    actions.append(removeNotice);
    overlay.append(detail, frames, warning, actions);
    plate.append(overlay);
    node.append(plate);
    feed.append(node);
    view = {
      node, status, time, buttons, stack, openButton: stack, previewHost, plate,
      mark, count, frames, detail, warning, progress, removeNotice,
      frameImages: new Map(), waiting: false, job, record: null, promoted: false, focusedOnPromotion: false,
      endpointConfirmation, removeConfirmation, removalHandoff: false,
      deletePending: false,
      message: '', error: false, warningMessage: '', retryPending: false,
      get endpointConfirmation() { return endpointConfirmation; },
      set endpointConfirmation(value) { endpointConfirmation = value; },
      get removeConfirmation() { return removeConfirmation; },
      set removeConfirmation(value) { removeConfirmation = value; },
    };
    rows.set(job.id, view);
    if (pendingWarnings.has(job.id)) {
      view.warningMessage = pendingWarnings.get(job.id);
      pendingWarnings.delete(job.id);
    }
    return view;
  }

  function nextFocusableCard(node) {
    let sibling = node.nextElementSibling;
    while (sibling) {
      if (sibling.dataset?.jobId) {
        const action = sibling.querySelector('button:not([hidden]):not([disabled])');
        if (action) return action;
      } else if ((sibling.localName ?? sibling.tagName?.toLowerCase()) === 'button'
        && !sibling.hidden && !sibling.disabled) {
        return sibling;
      } else {
        const action = sibling.querySelector?.('button:not([hidden]):not([disabled])');
        if (action) return action;
      }
      sibling = sibling.nextElementSibling;
    }
    return null;
  }

  function removeRow(id) {
    const view = rows.get(id);
    if (!view) return;
    if (view.removalHandoff || view.node.contains(document.activeElement)) {
      (nextFocusableCard(view.node) ?? focusAnchor())?.focus({preventScroll: true});
    }
    view.node.remove();
    for (const frameImage of view.frameImages.values()) revokeFrameImage(frameImage);
    view.frameImages.clear();
    rows.delete(id);
    pendingWarnings.delete(id);
    const warning = topWarnings.get(id);
    warning?.remove();
    topWarnings.delete(id);
    if (messages) messages.hidden = messages.children.length === 0;
    schedule();
  }

  function partialReasons(job) {
    if (job.status !== 'partial') return [];
    return job.frames.flatMap((frame, position) => {
      if (frame.status === 'completed') return [];
      const frameIndex = Number.isInteger(frame.index) ? frame.index + 1 : position + 1;
      if (frame.errorCode === 'missing-image') return [t('第 {index} 张未返回图片', {index: frameIndex})];
      if (frame.errorCode === 'interrupted') return [t('第 {index} 张因页面重载中断', {index: frameIndex})];
      const reasonText = frame.error ?? job.error;
      return reasonText ? [localizeImageJobError(job, reasonText)] : [t('第 {index} 张生成失败', {index: frameIndex})];
    });
  }

  const viewAPI = {
    update(job, message = '', error = false, record = null) {
      const view = rows.get(job.id) ?? create(job);
      const changed = view.status.dataset.state !== job.status;
      if (view.job.removing && !job.removing) view.removalHandoff = false;
      view.job = job;
      view.message = message;
      view.error = error;
      if (record) view.record = record;
      view.node.setAttribute('aria-label', imageFeedTileAccessibleName({
        castNo: job.snapshot?.context?.castNo,
        seed: job.snapshot?.context?.seed,
        model: job.snapshot?.model,
        time: job.createdAt,
      }));
      setText(view.status, t(labels[job.status]));
      view.status.dataset.state = job.status;
      view.node.dataset.state = job.status;
      view.plate.dataset.state = job.status;
      if (changed && !retryable(job.status)) view.endpointConfirmation = false;
      if (!job.hasUnsavedFrames || job.status === 'running') view.removeConfirmation = false;

      const focused = view.buttons.find(button => button === document.activeElement);
      const completingWithFocus = changed && job.status === 'completed'
        && view.node.contains(document.activeElement);
      if (completingWithFocus) view.focusedOnPromotion = true;
      view.buttons[0].hidden = !active(job.status);
      view.buttons[1].hidden = !retryable(job.status) || Boolean(job.sessionOnlyEditLayerUnavailable);
      view.buttons[2].hidden = onDeleteRecord
        ? !canDeleteJob(view)
        : !retryable(job.status) || view.removeConfirmation;
      view.buttons[3].hidden = Boolean(onDeleteRecord) || !view.removeConfirmation;
      view.buttons[4].hidden = Boolean(onDeleteRecord) || !view.removeConfirmation;
      view.removeNotice.hidden = Boolean(onDeleteRecord) || !view.removeConfirmation;
      if (focused?.hidden && !completingWithFocus) {
        const nextFocus = focused === view.buttons[4] ? view.buttons[2]
          : focused === view.buttons[2] && view.removeConfirmation ? view.buttons[4]
            : view.buttons.find(button => !button.hidden && !button.disabled) ?? view.node;
        nextFocus.focus({preventScroll: true});
      }
      view.buttons[0].textContent = t('取消');
      view.buttons[1].textContent = t(view.endpointConfirmation ? '确认使用当前接口' : '重试');
      view.buttons[2].textContent = t(onDeleteRecord ? '删除' : '移除');
      view.buttons[3].textContent = t('丢弃');
      view.buttons[4].textContent = t('保留');
      view.buttons[0].disabled = Boolean(job.removing);
      view.buttons[1].disabled = Boolean(view.retryPending || job.removing);
      const removeDisabled = job.removing || (job.status === 'cancelled' && job.settled === false);
      view.buttons[2].disabled = removeDisabled || Boolean(view.deletePending);
      view.buttons[3].disabled = removeDisabled;
      view.buttons[4].disabled = Boolean(job.removing);

      const completed = job.frames.filter(frame => frame.status === 'completed').length;
      const count = job.status === 'partial'
        ? t('{done}/{total} 张完成', {done: completed, total: job.frames.length}) : '';
      const endpointMessage = view.endpointConfirmation
        ? t('目标接口已更改。确认使用当前接口重试？') : '';
      const sessionOnlyEditLayerMessage = job.sessionOnlyEditLayerUnavailable
        ? t('涂抹遮罩未保存，无法重试此任务。请重新涂抹并新建任务。') : '';
      const reasons = partialReasons(job);
      const interruptedReasons = job.status === 'interrupted'
        ? job.frames.flatMap((frame, position) => {
          if (frame.errorCode !== 'interrupted' && frame.status !== 'interrupted') return [];
          const frameIndex = Number.isInteger(frame.index) ? frame.index + 1 : position + 1;
          return [t('第 {index} 张因页面重载中断', {index: frameIndex})];
        })
        : [];
      const mainMessage = job.status === 'partial' || interruptedReasons.length ? '' : endpointMessage
        || (job.status === 'interrupted' ? t('无法恢复中断的生图任务。')
          : job.status === 'failed' ? message || localizeImageJobError(job)
            : job.status === 'cancelled' && job.startedAt == null ? t('请求发送前已取消。') : message);
      const partialMessage = job.status === 'partial'
        ? count + (reasons.length ? t('。') + reasons.join(' ') : '')
          + (error && messageText(message) ? ' ' + messageText(message) : '')
          + (endpointMessage ? ' ' + endpointMessage : '')
        : '';
      const statusMessage = partialMessage
        || (interruptedReasons.length
          ? [endpointMessage, interruptedReasons.join(' ')].filter(Boolean).join(' ')
          : mainMessage);
      const detailMessage = [statusMessage, sessionOnlyEditLayerMessage].filter(Boolean).join(' ');
      setMessage(view.detail, detailMessage);
      const isError = error || job.status === 'failed' || job.status === 'interrupted'
        || Boolean(job.sessionOnlyEditLayerUnavailable);
      view.detail.classList.toggle('image-error', isError);
      view.detail.setAttribute('role', isError ? 'alert' : 'status');
      view.detail.setAttribute('aria-live', isError ? 'assertive' : 'polite');

      if (!view.promoted) syncFrameImages(view);
      else if (record) view.record = record;
      renderWarning(view);
      updateWait(view);
      if (changed) schedule();
    },
    setRecord(id, record) {
      const view = rows.get(id);
      if (!view) return false;
      view.record = record;
      if (!view.promoted) syncFrameImages(view);
      return true;
    },
    warn(id, message) {
      const view = rows.get(id);
      if (!view) {
        pendingWarnings.set(id, message);
        return;
      }
      view.warningMessage = message;
      renderWarning(view);
    },
    requireEndpointConfirmation(id) {
      const view = rows.get(id);
      if (!view || !retryable(view.job.status)) return false;
      view.endpointConfirmation = true;
      viewAPI.update(view.job, view.message, view.error, view.record);
      return true;
    },
    clearEndpointConfirmation(id) {
      const view = rows.get(id);
      if (!view || !view.endpointConfirmation) return;
      view.endpointConfirmation = false;
      viewAPI.update(view.job, view.message, view.error, view.record);
    },
    refreshLanguage(messageForJob = (_job, view) => view.message) {
      for (const view of rows.values()) {
        const message = messageForJob(view.job, view);
        if (view.promoted) {
          view.message = message;
          renderWarning(view);
          continue;
        }
        viewAPI.update(view.job, message, view.error, view.record);
        renderWarning(view);
        for (const frameImage of view.frameImages.values()) {
          frameImage.img.alt = t('第 {n} 张生成的角色图', {n: frameImage.index + 1});
        }
      }
    },
    getNode(id) {
      return rows.get(id)?.node;
    },
    getOpenButton(id) {
      return rows.get(id)?.openButton;
    },
    getEntry(id) {
      return rows.get(id);
    },
    promote(id) {
      const view = rows.get(id);
      if (!view || view.job.status !== 'completed') return null;
      view.promoted = true;
      view.node.dataset.promoted = 'true';
      for (const frameImage of view.frameImages.values()) frameImage.transferred = true;
      renderWarning(view);
      return view;
    },
    remove: removeRow,
    dispose() {
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      for (const view of rows.values()) {
        for (const frameImage of view.frameImages.values()) revokeFrameImage(frameImage);
        view.frameImages.clear();
      }
      rows.clear();
      topWarnings.clear();
      pendingWarnings.clear();
    },
  };
  return viewAPI;
}
