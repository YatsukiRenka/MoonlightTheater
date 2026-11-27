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

const labels = {
  character: '角色',
  style: '绘制画风',
  time: '时间',
  rating: '评价',
  restore: '恢复',
};

export function renderPromptHistory(container, records, {describe = () => ({}), locale} = {}) {
  const rows = records.map(record => {
    const description = describe(record) ?? {};
    const row = document.createElement('tr');
    row.className = 'history-ledger-row';
    row.setAttribute('role', 'row');

    const number = description.number ?? `Nº ${record.seed}${record.variant ? `·${record.variant}` : ''}`;
    appendRowHeading(row, number);
    appendCell(row, 'character', description.character ?? '');
    appendCell(row, 'style', description.style ?? '');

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
    appendCell(row, 'time', time);

    const feedback = feedbackForTarget(record, 'design');
    appendCell(row, 'rating', feedback ? t(feedback.rating) : t('未评价'));

    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'link history-restore';
    action.dataset.restore = record.id;
    action.textContent = t('恢复');
    appendCell(row, 'restore', action);
    return row;
  });
  container.replaceChildren(...rows);
}

function appendCell(row, key, value) {
  const cell = document.createElement('td');
  cell.setAttribute('role', 'cell');
  cell.dataset.label = t(labels[key]);
  if (value instanceof Node) cell.append(value);
  else cell.textContent = String(value ?? '');
  row.append(cell);
}

function appendRowHeading(row, value) {
  const heading = document.createElement('th');
  heading.scope = 'row';
  heading.setAttribute('role', 'rowheader');
  heading.dataset.label = 'Nº';
  const text = String(value ?? '');
  heading.setAttribute('aria-label', text);
  heading.setAttribute('title', text);
  const prefix = /^Nº\s*/u.exec(text);
  if (prefix) {
    const designation = document.createElement('span');
    designation.className = 'history-ledger-designation';
    designation.textContent = prefix[0].trim();
    heading.append(designation, document.createTextNode(` ${text.slice(prefix[0].length)}`));
  } else {
    heading.textContent = text;
  }
  row.append(heading);
}
