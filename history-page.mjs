import {feedbackForImageResult, feedbackForTarget, feedbacksForImageResult, filterPromptHistory, matchesLegacyImagePrompt, promptHistorySearchText} from './prompt-history.mjs';
import {t} from './i18n.mjs';

export {filterPromptHistory, promptHistorySearchText};

function normalized(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

function includesQuery(value, query) {
  return !query || normalized(value).includes(query);
}

export function imageHistorySearchText(record) {
  return [record.number, imageHistoryDesignation(record), record.seed, record.model, record.provider, record.prompt, record.text]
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

export function reconcileImageHistoryCards(container, entries, records, mountCard, updateCard, updateRating) {
  const visibleIds = new Set(records.map(record => record.id));
  for (const [id, entry] of entries) {
    if (visibleIds.has(id)) continue;
    entry.deck?.dispose();
    entry.card.remove();
    entries.delete(id);
  }

  let next = null;
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index];
    let entry = entries.get(record.id);
    if (entry) {
      if (!sameImageHistoryCardContent(entry.record, record)) updateCard(entry, record);
      entry.record = record;
      updateRating?.(entry);
    } else {
      entry = mountCard(record);
    }
    if (entry.card.parentNode !== container || entry.card.nextElementSibling !== next) {
      container.insertBefore(entry.card, next);
    }
    next = entry.card;
  }
}

function sameImageHistoryCardContent(left, right) {
  const leftFrameIndices = historyFrameIndices(left);
  const rightFrameIndices = historyFrameIndices(right);
  return left.castNo === right.castNo && left.seed === right.seed
    && left.provider === right.provider && left.model === right.model && left.time === right.time
    && left.language === right.language && left.prompt === right.prompt
    && JSON.stringify(left.metrics) === JSON.stringify(right.metrics)
    && left.text === right.text && JSON.stringify(left.sources) === JSON.stringify(right.sources)
    && leftFrameIndices.length === rightFrameIndices.length
    && leftFrameIndices.every((index, slot) => index === rightFrameIndices[slot]);
}

function historyFrameIndices(record) {
  if (Array.isArray(record.imageIndices) && record.imageIndices.length === record.images?.length) {
    return record.imageIndices;
  }
  return Array.from({length: record.images?.length ?? 0}, (_, index) => index);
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

export function renderPromptHistory(container, records, {describe = () => ({}), locale} = {}) {
  const rows = records.map(record => {
    const description = describe(record) ?? {};
    const row = document.createElement('tr');
    row.className = 'history-ledger-row';
    row.setAttribute('role', 'row');

    const number = description.number ?? `Nº ${record.seed}${record.variant ? `·${record.variant}` : ''}`;
    appendRowHeading(row, number);
    appendCell(row, description.character ?? '');
    appendCell(row, description.style ?? '', '绘制画风');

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
    appendCell(row, time);

    const feedback = feedbackForTarget(record, 'design');
    appendCell(row, feedback ? t(feedback.rating) : t('未评价'), '评价');

    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'link history-restore';
    action.dataset.restore = record.id;
    action.textContent = t('恢复');
    appendCell(row, action);
    return row;
  });
  container.replaceChildren(...rows);
}

function appendCell(row, value, mobileLabel) {
  const cell = document.createElement('td');
  cell.setAttribute('role', 'cell');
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
  if (prefix) {
    const designation = document.createElement('span');
    designation.className = 'history-ledger-designation';
    const mark = prefix[0].trimEnd();
    designation.textContent = mark;
    heading.append(designation, document.createTextNode(text.slice(mark.length)));
  } else {
    heading.textContent = text;
  }
  row.append(heading);
}
