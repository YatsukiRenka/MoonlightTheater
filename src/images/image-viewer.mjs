import {glyph, icon} from '../ui/icons.mjs';
import {lang, t} from '../ui/i18n.mjs';
import {money} from './image-usage.mjs';
import {getImageShareFile, hasCloudImageFrame, imageFrameSourceKey, mountImageDeck} from './image-deck.mjs';
import {imageHistoryCloudFrame} from './image-history.mjs';
import {imageProcessingRecord} from './image-processing.mjs';
import {IMAGE_PREVIEW_LONG_EDGE} from './image-renditions.mjs';
import {COMPACT_QUERY} from '../studio/studio-layout.mjs';

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const wheelStep = 1.15;
const maximumWheelScale = 4;
const swipeDistance = 48;

function recordForFrame(frame) {
  return frame?.record ?? frame?.batch ?? frame;
}

function frameIndexFor(frame, slot) {
  if (Number.isSafeInteger(frame?.frameIndex) && frame.frameIndex >= 0) return frame.frameIndex;
  const record = recordForFrame(frame);
  return record?.imageIndices?.[slot] ?? slot;
}

function frameEntries(frame) {
  const record = recordForFrame(frame);
  if (!record || !Array.isArray(record.images)) return [];
  if (Number.isSafeInteger(frame?.frameIndex) && frame.frameIndex >= 0) {
    const slot = Array.isArray(record.imageIndices) ? record.imageIndices.indexOf(frame.frameIndex) : frame.frameIndex;
    const image = frame.image ?? record.images[slot];
    return image ? [{record, frameIndex: frame.frameIndex, image}] : [];
  }
  return record.images.map((image, slot) => ({record, frameIndex: frameIndexFor(frame, slot), image}));
}

export function buildImageViewerOrder(frames = []) {
  const groupsById = new Map();
  const groupsByRecord = new WeakMap();
  const groups = [];

  for (const source of frames) {
    for (const entry of frameEntries(source)) {
      let group;
      if (entry.record.id !== undefined && entry.record.id !== null && entry.record.id !== '') {
        const identity = 'id:' + String(entry.record.id);
        group = groupsById.get(identity);
        if (!group) {
          group = {identity, record: entry.record, frames: new Map()};
          groupsById.set(identity, group);
          groups.push(group);
        }
      } else {
        group = groupsByRecord.get(entry.record);
        if (!group) {
          group = {identity: 'record:' + groups.length, record: entry.record, frames: new Map()};
          groupsByRecord.set(entry.record, group);
          groups.push(group);
        }
      }
      group.record = entry.record;
      if (!group.frames.has(entry.frameIndex)) group.frames.set(entry.frameIndex, entry.image);
    }
  }

  return groups.flatMap(group => [...group.frames]
    .sort(([left], [right]) => left - right)
    .map(([frameIndex, fallbackImage]) => {
      const recordSlot = Array.isArray(group.record.imageIndices)
        ? group.record.imageIndices.indexOf(frameIndex) : frameIndex;
      const slot = recordSlot >= 0 && recordSlot < group.record.images.length ? recordSlot : -1;
      return {
        key: JSON.stringify([group.identity, frameIndex]),
        batchKey: JSON.stringify(group.identity),
        record: group.record,
        frameIndex,
        slot,
        image: slot >= 0 ? group.record.images[slot] : fallbackImage,
      };
    }));
}

export function stepImageViewerIndex(index, direction, total) {
  if (total <= 0 || ![-1, 1].includes(direction)) return -1;
  return ((index + direction) % total + total) % total;
}

export function clampImageViewerPan(offset, scaledSize, viewportSize) {
  const bound = Math.max(0, (scaledSize - viewportSize) / 2);
  return Math.max(-bound, Math.min(bound, offset));
}

function hasImageSize(size) {
  return Number.isSafeInteger(size?.width) && size.width > 0
    && Number.isSafeInteger(size.height) && size.height > 0;
}

export function imageViewerOriginalSize({record, slot}, image, showingOriginal) {
  const reference = imageHistoryCloudFrame(record, slot);
  const rendition = reference?.cloud.renditions[reference.slot];
  if (hasImageSize(rendition)) return {width: rendition.width, height: rendition.height};
  if (reference && !showingOriginal) return;
  const natural = {width: image?.naturalWidth, height: image?.naturalHeight};
  if (hasImageSize(natural)) return natural;
}

function imageViewerPreviewSize(image) {
  const size = {width: image?.naturalWidth, height: image?.naturalHeight};
  if (!hasImageSize(size)) return;
  const longEdge = Math.max(size.width, size.height);
  return {
    width: size.width / longEdge * IMAGE_PREVIEW_LONG_EDGE,
    height: size.height / longEdge * IMAGE_PREVIEW_LONG_EDGE,
  };
}

export function imageViewerFitSize(naturalWidth, naturalHeight, viewportWidth, viewportHeight) {
  if (![naturalWidth, naturalHeight, viewportWidth, viewportHeight].every(Number.isFinite)
      || naturalWidth <= 0 || naturalHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return {width: 0, height: 0, scale: 0};
  }
  const scale = Math.min(1, viewportWidth / naturalWidth, viewportHeight / naturalHeight);
  return {width: naturalWidth * scale, height: naturalHeight * scale, scale};
}

export function imageViewerLayout(naturalWidth, naturalHeight, width, height, rem = 16) {
  const centerX = width / 2;
  const centerY = height / 2;
  const stripWidth = 6 * rem;
  const gap = rem;
  const columnWidth = Math.min(16 * rem, Math.max(12 * rem, width * 0.15));
  const contentWidth = Math.max(0, width - 2 * (stripWidth + columnWidth + gap));
  const bottomHeight = 4 * rem;
  const actionHeight = 2 * rem;
  const contentHeight = Math.min(height * 0.68, height - 2 * (bottomHeight + 2 * gap));
  const fitted = imageViewerFitSize(naturalWidth, naturalHeight, contentWidth, contentHeight);
  const picture = {left: centerX - fitted.width / 2, top: centerY - fitted.height / 2,
    width: fitted.width, height: fitted.height};
  const centered = (boxWidth, top, boxHeight) => ({
    left: centerX - boxWidth / 2, top, width: boxWidth, height: boxHeight,
  });
  const topWidth = Math.min(contentWidth, Math.max(fitted.width, 15 * rem));
  const bottomWidth = Math.min(contentWidth, 27 * rem);
  const sideOffset = Math.max(fitted.width, bottomWidth) / 2 + gap;
  const columnHeight = Math.max(fitted.height, Math.min(contentHeight, 14 * rem));
  const bottomTop = centerY + columnHeight / 2 + gap;
  const columnTop = centerY - columnHeight / 2;
  return {
    picture,
    top: centered(topWidth, picture.top - gap - actionHeight, actionHeight),
    bottom: centered(bottomWidth, bottomTop, bottomHeight),
    details: {left: centerX + sideOffset, top: columnTop, width: columnWidth, height: columnHeight},
    note: {left: centerX - sideOffset - columnWidth, top: columnTop, width: columnWidth, height: columnHeight},
    download: {left: centerX + sideOffset, top: bottomTop, width: columnWidth, height: actionHeight},
  };
}

// Compact layout: CSS lays out the bar and the sheet; the script only fits the picture inside its
// area, clear of the two step strips (2.5rem each) and with half a rem to spare above and below.
export function imageViewerCompactPicture(naturalWidth, naturalHeight, areaWidth, areaHeight, rem = 16) {
  const fitted = imageViewerFitSize(naturalWidth, naturalHeight,
    Math.max(0, areaWidth - 5 * rem), Math.max(0, areaHeight - rem));
  return {left: (areaWidth - fitted.width) / 2, top: (areaHeight - fitted.height) / 2,
    width: fitted.width, height: fitted.height};
}

// A touch that travelled this far, more across than down: 1 is the next picture, -1 the previous.
export function imageViewerSwipeStep(dx, dy) {
  if (Math.abs(dx) < swipeDistance || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

export function imageViewerPinchScale(startScale, startDistance, distance) {
  if (!(startDistance > 0) || !(distance > 0)) return startScale;
  return Math.max(1, Math.min(maximumWheelScale, startScale * distance / startDistance));
}

export function zoomImageViewerAt(state, nextScale, point, viewport, fittedImage) {
  const scale = Math.max(1, nextScale);
  const relativeX = point.x - viewport.width / 2 - state.x;
  const relativeY = point.y - viewport.height / 2 - state.y;
  return {
    scale,
    x: clampImageViewerPan(point.x - viewport.width / 2 - relativeX / state.scale * scale,
      fittedImage.width * scale, viewport.width),
    y: clampImageViewerPan(point.y - viewport.height / 2 - relativeY / state.scale * scale,
      fittedImage.height * scale, viewport.height),
  };
}

export function panImageViewer(state, delta, viewport, fittedImage) {
  return {
    ...state,
    x: clampImageViewerPan(state.x + delta.x, fittedImage.width * state.scale, viewport.width),
    y: clampImageViewerPan(state.y + delta.y, fittedImage.height * state.scale, viewport.height),
  };
}

export function imageViewerPixelScale(naturalWidth, naturalHeight, fittedWidth, fittedHeight) {
  if (naturalWidth <= 0 || naturalHeight <= 0 || fittedWidth <= 0 || fittedHeight <= 0) return 2;
  const naturalScale = Math.max(naturalWidth / fittedWidth, naturalHeight / fittedHeight);
  // An image already shown near its own pixels still needs a closer look.
  return naturalScale >= 1.25 ? naturalScale : 2;
}

export function imageViewerWheelScale(scale, deltaY) {
  if (!deltaY) return scale;
  return Math.max(1, Math.min(maximumWheelScale, scale * (deltaY < 0 ? wheelStep : 1 / wheelStep)));
}

export function imageViewerDetailFields(record, dimensions = {}, language = lang) {
  const fields = [];
  const translate = (key, params) => t(key, params, language);
  const add = (label, value, description) => fields.push({label: translate(label), value, description});
  const locale = language === 'en' ? 'en' : language === 'ja' ? 'ja-JP' : 'zh-CN';
  const seed = record.castNo ?? record.seed;
  if (seed != null && String(seed) !== '') add('Nº', String(seed));
  if (record.model) add('模型', String(record.model));
  const processing = imageProcessingRecord(record.processing);
  const presetLabels = {gentle: '轻柔', recommended: '推荐', strong: '强力', custom: '自定义'};
  if (processing) {
    const details = translate('{ratio}% · λ {lambda}', {
      ratio: Math.round(processing.ratio * 100),
      lambda: processing.lambda.toFixed(4),
    });
    add('处理', translate('去噪 · {preset}（{details}）', {
      preset: translate(presetLabels[processing.preset]),
      details,
    }));
  }
  if (hasImageSize(dimensions)) {
    add('尺寸', translate('{width} × {height} px', dimensions));
  }
  if (Number.isFinite(record.time) && Math.abs(record.time) <= 8640000000000000) {
    add('时间', new Date(record.time).toLocaleString(locale));
  }
  const metrics = record.metrics;
  if (Number.isFinite(metrics?.elapsed)) add('耗时', translate('{n} 秒', {n: (metrics.elapsed / 1000).toFixed(1)}));
  if (Number.isFinite(metrics?.tokens?.total)) add('Token', metrics.tokens.total.toLocaleString(locale));
  const cost = metrics?.cost;
  if (Number.isFinite(cost?.value) && /^[A-Z]{3}$/i.test(cost.currency)) {
    const reported = cost.source === 'reported';
    const source = translate(reported ? '接口返回'
      : cost.upperBound ? '估算上限' : cost.source === 'catalog' ? '接口目录估算' : '官方参考价估算');
    const description = metrics.extraCharges && !reported ? source + ' · ' + translate('附加费用另计') : source;
    const amount = money(cost.value, cost.currency);
    add('费用', reported ? amount : translate('约 {amount}', {amount}), description);
  }
  return fields;
}

export function imageViewerSyncState(record, frameIndex, isUploading) {
  if (hasCloudImageFrame(record, frameIndex)) return 'synced';
  return isUploading ? 'uploading' : 'local';
}

const syncLabels = {local: '仅存于本地', uploading: '正在上传', synced: '已同步到云端'};

function focusableWithin(root) {
  return [...root.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.tabIndex >= 0 && !element.hidden
      && !element.closest('[hidden], [inert], [aria-hidden="true"]'));
}

function canReceiveFocus(element) {
  return Boolean(element?.isConnected && !element.disabled
    && !element.closest?.('[hidden], [inert], [aria-hidden="true"]'));
}

export function restoreImageViewerFocus(opener, fallback, recordId) {
  const candidate = canReceiveFocus(opener) ? opener
    : typeof fallback === 'function' ? fallback(recordId) : fallback;
  if (canReceiveFocus(candidate)) candidate.focus({preventScroll: true});
  return canReceiveFocus(candidate) ? candidate : null;
}

function shouldCloseImageViewerForClick(target, ...protectedElements) {
  return !protectedElements.some(element => element
    && (element === target || element.contains?.(target)));
}

function sourceSignature(frame) {
  return imageFrameSourceKey(frame.record, frame.frameIndex, frame.image);
}

function identityMatches(left, right) {
  if (!left || !right) return false;
  return left.frameIndex === right.frameIndex && left.batchKey === right.batchKey;
}

function selectedSlot(record, frameIndex) {
  const slot = Array.isArray(record.imageIndices) ? record.imageIndices.indexOf(frameIndex) : frameIndex;
  return slot >= 0 && slot < record.images.length ? slot : -1;
}

function makeButton(doc, className, label, glyph) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('aria-label', t(label));
  button.innerHTML = icon(glyph);
  return button;
}

function viewerElement(doc, tagName, part) {
  const element = doc.createElement(tagName);
  element.className = 'image-viewer-' + part;
  return element;
}

function placeViewerElement(element, {left, top, width, height}) {
  element.style.left = left + 'px';
  element.style.top = top + 'px';
  element.style.width = width + 'px';
  element.style.height = height + 'px';
}

export function createImageViewer({
  document: doc = globalThis.document,
  cloud,
  ratingForImage,
  onRateImage,
  onDeleteRecord,
  onShareImage,
  closeShareImage,
  canDeleteRecord = () => true,
  canRate = () => true,
  focusFallback,
  onClose,
  isUploading = () => false,
  mountDeck: mountDeckView = mountImageDeck,
} = {}) {
  if (!doc?.createElement) throw new TypeError('Image viewer requires a document.');

  let dialog;
  let title;
  let closeButton;
  let previousButton;
  let nextButton;
  let stageRegion;
  let visual;
  let topRow;
  let syncMark;
  let position;
  let original;
  let bottomRow;
  let copyButton;
  let copyStatus;
  let copyState;
  let copyReset;
  let shareButton;
  let rating;
  let feedback;
  let download;
  let details;
  let detailsTitle;
  let detailsList;
  let progress;
  let downloadActions;
  let deleteButton;
  let pendingDeleteRecord;
  let side;
  let sheet;
  let prompt;
  let promptTitle;
  let promptText;
  let note;
  let deck;
  let order = [];
  let currentIndex = -1;
  let opener;
  let openerRecordId;
  const shareOwner = Symbol('image-viewer-share');
  let draggedPointer;
  const touches = new Map();
  let pinch = null;
  let imageClickCandidate = false;
  let suppressClick = false;
  let clickCandidateTimer;
  let zoom = {scale: 1, x: 0, y: 0};
  let fittedImage = {width: 0, height: 0};
  let legacyPreviewSize;
  const animations = new Set();
  const retiringDecks = new Set();

  function currentFrame() {
    return order[currentIndex] ?? null;
  }

  function activeImage() {
    return deck?.stage.querySelector('.image-deck-card[data-position="front"] img') ?? null;
  }

  function pictureSize(frame, image) {
    if (!frame) return {};
    const original = imageViewerOriginalSize(frame, image, deck?.isShowingOriginal?.());
    if (original) return original;
    if (legacyPreviewSize) return legacyPreviewSize;
    const preview = imageViewerPreviewSize(image);
    // Rounding during rendition creation can give the thumbnail and preview slightly different ratios.
    if (image?.currentSrc === image?.src) legacyPreviewSize = preview;
    return preview ?? {};
  }

  function viewportSize() {
    return {
      width: doc.documentElement?.clientWidth || doc.defaultView?.innerWidth || 0,
      height: doc.documentElement?.clientHeight || doc.defaultView?.innerHeight || 0,
    };
  }

  function handleViewportResize() {
    const image = activeImage();
    const {width: pictureWidth, height: pictureHeight} = pictureSize(currentFrame(), image);
    const {width, height} = viewportSize();
    const rem = Number.parseFloat(doc.defaultView?.getComputedStyle?.(doc.documentElement)?.fontSize) || 16;
    if (doc.defaultView?.matchMedia?.(COMPACT_QUERY).matches) {
      // The stylesheet places everything but the picture.
      for (const element of [topRow, bottomRow, details, side, download]) {
        for (const property of ['left', 'top', 'width', 'height']) element.style[property] = '';
      }
      const area = stageRegion.getBoundingClientRect();
      fittedImage = imageViewerCompactPicture(pictureWidth, pictureHeight, area.width, area.height, rem);
    } else {
      const layout = imageViewerLayout(pictureWidth, pictureHeight, width, height, rem);
      fittedImage = layout.picture;
      placeViewerElement(topRow, layout.top);
      placeViewerElement(bottomRow, layout.bottom);
      placeViewerElement(details, layout.details);
      placeViewerElement(side, layout.note);
      placeViewerElement(download, layout.download);
    }
    if (image) {
      image.style.width = fittedImage.width + 'px';
      image.style.height = fittedImage.height + 'px';
    }
    applyImageTransform();
  }

  function applyImageTransform() {
    const image = activeImage();
    if (!image) return;
    const {width, height} = fittedImage;
    zoom = {
      ...zoom,
      x: clampImageViewerPan(zoom.x, width * zoom.scale, width),
      y: clampImageViewerPan(zoom.y, height * zoom.scale, height),
    };
    image.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
    visual.classList.toggle('is-zoomed', zoom.scale > 1);
  }

  function renderDetails() {
    const frame = currentFrame();
    if (!frame) return;
    const size = imageViewerOriginalSize(frame, activeImage(), deck?.isShowingOriginal?.());
    const fields = imageViewerDetailFields(frame.record, size);
    detailsList.replaceChildren(...fields.flatMap(({label, value, description}) => {
      const term = doc.createElement('dt');
      const item = doc.createElement('dd');
      term.textContent = label;
      item.textContent = value;
      if (description) {
        item.title = description;
        item.setAttribute('aria-description', description);
      }
      return [term, item];
    }));
  }

  function renderPrompt() {
    const frame = currentFrame();
    const text = frame?.record.prompt;
    if (typeof text !== 'string' || !text.trim()) {
      if (prompt?.contains(doc.activeElement)) title.focus({preventScroll: true});
      if (prompt) prompt.remove();
      prompt = undefined;
      promptTitle = undefined;
      promptText = undefined;
      copyButton = undefined;
      copyStatus = undefined;
      if (shareButton && !shareButton.hidden && downloadActions && shareButton.parentNode !== downloadActions) {
        downloadActions.append(shareButton);
      }
      side.classList.remove('has-prompt');
      return;
    }

    if (!prompt) {
      prompt = viewerElement(doc, 'div', 'prompt');
      const heading = viewerElement(doc, 'div', 'prompt-heading');
      promptTitle = viewerElement(doc, 'h3', 'prompt-title');
      promptTitle.classList.add('image-viewer-details-title');
      copyButton = viewerElement(doc, 'button', 'prompt-copy');
      copyButton.classList.add('icon-btn', 'sm');
      copyButton.type = 'button';
      const copyIcon = viewerElement(doc, 'span', 'prompt-copy-icon');
      copyIcon.classList.add('copy-icon');
      copyIcon.innerHTML = glyph('copy');
      copyButton.append(copyIcon);
      copyStatus = viewerElement(doc, 'span', 'prompt-copy-status');
      copyStatus.setAttribute('role', 'status');
      copyStatus.setAttribute('aria-live', 'polite');
      promptText = viewerElement(doc, 'div', 'prompt-text');
      heading.append(promptTitle, copyButton, copyStatus);
      prompt.append(heading, promptText);
      side.insertBefore(prompt, note);
      side.classList.add('has-prompt');
      copyButton.addEventListener('click', copyStoredPrompt);
    }

    promptTitle.textContent = t('提示词', {n: 1});
    if (promptText.textContent !== text) promptText.textContent = text;
    promptText.lang = frame.record.language === 'en' || frame.record.language === 'ja'
      ? frame.record.language : 'zh-CN';
    const heading = copyButton?.parentNode;
    if (shareButton && !shareButton.hidden && heading && shareButton.parentNode !== heading) {
      heading.insertBefore(shareButton, copyStatus);
    }
  }

  function refreshSyncState() {
    const frame = currentFrame();
    if (!dialog || !frame) return;
    const state = imageViewerSyncState(frame.record, frame.frameIndex, isUploading(frame.record));
    if (syncMark.dataset.syncState !== state) {
      syncMark.dataset.syncState = state;
      syncMark.innerHTML = icon(state === 'local' ? 'cloudOff' : 'cloud');
    }
    syncMark.title = t(syncLabels[state]);
    syncMark.setAttribute('aria-label', syncMark.title);
  }

  function updateCopyLabel() {
    if (!copyButton || !copyStatus) return;
    const label = t('复制提示词');
    copyButton.setAttribute('aria-label', label);
    copyButton.title = label;
    copyButton.classList.toggle('is-done', copyState === '已复制');
    copyStatus.textContent = copyState ? t(copyState) : '';
  }

  function resetCopyState() {
    clearTimeout(copyReset);
    copyState = undefined;
    updateCopyLabel();
  }

  function shareCurrentImage() {
    const frame = currentFrame();
    if (!frame || !onShareImage) return;
    const record = frame.record;
    const frameIndex = frame.frameIndex;
    const retainedOriginal = deck?.getLoadedOriginal?.(frameIndex);
    const size = imageViewerOriginalSize(frame, activeImage(), deck?.isShowingOriginal?.());
    onShareImage({
      record,
      frameIndex,
      owner: shareOwner,
      imageSize: hasImageSize(size) ? `${size.width}x${size.height}` : undefined,
      getImage: () => getImageShareFile(record, frameIndex, retainedOriginal),
    });
  }

  async function copyStoredPrompt() {
    const frame = currentFrame();
    if (!frame?.record.prompt) return;
    const openedDialog = dialog;
    let result;
    try {
      await (doc.defaultView?.navigator ?? globalThis.navigator).clipboard.writeText(frame.record.prompt);
      result = '已复制';
    } catch {
      result = '复制失败';
    }
    if (dialog !== openedDialog || !dialog.open || currentFrame()?.key !== frame.key) return;
    clearTimeout(copyReset);
    copyState = result;
    updateCopyLabel();
    copyReset = setTimeout(resetCopyState, 1600);
  }

  function requestDeleteRecord() {
    const frame = currentFrame();
    if (!frame || !onDeleteRecord || !canDeleteRecord(frame.record)) return;
    const openedDialog = dialog;
    pendingDeleteRecord = frame;
    deleteButton.disabled = true;
    const finish = () => {
      if (pendingDeleteRecord === frame) pendingDeleteRecord = undefined;
      if (dialog === openedDialog) deleteButton.disabled = false;
    };
    let result;
    try {
      result = onDeleteRecord({record: frame.record, opener: deleteButton});
    } catch (error) {
      finish();
      throw error;
    }
    if (!result || typeof result.then !== 'function') {
      if (result === true && dialog === openedDialog && openedDialog.open) close();
      finish();
      return result;
    }
    return Promise.resolve(result).then(deleted => {
      if (deleted && dialog === openedDialog && openedDialog.open) close();
      return deleted;
    }).finally(finish);
  }

  function updatePosition() {
    const frame = currentFrame();
    if (!frame) return;
    const seed = frame.record.castNo ?? frame.record.seed;
    const positionParams = {n: currentIndex + 1, total: order.length};
    const positionLabel = t('第 {n} / {total} 张', positionParams);
    title.textContent = (seed == null ? t('角色图预览') : t('Nº {seed}', {seed})) + ' · ' + positionLabel;
    position.textContent = t('{n} / {total}', positionParams);
    const deleteAvailable = Boolean(onDeleteRecord && canDeleteRecord(frame.record));
    deleteButton.hidden = !deleteAvailable;
    deleteButton.textContent = t('删除');
    deleteButton.setAttribute('aria-label', t('删除'));
    if (!deleteAvailable && doc.activeElement === deleteButton) title.focus({preventScroll: true});
    previousButton.hidden = nextButton.hidden = order.length <= 1;
    if (previousButton.hidden && [previousButton, nextButton].includes(doc.activeElement)) {
      title.focus({preventScroll: true});
    }
    refreshSyncState();
    renderDetails();
    renderPrompt();
    updateCopyLabel();
  }

  function disposeDeck() {
    deck?.dispose();
    deck = undefined;
    legacyPreviewSize = undefined;
  }

  function retireDeckForTransition() {
    if (!deck) return null;
    const retired = deck;
    retired.element.hidden = true;
    deck = undefined;
    retiringDecks.add(retired);
    return retired;
  }

  function disposeRetiredDeck(retired) {
    if (!retired || !retiringDecks.delete(retired)) return;
    retired.dispose();
  }

  function clearTransitions() {
    for (const item of animations) {
      item.animation.cancel();
      if (item.element.classList.contains('image-viewer-exit')) item.element.remove();
    }
    animations.clear();
    for (const retired of retiringDecks) retired.dispose();
    retiringDecks.clear();
  }

  function installDeck(frame) {
    disposeDeck();
    zoom = {scale: 1, x: 0, y: 0};
    rating.replaceChildren();
    deck = mountDeckView(visual, frame.record, {
      initialIndex: selectedSlot(frame.record, frame.frameIndex),
      cloud,
      ratingContainer: rating,
      viewerControls: {original, download: downloadActions, feedback, note, progress},
      ratingForImage,
      onRateImage,
      canRate,
    });
    deck.stage.classList.add('image-viewer-deck-stage');
    deck.element.classList.add('image-viewer-deck');
  }

  function prepareDialog() {
    if (dialog) return;
    prompt = undefined;
    promptTitle = undefined;
    promptText = undefined;
    copyButton = undefined;
    copyStatus = undefined;
    dialog = doc.createElement('dialog');
    dialog.className = 'image-viewer';
    dialog.setAttribute('aria-labelledby', 'imageViewerTitle');
    dialog.setAttribute('aria-modal', 'true');

    const shell = viewerElement(doc, 'div', 'shell');
    title = viewerElement(doc, 'h2', 'title');
    title.id = 'imageViewerTitle';
    title.tabIndex = -1;
    closeButton = makeButton(doc, 'image-viewer-close', '关闭预览', 'x');
    stageRegion = viewerElement(doc, 'section', 'stage');
    stageRegion.setAttribute('aria-label', t('角色图预览'));
    visual = viewerElement(doc, 'div', 'visual');
    stageRegion.append(visual);
    previousButton = makeButton(doc, 'image-viewer-step is-previous', '上一张', 'left');
    nextButton = makeButton(doc, 'image-viewer-step is-next', '下一张', 'right');

    topRow = viewerElement(doc, 'div', 'top');
    syncMark = viewerElement(doc, 'span', 'sync');
    syncMark.setAttribute('role', 'img');
    position = viewerElement(doc, 'span', 'position');
    position.setAttribute('aria-live', 'polite');
    original = viewerElement(doc, 'div', 'original');
    topRow.append(syncMark, position, original);

    bottomRow = viewerElement(doc, 'div', 'bottom');
    const ratingLine = viewerElement(doc, 'div', 'rating-line');
    rating = viewerElement(doc, 'div', 'rating');
    ratingLine.append(rating);
    feedback = viewerElement(doc, 'div', 'feedback');
    bottomRow.append(ratingLine, feedback);
    download = viewerElement(doc, 'div', 'download');
    downloadActions = viewerElement(doc, 'div', 'download-actions');
    shareButton = doc.createElement('button');
    shareButton.type = 'button';
    shareButton.className = 'image-viewer-download-action pill sm secondary image-viewer-share';
    shareButton.textContent = t('分享');
    shareButton.setAttribute('aria-label', t('分享'));
    shareButton.title = t('分享');
    shareButton.hidden = !onShareImage;
    shareButton.addEventListener('click', shareCurrentImage);
    if (!shareButton.hidden) downloadActions.append(shareButton);
    deleteButton = doc.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'pill sm secondary image-viewer-delete-action';
    deleteButton.textContent = t('删除');
    deleteButton.setAttribute('aria-label', t('删除'));
    deleteButton.hidden = true;
    download.append(downloadActions, deleteButton);

    details = viewerElement(doc, 'section', 'details');
    details.setAttribute('aria-labelledby', 'imageViewerDetailsTitle');
    const detailsBody = viewerElement(doc, 'div', 'details-body');
    detailsTitle = viewerElement(doc, 'h3', 'details-title');
    detailsTitle.id = 'imageViewerDetailsTitle';
    detailsTitle.textContent = t('图像信息');
    detailsList = viewerElement(doc, 'dl', 'details-list');
    progress = viewerElement(doc, 'div', 'progress');
    detailsBody.append(detailsTitle, detailsList, progress);
    details.append(detailsBody);
    side = viewerElement(doc, 'div', 'side');
    note = viewerElement(doc, 'div', 'note');
    note.hidden = true;
    side.append(note);
    // One scroller for the compact layout; on wide windows it has no box of its own.
    sheet = viewerElement(doc, 'div', 'sheet');
    sheet.append(details, side, bottomRow, download);

    shell.append(title, stageRegion, topRow, sheet, previousButton, nextButton, closeButton);
    dialog.append(shell);

    closeButton.addEventListener('click', close);
    deleteButton.addEventListener('click', requestDeleteRecord);
    previousButton.addEventListener('click', () => step(-1));
    nextButton.addEventListener('click', () => step(1));
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      close();
    });
    dialog.addEventListener('click', handleDialogClick);
    dialog.addEventListener('keydown', handleKeydown);
    doc.defaultView?.addEventListener('resize', handleViewportResize);
    visual.addEventListener('load', handleImageLoad, true);
    visual.addEventListener('click', handleImageClick);
    visual.addEventListener('pointerdown', handlePointerDown);
    visual.addEventListener('pointermove', handlePointerMove);
    visual.addEventListener('pointerup', handlePointerUp);
    visual.addEventListener('pointercancel', handlePointerCancel);
    visual.addEventListener('wheel', handleWheel, {passive: false});
  }

  function handleDialogClick(event) {
    if (shouldCloseImageViewerForClick(event.target, activeImage(), topRow, sheet, closeButton,
      previousButton, nextButton)) close();
  }

  function handleImageLoad(event) {
    if (event.target !== activeImage()) return;
    zoom = {scale: 1, x: 0, y: 0};
    handleViewportResize();
    renderDetails();
  }

  function pointerPoint(event) {
    const rect = visual.getBoundingClientRect();
    return {x: event.clientX - rect.left - fittedImage.left, y: event.clientY - rect.top - fittedImage.top};
  }

  function applyZoomAt(nextScale, point) {
    if (!fittedImage.width || !fittedImage.height) return;
    zoom = zoomImageViewerAt(zoom, nextScale, point, fittedImage, fittedImage);
    applyImageTransform();
  }

  function resetZoom() {
    zoom = {scale: 1, x: 0, y: 0};
    applyImageTransform();
  }

  function handleImageClick(event) {
    if (suppressClick) {
      suppressClick = false;
      imageClickCandidate = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.target !== activeImage() && !imageClickCandidate) return;
    imageClickCandidate = false;
    event.preventDefault();
    event.stopPropagation();
    if (zoom.scale > 1) {
      resetZoom();
      return;
    }
    const image = activeImage();
    if (!image?.naturalWidth || !image?.naturalHeight || !fittedImage.width || !fittedImage.height) return;
    const scale = imageViewerPixelScale(image.naturalWidth, image.naturalHeight,
      fittedImage.width, fittedImage.height);
    applyZoomAt(scale, pointerPoint(event));
  }

  function pinchPoint() {
    const [first, second] = [...touches.values()];
    const rect = visual.getBoundingClientRect();
    return {
      distance: Math.hypot(first.x - second.x, first.y - second.y),
      x: (first.x + second.x) / 2 - rect.left - fittedImage.left,
      y: (first.y + second.y) / 2 - rect.top - fittedImage.top,
    };
  }

  function releaseClickSoon() {
    clearTimeout(clickCandidateTimer);
    clickCandidateTimer = setTimeout(() => {
      imageClickCandidate = false;
      suppressClick = false;
    }, 0);
  }

  function handlePointerDown(event) {
    if (event.target !== activeImage()) return;
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, {x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY});
      if (touches.size === 2) {
        pinch = {distance: pinchPoint().distance, scale: zoom.scale};
        draggedPointer = null;
        visual.classList.remove('is-dragging');
        event.preventDefault();
        return;
      }
    }
    if (zoom.scale <= 1 || !event.isPrimary || event.button !== 0) return;
    draggedPointer = {id: event.pointerId, x: event.clientX, y: event.clientY, zoomX: zoom.x, zoomY: zoom.y};
    imageClickCandidate = true;
    event.target.setPointerCapture(event.pointerId);
    visual.classList.add('is-dragging');
    event.preventDefault();
  }

  function handlePointerMove(event) {
    const touch = touches.get(event.pointerId);
    if (touch) {
      touch.x = event.clientX;
      touch.y = event.clientY;
    }
    if (pinch) {
      if (touches.size === 2) {
        const {distance, x, y} = pinchPoint();
        applyZoomAt(imageViewerPinchScale(pinch.scale, pinch.distance, distance), {x, y});
      }
      return;
    }
    if (draggedPointer?.id !== event.pointerId) return;
    zoom = panImageViewer({scale: zoom.scale, x: draggedPointer.zoomX, y: draggedPointer.zoomY}, {
      x: event.clientX - draggedPointer.x,
      y: event.clientY - draggedPointer.y,
    }, fittedImage, fittedImage);
    applyImageTransform();
  }

  function handlePointerUp(event) {
    const touch = touches.get(event.pointerId);
    touches.delete(event.pointerId);
    if (pinch) {
      // The pinch ends when the last finger lifts; neither finger taps or swipes.
      if (!touches.size) {
        pinch = null;
        suppressClick = true;
        releaseClickSoon();
      }
      return;
    }
    if (touch && zoom.scale <= 1) {
      const direction = imageViewerSwipeStep(event.clientX - touch.startX, event.clientY - touch.startY);
      if (direction) {
        suppressClick = true;
        releaseClickSoon();
        step(direction);
      }
      return;
    }
    if (draggedPointer?.id !== event.pointerId) return;
    const dx = event.clientX - draggedPointer.x;
    const dy = event.clientY - draggedPointer.y;
    suppressClick = Math.hypot(dx, dy) > 3;
    draggedPointer = null;
    visual.classList.remove('is-dragging');
    releaseClickSoon();
  }

  function handlePointerCancel(event) {
    touches.delete(event?.pointerId);
    if (!touches.size) pinch = null;
    draggedPointer = null;
    visual.classList.remove('is-dragging');
    clearTimeout(clickCandidateTimer);
    clickCandidateTimer = undefined;
    imageClickCandidate = false;
    suppressClick = false;
  }

  function handleWheel(event) {
    if (event.target !== activeImage() || !event.deltaY) return;
    event.preventDefault();
    applyZoomAt(imageViewerWheelScale(zoom.scale, event.deltaY), pointerPoint(event));
  }

  function handleKeydown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === 'Tab') {
      const focusable = focusableWithin(dialog);
      if (!focusable.length) {
        event.preventDefault();
        title.focus({preventScroll: true});
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1);
      const activeIndex = focusable.indexOf(doc.activeElement);
      if (activeIndex < 0) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({preventScroll: true});
      } else if (event.shiftKey && activeIndex === 0) {
        event.preventDefault();
        last.focus({preventScroll: true});
      } else if (!event.shiftKey && activeIndex === focusable.length - 1) {
        event.preventDefault();
        first.focus({preventScroll: true});
      }
      return;
    }
    if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      if (zoom.scale > 1) {
        zoom = panImageViewer(zoom, {x: event.key === 'ArrowLeft' ? 56 : -56, y: 0}, fittedImage, fittedImage);
        applyImageTransform();
      } else step(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (zoom.scale > 1 && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      zoom = panImageViewer(zoom, {x: 0, y: event.key === 'ArrowUp' ? 56 : -56}, fittedImage, fittedImage);
      applyImageTransform();
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      applyZoomAt(Math.max(zoom.scale, Math.min(maximumWheelScale, zoom.scale * wheelStep)), {
        x: fittedImage.width / 2, y: fittedImage.height / 2,
      });
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      applyZoomAt(Math.max(1, zoom.scale / wheelStep), {
        x: fittedImage.width / 2, y: fittedImage.height / 2,
      });
    } else if (event.key === '0') {
      event.preventDefault();
      resetZoom();
    }
  }

  function cloneExitCard(previousCard) {
    if (!previousCard || globalThis.matchMedia?.(reducedMotionQuery).matches
        || typeof previousCard.animate !== 'function') return null;
    const oldCard = previousCard.cloneNode(true);
    oldCard.hidden = false;
    oldCard.inert = true;
    oldCard.dataset.position = 'front';
    oldCard.setAttribute('aria-hidden', 'true');
    oldCard.classList.add('image-viewer-exit');
    visual.append(oldCard);
    return oldCard;
  }

  function animateStep(oldCard, direction, retiredDeck) {
    if (!oldCard) return;
    const outgoing = oldCard.animate([
      {transform: 'translateX(0)', opacity: 1},
      {transform: `translateX(${-direction * 24}px)`, opacity: 0},
    ], {duration: 280, easing: 'cubic-bezier(.2,.7,.1,1)'});
    animations.add({animation: outgoing, element: oldCard});
    const finished = [outgoing.finished.catch(() => {})];
    const incoming = deck.stage.querySelector('.image-deck-card[data-position="front"]');
    if (incoming?.animate) {
      const animation = incoming.animate([
        {transform: `translateX(${direction * 24}px)`, opacity: 0},
        {transform: 'translateX(0)', opacity: 1},
      ], {duration: 280, easing: 'cubic-bezier(.2,.7,.1,1)'});
      animations.add({animation, element: incoming});
      finished.push(animation.finished.catch(() => {}));
    }
    Promise.all(finished).finally(() => {
      oldCard.remove();
      disposeRetiredDeck(retiredDeck);
      for (const item of animations) {
        if (item.element === oldCard || item.animation === outgoing || item.element === incoming) animations.delete(item);
      }
    });
  }

  function step(direction) {
    if (!dialog?.open) return false;
    const nextIndex = stepImageViewerIndex(currentIndex, direction, order.length);
    if (nextIndex === currentIndex || nextIndex < 0) return false;
    showFrame(nextIndex, direction, true);
    return true;
  }

  function showFrame(index, direction = 0, animate = false, previousOverride) {
    const next = order[index];
    if (!next) return false;
    const previous = previousOverride ?? currentFrame();
    const sameFrame = identityMatches(previous, next);
    const sourceChanged = previous && sourceSignature(previous) !== sourceSignature(next);
    if (!sameFrame || sourceChanged) {
      clearTransitions();
      legacyPreviewSize = undefined;
    }
    const sameBatch = previous?.batchKey === next.batchKey && deck;
    const oldCard = animate && deck
      ? deck.stage.querySelector('.image-deck-card[data-position="front"]') : null;
    const outgoingCard = cloneExitCard(oldCard);
    if (!sameFrame) handlePointerCancel();
    let retiredDeck;
    if (sameBatch) {
      if (previous.record !== next.record) deck.updateRecord(next.record);
      if (!deck.selectFrame(next.frameIndex)) return false;
      if (sourceChanged) zoom = {scale: 1, x: 0, y: 0};
    } else {
      if (outgoingCard) retiredDeck = retireDeckForTransition();
      installDeck(next);
    }
    currentIndex = index;
    if (!sameFrame || previous?.record.prompt !== next.record.prompt) resetCopyState();
    updatePosition();
    handleViewportResize();
    if (animate && outgoingCard) animateStep(outgoingCard, direction, retiredDeck);
    else disposeRetiredDeck(retiredDeck);
    return true;
  }

  function findStartIndex(record, frameIndex) {
    const sameRecord = order.filter(frame => record?.id !== undefined && record?.id !== null
      ? String(frame.record.id ?? '') === String(record.id) : frame.record === record);
    if (!sameRecord.length) return 0;
    const chosen = sameRecord.find(frame => frame.frameIndex === frameIndex);
    return order.indexOf(chosen ?? sameRecord[0]);
  }

  function open({frames = [], record, frameIndex, opener: source} = {}) {
    order = buildImageViewerOrder(frames);
    if (!order.length) return false;
    opener = source ?? doc.activeElement;
    openerRecordId = record?.id;
    prepareDialog();
    if (!dialog.isConnected) doc.body.append(dialog);
    currentIndex = findStartIndex(record, frameIndex);
    showFrame(currentIndex);
    if (!dialog.open) dialog.showModal();
    title.focus({preventScroll: true});
    return true;
  }

  function update(frames = []) {
    if (!dialog?.open) {
      order = buildImageViewerOrder(frames);
      return;
    }
    const previous = currentFrame();
    const oldIndex = currentIndex;
    const nextOrder = buildImageViewerOrder(frames);
    if (!nextOrder.length) {
      order = [];
      close();
      return;
    }
    let nextIndex = previous ? nextOrder.findIndex(frame => identityMatches(frame, previous)) : -1;
    if (nextIndex < 0 && previous && pendingDeleteRecord
        && previous.batchKey === pendingDeleteRecord.batchKey
        && !nextOrder.some(frame => frame.batchKey === pendingDeleteRecord.batchKey)) {
      close();
      return;
    }
    if (nextIndex < 0) nextIndex = Math.min(oldIndex, nextOrder.length - 1);
    order = nextOrder;
    showFrame(nextIndex, 0, false, previous);
  }

  function closeDeletedRecords(ids) {
    const frame = currentFrame();
    if (!dialog?.open || !frame) return false;
    const values = ids instanceof Set ? [...ids] : Array.isArray(ids) ? ids : [ids];
    const recordId = String(frame.record.id ?? '');
    if (!recordId || !values.some(id => id !== undefined && id !== null && String(id) === recordId)) return false;
    return close();
  }

  function close() {
    if (!dialog) return false;
    const recordId = openerRecordId;
    closeShareImage?.(shareOwner);
    clearTransitions();
    handlePointerCancel();
    clearTimeout(copyReset);
    copyState = undefined;
    disposeDeck();
    if (dialog.open) dialog.close();
    doc.defaultView?.removeEventListener('resize', handleViewportResize);
    dialog.remove();
    dialog = undefined;
    pendingDeleteRecord = undefined;
    currentIndex = -1;
    order = [];
    const restoreTo = opener;
    opener = undefined;
    openerRecordId = undefined;
    restoreImageViewerFocus(restoreTo, focusFallback, recordId);
    onClose?.();
    return true;
  }

  function refreshLanguage() {
    if (!dialog) return;
    closeButton.setAttribute('aria-label', t('关闭预览'));
    previousButton.setAttribute('aria-label', t('上一张'));
    nextButton.setAttribute('aria-label', t('下一张'));
    stageRegion.setAttribute('aria-label', t('角色图预览'));
    detailsTitle.textContent = t('图像信息');
    if (shareButton) {
      shareButton.textContent = t('分享');
      shareButton.setAttribute('aria-label', t('分享'));
      shareButton.title = t('分享');
    }
    deck?.refreshLanguage();
    updatePosition();
  }

  return {
    open,
    update,
    closeDeletedRecords,
    close,
    refreshLanguage,
    refreshSyncState,
    get isOpen() { return Boolean(dialog?.open); },
  };
}
