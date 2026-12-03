import {imageFrameSourceKey} from './image-deck.mjs';
import {lang, t} from '../ui/i18n.mjs';

const visibleStackSize = 4;

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value instanceof Map) return [...value.values()];
  return [];
}

function asId(value) {
  return value === undefined || value === null || value === '' ? '' : String(value);
}

function getRecord(records, ...ids) {
  for (const id of ids) {
    const key = asId(id);
    if (!key) continue;
    const record = records instanceof Map ? records.get(id) ?? records.get(key) : records?.[key];
    if (record) return record;
  }
  return null;
}

function recordFrames(record) {
  if (!record || !Array.isArray(record.images)) return [];
  const indices = Array.isArray(record.imageIndices) && record.imageIndices.length === record.images.length
    ? record.imageIndices
    : record.images.map((_, index) => index);
  return record.images.map((image, index) => ({image, frameIndex: indices[index]}))
    .filter(frame => Number.isSafeInteger(frame.frameIndex) && frame.frameIndex >= 0 && frame.image)
    .sort((left, right) => left.frameIndex - right.frameIndex);
}

function recordTime(record) {
  const value = typeof record?.time === 'number' ? record.time : Date.parse(record?.time);
  return Number.isFinite(value) ? value : 0;
}

function jobTime(job) {
  const value = typeof job?.createdAt === 'number' ? job.createdAt : Date.parse(job?.createdAt);
  return Number.isFinite(value) ? value : 0;
}

function newestFirst(timeFor, idFor) {
  return (left, right) => timeFor(right) - timeFor(left)
    || idFor(left).localeCompare(idFor(right), 'en');
}

function mergeRecords(primary, fallback) {
  if (!primary) return fallback;
  if (!fallback) return primary;

  const frames = new Map();
  for (const frame of recordFrames(fallback)) frames.set(frame.frameIndex, frame.image);
  for (const frame of recordFrames(primary)) frames.set(frame.frameIndex, frame.image);
  const ordered = [...frames.entries()].sort(([left], [right]) => left - right);
  const primaryPartial = new Set(primary.partialIndices || []);
  const fallbackPartial = new Set(fallback.partialIndices || []);
  const partialIndices = ordered.flatMap(([index]) => primaryPartial.has(index) || fallbackPartial.has(index) ? [index] : []);
  return {
    ...fallback,
    ...primary,
    id: primary.id ?? fallback.id,
    images: ordered.map(([, image]) => image),
    imageIndices: ordered.map(([index]) => index),
    partialIndices,
    cloud: primary.cloud ?? fallback.cloud,
  };
}

function jobResultId(job) {
  return asId(job?.resultId ?? job?.id);
}

function sortHistory(history) {
  return [...history].sort(newestFirst(recordTime, record => asId(record?.id)));
}

function isCompleted(job) {
  return job?.status === 'completed';
}

/**
 * Build one ordered feed model. Active job cards precede History. Completed jobs
 * without a History row remain as temporary batch cards until the row arrives.
 */
export function buildImageFeedEntries({jobs = [], history = [], records = new Map(), seenHistoryIds = new Set()} = {}) {
  const jobList = asList(jobs);
  const historyList = asList(history);
  const seen = seenHistoryIds instanceof Set ? seenHistoryIds : new Set(seenHistoryIds || []);
  const historyById = new Map();
  for (const record of sortHistory(historyList)) {
    const id = asId(record?.id);
    if (id && !historyById.has(id)) historyById.set(id, record);
  }

  const activeJobs = jobList.filter(job => !isCompleted(job))
    .sort(newestFirst(jobTime, job => asId(job?.id)));
  const activeResultIds = new Set(activeJobs.map(jobResultId).filter(Boolean));
  const entries = [];

  for (const job of activeJobs) {
    const id = jobResultId(job);
    const stored = historyById.get(id);
    const live = getRecord(records, job.resultId, job.id);
    const record = mergeRecords(live, stored);
    entries.push({
      kind: 'job',
      key: `job:${asId(job.id)}`,
      id: asId(job.id),
      resultId: id,
      job,
      record,
    });
  }

  const completedFallbacks = [];
  const completedFallbackIds = new Set();
  for (const job of jobList) {
    if (!isCompleted(job)) continue;
    const id = jobResultId(job);
    if (!id || completedFallbackIds.has(id) || historyById.has(id) || activeResultIds.has(id) || seen.has(id)) continue;
    const record = getRecord(records, job.resultId, job.id);
    if (!record) continue;
    completedFallbackIds.add(id);
    completedFallbacks.push({job, record, id});
  }

  const batches = [];
  for (const record of historyById.values()) {
    const id = asId(record.id);
    if (!id || activeResultIds.has(id)) continue;
    const completedJob = jobList.find(job => isCompleted(job) && jobResultId(job) === id);
    const liveRecord = completedJob ? getRecord(records, completedJob.resultId, completedJob.id) : null;
    batches.push({
      kind: 'batch',
      key: `batch:${id}`,
      id,
      record: mergeRecords(liveRecord, record),
      job: completedJob || null,
      temporary: false,
    });
  }

  for (const {job, record, id} of completedFallbacks) {
    batches.push({
      kind: 'batch',
      key: `batch:${id}`,
      id,
      record,
      job,
      temporary: true,
    });
  }

  batches.sort(newestFirst(entry => recordTime(entry.record), entry => entry.id));
  return [...entries, ...batches];
}

/** Return frames in the exact order used by cards and the viewer. */
export function getFeedFrames(options = {}) {
  const entries = buildImageFeedEntries(options);
  const frames = [];
  for (const entry of entries) {
    if (!entry.record) continue;
    const partial = new Set(entry.record.partialIndices || []);
    const completed = entry.kind === 'job' && Array.isArray(entry.job?.frames)
      ? new Set(entry.job.frames.filter(frame => frame.status === 'completed').map(frame => frame.index))
      : null;
    for (const {image, frameIndex} of recordFrames(entry.record)) {
      if (partial.has(frameIndex) || (completed && !completed.has(frameIndex))) continue;
      frames.push({
        key: JSON.stringify([entry.id, frameIndex]),
        record: entry.record,
        frameIndex,
        image,
      });
    }
  }
  return frames;
}

/** Describe the visible front and fan for a batch card. */
export function imageFeedStackModel(images, imageIndices) {
  const indices = Array.isArray(imageIndices) && imageIndices.length === images.length
    ? imageIndices
    : images.map((_, index) => index);
  const visible = images.slice(0, visibleStackSize).map((image, index) => ({
    image,
    frameIndex: indices[index],
    position: index,
  }));
  return {
    visible,
    total: images.length,
    count: images.length > visibleStackSize ? images.length : null,
  };
}

export function imageFeedColumnLayout(heights, columnCount) {
  const columns = Number.isFinite(columnCount) ? Math.max(1, Math.floor(columnCount)) : 1;
  const bottoms = Array(columns).fill(0);
  const placements = heights.map(height => {
    let column = 0;
    for (let candidate = 1; candidate < columns; candidate++) {
      if (bottoms[candidate] < bottoms[column]) column = candidate;
    }
    const blockSize = Number.isFinite(height) ? Math.max(0, height) : 0;
    const top = bottoms[column];
    bottoms[column] = top + blockSize;
    return {column, top, blockSize};
  });
  return {placements, blockSize: Math.max(0, ...bottoms)};
}

/**
 * Keep unchanged image nodes and URLs across feed updates. `adoptedFrames` is
 * used when a live job card becomes a History batch card.
 */
export function reconcileImageFeedFrames(record, mountedFrames = new Map(), {
  adoptedFrames = new Map(),
  createImage = () => document.createElement('img'),
  createObjectURL = image => URL.createObjectURL(image),
  revokeObjectURL = url => URL.revokeObjectURL(url),
} = {}) {
  const framesForRecord = recordFrames(record);
  const model = imageFeedStackModel(framesForRecord.map(frame => frame.image), framesForRecord.map(frame => frame.frameIndex));
  const frameList = model.visible;
  const next = new Map();
  const used = new Set();
  const revoked = new Set();
  const revoke = frame => {
    if (!frame?.url || revoked.has(frame.url)) return;
    revoked.add(frame.url);
    revokeObjectURL(frame.url);
  };

  for (const frame of frameList) {
    const source = imageFrameSourceKey(record, frame.frameIndex, frame.image);
    const previous = mountedFrames.get(frame.frameIndex);
    const transfer = adoptedFrames.get(frame.frameIndex);
    const candidate = previous || transfer;
    const candidateSource = candidate?.source ?? candidate?.sourceKey;
    if (candidate && candidateSource === source) {
      next.set(frame.frameIndex, candidate);
      used.add(candidate);
      continue;
    }

    revoke(candidate);
    const image = createImage();
    const url = createObjectURL(frame.image);
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.draggable = false;
    image.src = url;
    const mounted = {source, blob: frame.image, url, img: image};
    next.set(frame.frameIndex, mounted);
    used.add(mounted);
  }

  for (const frame of mountedFrames.values()) {
    if (!used.has(frame)) revoke(frame);
  }
  for (const frame of adoptedFrames.values()) {
    if (!used.has(frame)) revoke(frame);
  }

  return next;
}

function dateForRecord(record) {
  const date = new Date(record?.time);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function imageFeedTileAccessibleName(record, language) {
  const date = dateForRecord(record);
  const currentLanguage = language || lang;
  const dateLocale = {zh: 'zh-CN', en: 'en', ja: 'ja'}[currentLanguage] || currentLanguage;
  const name = t('Nº {seed}，{model}，{time}', {
    seed: record?.castNo ?? record?.seed ?? '—',
    model: record?.model || '—',
    time: date?.toLocaleString(dateLocale) || '—',
  }, currentLanguage);
  return record?.processing?.kind === 'denoise'
    ? `${name} · ${t('去噪', undefined, currentLanguage)}`
    : name;
}

function positionImage(image, position, total) {
  image.className = 'image-feed-image';
  image.alt = '';
  image.draggable = false;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.style.setProperty('--image-feed-position', String(position));
  image.style.setProperty('--image-feed-block-offset', `${position * .125}rem`);
  image.style.setProperty('--image-feed-offset', `${position * .625}rem`);
  image.style.setProperty('--image-feed-trailing', `${Math.max(0, total - position - 1) * .625}rem`);
}

function setChildrenInOrder(parent, children) {
  let cursor = parent.firstChild;
  for (const child of children) {
    if (child === cursor) cursor = cursor.nextSibling;
    else parent.insertBefore(child, cursor);
  }
  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    cursor = next;
  }
}

// The element that scrolls the feed: its own scroller on wide windows, the page section when the
// compact layout lets the whole page scroll as one.
export function feedScroller(container) {
  const view = container.ownerDocument?.defaultView;
  let node = container.closest?.('.image-feed-scroll') || container.parentElement;
  while (node?.parentElement) {
    const overflow = view?.getComputedStyle?.(node)?.overflowY;
    if (!overflow || overflow === 'auto' || overflow === 'scroll') break;
    node = node.parentElement;
  }
  return node ?? null;
}

function visibleScrollAnchor(container, preferred = []) {
  const scroll = feedScroller(container);
  if (!scroll || !scroll.clientHeight || !scroll.getClientRects().length) return null;
  const viewport = scroll.getBoundingClientRect();
  const candidates = [...preferred.map(value => value.node ? value : {node: value}), ...container.children];
  for (const candidate of candidates) {
    const {node} = candidate;
    if (!node?.isConnected || node.parentElement !== container) continue;
    const rect = node.getBoundingClientRect();
    if (rect.bottom > viewport.top && rect.top < viewport.bottom) {
      return {scroll, node, id: candidate.id, offset: rect.top - viewport.top};
    }
  }
  return null;
}

export function mountImageFeed({
  container,
  empty,
  jobView,
  onOpen = () => {},
  onDeleteRecord,
  canDeleteRecord = () => true,
  selectionMode: initialSelectionMode = false,
  selectedIds: initialSelectedIds = [],
  onToggleSelection = () => {},
  focusAnchor = () => null,
  createImage,
  createObjectURL,
  revokeObjectURL,
} = {}) {
  if (!container) throw new TypeError('Image feed requires a container.');

  const seenHistoryIds = new Set();
  const cards = new Map();
  let selectionMode = Boolean(initialSelectionMode);
  let selectedIds = new Set(initialSelectedIds);
  let currentOptions = {jobs: [], history: [], records: new Map()};
  let currentEntries = [];
  let currentFrames = [];

  const imageOptions = {
    createImage: createImage || (() => document.createElement('img')),
    createObjectURL: createObjectURL || (image => URL.createObjectURL(image)),
    revokeObjectURL: revokeObjectURL || (url => URL.revokeObjectURL(url)),
  };
  let resizeObserver;
  let resizeHandler;
  let layoutFrame = null;
  const observedNodes = new Set();
  let lastLayout = null;

  function layoutFeed(nodes = [...container.children], savedAnchor) {
    if (!nodes.length) {
      container.style.removeProperty('block-size');
      lastLayout = null;
      return;
    }
    if (!container.getClientRects().length) return;
    const width = container.getBoundingClientRect().width;
    if (!width) return;

    const anchor = savedAnchor === undefined ? visibleScrollAnchor(container) : savedAnchor;
    const styles = getComputedStyle(container);
    const configuredColumns = Number.parseInt(styles.getPropertyValue?.('--image-feed-columns'), 10);
    const columns = Number.isFinite(configuredColumns) && configuredColumns > 0 ? configuredColumns : 2;
    const itemWidth = width / columns;
    const previousNodes = new Set(lastLayout?.nodes || []);
    for (const node of nodes) {
      if (lastLayout?.width !== width || lastLayout?.columns !== columns || !previousNodes.has(node)) {
        node.style.setProperty('--image-feed-card-width', `${itemWidth}px`);
      }
    }
    const heights = nodes.map(node => {
      const computedHeight = Number.parseFloat(getComputedStyle(node).height);
      if (Number.isFinite(computedHeight)) return computedHeight;
      if (Number.isFinite(node.offsetHeight)) return node.offsetHeight;
      return node.getBoundingClientRect().height;
    });
    const unchanged = lastLayout
      && lastLayout.width === width
      && lastLayout.columns === columns
      && lastLayout.nodes.length === nodes.length
      && lastLayout.nodes.every((node, index) => node === nodes[index] && lastLayout.heights[index] === heights[index]);
    if (unchanged) return;

    const layout = imageFeedColumnLayout(heights, columns);
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];
      const {column, top} = layout.placements[index];
      node.style.setProperty('--image-feed-x', `${column * itemWidth}px`);
      node.style.setProperty('--image-feed-y', `${top}px`);
    }
    container.style.setProperty('block-size', `${layout.blockSize}px`);
    lastLayout = {width, columns, nodes: [...nodes], heights};

    if (anchor?.node?.isConnected && anchor.scroll.getClientRects().length) {
      const viewport = anchor.scroll.getBoundingClientRect();
      const nextOffset = anchor.node.getBoundingClientRect().top - viewport.top;
      anchor.scroll.scrollTop += nextOffset - anchor.offset;
    } else if (anchor?.id && cards.has(anchor.id) && anchor.scroll.getClientRects().length) {
      const viewport = anchor.scroll.getBoundingClientRect();
      const replacement = cards.get(anchor.id).node;
      const nextOffset = replacement.getBoundingClientRect().top - viewport.top;
      anchor.scroll.scrollTop += nextOffset - anchor.offset;
    }
  }

  function observeNodes(nodes) {
    const nextNodes = new Set(nodes);
    if (resizeObserver) {
      for (const node of observedNodes) {
        if (nextNodes.has(node)) continue;
        resizeObserver.unobserve(node);
        observedNodes.delete(node);
      }
      for (const node of nextNodes) {
        if (observedNodes.has(node)) continue;
        resizeObserver.observe(node);
        observedNodes.add(node);
      }
    } else {
      observedNodes.clear();
      for (const node of nextNodes) observedNodes.add(node);
    }
  }

  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (layoutFrame !== null) return;
      layoutFrame = window.requestAnimationFrame(() => {
        layoutFrame = null;
        layoutFeed();
      });
    });
    resizeObserver.observe(container);
  } else if (typeof window !== 'undefined') {
    resizeHandler = () => layoutFeed();
    window.addEventListener('resize', resizeHandler, {passive: true});
  }

  function createCard(record, jobEntry) {
    const node = document.createElement('div');
    node.className = 'image-feed-card-shell';
    node.dataset.batchId = asId(record.id);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'image-feed-card';
    button.dataset.batchId = asId(record.id);
    button.setAttribute('aria-label', imageFeedTileAccessibleName(record));

    const stack = document.createElement('span');
    stack.className = 'image-feed-stack';
    const count = document.createElement('span');
    count.className = 'image-feed-count';
    count.hidden = true;
    const denoiseTag = document.createElement('span');
    denoiseTag.className = 'image-feed-count image-feed-denoise-tag';
    denoiseTag.hidden = true;
    stack.append(denoiseTag, count);

    button.append(stack);
    button.addEventListener('click', event => {
      if (selectionMode) {
        event?.stopPropagation();
        onToggleSelection(asId(card.record.id), !card.checkbox.checked, {shiftKey: Boolean(event?.shiftKey)});
        return;
      }
      const frames = currentFrames.filter(frame => asId(frame.record.id) === asId(record.id));
      const first = frames[0] ?? recordFrames(record)[0];
      if (!first) return;
      onOpen({frames: currentFrames, record: card.record, frameIndex: first.frameIndex, opener: button});
    });

    const checkbox = document.createElement('input');
    checkbox.className = 'image-feed-checkbox';
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', t('选择 Nº {n}', {
      n: record.castNo ?? record.seed ?? '—',
    }));
    checkbox.hidden = !selectionMode;
    let shiftCheckboxClick = false;
    checkbox.addEventListener('click', event => {
      event.stopPropagation();
      shiftCheckboxClick = Boolean(event.shiftKey);
    });
    checkbox.addEventListener('change', event => {
      const shiftKey = Boolean(event.shiftKey || shiftCheckboxClick);
      shiftCheckboxClick = false;
      onToggleSelection(asId(card.record.id), checkbox.checked, {shiftKey});
    });

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'image-feed-delete pill sm';
    deleteButton.textContent = t('删除');
    deleteButton.setAttribute('aria-label', t('删除'));
    deleteButton.hidden = selectionMode;
    deleteButton.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (selectionMode || !onDeleteRecord || !canDeleteRecord(card.record)) return;
      onDeleteRecord({record: card.record, opener: deleteButton});
    });

    node.append(button, checkbox, deleteButton);

    const formerJobNode = jobEntry?.node;
    const shouldRestoreFocus = Boolean(jobEntry?.focusedOnPromotion || formerJobNode?.contains(document.activeElement));
    if (formerJobNode?.isConnected) formerJobNode.replaceWith(node);
    else if (formerJobNode?.parentElement === container) formerJobNode.replaceWith(node);
    if (shouldRestoreFocus) button.focus({preventScroll: true});

    const card = {
      id: asId(record.id),
      node,
      button,
      checkbox,
      deleteButton,
      stack,
      count,
      denoiseTag,
      record,
      jobEntry,
      frames: new Map(),
    };
    updateCard(card, record, jobEntry);
    return card;
  }

  function updateCard(card, record, jobEntry = card.jobEntry) {
    const previousFront = recordFrames(card.record)[0]?.frameIndex;
    const adoptedFrames = jobEntry?.frameImages || new Map();
    card.frames = reconcileImageFeedFrames(record, card.frames, {...imageOptions, adoptedFrames});
    card.record = record;
    card.jobEntry = null;

    const model = imageFeedStackModel(recordFrames(record).map(frame => frame.image), recordFrames(record).map(frame => frame.frameIndex));
    const visibleFrames = model.visible;
    const nodes = visibleFrames.map((frame, position) => {
      const mounted = card.frames.get(frame.frameIndex);
      const image = mounted.img;
      positionImage(image, position, visibleFrames.length);
      image.onload = () => {
        if (position !== 0 || !image.naturalWidth || !image.naturalHeight) return;
        card.stack.style.setProperty('--image-feed-ratio', `${image.naturalWidth} / ${image.naturalHeight}`);
      };
      return image;
    });
    card.count.textContent = model.count === null ? '' : t('×{n}', {n: model.count});
    card.count.hidden = model.count === null;
    card.denoiseTag.hidden = record.processing?.kind !== 'denoise';
    card.denoiseTag.textContent = t('去噪');
    setChildrenInOrder(card.stack, [...nodes, card.denoiseTag, card.count]);
    card.button.dataset.batchId = asId(record.id);
    card.button.setAttribute('aria-label', imageFeedTileAccessibleName(record));
    const first = recordFrames(record)[0];
    if (first) {
      const currentImage = card.frames.get(first.frameIndex)?.img;
      if (currentImage?.naturalWidth && currentImage?.naturalHeight) {
        card.stack.style.setProperty('--image-feed-ratio', `${currentImage.naturalWidth} / ${currentImage.naturalHeight}`);
      }
    }
    if (previousFront !== first?.frameIndex) card.stack.scrollTop = 0;
    card.node.dataset.batchId = asId(record.id);
    card.checkbox.setAttribute('aria-label', t('选择 Nº {n}', {
      n: record.castNo ?? record.seed ?? '—',
    }));
    updateCardSelection(card);
    if (jobEntry?.frameImages instanceof Map) jobEntry.frameImages.clear();
    if (jobEntry) jobEntry.focusedOnPromotion = false;
  }

  function disposeCard(card) {
    for (const frame of card.frames.values()) {
      if (frame.url) imageOptions.revokeObjectURL?.(frame.url);
    }
    card.frames.clear();
    card.node.remove();
  }

  function jobEntryForBatch(entry, jobs) {
    if (!jobView || !entry.job) return null;
    const job = jobs.find(candidate => asId(candidate.id) === asId(entry.job.id));
    if (!job) return null;
    const current = jobView.getEntry?.(job.id);
    if (!current) return null;
    return jobView.promote?.(job.id) || current;
  }

  function update(options = {}) {
    currentOptions = {
      jobs: asList(options.jobs),
      history: asList(options.history),
      records: options.records ?? new Map(),
    };
    if (options.selectionMode !== undefined || options.selectedIds !== undefined) {
      setSelection({mode: options.selectionMode ?? selectionMode, ids: options.selectedIds ?? selectedIds});
    }
    const historyById = new Map(currentOptions.history.map(record => [asId(record?.id), record]));
    for (const job of currentOptions.jobs) {
      if (!isCompleted(job) || !Array.isArray(job.frames) || !job.frames.length) continue;
      const id = jobResultId(job);
      const durable = historyById.get(id);
      if (!durable) continue;
      const expected = new Set(job.frames.filter(frame => frame.status === 'completed').map(frame => frame.index));
      const stored = new Set(recordFrames(durable).map(frame => frame.frameIndex));
      if (expected.size && [...expected].every(index => stored.has(index))) seenHistoryIds.add(id);
    }

    const entries = buildImageFeedEntries({...currentOptions, seenHistoryIds});
    const jobsByResultId = new Map(currentOptions.jobs.map(job => [jobResultId(job), job]));
    const preferredAnchors = [];
    for (const entry of entries) {
      if (entry.kind !== 'batch') continue;
      const job = jobsByResultId.get(entry.id);
      const node = job && jobView?.getNode?.(job.id);
      if (node) preferredAnchors.push({node, id: entry.id});
    }
    const anchor = visibleScrollAnchor(container, preferredAnchors);
    const nextCards = new Map();
    const orderedNodes = [];

    for (const entry of entries) {
      if (entry.kind === 'job') {
        const node = jobView?.getNode?.(entry.job.id);
        if (node) orderedNodes.push(node);
        continue;
      }
      if (!recordFrames(entry.record).length) continue;

      const job = jobsByResultId.get(entry.id);
      const jobEntry = job && jobView?.getEntry?.(job.id)
        ? jobEntryForBatch(entry, currentOptions.jobs)
        : null;
      let card = cards.get(entry.id);
      if (!card) card = createCard(entry.record, jobEntry);
      else if (card.record !== entry.record || jobEntry?.frameImages?.size) updateCard(card, entry.record, jobEntry);
      nextCards.set(entry.id, card);
      updateCardSelection(card);
      orderedNodes.push(card.node);
    }

    const focusedRemoved = [];
    const oldNodes = [...container.children];
    for (const [id, card] of cards) {
      if (nextCards.has(id)) continue;
      if (card.node.contains(document.activeElement)) {
        focusedRemoved.push({oldIndex: oldNodes.indexOf(card.node)});
      }
      disposeCard(card);
    }
    cards.clear();
    for (const [id, card] of nextCards) cards.set(id, card);
    setChildrenInOrder(container, orderedNodes);
    observeNodes(orderedNodes);
    layoutFeed(orderedNodes, anchor);
    for (const {oldIndex} of focusedRemoved) {
      const start = Math.min(Math.max(0, oldIndex), Math.max(0, orderedNodes.length - 1));
      const candidates = [...orderedNodes.slice(start), ...orderedNodes.slice(0, start).reverse()];
      const target = candidates.map(firstFocusable).find(Boolean) ?? focusAnchor();
      target?.focus?.({preventScroll: true});
    }
    if (empty) empty.hidden = orderedNodes.length > 0;
    currentEntries = entries;
    currentFrames = getFeedFrames({...currentOptions, seenHistoryIds});
    return entries;
  }

  function refreshLanguage() {
    for (const card of cards.values()) updateCard(card, card.record);
  }

  function updateCardSelection(card) {
    const activeElement = container.ownerDocument?.activeElement;
    const moveFocusToCheckbox = selectionMode && activeElement === card.button;
    const moveFocusToButton = !selectionMode && activeElement === card.checkbox;
    const selected = selectedIds.has(card.id);
    card.checkbox.checked = selected;
    card.checkbox.hidden = !selectionMode;
    card.deleteButton.hidden = selectionMode || !onDeleteRecord || !canDeleteRecord(card.record);
    card.node.classList.toggle('is-selected', selectionMode && selected);
    if (selectionMode) {
      card.button.setAttribute('aria-hidden', 'true');
      card.button.tabIndex = -1;
    } else {
      card.button.removeAttribute('aria-hidden');
      card.button.tabIndex = 0;
    }
    if (moveFocusToCheckbox) card.checkbox.focus({preventScroll: true});
    else if (moveFocusToButton) card.button.focus({preventScroll: true});
  }

  function setSelection({mode = selectionMode, ids = selectedIds} = {}) {
    const sourceIds = ids instanceof Set ? [...ids] : Array.isArray(ids) ? ids : [];
    const nextIds = new Set(sourceIds.map(asId).filter(Boolean));
    const previousIds = selectedIds;
    const nextMode = Boolean(mode);
    const modeChanged = nextMode !== selectionMode;
    selectionMode = nextMode;
    selectedIds = nextIds;
    if (modeChanged) {
      for (const card of cards.values()) updateCardSelection(card);
      return;
    }
    for (const id of previousIds) {
      if (nextIds.has(id)) continue;
      const card = cards.get(id);
      if (card) updateCardSelection(card);
    }
    for (const id of nextIds) {
      if (previousIds.has(id)) continue;
      const card = cards.get(id);
      if (card) updateCardSelection(card);
    }
  }

  function getCard(recordId) {
    const id = asId(recordId);
    const batch = cards.get(id)?.button;
    if (isFocusableAndVisible(batch)) return batch;
    const job = currentOptions.jobs.find(candidate => jobResultId(candidate) === id);
    if (!job) return null;
    const entry = jobView?.getEntry?.(job.id);
    const stack = entry?.stack;
    if (isFocusableAndVisible(stack)) return stack;
    const action = entry?.node?.querySelector?.('button:not([hidden]):not([disabled])');
    return isFocusableAndVisible(action) ? action : null;
  }

  function isFocusableAndVisible(node) {
    return Boolean(node?.isConnected && !node.disabled && !node.hidden
      && node.getClientRects?.().length && !node.closest?.('[hidden], [inert], [aria-hidden="true"]'));
  }

  function firstFocusable(node) {
    if (!node) return null;
    if (isFocusableAndVisible(node)) return node;
    const button = node.querySelector?.('button:not([hidden]):not([disabled])');
    return isFocusableAndVisible(button) ? button : null;
  }

  function dispose() {
    resizeObserver?.disconnect();
    if (layoutFrame !== null) window.cancelAnimationFrame(layoutFrame);
    layoutFrame = null;
    observedNodes.clear();
    if (resizeHandler && typeof window !== 'undefined') window.removeEventListener('resize', resizeHandler);
    for (const card of cards.values()) disposeCard(card);
    cards.clear();
    currentEntries = [];
    currentFrames = [];
  }

  return {
    update,
    setSelection,
    refreshLanguage,
    getCard,
    dispose,
    get entries() { return currentEntries; },
    get frames() { return currentFrames; },
    get batches() { return [...cards.values()]; },
  };
}
