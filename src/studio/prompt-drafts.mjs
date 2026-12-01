import {appendGeneratedCast, hasPromptHistoryDeletionMarkers, promptHistoryRecordIsDeleted} from '../history/prompt-history.mjs';

const checkpointPrefix = 'moonlight-prompt-draft-v1:';
const languages = ['zh', 'en', 'ja'];

function browserStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function validDraft(value) {
  return typeof value?.castId === 'string' && languages.includes(value.language)
    && typeof value.value === 'string' && Number.isSafeInteger(value.updatedAt) && value.updatedAt > 0;
}

function storedEditTimestamp(record, language) {
  const editTime = record?.editTimes?.[language];
  return Number.isSafeInteger(editTime) && editTime > 0
    ? editTime : Number.isSafeInteger(record?.time) ? record.time : 0;
}

export function applyPromptDrafts(model, drafts) {
  let changed = false;
  const deletions = model.promptHistoryDeletions;
  const hasDeletions = hasPromptHistoryDeletionMarkers(model);
  for (const draft of drafts) {
    if (!validDraft(draft)) continue;
    const history = Array.isArray(model.history) ? model.history : [];
    const availableHistory = hasDeletions
      ? history.filter(record => !promptHistoryRecordIsDeleted(model, record?.id)) : history;
    const records = [model.current, ...availableHistory]
      .filter(record => record?.id === draft.castId);
    if (!records.length) continue;
    const latestTime = Math.max(...records.map(record => storedEditTimestamp(record, draft.language)));
    if (draft.updatedAt <= latestTime) continue;
    for (const record of records) {
      const edits = record.edits && typeof record.edits === 'object' && !Array.isArray(record.edits) ? record.edits : {};
      const editTimes = record.editTimes && typeof record.editTimes === 'object' && !Array.isArray(record.editTimes)
        ? record.editTimes : {};
      record.edits = {...edits, [draft.language]: draft.value};
      record.editTimes = {...editTimes, [draft.language]: draft.updatedAt};
    }
    if (model.current?.id === draft.castId) {
      const currentHistory = model.history ?? [];
      const retainedHistory = hasDeletions
        ? currentHistory.filter(record => !promptHistoryRecordIsDeleted(model, record?.id)) : currentHistory;
      model.history = appendGeneratedCast(retainedHistory, model.current, deletions);
    }
    changed = true;
  }
  return changed;
}

export function createPromptDrafts(save, {
  schedule = setTimeout,
  cancel = clearTimeout,
  storage = browserStorage(),
  now = Date.now,
} = {}) {
  const pending = new Map();
  const writing = new Map();
  let lastUpdatedAt = 0;
  const keyFor = (castId, language) => JSON.stringify([castId, language]);
  const checkpointKeyFor = draft => `${checkpointPrefix}${encodeURIComponent(keyFor(draft.castId, draft.language))}`;

  function timestamp(after = 0) {
    const current = Number(now());
    const previous = Number.isSafeInteger(after) ? after : 0;
    lastUpdatedAt = Math.max(Number.isSafeInteger(current) ? current + 1 : Date.now() + 1,
      lastUpdatedAt + 1, previous + 1);
    return lastUpdatedAt;
  }

  function readCheckpoint(draft) {
    try {
      const saved = JSON.parse(storage?.getItem(checkpointKeyFor(draft)));
      return validDraft(saved) && keyFor(saved.castId, saved.language) === keyFor(draft.castId, draft.language)
        ? saved : null;
    } catch { return null; }
  }

  function writeCheckpoint(draft) {
    try {
      const current = readCheckpoint(draft);
      if (!current || current.updatedAt < draft.updatedAt) {
        storage?.setItem(checkpointKeyFor(draft), JSON.stringify(draft));
      }
    } catch {}
  }

  function clearCheckpoint(draft) {
    try {
      const current = readCheckpoint(draft);
      if (current?.updatedAt === draft.updatedAt && current.value === draft.value) {
        storage?.removeItem(checkpointKeyFor(draft));
      }
    } catch {}
  }

  function acknowledge(drafts, saved) {
    if (saved !== true) return;
    for (const draft of drafts) {
      const key = keyFor(draft.castId, draft.language);
      if (writing.get(key) === draft) writing.delete(key);
      clearCheckpoint(draft);
    }
    for (const draft of writing.values()) writeCheckpoint(draft);
  }

  function submit(drafts) {
    if (!drafts.length) return;
    for (const draft of drafts) {
      writing.set(keyFor(draft.castId, draft.language), draft);
      writeCheckpoint(draft);
    }
    try {
      const saved = save(drafts);
      if (saved && typeof saved.then === 'function') void saved.then(value => acknowledge(drafts, value), () => {});
      else acknowledge(drafts, saved);
    } catch {}
  }

  function flush(entries) {
    const drafts = [];
    for (const [key, draft] of entries) {
      cancel(draft.timer);
      pending.delete(key);
      drafts.push({castId: draft.castId, language: draft.language, value: draft.value, updatedAt: draft.updatedAt});
    }
    submit(drafts);
  }

  function checkpointKeys() {
    const keys = [];
    try {
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (typeof key === 'string' && key.startsWith(checkpointPrefix)) keys.push(key);
      }
    } catch {}
    return keys;
  }

  return {
    text(record, language, generated) {
      const key = keyFor(record.id, language);
      const draft = pending.get(key) ?? writing.get(key);
      if (draft && draft.updatedAt > storedEditTimestamp(record, language)) return draft.value;
      return record.edits?.[language] ?? generated;
    },
    set(castId, language, value, after = 0) {
      const key = keyFor(castId, language);
      const existing = pending.get(key);
      if (existing) {
        existing.value = value;
        existing.updatedAt = timestamp(after);
        return;
      }
      const draft = {castId, language, value, updatedAt: timestamp(after)};
      pending.set(key, draft);
      draft.timer = schedule(() => flush([[key, draft]]), 500);
    },
    flush() { flush(pending); },
    pagehide() { flush(pending); },
    recover(readStoredTimestamp = () => 0) {
      const drafts = [];
      for (const key of checkpointKeys()) {
        let saved;
        try { saved = JSON.parse(storage.getItem(key)); } catch {}
        if (!validDraft(saved) || checkpointKeyFor(saved) !== key) {
          try { storage.removeItem(key); } catch {}
          continue;
        }
        let storedAt;
        try { storedAt = readStoredTimestamp(saved.castId, saved.language); } catch { storedAt = null; }
        if (storedAt === null || !Number.isFinite(storedAt) || saved.updatedAt <= storedAt) {
          clearCheckpoint(saved);
          continue;
        }
        drafts.push(saved);
      }
      submit(drafts);
    },
  };
}
