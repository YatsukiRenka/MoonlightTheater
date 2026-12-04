import {glyph} from '../ui/icons.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {t} from '../ui/i18n.mjs';
import {imageHistoryCloudFrame} from './image-history.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';

const extensions = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg'};
function imageDownloadName(record, index, blob) {
  const seed = String(record.seed ?? '').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40);
  return `moonlight-${seed}-${index + 1}.${extensions[blob.type]}`;
}

function cloudFrameSourceKey(record, frameIndex) {
  if (!record.cloud) return null;
  const slot = record.imageIndices?.indexOf(frameIndex) ?? frameIndex;
  const descriptors = [record.cloud, ...(Array.isArray(record.cloud.additional) ? record.cloud.additional : [])];
  for (const descriptor of descriptors) {
    const cloudSlot = Array.isArray(descriptor.imageIndices)
      ? descriptor.imageIndices.indexOf(frameIndex) : slot;
    if (cloudSlot < 0 || (Array.isArray(descriptor.renditions) && cloudSlot >= descriptor.renditions.length)) continue;
    return JSON.stringify([descriptor.version ?? null, descriptor.manifestId ?? null, descriptor.batchId ?? null, cloudSlot]);
  }
  return JSON.stringify([record.cloud.version ?? null, record.cloud.manifestId ?? null, record.cloud.batchId ?? null, 'unmapped', slot]);
}

export function imageFrameSourceKey(record, frameIndex, image) {
  if (!record || record.id === undefined || record.id === null || !image) return null;
  return JSON.stringify([
    record.id,
    frameIndex,
    image.size,
    image.type,
    cloudFrameSourceKey(record, frameIndex),
  ]);
}

export function hasCloudImageFrame(record, frameIndex) {
  const slot = record.imageIndices?.indexOf(frameIndex) ?? frameIndex;
  return Boolean(record.images?.[slot] && imageHistoryCloudFrame(record, slot));
}

function imageFrameHasCloudPreview(record, slot, image) {
  const cloudFrame = imageHistoryCloudFrame(record, slot);
  const preview = cloudFrame?.cloud.renditions[cloudFrame.slot]?.details?.preview;
  return preview?.bytes === image.size && preview.mime === image.type;
}

const matchesRendition = (blob, rendition) => rendition?.bytes === blob.size && rendition.mime === blob.type;

export function getImageShareFile(record, frameIndex, retainedOriginal) {
  const slot = record.imageIndices?.indexOf(frameIndex) ?? frameIndex;
  const local = record.images[slot];
  if (!local && !retainedOriginal) return null;

  const cloudFrame = imageHistoryCloudFrame(record, slot);
  const details = cloudFrame?.cloud.renditions[cloudFrame.slot]?.details;
  const localOriginal = local && (!cloudFrame || matchesRendition(local, details?.original)) ? local : null;
  const original = localOriginal ?? retainedOriginal ?? null;
  const blob = original ?? local;
  const rendition = original ? details?.original
    : [details?.preview, details?.thumbnail].find(candidate => matchesRendition(local, candidate));
  return {
    blob, name: imageDownloadName(record, slot, blob), isPreview: !original,
    width: rendition?.width, height: rendition?.height,
  };
}

export function nextImageRating(previous, rating, time = Date.now()) {
  const cleared = previous?.rating === rating;
  return {
    cleared,
    feedback: cleared ? null : {rating, target: 'image', note: previous?.note || '', time},
  };
}

/** Mounts a viewer deck with external controls supplied by the owning viewer. */
export function mountImageDeck(container, record, {
  initialIndex = 0, cloud,
  ratingForImage, onRateImage, canRate = () => true, ratingContainer,
  viewerControls,
} = {}) {
  if (!viewerControls) throw new TypeError('Image deck requires viewer controls.');
  if (ratingForImage && onRateImage && !ratingContainer) {
    throw new TypeError('Image deck requires a rating container when image ratings are enabled.');
  }

  let images = [...record.images];
  let imageIndices = record.imageIndices?.length === images.length
    ? [...record.imageIndices] : images.map((_, index) => index);
  record = {...record, images, imageIndices};
  const urls = images.map(image => URL.createObjectURL(image));
  const deck = document.createElement('figure');
  deck.className = 'image-deck';
  deck.classList.add('image-deck-preview');
  const stage = document.createElement('div');
  stage.className = 'image-deck-stage';
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', t('本批生成图片'));
  let current = initialIndex;
  let remote = hasCloudImageFrame(record, imageIndices[initialIndex] ?? initialIndex) ? cloud : null;
  const mediaURLs = new Set();
  const pending = new Map();
  const originals = new Map();

  function setImageRatio(image) {
    if (image.naturalWidth && image.naturalHeight) {
      deck.style.setProperty('--image-ratio', String(image.naturalWidth / image.naturalHeight));
    }
  }

  const cards = [];
  function createCard(url, index, before = null) {
    const card = document.createElement('div');
    card.className = 'image-deck-card';
    const image = document.createElement('img');
    let failed = false;
    const item = {
      card, image, blob: images[index], frameIndex: imageIndices[index], tier: 0, sourceVersion: 0,
      sourceKey: imageFrameSourceKey(record, imageIndices[index], images[index]),
      get failed() { return failed; },
      clearFailure() { failed = false; },
    };
    image.alt = t('第 {n} 张生成的角色图', {n: index + 1});
    image.loading = 'eager';
    image.draggable = false;
    image.referrerPolicy = 'no-referrer';
    image.onload = () => { if (cards[current] === item) setImageRatio(image); };
    image.onerror = () => {
      failed = true;
      card.textContent = t('图片载入失败');
    };
    card.append(image);
    stage.insertBefore(card, before);
    image.src = url;
    return item;
  }
  for (let index = 0; index < urls.length; index++) cards.push(createCard(urls[index], index));
  for (let index = 0; index < cards.length; index++) {
    if (imageFrameHasCloudPreview(record, index, images[index])) cards[index].tier = 2;
  }
  const link = document.createElement('a');
  link.textContent = t('下载原图');
  link.className = 'image-viewer-download-action pill sm';
  const cloudLink = document.createElement('button');
  cloudLink.type = 'button';
  cloudLink.className = 'secondary cloud-image-action image-viewer-download-action pill sm';
  cloudLink.textContent = t('下载原图');
  cloudLink.hidden = true;
  const fileSeed = () => record.seed.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40);
  const originalButton = document.createElement('button');
  originalButton.type = 'button';
  originalButton.className = 'secondary cloud-image-action image-viewer-original-action';
  originalButton.textContent = t('查看原图');
  originalButton.onclick = () => void originalAction(false);
  const ratingPanel = document.createElement('div');
  ratingPanel.className = 'image-rating';
  ratingPanel.setAttribute('role', 'group');
  ratingPanel.setAttribute('aria-label', t('评价'));
  const ratingControls = document.createElement('div');
  ratingControls.className = 'rate-group';
  const ratingStatus = document.createElement('p');
  ratingStatus.className = 'rate-status image-rate-status';
  ratingStatus.setAttribute('aria-live', 'polite');
  ratingStatus.hidden = true;
  const noteForm = document.createElement('form');
  noteForm.className = 'note-form image-rate-note';
  noteForm.hidden = true;
  const noteLabel = document.createElement('label');
  noteLabel.className = 'field';
  const noteCaption = document.createElement('span');
  noteCaption.className = 'field-label';
  noteCaption.textContent = t('备注');
  const noteInput = document.createElement('input');
  noteInput.maxLength = 500;
  noteInput.autocomplete = 'off';
  const noteDrafts = new Map();
  let visibleNoteDraftKey = null;
  let noteDirty = false;
  const noteDraftKey = (recordId, frameIndex) => JSON.stringify([recordId, frameIndex]);
  noteInput.oninput = () => {
    noteDirty = true;
    const draft = noteDrafts.get(visibleNoteDraftKey);
    if (draft) {
      draft.value = noteInput.value;
      draft.dirty = true;
    }
  };
  noteInput.placeholder = t('哪些细节合你的口味？');
  noteLabel.append(noteCaption, noteInput);
  const noteSave = document.createElement('button');
  noteSave.type = 'submit';
  noteSave.className = 'pill sm';
  noteSave.textContent = t('保存备注');
  noteForm.append(noteLabel, noteSave);
  const ratingUndo = new Map();
  const ratingButtons = ['喜欢', '一般', '不喜欢'].map(value => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pill sm rate';
    button.dataset.rate = value;
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', t('记录评价 · {rating}', {rating: t(value)}));
    button.insertAdjacentHTML('afterbegin', glyph(value === '喜欢' ? 'love' : value === '一般' ? 'okay' : 'dislike'));
    const label = document.createElement('span');
    label.textContent = t(value);
    button.append(label);
    button.onclick = () => updateImageRating(value);
    ratingControls.append(button);
    return button;
  });
  ratingPanel.append(ratingControls, ratingStatus, noteForm);
  if (ratingForImage && onRateImage) ratingContainer.append(ratingPanel);
  const progress = document.createElement('p');
  let progressMessage = '';
  let progressError = false;
  function setProgress(message, error = false) {
    progressMessage = message;
    progressError = error;
    progress.textContent = typeof message === 'function' ? message() : message;
    progress.setAttribute('role', error ? 'alert' : 'status');
    progress.setAttribute('aria-live', error ? 'assertive' : 'polite');
    progress.hidden = !progress.textContent;
  }
  progress.className = 'note cloud-image-status';
  progress.setAttribute('role', 'status');
  progress.hidden = !remote;
  function updateSourceControls() {
    const focusLocal = document.activeElement === link;
    const focusCloud = document.activeElement === cloudLink;
    const focusOriginal = document.activeElement === originalButton;
    link.hidden = Boolean(remote);
    cloudLink.hidden = !remote;
    originalButton.hidden = !remote || cards[current]?.tier === 3;
    if (remote && focusLocal) cloudLink.focus({preventScroll: true});
    else if (!remote && (focusCloud || focusOriginal)) link.focus({preventScroll: true});
    else if (focusOriginal && originalButton.hidden) cloudLink.focus({preventScroll: true});
  }
  cloudLink.onclick = () => originalAction(true);
  updateSourceControls();
  viewerControls.original.replaceChildren(originalButton);
  viewerControls.download.replaceChildren(link, cloudLink);
  viewerControls.feedback.replaceChildren(ratingStatus);
  viewerControls.note.replaceChildren(noteForm);
  viewerControls.note.hidden = true;
  viewerControls.progress.replaceChildren(progress);
  deck.append(stage);
  container.append(deck);

  function fetchTier(frameIndex, tier) {
    const key = frameIndex + ':' + tier;
    if (tier === 'original' && originals.has(frameIndex)) return Promise.resolve(originals.get(frameIndex));
    const source = remote;
    const sourceRecord = record;
    const slot = sourceRecord.imageIndices?.indexOf(frameIndex) ?? frameIndex;
    const cached = pending.get(key);
    if (!cached || cached.source !== source || cached.record !== sourceRecord) {
      const promise = Promise.resolve().then(() => source.image(sourceRecord, slot, tier)).finally(() => {
        if (pending.get(key)?.promise === promise) pending.delete(key);
      });
      pending.set(key, {source, record: sourceRecord, promise});
    }
    return pending.get(key).promise;
  }

  function displayTier(index, blob, level) {
    const card = cards[index];
    if (!deck.parentNode || !card || card.tier >= level) return;
    card.tier = level;
    if (card.remoteURL) {
      URL.revokeObjectURL(card.remoteURL);
      mediaURLs.delete(card.remoteURL);
    }
    card.remoteURL = URL.createObjectURL(blob);
    mediaURLs.add(card.remoteURL);
    card.image.src = card.remoteURL;
  }

  function recordImageIndex(index = current) {
    return imageIndices[index] ?? index;
  }

  function isShowingOriginal() {
    const item = cards[current];
    if (!item) return false;
    if (!hasCloudImageFrame(record, recordImageIndex())) return true;
    return item.tier === 3 && item.image.currentSrc === item.remoteURL
      && item.image.complete && item.image.naturalWidth > 0 && item.image.naturalHeight > 0;
  }

  function syncNoteDraftVisibility(feedback = currentImageRating()) {
    const noteHadFocus = noteForm.contains(document.activeElement);
    const frameIndex = recordImageIndex();
    const key = noteDraftKey(record.id, frameIndex);
    let draft = noteDrafts.get(key);
    if (feedback?.rating && !draft) {
      draft = {recordId: record.id, frameIndex, value: feedback.note || '', dirty: false, suspended: false};
      noteDrafts.set(key, draft);
    } else if (!feedback?.rating) {
      noteDrafts.delete(key);
      draft = undefined;
    }
    if (noteForm.parentNode === viewerControls.note) viewerControls.note.hidden = !draft;
    noteInput.readOnly = noteSave.disabled = !canRate(record);
    if (!draft) {
      visibleNoteDraftKey = null;
      noteDirty = false;
      noteForm.hidden = true;
      return noteHadFocus;
    }
    visibleNoteDraftKey = key;
    if (noteInput.value !== draft.value) noteInput.value = draft.value;
    noteDirty = draft.dirty;
    noteForm.hidden = false;
    return false;
  }

  function hasSameMountedSource(item, nextRecord, frameIndex, image) {
    const nextSourceKey = imageFrameSourceKey(nextRecord, frameIndex, image);
    return nextSourceKey !== null && item.sourceKey === nextSourceKey;
  }

  function currentImageRating() {
    return ratingForImage?.(record, recordImageIndex()) ?? null;
  }

  function renderImageRating() {
    if (!ratingForImage || !onRateImage) return;
    const index = recordImageIndex();
    const feedback = currentImageRating();
    for (const button of ratingButtons) {
      const selected = feedback?.rating === button.dataset.rate;
      button.disabled = !canRate(record);
      button.setAttribute('aria-pressed', String(selected));
    }
    if (syncNoteDraftVisibility(feedback)) {
      ratingButtons.find(button => !button.disabled)?.focus({preventScroll: true});
    }
    const undo = ratingUndo.get(index);
    if (!undo && !feedback) {
      ratingStatus.replaceChildren();
      ratingStatus.hidden = true;
      return;
    }
    const done = document.createElement('span');
    done.textContent = t(undo?.cleared ? '已清除' : '已记录');
    const separator = document.createElement('span');
    separator.className = 'dot';
    separator.setAttribute('aria-hidden', 'true');
    separator.textContent = '·';
    const statusChildren = [done];
    const withSeparator = item => {
      const group = document.createElement('span');
      group.className = 'rate-status-item';
      group.append(separator.cloneNode(true), item);
      return group;
    };
    if (undo) {
      const revert = document.createElement('button');
      revert.type = 'button';
      revert.className = 'link';
      revert.dataset.rateAction = 'undo';
      revert.textContent = t('撤销');
      revert.onclick = () => {
        onRateImage(record, index, undo.feedback);
        ratingUndo.delete(index);
        if (visibleNoteDraftKey) noteDrafts.delete(visibleNoteDraftKey);
        noteForm.hidden = true;
        visibleNoteDraftKey = null;
        noteDirty = false;
        renderImageRating();
        (ratingButtons.find(button => button.getAttribute('aria-pressed') === 'true') || ratingButtons[0]).focus({preventScroll: true});
      };
      statusChildren.push(withSeparator(revert));
    }
    ratingStatus.replaceChildren(...statusChildren);
    ratingStatus.hidden = false;
  }

  function updateImageRating(rating) {
    if (!canRate(record)) return;
    const index = recordImageIndex();
    const previous = currentImageRating();
    const {cleared, feedback} = nextImageRating(previous, rating);
    onRateImage(record, index, feedback);
    ratingUndo.set(index, {feedback: previous, cleared});
    if (visibleNoteDraftKey) noteDrafts.delete(visibleNoteDraftKey);
    noteForm.hidden = true;
    visibleNoteDraftKey = null;
    noteDirty = false;
    renderImageRating();
    const button = ratingButtons.find(item => item.dataset.rate === rating);
    if (button) {
      button.classList.remove('pulse');
      void button.offsetWidth;
      button.classList.add('pulse');
    }
  }

  noteForm.onsubmit = event => {
    event.preventDefault();
    const key = visibleNoteDraftKey;
    const draft = noteDrafts.get(key);
    const index = recordImageIndex();
    if (noteForm.hidden || !draft || draft.recordId !== record.id || draft.frameIndex !== index) return;
    const feedback = currentImageRating();
    if (!feedback || !canRate(record)) return;
    onRateImage(record, index, {...feedback, note: noteInput.value.trim()});
    noteDrafts.delete(key);
    visibleNoteDraftKey = null;
    noteDirty = false;
    renderImageRating();
  };

  async function loadPreview() {
    const index = current;
    const item = cards[index];
    if (!item || item.tier >= 2) return;
    const frameIndex = item.frameIndex;
    const source = remote;
    const sourceVersion = item.sourceVersion;
    if (!item.originalRead) setProgress(() => t('正在加载预览图…'));
    try {
      const blob = await fetchTier(frameIndex, 'preview');
      const liveIndex = cards.findIndex(card => card.frameIndex === frameIndex);
      if (!deck.parentNode || source !== remote || liveIndex < 0 || cards[liveIndex] !== item
          || item.sourceVersion !== sourceVersion) return;
      displayTier(liveIndex, blob, 2);
      if (current === liveIndex && cards[liveIndex].tier === 2 && !item.originalRead) setProgress('');
    } catch (error) {
      const liveIndex = cards.findIndex(card => card.frameIndex === frameIndex);
      if (source === remote && current === liveIndex && liveIndex >= 0 && cards[liveIndex] === item
          && item.sourceVersion === sourceVersion && cards[liveIndex].tier < 2 && !item.originalRead) {
        setProgress(() => t('已显示本地缩略图。') + ' ' + localizeAppError(error), true);
      }
    }
  }

  async function originalAction(download) {
    const index = current;
    const item = cards[index];
    if (!item) return;
    const frameIndex = item.frameIndex;
    const image = item.blob;
    const source = remote;
    const sourceVersion = item.sourceVersion;
    const originalRead = source ? Symbol('original-read') : null;
    if (source) {
      item.originalRead = originalRead;
      setProgress(() => t('正在读取原图…'));
    }
    cloudLink.disabled = true;
    originalButton.disabled = true;
    try {
      const blob = source ? await fetchTier(frameIndex, 'original') : image;
      const liveIndex = cards.findIndex(card => card.frameIndex === frameIndex);
      if (!deck.parentNode || liveIndex < 0 || cards[liveIndex] !== item || item.sourceVersion !== sourceVersion) return;
      if (download) {
        const file = document.createElement('a');
        const url = source ? URL.createObjectURL(blob) : urls[liveIndex];
        file.href = url;
        file.download = 'moonlight-' + fileSeed() + '-' + (liveIndex + 1) + '.' + extensions[blob.type];
        document.body.append(file);
        file.click();
        file.remove();
        if (source) setTimeout(() => URL.revokeObjectURL(url), 30_000);
      } else {
        originals.set(frameIndex, blob);
        displayTier(liveIndex, blob, 3);
      }
      if (source && liveIndex === current) {
        if (download) setProgress(() => t('已准备原图下载。'));
        else {
          cloudLink.disabled = false;
          updateSourceControls();
          setProgress('');
        }
      }
    } catch (error) {
      const liveIndex = cards.findIndex(card => card.frameIndex === frameIndex);
      if (source === remote && liveIndex === current && liveIndex >= 0 && cards[liveIndex] === item
          && item.sourceVersion === sourceVersion) setProgress(() => localizeAppError(error), true);
    } finally {
      if (item.originalRead === originalRead) delete item.originalRead;
      cloudLink.disabled = false;
      originalButton.disabled = false;
    }
  }

  function show(index, preserveFocus = false) {
    if (!deck.parentNode || !cards.length) return;
    const closingNote = !noteForm.hidden && noteForm.contains(document.activeElement);
    const closingStatusAction = ratingStatus.contains(document.activeElement);
    current = ((index % cards.length) + cards.length) % cards.length;
    remote = hasCloudImageFrame(record, recordImageIndex()) ? cloud : null;
    const noteFocusMoved = syncNoteDraftVisibility();
    cards.forEach(({card}, i) => {
      const active = i === current;
      card.dataset.position = active ? 'front' : 'background';
      card.hidden = !active;
      card.inert = !active;
    });
    const active = cards[current];
    setImageRatio(active.image);
    link.href = urls[current];
    link.download = 'moonlight-' + fileSeed() + '-' + (current + 1) + '.' + extensions[images[current].type];
    updateSourceControls();
    if (remote) {
      progress.hidden = false;
      if (active.originalRead) setProgress(() => t('正在读取原图…'));
      else setProgress('');
      void loadPreview();
    } else {
      progress.hidden = true;
      setProgress('');
    }
    if (!preserveFocus) renderImageRating();
    if (noteFocusMoved) {
      (remote ? cloudLink : link).focus({preventScroll: true});
    } else if (!preserveFocus && (closingNote || closingStatusAction)) {
      (ratingButtons.find(button => button.getAttribute('aria-pressed') === 'true') || ratingButtons[0]).focus({preventScroll: true});
    }
  }
  show(initialIndex);
  let unregisterRatingView = () => {};
  const deckView = {
    element: deck,
    stage,
    isShowingOriginal,
    getLoadedOriginal(frameIndex) {
      return originals.get(frameIndex) ?? null;
    },
    selectFrame(frameIndex) {
      const index = imageIndices.indexOf(frameIndex);
      if (index < 0) return false;
      show(index);
      return true;
    },
    updateRecord(nextRecord) {
      let selectedFrameIndex = recordImageIndex();
      const incomingIndices = nextRecord.imageIndices?.length === nextRecord.images.length
        ? nextRecord.imageIndices : nextRecord.images.map((_, index) => index);
      const incomingFrames = nextRecord.images.map((image, sourceSlot) => ({image, sourceSlot, frameIndex: incomingIndices[sourceSlot]}))
        .sort((left, right) => left.frameIndex - right.frameIndex);
      const existing = new Map(cards.map((item, index) => [item.frameIndex, {item, url: urls[index]}]));
      const incomingFrameIndices = new Set(incomingFrames.map(frame => frame.frameIndex));
      const restoredDraft = [...noteDrafts.values()].find(draft => draft.suspended
        && draft.recordId === nextRecord.id && incomingFrameIndices.has(draft.frameIndex));
      if (restoredDraft) selectedFrameIndex = restoredDraft.frameIndex;
      for (const draft of noteDrafts.values()) {
        draft.suspended = draft.recordId !== nextRecord.id || !incomingFrameIndices.has(draft.frameIndex);
      }
      const nextCards = cards.filter(item => incomingFrameIndices.has(item.frameIndex));
      const frameURLs = new Map(cards.map((item, index) => [item, urls[index]]));
      for (let index = 0; index < incomingFrames.length; index++) {
        const {frameIndex, image, sourceSlot} = incomingFrames[index];
        const previous = existing.get(frameIndex);
        let item;
        if (previous) {
          item = previous.item;
          if (!hasSameMountedSource(item, nextRecord, frameIndex, image)) {
            const previousURL = frameURLs.get(item);
            URL.revokeObjectURL(previousURL);
            if (item.remoteURL) {
              URL.revokeObjectURL(item.remoteURL);
              mediaURLs.delete(item.remoteURL);
              delete item.remoteURL;
            }
            const url = URL.createObjectURL(image);
            item.image.src = url;
            item.card.replaceChildren(item.image);
            item.clearFailure();
            item.blob = image;
            item.frameIndex = frameIndex;
            item.sourceKey = imageFrameSourceKey(nextRecord, frameIndex, image);
            item.sourceVersion++;
            delete item.originalRead;
            item.tier = 0;
            originals.delete(frameIndex);
            frameURLs.set(item, url);
          }
          existing.delete(frameIndex);
        } else {
          const url = URL.createObjectURL(image);
          const nextExisting = incomingFrames.slice(index + 1).find(frame => existing.has(frame.frameIndex));
          const beforeItem = nextExisting ? existing.get(nextExisting.frameIndex).item : null;
          const insertionIndex = beforeItem ? nextCards.indexOf(beforeItem) : nextCards.length;
          item = createCard(url, insertionIndex, beforeItem?.card ?? null);
          item.blob = image;
          item.frameIndex = frameIndex;
          item.sourceKey = imageFrameSourceKey(nextRecord, frameIndex, image);
          nextCards.splice(insertionIndex, 0, item);
          frameURLs.set(item, url);
        }
        if (item.tier < 2 && imageFrameHasCloudPreview(nextRecord, sourceSlot, image)) item.tier = 2;
      }
      for (const [frameIndex, {item, url}] of existing) {
        item.card.remove();
        delete item.originalRead;
        URL.revokeObjectURL(url);
        if (item.remoteURL) {
          URL.revokeObjectURL(item.remoteURL);
          mediaURLs.delete(item.remoteURL);
        }
        originals.delete(frameIndex);
      }
      cards.splice(0, cards.length, ...nextCards);
      urls.splice(0, urls.length, ...nextCards.map(item => frameURLs.get(item)));
      images = nextCards.map(item => item.blob);
      imageIndices = nextCards.map(item => item.frameIndex);
      record = {
        ...nextRecord,
        images: [...nextRecord.images],
        imageIndices: [...incomingIndices],
      };
      remote = hasCloudImageFrame(record, selectedFrameIndex) ? cloud : null;
      const selectedSlot = imageIndices.indexOf(selectedFrameIndex);
      current = selectedSlot >= 0 ? selectedSlot : Math.min(current, cards.length - 1);
      deck.hidden = !cards.length;
      for (let index = 0; index < cards.length; index++) {
        const item = cards[index];
        item.image.alt = t('第 {n} 张生成的角色图', {n: index + 1});
      }
      if (!cards.length) {
        const noteHadFocus = noteForm.contains(document.activeElement);
        visibleNoteDraftKey = null;
        noteDirty = false;
        noteForm.hidden = true;
        if (noteHadFocus) {
          const focusTarget = ratingContainer && ratingButtons.find(button => !button.disabled);
          if (focusTarget) focusTarget.focus({preventScroll: true});
          else noteInput.blur?.();
        }
        return;
      }
      show(current, true);
    },
    refreshRating(imageIndex) {
      ratingUndo.delete(imageIndex);
      if (recordImageIndex() !== imageIndex) return;
      const focusedAction = ratingStatus.contains(document.activeElement)
        ? document.activeElement.dataset.rateAction : '';
      const key = noteDraftKey(record.id, imageIndex);
      const draft = noteDrafts.get(key);
      if (draft && !draft.dirty) {
        draft.value = currentImageRating()?.note || '';
        if (visibleNoteDraftKey === key) noteInput.value = draft.value;
      } else if (!noteDirty) noteInput.value = currentImageRating()?.note || '';
      renderImageRating();
      if (focusedAction) {
        const replacement = ratingStatus.querySelector(`[data-rate-action="${focusedAction}"]`);
        (replacement || ratingButtons.find(button => button.getAttribute('aria-pressed') === 'true') || ratingButtons[0])
          .focus({preventScroll: true});
      }
    },
    refreshLanguage() {
      stage.setAttribute('aria-label', t('本批生成图片'));
      for (let index = 0; index < cards.length; index++) {
        const card = cards[index];
        card.image.alt = t('第 {n} 张生成的角色图', {n: index + 1});
        if (card.failed) card.card.textContent = t('图片载入失败');
      }
      link.textContent = t('下载原图');
      cloudLink.textContent = t('下载原图');
      ratingPanel.setAttribute('aria-label', t('评价'));
      noteCaption.textContent = t('备注');
      noteInput.placeholder = t('哪些细节合你的口味？');
      noteSave.textContent = t('保存备注');
      for (const button of ratingButtons) {
        const rating = button.dataset.rate;
        button.setAttribute('aria-label', t('记录评价 · {rating}', {rating: t(rating)}));
        button.querySelector('span').textContent = t(rating);
      }
      originalButton.textContent = t('查看原图');
      const focusedRateAction = document.activeElement?.dataset?.rateAction;
      renderImageRating();
      if (focusedRateAction) ratingStatus.querySelector(`[data-rate-action="${focusedRateAction}"]`)?.focus({preventScroll: true});
      setProgress(progressMessage, progressError);
    },
    dispose() {
      unregisterRatingView();
      ratingPanel.remove();
      if (noteForm.parentNode === viewerControls.note) viewerControls.note.hidden = true;
      for (const control of [originalButton, link, cloudLink, ratingStatus, noteForm, progress]) control.remove();
      deck.remove();
      urls.forEach(url => URL.revokeObjectURL(url));
      mediaURLs.forEach(url => URL.revokeObjectURL(url));
      originals.clear();
    },
  };
  if (ratingForImage && onRateImage) unregisterRatingView = imageRatingSync.register(record.id, deckView);
  return deckView;
}

export function imageDownloadTimestamp(date) {
  const pad = value => String(value).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  return year + pad(date.getMonth() + 1) + pad(date.getDate()) + '-'
    + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

export function imageDownloadFilename(record, slot, mime, date) {
  const seed = String(record.seed ?? '').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40);
  const prefix = date ? 'moonlight-' + imageDownloadTimestamp(date) + '-' : 'moonlight-';
  return prefix + seed + '-' + (slot + 1) + '.' + extensions[mime];
}

export async function readImageOriginal(record, slot, cloud, {signal} = {}) {
  signal?.throwIfAborted();
  if (!imageHistoryCloudFrame(record, slot)) return record.images[slot];
  if (!signal) return cloud.image(record, slot, 'original');
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, {once: true});
      Promise.resolve(cloud.image(record, slot, 'original')).then(resolve, reject);
    });
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export async function downloadImageOriginal(document, record, slot, cloud, {signal} = {}) {
  signal?.throwIfAborted();
  const blob = imageHistoryCloudFrame(record, slot) ? await cloud.image(record, slot, 'original') : record.images[slot];
  signal?.throwIfAborted();
  downloadImageBlob(document, blob, imageDownloadFilename(record, slot, blob.type));
}

export function downloadImageBlob(document, blob, name) {
  const url = URL.createObjectURL(blob);
  const file = document.createElement('a');
  file.href = url;
  file.download = name;
  document.body.append(file);
  try {
    file.click();
  } finally {
    file.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
