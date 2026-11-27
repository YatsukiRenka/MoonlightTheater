import {glyph, icon} from './icons.mjs';
import {localizeAppError} from './app-errors.mjs';
import {t} from './i18n.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';

const extensions = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg'};
const promptLanguageLabel = language => t(language === 'en' ? '英语' : language === 'ja' ? '日语' : '中文');

export function nextImageRating(previous, rating, time = Date.now()) {
  const cleared = previous?.rating === rating;
  return {
    cleared,
    feedback: cleared ? null : {rating, target: 'image', note: previous?.note || '', time},
  };
}

export function mountImageDeck(container, record, {
  compact = false, preview = false, initialIndex = 0, initialRatio = 1, keyboardScope, openPreview, cloud,
  ratingForImage, onRateImage, canRate = () => true, develop = false, ratingContainer,
} = {}) {
  const {images, model, language, seed} = record;
  const urls = images.map(image => URL.createObjectURL(image));
  const deck = document.createElement('figure');
  deck.className = 'image-deck';
  deck.classList.toggle('image-deck-compact', compact);
  deck.classList.toggle('image-deck-preview', preview);
  deck.classList.toggle('is-developing', develop);
  deck.style.setProperty('--image-ratio', String(initialRatio));
  const stage = document.createElement('div');
  stage.className = 'image-deck-stage';
  stage.classList.toggle('has-stack', !preview && images.length > 1);
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', t('本批生成图片'));
  let current = initialIndex;
  let swipe;
  let suppressClick = false;
  const remote = record.cloud && cloud;
  const mediaURLs = new Set();
  const pending = new Map();
  const originals = new Map();
  const navigationButtons = [];

  function setImageRatio(image) {
    if (image.naturalWidth && image.naturalHeight) {
      deck.style.setProperty('--image-ratio', String(image.naturalWidth / image.naturalHeight));
    }
  }

  const cards = urls.map((url, index) => {
    const card = document.createElement(preview ? 'div' : 'button');
    card.className = 'image-deck-card';
    const image = document.createElement('img');
    image.alt = preview ? t('第 {n} 张生成的角色图', {n: index + 1}) : '';
    let failed = false;
    image.loading = compact ? 'lazy' : 'eager';
    image.draggable = false;
    image.referrerPolicy = 'no-referrer';
    image.onload = () => { if (current === index) setImageRatio(image); };
    image.onerror = () => {
      failed = true;
      if (!preview) card.disabled = true;
      card.textContent = t('图片载入失败');
    };
    image.src = url;
    if (!preview) {
      card.type = 'button';
      card.setAttribute('aria-label', t('放大查看角色图 {n}', {n: index + 1}));
      card.onclick = event => {
        if (suppressClick && event.detail !== 0) return;
        const ratio = image.naturalHeight ? image.naturalWidth / image.naturalHeight : 1;
        openPreview({record, index, ratio, select: index => show(index, true)});
      };
    }
    card.append(image);
    stage.append(card);
    return {card, image, tier: 0, get failed() { return failed; }};
  });
  const caption = document.createElement('figcaption');
  let metadata;
  if (!compact && !preview) {
    metadata = document.createElement('span');
    metadata.textContent = model + ' · ' + promptLanguageLabel(language) + ' · ' + seed;
    caption.append(metadata);
  }
  const partial = document.createElement('span');
  partial.className = 'image-deck-partial';
  partial.textContent = t('部分结果');
  partial.hidden = true;
  caption.append(partial);
  const counter = document.createElement('span');
  counter.className = 'image-deck-count';
  counter.setAttribute('aria-live', 'polite');
  counter.hidden = images.length < 2;
  const link = document.createElement(remote ? 'button' : 'a');
  link.textContent = t('下载原图');
  const fileSeed = seed.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40);
  caption.append(counter, link);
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
  let noteDirty = false;
  noteInput.oninput = () => { noteDirty = true; };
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
  if (ratingForImage && onRateImage) (ratingContainer || caption).append(ratingPanel);
  const progress = document.createElement('p');
  let progressMessage = '';
  let progressError = false;
  function setProgress(message, error = false) {
    progressMessage = message;
    progressError = error;
    progress.textContent = typeof message === 'function' ? message() : message;
    progress.setAttribute('role', error ? 'alert' : 'status');
    progress.setAttribute('aria-live', error ? 'assertive' : 'polite');
  }
  let originalButton;
  if (remote) {
    link.type = 'button';
    link.className = 'secondary cloud-image-action';
    progress.className = 'note cloud-image-status';
    progress.setAttribute('role', 'status');
    caption.append(progress);
    if (preview) {
      originalButton = document.createElement('button');
      originalButton.type = 'button';
      originalButton.className = link.className;
      originalButton.textContent = t('查看原图');
      caption.insertBefore(originalButton, link);
      originalButton.onclick = () => void originalAction(false);
    }
    link.onclick = () => void originalAction(true);
  }
  deck.append(stage, caption);
  container.append(deck);

  function fetchTier(index, tier) {
    const key = index + ':' + tier;
    if (tier === 'original' && originals.has(index)) return Promise.resolve(originals.get(index));
    if (!pending.has(key)) {
      pending.set(key, Promise.resolve().then(() => remote.image(record, index, tier)).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  function displayTier(index, blob, level) {
    const card = cards[index];
    if (!deck.parentNode || card.tier >= level) return;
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
    return record.imageIndices?.[index] ?? index;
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
        noteForm.hidden = true;
        renderImageRating();
        (ratingButtons.find(button => button.getAttribute('aria-pressed') === 'true') || ratingButtons[0]).focus({preventScroll: true});
      };
      statusChildren.push(withSeparator(revert));
    }
    if (feedback) {
      const note = document.createElement('button');
      note.type = 'button';
      note.className = 'link';
      note.dataset.rateAction = 'note';
      note.textContent = t('添加备注');
      note.onclick = () => {
        noteInput.value = feedback.note || '';
        noteDirty = false;
        noteForm.hidden = false;
        noteInput.focus();
      };
      statusChildren.push(withSeparator(note));
      if (feedback.note) {
        const savedNote = document.createElement('span');
        savedNote.className = 'image-rate-note-preview';
        savedNote.textContent = feedback.note;
        statusChildren.push(withSeparator(savedNote));
      }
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
    noteForm.hidden = true;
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
    const feedback = currentImageRating();
    if (!feedback || !canRate(record)) return;
    const index = recordImageIndex();
    onRateImage(record, index, {...feedback, note: noteInput.value.trim()});
    noteForm.hidden = true;
    noteDirty = false;
    renderImageRating();
    ratingStatus.querySelector('[data-rate-action="note"]')?.focus({preventScroll: true});
  };

  async function loadPreview() {
    const index = current;
    if (cards[index].tier >= 2) return;
    setProgress(() => t('正在加载预览图…'));
    try {
      displayTier(index, await fetchTier(index, 'preview'), 2);
      if (current === index && cards[index].tier === 2) setProgress(() => t('预览图'));
    } catch (error) {
      if (current === index && cards[index].tier < 2) {
        setProgress(() => t('已显示本地缩略图。') + ' ' + localizeAppError(error), true);
      }
    }
  }

  async function originalAction(download) {
    const index = current;
    setProgress(() => t('正在读取原图…'));
    link.disabled = true;
    if (originalButton) originalButton.disabled = true;
    try {
      const blob = await fetchTier(index, 'original');
      if (!deck.parentNode) return;
      if (download) {
        const file = document.createElement('a');
        const url = URL.createObjectURL(blob);
        file.href = url;
        file.download = 'moonlight-' + fileSeed + '-' + (index + 1) + '.' + extensions[blob.type];
        document.body.append(file);
        file.click();
        file.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      } else {
        originals.set(index, blob);
        displayTier(index, blob, 3);
      }
      if (index === current) setProgress(() => t(download ? '已准备原图下载。' : '原图'));
    } catch (error) {
      if (index === current) setProgress(() => localizeAppError(error), true);
    } finally {
      link.disabled = false;
      if (originalButton) originalButton.disabled = false;
    }
  }

  function show(index, focus = false) {
    if (!deck.parentNode) return;
    const closingNote = !noteForm.hidden && noteForm.contains(document.activeElement);
    const closingStatusAction = ratingStatus.contains(document.activeElement);
    const nextIndex = ((index % cards.length) + cards.length) % cards.length;
    if (nextIndex !== current) noteForm.hidden = true;
    current = ((index % cards.length) + cards.length) % cards.length;
    const next = (current + 1) % cards.length;
    const back = (current + 2) % cards.length;
    cards.forEach(({card}, i) => {
      const active = i === current;
      let position = 'background';
      if (active) position = 'front';
      else if (!preview && i === next) position = 'next';
      else if (!preview && i === back) position = 'back';
      card.dataset.position = position;
      card.hidden = position === 'background';
      card.inert = !active;
    });
    const active = cards[current];
    setImageRatio(active.image);
    counter.textContent = (current + 1) + ' / ' + cards.length;
    partial.hidden = !record.partialIndices?.includes(recordImageIndex());
    if (remote) {
      setProgress(active.tier === 3 ? () => t('原图') : preview && active.tier === 2 ? () => t('预览图') : '');
      if (preview) void loadPreview();
    } else {
      link.href = urls[current];
      link.download = 'moonlight-' + fileSeed + '-' + (current + 1) + '.' + extensions[images[current].type];
    }
    renderImageRating();
    if (focus) active.card.focus({preventScroll: true});
    else if (closingNote || closingStatusAction) {
      (ratingButtons.find(button => button.getAttribute('aria-pressed') === 'true') || ratingButtons[0]).focus({preventScroll: true});
    }
  }

  function handleKeys(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target.closest('input, textarea, select, [contenteditable="true"]')
        || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    show(current + (event.key === 'ArrowLeft' ? -1 : 1), event.target === cards[current].card);
  }

  const keyTarget = keyboardScope || deck;
  if (cards.length > 1) {
    for (const [offset, name, direction] of [[-1, '上一张', 'left'], [1, '下一张', 'right']]) {
      const arrow = document.createElement('button');
      arrow.type = 'button';
      arrow.className = 'image-deck-nav ' + direction;
      arrow.setAttribute('aria-label', t(name));
      arrow.innerHTML = icon(direction);
      arrow.onclick = () => show(current + offset);
      deck.insertBefore(arrow, caption);
      navigationButtons.push({button: arrow, label: name});
    }
    keyTarget.addEventListener('keydown', handleKeys);
    stage.onpointerdown = event => {
      if (event.isPrimary) suppressClick = false;
      swipe = event.isPrimary && event.pointerType === 'touch'
        ? {id: event.pointerId, x: event.clientX, y: event.clientY} : undefined;
    };
    stage.onpointercancel = () => { swipe = undefined; };
    stage.onpointerup = event => {
      if (swipe?.id !== event.pointerId) return;
      const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
      swipe = undefined;
      // A narrow portrait may offer less room for a horizontal swipe.
      const threshold = Math.min(45, stage.clientWidth / 3);
      suppressClick = Math.max(Math.abs(dx), Math.abs(dy)) >= threshold;
      if (suppressClick && Math.abs(dx) > Math.abs(dy)) show(current + (dx < 0 ? 1 : -1));
    };
  }
  show(initialIndex);
  let unregisterRatingView = () => {};
  const deckView = {
    get currentIndex() { return current; },
    refreshRating(imageIndex) {
      ratingUndo.delete(imageIndex);
      if (recordImageIndex() !== imageIndex) return;
      const focusedAction = ratingStatus.contains(document.activeElement)
        ? document.activeElement.dataset.rateAction : '';
      if (!noteDirty) noteInput.value = currentImageRating()?.note || '';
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
        card.image.alt = preview ? t('第 {n} 张生成的角色图', {n: index + 1}) : '';
        if (!preview) card.card.setAttribute('aria-label', t('放大查看角色图 {n}', {n: index + 1}));
        if (card.failed) card.card.textContent = t('图片载入失败');
      }
      for (const {button, label} of navigationButtons) button.setAttribute('aria-label', t(label));
      if (metadata) metadata.textContent = model + ' · ' + promptLanguageLabel(language) + ' · ' + seed;
      partial.textContent = t('部分结果');
      link.textContent = t('下载原图');
      ratingPanel.setAttribute('aria-label', t('评价'));
      noteCaption.textContent = t('备注');
      noteInput.placeholder = t('哪些细节合你的口味？');
      noteSave.textContent = t('保存备注');
      for (const button of ratingButtons) {
        const rating = button.dataset.rate;
        button.setAttribute('aria-label', t('记录评价 · {rating}', {rating: t(rating)}));
        button.querySelector('span').textContent = t(rating);
      }
      if (originalButton) originalButton.textContent = t('查看原图');
      const focusedRateAction = document.activeElement?.dataset?.rateAction;
      renderImageRating();
      if (focusedRateAction) ratingStatus.querySelector(`[data-rate-action="${focusedRateAction}"]`)?.focus({preventScroll: true});
      setProgress(progressMessage, progressError);
    },
    dispose() {
      unregisterRatingView();
      keyTarget.removeEventListener('keydown', handleKeys);
      ratingPanel.remove();
      deck.remove();
      urls.forEach(url => URL.revokeObjectURL(url));
      mediaURLs.forEach(url => URL.revokeObjectURL(url));
      originals.clear();
    },
  };
  if (ratingForImage && onRateImage) unregisterRatingView = imageRatingSync.register(record.id, deckView);
  return deckView;
}
