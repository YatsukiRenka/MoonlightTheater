import {icon} from './icons.mjs';
import {lang, t} from './i18n.mjs';
import {money} from './image-usage.mjs';
import {imageFrameSourceKey, mountImageDeck} from './image-deck.mjs';

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const wheelStep = 1.15;
const maximumWheelScale = 4;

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
  return Math.max(0, Math.min(total - 1, index + direction));
}

export function clampImageViewerPan(offset, scaledSize, viewportSize) {
  const bound = Math.max(0, (scaledSize - viewportSize) / 2);
  return Math.max(-bound, Math.min(bound, offset));
}

export function imageViewerFitSize(naturalWidth, naturalHeight, viewportWidth, viewportHeight) {
  if (![naturalWidth, naturalHeight, viewportWidth, viewportHeight].every(Number.isFinite)
      || naturalWidth <= 0 || naturalHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return {width: 0, height: 0, scale: 0};
  }
  const scale = Math.min(1, viewportWidth / naturalWidth, viewportHeight / naturalHeight);
  return {width: naturalWidth * scale, height: naturalHeight * scale, scale};
}

export function imageViewerPrintDimensions(naturalWidth, naturalHeight, viewportWidth, viewportHeight, rootFontSize = 16) {
  if (![viewportWidth, viewportHeight, rootFontSize].every(Number.isFinite) || rootFontSize <= 0) {
    return {width: 0, imageWidth: 0, imageHeight: 0};
  }
  const sideMargin = rootFontSize * 8;
  const maxWidth = Math.max(0, Math.min(rootFontSize * 92, viewportWidth - sideMargin));
  const minWidth = Math.max(0, Math.min(rootFontSize * 34, viewportWidth - sideMargin));
  const fitted = imageViewerFitSize(naturalWidth, naturalHeight,
    Math.max(0, maxWidth - rootFontSize), Math.max(0, viewportHeight - rootFontSize * 13));
  return {
    width: Math.min(maxWidth, Math.max(minWidth, fitted.width + rootFontSize)),
    imageWidth: fitted.width,
    imageHeight: fitted.height,
  };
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

function imageMetrics(record, language) {
  const metrics = record.metrics;
  if (!metrics) return [];
  const values = [];
  if (Number.isFinite(metrics.elapsed)) {
    values.push(t('耗时', undefined, language) + ' '
      + t('{n} 秒', {n: (metrics.elapsed / 1000).toFixed(1)}, language));
  }
  if (metrics.tokens?.total != null) {
    const tokens = metrics.tokens.total.toLocaleString('zh-HK');
    values.push(t('Token 合计', undefined, language) + ' ' + tokens);
  }
  if (metrics.cost) {
    const cost = metrics.cost;
    const subtitle = t(cost?.source === 'reported' ? '接口返回'
      : cost?.upperBound ? '估算上限' : cost?.source === 'catalog' ? '接口目录估算' : '官方参考价估算',
    undefined, language);
    const extra = metrics.extraCharges && cost?.source !== 'reported'
      ? ' · ' + t('附加费用另计', undefined, language) : '';
    const value = cost ? money(cost.value, cost.currency) + ' · ' + subtitle + extra
      : t('暂无可用估算', undefined, language);
    values.push(t('费用', undefined, language) + ' ' + value);
  }
  return values;
}

export function imageViewerCaptionFields(record, dimensions = {}, language = lang) {
  const fields = [];
  const seed = record.castNo ?? record.seed;
  if (seed !== undefined && seed !== null && String(seed) !== '') fields.push(t('Nº {seed}', {seed}, language));
  if (record.model) fields.push(String(record.model));
  if (Number.isSafeInteger(dimensions.width) && dimensions.width > 0
      && Number.isSafeInteger(dimensions.height) && dimensions.height > 0) {
    fields.push(t('尺寸 {width} × {height} px', {width: dimensions.width, height: dimensions.height}, language));
  }
  if (Number.isFinite(record.time) && Math.abs(record.time) <= 8640000000000000) {
    const locale = language === 'en' ? 'en' : language === 'ja' ? 'ja-JP' : 'zh-CN';
    fields.push(t('时间', undefined, language) + ' ' + new Date(record.time).toLocaleString(locale));
  }
  if (record.metrics) fields.push(...imageMetrics(record, language));
  return fields;
}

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

export function shouldCloseImageViewerForClick(target, {print, closeButton, previousButton, nextButton}) {
  const protectedElements = [print, closeButton, previousButton, nextButton];
  return !protectedElements.some(element => element
    && (element === target || element.contains?.(target)));
}

export function createImageViewerImprint(doc) {
  const caption = doc.createElement('footer');
  caption.className = 'image-viewer-caption';

  const metadata = doc.createElement('div');
  metadata.className = 'image-viewer-meta';
  const position = doc.createElement('span');
  position.className = 'image-viewer-position';
  position.setAttribute('aria-live', 'polite');
  const firstRow = doc.createElement('div');
  firstRow.className = 'image-viewer-imprint-row image-viewer-imprint-primary';
  firstRow.append(metadata, position);

  const rating = doc.createElement('div');
  rating.className = 'image-viewer-rating-slot';
  const actions = doc.createElement('div');
  actions.className = 'image-viewer-actions';
  const secondRow = doc.createElement('div');
  secondRow.className = 'image-viewer-imprint-row image-viewer-imprint-secondary';
  secondRow.append(rating, actions);

  caption.append(firstRow, secondRow);
  return {caption, metadata, position, rating, actions};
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

export function createImageViewer({
  document: doc = globalThis.document,
  cloud,
  ratingForImage,
  onRateImage,
  canRate = () => true,
  focusFallback,
  mountDeck: mountDeckView = mountImageDeck,
} = {}) {
  if (!doc?.createElement) throw new TypeError('Image viewer requires a document.');

  let dialog;
  let title;
  let closeButton;
  let previousButton;
  let nextButton;
  let stageRegion;
  let print;
  let visual;
  let caption;
  let metadata;
  let position;
  let rating;
  let actions;
  let deck;
  let order = [];
  let currentIndex = -1;
  let opener;
  let openerRecordId;
  let imageObserver;
  let draggedPointer;
  let imageClickCandidate = false;
  let suppressClick = false;
  let clickCandidateTimer;
  let zoom = {scale: 1, x: 0, y: 0};
  let fittedImage = {width: 0, height: 0};
  const animations = new Set();
  const retiringDecks = new Set();

  function currentFrame() {
    return order[currentIndex] ?? null;
  }

  function activeImage() {
    return deck?.stage.querySelector('.image-deck-card[data-position="front"] img') ?? null;
  }

  function viewportSize() {
    return {width: visual?.clientWidth ?? 0, height: visual?.clientHeight ?? 0};
  }

  function handleViewportResize() {
    applyImageTransform();
  }

  function currentPrintDimensions(image) {
    const view = doc.defaultView;
    const rootFontSize = Number.parseFloat(view?.getComputedStyle?.(doc.documentElement)?.fontSize) || 16;
    const viewportWidth = view?.innerWidth ?? doc.documentElement?.clientWidth ?? 0;
    const viewportHeight = view?.innerHeight ?? doc.documentElement?.clientHeight ?? 0;
    return imageViewerPrintDimensions(image?.naturalWidth ?? 0, image?.naturalHeight ?? 0,
      viewportWidth, viewportHeight, rootFontSize);
  }

  function applyImageTransform() {
    const image = activeImage();
    if (!image) return;
    const layout = currentPrintDimensions(image);
    if (!layout.imageWidth || !layout.imageHeight) {
      fittedImage = {width: 0, height: 0};
      print.style.inlineSize = layout.width + 'px';
      image.style.width = '';
      image.style.height = '';
      image.style.transform = '';
      visual.classList.remove('is-zoomed');
      return;
    }
    fittedImage = {width: layout.imageWidth, height: layout.imageHeight};
    print.style.inlineSize = layout.width + 'px';
    visual.style.inlineSize = layout.imageWidth + 'px';
    visual.style.blockSize = layout.imageHeight + 'px';
    const viewport = viewportSize();
    const width = fittedImage.width;
    const height = fittedImage.height;
    image.style.width = width + 'px';
    image.style.height = height + 'px';
    image.style.maxWidth = 'none';
    image.style.maxHeight = 'none';
    image.style.objectFit = 'contain';
    image.style.transformOrigin = '50% 50%';
    zoom = {
      ...zoom,
      x: clampImageViewerPan(zoom.x, width * zoom.scale, viewport.width),
      y: clampImageViewerPan(zoom.y, height * zoom.scale, viewport.height),
    };
    image.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
    visual.classList.toggle('is-zoomed', zoom.scale > 1);
  }

  function renderMetadata() {
    if (!metadata) return;
    const frame = currentFrame();
    if (!frame) return;
    const image = activeImage();
    const fields = imageViewerCaptionFields(frame.record, {
      width: image?.naturalWidth,
      height: image?.naturalHeight,
    });
    metadata.replaceChildren(...fields.map(value => {
      const span = doc.createElement('span');
      span.textContent = value;
      return span;
    }));
  }

  function updatePosition() {
    const frame = currentFrame();
    if (!frame) return;
    const seed = frame.record.castNo ?? frame.record.seed ?? '';
    const positionParams = {n: currentIndex + 1, total: order.length};
    const positionLabel = t('第 {n} / {total} 张', positionParams);
    title.textContent = t('Nº {seed}', {seed}) + ' · ' + positionLabel;
    position.textContent = t('{n} / {total}', positionParams);
    previousButton.disabled = currentIndex <= 0;
    nextButton.disabled = currentIndex >= order.length - 1;
    renderMetadata();
  }

  function disposeDeck() {
    imageObserver?.disconnect();
    imageObserver = undefined;
    deck?.dispose();
    deck = undefined;
  }

  function retireDeckForTransition() {
    if (!deck) return null;
    const retired = deck;
    imageObserver?.disconnect();
    imageObserver = undefined;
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

  function observeImageSize() {
    imageObserver?.disconnect();
    imageObserver = undefined;
    if (typeof ResizeObserver === 'function' && visual) {
      imageObserver = new ResizeObserver(() => applyImageTransform());
      imageObserver.observe(visual);
    }
    applyImageTransform();
  }

  function installDeck(frame) {
    disposeDeck();
    zoom = {scale: 1, x: 0, y: 0};
    const ratingContainer = doc.createElement('div');
    ratingContainer.className = 'image-viewer-rating';
    rating.replaceChildren(ratingContainer);
    deck = mountDeckView(visual, frame.record, {
      preview: true,
      externalNavigation: true,
      initialIndex: selectedSlot(frame.record, frame.frameIndex),
      cloud,
      ratingContainer,
      ratingForImage,
      onRateImage,
      canRate,
    });
    deck.stage.classList.add('image-viewer-deck-stage');
    deck.element.classList.add('image-viewer-deck');
    actions.replaceChildren(deck.caption);
    observeImageSize();
  }

  function prepareDialog() {
    if (dialog) return;
    dialog = doc.createElement('dialog');
    dialog.className = 'image-viewer';
    dialog.setAttribute('aria-labelledby', 'imageViewerTitle');
    dialog.setAttribute('aria-modal', 'true');

    const shell = doc.createElement('div');
    shell.className = 'image-viewer-shell';
    title = doc.createElement('h2');
    title.className = 'image-viewer-title';
    title.id = 'imageViewerTitle';
    title.tabIndex = -1;
    closeButton = makeButton(doc, 'icon-btn image-viewer-close', '关闭预览', 'x');

    stageRegion = doc.createElement('section');
    stageRegion.className = 'image-viewer-stage';
    stageRegion.setAttribute('aria-label', t('角色图预览'));
    previousButton = makeButton(doc, 'icon-btn image-viewer-nav left', '上一张', 'left');
    print = doc.createElement('div');
    print.className = 'image-viewer-print';
    visual = doc.createElement('div');
    visual.className = 'image-viewer-visual';
    nextButton = makeButton(doc, 'icon-btn image-viewer-nav right', '下一张', 'right');
    stageRegion.append(previousButton, print, nextButton);

    ({caption, metadata, position, rating, actions} = createImageViewerImprint(doc));
    print.append(visual, caption);
    shell.append(title, stageRegion, closeButton);
    dialog.append(shell);

    closeButton.addEventListener('click', close);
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
    if (shouldCloseImageViewerForClick(event.target, {print, closeButton, previousButton, nextButton})) close();
  }

  function handleImageLoad(event) {
    if (event.target !== activeImage()) return;
    zoom = {scale: 1, x: 0, y: 0};
    applyImageTransform();
    renderMetadata();
  }

  function pointerPoint(event) {
    const rect = visual.getBoundingClientRect();
    return {x: event.clientX - rect.left, y: event.clientY - rect.top};
  }

  function applyZoomAt(nextScale, point) {
    const viewport = viewportSize();
    if (!fittedImage.width || !fittedImage.height || !viewport.width || !viewport.height) return;
    zoom = zoomImageViewerAt(zoom, nextScale, point, viewport, fittedImage);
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

  function handlePointerDown(event) {
    if (event.target !== activeImage() || zoom.scale <= 1 || !event.isPrimary || event.button !== 0) return;
    draggedPointer = {id: event.pointerId, x: event.clientX, y: event.clientY, zoomX: zoom.x, zoomY: zoom.y};
    imageClickCandidate = true;
    event.target.setPointerCapture(event.pointerId);
    visual.classList.add('is-dragging');
    event.preventDefault();
  }

  function handlePointerMove(event) {
    if (draggedPointer?.id !== event.pointerId) return;
    const viewport = viewportSize();
    zoom = panImageViewer({scale: zoom.scale, x: draggedPointer.zoomX, y: draggedPointer.zoomY}, {
      x: event.clientX - draggedPointer.x,
      y: event.clientY - draggedPointer.y,
    }, viewport, fittedImage);
    applyImageTransform();
  }

  function handlePointerUp(event) {
    if (draggedPointer?.id !== event.pointerId) return;
    const dx = event.clientX - draggedPointer.x;
    const dy = event.clientY - draggedPointer.y;
    suppressClick = Math.hypot(dx, dy) > 3;
    draggedPointer = null;
    visual.classList.remove('is-dragging');
    clearTimeout(clickCandidateTimer);
    clickCandidateTimer = setTimeout(() => {
      imageClickCandidate = false;
      suppressClick = false;
    }, 0);
  }

  function handlePointerCancel() {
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
        const viewport = viewportSize();
        zoom = panImageViewer(zoom, {x: event.key === 'ArrowLeft' ? 56 : -56, y: 0}, viewport, fittedImage);
        applyImageTransform();
      } else step(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (zoom.scale > 1 && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const viewport = viewportSize();
      zoom = panImageViewer(zoom, {x: 0, y: event.key === 'ArrowUp' ? 56 : -56}, viewport, fittedImage);
      applyImageTransform();
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      applyZoomAt(Math.max(zoom.scale, Math.min(maximumWheelScale, zoom.scale * wheelStep)), {
        x: viewportSize().width / 2, y: viewportSize().height / 2,
      });
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      applyZoomAt(Math.max(1, zoom.scale / wheelStep), {
        x: viewportSize().width / 2, y: viewportSize().height / 2,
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
    clearTransitions();
    const next = order[index];
    if (!next) return false;
    const previous = previousOverride ?? currentFrame();
    const sameBatch = previous?.batchKey === next.batchKey && deck;
    const oldCard = animate && deck
      ? deck.stage.querySelector('.image-deck-card[data-position="front"]') : null;
    const outgoingCard = cloneExitCard(oldCard);
    let retiredDeck;
    if (sameBatch) {
      const signature = sourceSignature(previous);
      deck.updateRecord(next.record);
      const slot = selectedSlot(next.record, next.frameIndex);
      if (slot < 0) return false;
      deck.select(slot);
      if (signature !== sourceSignature(next)) zoom = {scale: 1, x: 0, y: 0};
      applyImageTransform();
    } else {
      if (outgoingCard) retiredDeck = retireDeckForTransition();
      installDeck(next);
    }
    currentIndex = index;
    updatePosition();
    if (animate && outgoingCard) animateStep(outgoingCard, direction, retiredDeck);
    else disposeRetiredDeck(retiredDeck);
    if (!sameBatch) applyImageTransform();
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
    observeImageSize();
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
    if (nextIndex < 0) nextIndex = Math.min(oldIndex, nextOrder.length - 1);
    order = nextOrder;
    showFrame(nextIndex, 0, false, previous);
  }

  function close() {
    if (!dialog) return false;
    const recordId = openerRecordId;
    clearTransitions();
    clearTimeout(clickCandidateTimer);
    disposeDeck();
    if (dialog.open) dialog.close();
    doc.defaultView?.removeEventListener('resize', handleViewportResize);
    dialog.remove();
    dialog = undefined;
    currentIndex = -1;
    order = [];
    const restoreTo = opener;
    opener = undefined;
    openerRecordId = undefined;
    restoreImageViewerFocus(restoreTo, focusFallback, recordId);
    return true;
  }

  function refreshLanguage() {
    if (!dialog) return;
    closeButton.setAttribute('aria-label', t('关闭预览'));
    previousButton.setAttribute('aria-label', t('上一张'));
    nextButton.setAttribute('aria-label', t('下一张'));
    stageRegion.setAttribute('aria-label', t('角色图预览'));
    deck?.refreshLanguage();
    updatePosition();
  }

  return {
    open,
    update,
    close,
    refreshLanguage,
    get isOpen() { return Boolean(dialog?.open); },
  };
}
