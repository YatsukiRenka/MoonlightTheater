import {compatibilityIssue, materialChoices, pool, rowsFor} from '../engine/engine.mjs';
import {manualTextLimit, resolveManualMaterial} from '../engine/manual-materials.mjs';
import {t} from '../ui/i18n.mjs';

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

function normalizeText(text) {
  return text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

function normalizeAnswer(value) {
  return Object.fromEntries(languages.map(language => [language, normalizeText(value[language])]));
}

function hasText(value) {
  return languages.some(language => value[language]);
}

function rejectedCustomText(row) {
  return {
    row,
    type: 'custom',
    status: 'conflict',
    rule: {
      row: row.id,
      messages: Object.fromEntries(languages.map(locale => [
        locale,
        t('每种语言最多 240 字符。', undefined, locale),
      ])),
    },
  };
}

function resolveRowValue(profile, row, value, materials, selection) {
  if (value.id) {
    if (row.kind === 'color') return undefined;
    const entry = (pool(profile, row.id, {}, materials) ?? []).find(option => option.id === value.id);
    return entry ? {entry, type: 'library'} : undefined;
  }
  const textValues = normalizeAnswer(value);
  if (languages.some(locale => textValues[locale].length > manualTextLimit)) {
    return {issue: rejectedCustomText(row)};
  }
  if (!hasText(textValues)) return undefined;

  const sourceLanguage = languages.find(candidate => textValues[candidate]);
  const text = textValues[sourceLanguage];
  const english = textValues.en;
  const choices = row.kind === 'color'
    ? pool(profile, row.id, selection, materials) ?? []
    : materialChoices(profile, row.id, {}, materials);
  let resolved;
  if (row.kind === 'color') {
    const native = resolveManualMaterial(choices, text, english, sourceLanguage);
    resolved = native.created
      ? resolveManualMaterial(materials[row.id] ?? [], text, english, sourceLanguage)
      : native;
  } else {
    resolved = resolveManualMaterial(choices, text, english, sourceLanguage);
  }
  if (resolved.updated && resolved.replaced) {
    return {entry: resolved.replaced, type: 'custom'};
  }
  let entry = resolved.entry;
  if (entry.manual && resolved.created) {
    entry = {...entry};
    for (const candidate of languages) {
      if (textValues[candidate]) entry[candidate] = textValues[candidate];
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

function copyAnswers(answers) {
  return Object.assign(Object.create(null), answers ?? {});
}

function mergePreservedPreview(profile, prepared, preserved) {
  if (!preserved.size) return prepared;
  const byRow = new Map(prepared.preview.map(candidate => [candidate.row.id, candidate]));
  for (const [rowId, candidate] of preserved) {
    if (!byRow.has(rowId)) byRow.set(rowId, candidate);
  }
  const preview = rowsFor(profile, 'draw').flatMap(row => {
    const candidate = byRow.get(row.id);
    return candidate ? [candidate] : [];
  });
  return {...prepared, preview};
}

function candidateRule(rules) {
  const messages = Object.fromEntries(languages.map(language => [
    language,
    [...new Set(rules.map(rule => rule.messages?.[language]).filter(Boolean))].join(' / '),
  ]));
  const first = rules[0];
  return {row: first.row, triggerRow: first.triggerRow, messages};
}

function nativeColorMatch(profile, row, answer, selection, manual) {
  const values = normalizeAnswer(answer);
  const sourceLanguage = languages.find(language => values[language]);
  const choices = pool(profile, row.id, selection, manual) ?? [];
  return choices.length > 0 && !resolveManualMaterial(choices, values[sourceLanguage], values.en, sourceLanguage).created;
}

export function drawAiFillWithFallback(profile, answerByRowId, options = {}, draw) {
  const answers = copyAnswers(answerByRowId);
  const preserved = new Map();
  const effectivePalettes = Object.create(null);

  while (true) {
    const prepared = prepareAiFill(profile, answers, {...options, effectivePalettes});
    const fixed = Object.assign(Object.create(null), effectivePalettes, prepared.fixed);
    let result;
    try {
      result = draw(fixed, prepared.manualMaterials);
    } catch (error) {
      const details = error?.aiFill;
      if (!['missing-candidate', 'missing-branch'].includes(details?.kind) || !Array.isArray(details.rules)) {
        throw error;
      }
      let removed = false;
      for (const candidate of prepared.preview) {
        if (candidate.status !== 'applied') continue;
        const rowId = candidate.row.id;
        const rules = details.rules.filter(rule => rule.row === rowId || rule.triggerRow === rowId);
        if (!rules.length) continue;
        delete answers[rowId];
        preserved.set(rowId, {...candidate, status: 'conflict', rule: candidateRule(rules)});
        removed = true;
      }
      if (!removed) throw error;
      continue;
    }

    // Reuse a drawn palette to check a matching native color without locking the palette in the cast.
    let reconcile = false;
    for (const {row, status, type} of prepared.preview) {
      if (status !== 'applied' || type !== 'custom' || row.kind !== 'color' || Object.hasOwn(fixed, row.source)) continue;
      const palette = result.selection[row.source];
      if (palette && nativeColorMatch(profile, row, answers[row.id], result.selection, prepared.manualMaterials)) {
        effectivePalettes[row.source] = palette;
        reconcile = true;
      }
    }
    if (!reconcile) return {prepared: mergePreservedPreview(profile, prepared, preserved), result};
  }
}

export function prepareAiFill(profile, answerByRowId, {
  fixed = {}, manualMaterials = {}, language = 'zh', effectivePalettes = {},
} = {}) {
  const offeredRows = rowsFor(profile, 'draw').filter(row => !row.defaultSetting && row.aiFill !== false);
  const paletteRows = offeredRows.filter(row => row.kind === 'palette');
  const candidates = new Map();
  let workingMaterials = copyMaterials(manualMaterials);
  const fixedSelection = Object.assign(Object.create(null), fixed);
  const workingSelection = Object.assign(Object.create(null), effectivePalettes, fixedSelection);

  for (const row of [...paletteRows, ...offeredRows.filter(row => row.kind !== 'palette')]) {
    if (!Object.hasOwn(answerByRowId ?? {}, row.id)) continue;
    const answer = answerByRowId[row.id];
    if (!isRowAnswer(answer)) continue;
    const resolved = resolveRowValue(profile, row, answer, workingMaterials, workingSelection);
    if (!resolved) continue;
    if (resolved.issue) {
      candidates.set(row.id, resolved.issue);
      continue;
    }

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
      workingSelection[row.id] = resolved.entry.id;
    }
  }

  const selection = Object.assign(Object.create(null), fixedSelection);
  for (const candidate of candidates.values()) {
    if (candidate.status === 'applied') selection[candidate.row.id] = candidate.entry.id;
  }

  while (true) {
    const checkedSelection = Object.assign(Object.create(null), effectivePalettes, selection);
    const issue = compatibilityIssue(profile, checkedSelection, workingMaterials, language);
    if (!issue) break;
    const dropped = conflictingPreview(issue, candidates);
    if (!dropped) throw new Error(issue.message);
    dropped.status = 'conflict';
    dropped.rule = issue;
    delete selection[dropped.row.id];
  }

  const rejectedPalettes = paletteRows.flatMap(palette => {
    const candidate = candidates.get(palette.id);
    return candidate?.status === 'conflict' && !Object.hasOwn(fixedSelection, palette.id)
      ? [[palette.id, candidate]]
      : [];
  });
  if (rejectedPalettes.length) {
    const fallbackAnswers = copyAnswers(answerByRowId);
    for (const [palette] of rejectedPalettes) delete fallbackAnswers[palette];
    const fallback = prepareAiFill(profile, fallbackAnswers, {
      fixed,
      manualMaterials,
      language,
      effectivePalettes,
    });
    return mergePreservedPreview(profile, fallback, new Map(rejectedPalettes));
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
