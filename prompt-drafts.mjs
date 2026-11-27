const checkpointKey = 'moonlight-prompt-drafts-pending';
const languages = ['zh', 'en', 'ja'];

export function createPromptDrafts(save, {schedule = setTimeout, cancel = clearTimeout, session} = {}) {
  const pending = new Map();
  const writing = new Map();
  let checkpointed = false;
  const keyFor = (castId, language) => JSON.stringify([castId, language]);

  function updateCheckpoint() {
    try {
      if (writing.size) session?.setItem(checkpointKey, JSON.stringify([...writing.values()]));
      else if (checkpointed) session?.removeItem(checkpointKey);
      checkpointed = writing.size > 0;
    } catch {}
  }

  function submit(drafts) {
    if (!drafts.length) return;
    for (const draft of drafts) writing.set(keyFor(draft.castId, draft.language), draft);
    const acknowledge = saved => {
      if (saved === false) return;
      for (const draft of drafts) {
        const key = keyFor(draft.castId, draft.language);
        if (writing.get(key) === draft) writing.delete(key);
      }
      if (checkpointed) updateCheckpoint();
    };
    const saved = save(drafts);
    if (saved && typeof saved.then === 'function') void saved.then(acknowledge, () => {});
    else acknowledge(saved);
  }

  function flush(entries) {
    const drafts = [];
    for (const [key, draft] of entries) {
      cancel(draft.timer);
      pending.delete(key);
      drafts.push({castId: draft.castId, language: draft.language, value: draft.value});
    }
    submit(drafts);
  }

  return {
    text(record, language, generated) {
      return pending.get(keyFor(record.id, language))?.value ?? record.edits?.[language] ?? generated;
    },
    set(castId, language, value) {
      const key = keyFor(castId, language);
      const existing = pending.get(key);
      if (existing) {
        existing.value = value;
        return;
      }
      const draft = {castId, language, value};
      pending.set(key, draft);
      draft.timer = schedule(() => flush([[key, draft]]), 500);
    },
    flush() { flush(pending); },
    pagehide() {
      flush(pending);
      // A queued Web Lock may outlive navigation. Keep only the unacknowledged drafts for this tab.
      updateCheckpoint();
    },
    recover() {
      let saved;
      try { saved = JSON.parse(session?.getItem(checkpointKey)); } catch {}
      if (!Array.isArray(saved)) return;
      checkpointed = true;
      const drafts = saved.filter(draft => typeof draft?.castId === 'string'
        && languages.includes(draft.language) && typeof draft.value === 'string');
      if (drafts.length) submit(drafts);
      else updateCheckpoint();
    },
  };
}
