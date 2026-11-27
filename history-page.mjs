import {feedbackForTarget, filterPromptHistory, promptHistorySearchText} from './prompt-history.mjs';
import {t} from './i18n.mjs';

export {filterPromptHistory, promptHistorySearchText};

function normalized(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

function includesQuery(value, query) {
  return !query || normalized(value).includes(query);
}

export function imageHistorySearchText(record) {
  return [record.number, `Nº ${record.seed ?? ''}`, record.seed, record.model, record.provider, record.prompt, record.text]
    .filter(value => value !== undefined && value !== null).join(' ');
}

export function filterImageHistory(records, {
  rating = '',
  query = '',
  searchText = imageHistorySearchText,
  ratingForRecord = record => feedbackForTarget(record, 'image'),
} = {}) {
  const needle = normalized(query);
  return records.filter(record => {
    if (rating && ratingForRecord(record)?.rating !== rating) return false;
    return includesQuery(searchText(record), needle);
  });
}

export function findImageRating(promptRecords, imageRecord) {
  if (!imageRecord?.id) return null;
  const candidates = [];
  for (const record of promptRecords) {
    const feedback = feedbackForTarget(record, 'image');
    if (feedback?.imageResultId === imageRecord.id) return feedback;
    // Older feedback did not store the image result ID. Match only an unambiguous cast.
    const language = imageRecord.language;
    const prompt = record.edits?.[language] ?? record.prompt?.[language];
    if (feedback && !feedback.imageResultId && imageRecord.seed === record.seed
        && imageRecord.prompt && imageRecord.prompt === prompt && record.time <= imageRecord.time) candidates.push(feedback);
  }
  return candidates.length === 1 ? candidates[0] : null;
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
      time.textContent = date.toLocaleString(locale || document.documentElement.lang);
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
  heading.textContent = String(value ?? '');
  row.append(heading);
}
