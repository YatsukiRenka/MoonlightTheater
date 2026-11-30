import {compatibilityIssue, materialChoices, pool, rowsFor} from './engine.mjs';
import {resolveManualMaterial} from './manual-materials.mjs';

const languages = ['zh', 'en', 'ja'];

function copyMaterials(materials) {
  const copy = Object.create(null);
  for (const [row, entries] of Object.entries(materials ?? {})) copy[row] = [...entries];
  return copy;
}

function isRowAnswer(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && ['id', ...languages].every(key => typeof value[key] === 'string'));
}

function hasText(value) {
  return languages.some(language => value[language].trim());
}

function resolveRowValue(profile, row, value, materials) {
  if (value.id) {
    if (row.kind === 'color') return undefined;
    const entry = (pool(profile, row.id, {}, materials) ?? []).find(option => option.id === value.id);
    return entry ? {entry, type: 'library'} : undefined;
  }
  if (!hasText(value)) return undefined;

  const sourceLanguage = languages.find(candidate => value[candidate].trim());
  const text = value[sourceLanguage].trim();
  const english = value.en.trim();
  const choices = row.kind === 'color'
    ? materials[row.id] ?? []
    : materialChoices(profile, row.id, {}, materials);
  const resolved = resolveManualMaterial(choices, text, english, sourceLanguage);
  if (resolved.updated && resolved.replaced) {
    return {entry: resolved.replaced, type: 'custom'};
  }
  let entry = resolved.entry;
  if (entry.manual && resolved.created) {
    entry = {...entry};
    for (const candidate of languages) {
      if (value[candidate].trim()) entry[candidate] = value[candidate].trim();
    }
  }
  return {
    entry,
    type: entry.manual ? 'custom' : 'library',
    created: Boolean(resolved.created),
  };
}

function addManualValue(materials, row, resolved) {
  if (!resolved.entry.manual || !resolved.created) return materials;
  const entries = [...(materials[row] ?? [])];
  if (!entries.some(entry => entry.id === resolved.entry.id)) entries.push(resolved.entry);
  const updated = Object.assign(Object.create(null), materials);
  updated[row] = entries;
  return updated;
}

function conflictingPreview(issue, candidates) {
  const target = candidates.get(issue.row);
  if (target?.status === 'applied') return target;
  const trigger = candidates.get(issue.triggerRow);
  return trigger?.status === 'applied' ? trigger : undefined;
}

export function prepareAiFill(profile, answerByRowId, {fixed = {}, manualMaterials = {}, language = 'zh'} = {}) {
  const offeredRows = rowsFor(profile, 'draw').filter(row => !row.defaultSetting);
  const candidates = new Map();
  let workingMaterials = copyMaterials(manualMaterials);
  const fixedSelection = Object.assign(Object.create(null), fixed);

  for (const row of offeredRows) {
    if (!Object.hasOwn(answerByRowId ?? {}, row.id)) continue;
    const answer = answerByRowId[row.id];
    if (!isRowAnswer(answer)) continue;
    const resolved = resolveRowValue(profile, row, answer, workingMaterials);
    if (!resolved) continue;

    const status = Object.hasOwn(fixedSelection, row.id) ? 'locked' : 'applied';
    const candidate = {
      row,
      entry: resolved.entry,
      type: resolved.type,
      status,
      created: resolved.created,
    };
    candidates.set(row.id, candidate);

    if (status === 'applied') {
      workingMaterials = addManualValue(workingMaterials, row.id, resolved);
    }
  }

  let selection = Object.assign(Object.create(null), fixedSelection);
  for (const candidate of candidates.values()) {
    if (candidate.status === 'applied') selection[candidate.row.id] = candidate.entry.id;
  }

  while (true) {
    const issue = compatibilityIssue(profile, selection, workingMaterials, language);
    if (!issue) break;
    const dropped = conflictingPreview(issue, candidates);
    if (!dropped) throw new Error(issue.message);
    dropped.status = 'conflict';
    dropped.rule = issue;
    delete selection[dropped.row.id];
  }

  const aiLocks = [];
  const materialChanges = [];
  for (const row of offeredRows) {
    const candidate = candidates.get(row.id);
    if (!candidate) continue;
    if (candidate.status !== 'applied') continue;
    aiLocks.push(candidate.row.id);
    if (candidate.entry.manual && candidate.created) {
      materialChanges.push({row: candidate.row.id, entry: candidate.entry});
    }
  }

  const finalMaterials = copyMaterials(manualMaterials);
  for (const change of materialChanges) {
    const entries = [...(finalMaterials[change.row] ?? [])]
      .filter(entry => entry.id !== change.entry.id);
    entries.push(change.entry);
    finalMaterials[change.row] = entries;
  }

  return {
    fixed: selection,
    manualMaterials: finalMaterials,
    aiLocks,
    materialChanges,
    preview: offeredRows.flatMap(row => {
      const candidate = candidates.get(row.id);
      if (!candidate) return [];
      const {created, ...preview} = candidate;
      return [preview];
    }),
  };
}
