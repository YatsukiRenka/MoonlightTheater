// Pure helpers for the ephemeris: the seed set as a catalogue number, the odds column, and where an
// attribute's phrase sits in the written prompt.
import {compatible, generate, pool, rngFor, rowFor} from './engine.mjs';
import {hasGeneratedPrompt} from './prompt-history.mjs';

// The catalogue uses the exact engine seed, with a separate suffix for derived casts.
export function formatSeed(seed, variant) {
  const text = String(seed ?? '');
  return Number.isInteger(variant) && variant > 0 ? `${text}·${variant}` : text;
}

export function matchesBuiltInText(entry, builtIn) {
  return Boolean(entry && builtIn && ['zh', 'en', 'ja'].every(language => entry[language] === builtIn[language]));
}

export const seedRollBlock = '抽取前，请先应用或取消种子';

export function seedRollState(seedOpen, canRoll, attempted = false) {
  const reason = !canRoll ? '所有设定均已锁定' : seedOpen ? seedRollBlock : '';
  const description = reason && (reason !== seedRollBlock || attempted) ? reason : '抽取所有未锁定的设定';
  return {reason, description};
}

export function describeRecentCast(translate, current, number, values) {
  const description = values.length < 2 ? [number, ...values].join(' · ') : translate('{number} · {first} · {second}', {
    number,
    first: values[0],
    second: values[1],
  });
  const accessibleName = translate(current ? '当前角色 · {details}' : '恢复角色 · {details}', {details: description});
  return {description, accessibleName};
}

function castSnapshot(record) {
  return {
    id: record.id,
    seed: record.seed,
    algorithmVersion: record.algorithmVersion ?? 1,
    profileId: record.profileId,
    profileVersion: record.profileVersion,
    selection: {...record.selection},
    prompt: {...record.prompt},
    ...(record.language && {language: record.language}),
  };
}

// Keep original generated cast beside a variant so replay survives history pruning and library edits.
export function deriveCast(source, records = []) {
  // A root record is the source of truth for its own lineage. Resolving it by seed can pick a
  // different legacy root when older records reused the same seed.
  const parentCast = source.parentCast ? castSnapshot(source.parentCast) : castSnapshot(source);
  const variant = lastVariantNumber(parentCast.seed, source, records) + 1;
  return {variant, parentCast};
}

export function lastVariantNumber(seed, current, history) {
  return [...history, current].reduce((highest, record) => {
    if (record?.seed !== seed) return highest;
    const numbers = [record.variant, record.variantCount].filter(Number.isSafeInteger);
    return Math.max(highest, ...numbers);
  }, 0);
}

// Resolve a typed catalogue number to its original generated cast.
export function findParentCast(seed, current, history = []) {
  if (hasGeneratedPrompt(current) && current.seed === seed && current.parentCast) return castSnapshot(current.parentCast);
  for (let index = history.length - 1; index >= 0; index--) {
    const record = history[index];
    if (hasGeneratedPrompt(record) && record.seed === seed && record.parentCast) return castSnapshot(record.parentCast);
  }
  const legacy = history.find(record => hasGeneratedPrompt(record) && record.seed === seed && !record.variant)
    ?? (hasGeneratedPrompt(current) && current.seed === seed && !current.variant ? current : null);
  return legacy ? castSnapshot(legacy) : null;
}

export function replaySavedCast(seed, current, history, profiles, fixed, now = Date.now) {
  const parent = findParentCast(seed, current, history);
  if (!parent || !Object.hasOwn(profiles, parent.profileId)
    || Object.entries(fixed).some(([key, value]) => parent.selection[key] !== value)) return null;
  const stored = history.find(record => record.id === parent.id)
    ?? (current?.id === parent.id ? current : null);
  const variantCount = lastVariantNumber(seed, current, history);
  return {...structuredClone(stored ?? {...parent, time: now(), edits: {}}),
    ...(variantCount ? {variantCount} : {})};
}

export function drawWithSimilarity(profile, seed, options, history, sessionDraws) {
  const historySize = profile.settings.historySize;
  const savedSelections = historySize ? history.slice(-historySize).map(record => record.selection) : [];
  const comparisons = [...savedSelections, ...sessionDraws];
  // Keep separate budgets for saved History and session draws before the engine's window is applied.
  const settings = {...profile.settings, historySize: comparisons.length};
  return generate({...profile, settings}, seed, {...options, history: comparisons});
}

export function releaseCastLocks(model) {
  model.locks = [];
  model.prefs.branch = '';
}

export function supersededPromptEdit(previous, nextPrompt, language, pending = null) {
  const edited = previous?.edits?.[language];
  const undo = typeof edited === 'string' && edited !== previous.prompt[language] ? edited : pending;
  return undo === nextPrompt[language] ? null : undo;
}

// The base weight share of the current value: its weight over the pool's total, scaled by the
// chance that an optional attribute appears at all. Manual values have no share (null, shown 固定).
export function weightShare(profile, key, selection, manual) {
  const row = rowFor(profile, key);
  const id = selection?.[key];
  if (manual?.[key]?.some(entry => entry.id === id)) return null;
  const chance = row?.probability ? profile.settings[row.probability] : 1;
  if (id == null) return row?.probability ? 1 - chance : null;
  const list = pool(profile, key, selection, manual);
  if (!Array.isArray(list)) return null;
  const total = list.reduce((sum, entry) => sum + (entry.weight ?? 1), 0);
  const entry = list.find(item => item.id === id);
  return entry && total > 0 ? chance * (entry.weight ?? 1) / total : null;
}

export function formatShare(share) {
  if (share == null || !Number.isFinite(share)) return null;
  const percent = share * 100;
  if (percent > 0 && percent < .1) return '<0.1%';
  return `${percent >= 10 || percent === 0 ? Math.round(percent) : percent.toFixed(1)}%`;
}

// Check what a single reroll can actually replace, including optional omissions and fixed traits.
export function hasRerollCandidate(profile, key, fixed, manual, current) {
  const row = rowFor(profile, key);
  if (!row) return false;
  if (row.probability && current !== null && !compatible(profile, {...fixed, [key]: null}, manual)) return true;
  const hasCandidate = selection => (pool(profile, key, selection, manual) ?? []).some(entry =>
    entry.id !== current && (entry.weight ?? 1) > 0
    && !compatible(profile, {...selection, [key]: entry.id}, manual));
  if (row.kind === 'color' && !fixed[row.source]) {
    const sources = pool(profile, row.source, {});
    if (!Array.isArray(sources)) return false;
    return sources.some(entry => entry.weight > 0 && hasCandidate({...fixed, [row.source]: entry.id}));
  }
  return hasCandidate(fixed);
}

// Where a value's phrase sits in the prompt, as [start, end), or null. The prompt drops a value's
// closing full stop, so the phrase is searched without it.
export function phraseRange(text, phrase) {
  const needle = String(phrase ?? '').trim().replace(/[。.!！]+$/u, '').trim();
  if (!needle) return null;
  const start = String(text ?? '').indexOf(needle);
  return start < 0 ? null : [start, start + needle.length];
}

export function seededPreset(profile, key, seed) {
  const row = rowFor(profile, key);
  if (!row?.defaultSetting) return undefined;
  if (row.seeded === false) return profile.settings[row.defaultSetting];
  const entries = pool(profile, row.id, {});
  if (!Array.isArray(entries) || !entries.length) return undefined;
  return entries[Math.floor(rngFor(`${seed}|${key}`)() * entries.length)].id;
}

// The engine treats style as a preset: unless fixed it uses the default style. An unlocked style
// rolls evenly from the seed, so replays reproduce it.
export function seededStyle(profile, seed) {
  return seededPreset(profile, 'style', seed);
}

// An unlocked presentation follows its row's preset policy, so replays stay stable.
export function seededPresentation(profile, seed) {
  return seededPreset(profile, 'presentation', seed);
}
