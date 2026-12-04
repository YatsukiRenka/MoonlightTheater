import {materialChoices, pool, rowFor, rowValueCompatible, rowsFor} from './engine.mjs';

const ownValue = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;

export function migrateChibiSelection(sourceProfile, targetProfile, selection) {
  if (!selection || selection.style !== 'chibi' || Object.hasOwn(selection, 'proportion')) return selection;
  const row = rowFor(targetProfile, 'proportion');
  if (!row?.defaultSetting) return selection;
  const sourceHasProportion = sourceProfile
    && rowsFor(sourceProfile, 'draw').some(row => row.id === 'proportion');
  if (sourceHasProportion && sourceProfile.profileVersion !== targetProfile.profileVersion) return selection;
  const chibiAvailable = materialChoices(targetProfile, row.id, selection).some(entry => entry.id === 'chibi_2');
  return {
    ...selection,
    style: targetProfile.settings.defaultStyle,
    proportion: chibiAvailable ? 'chibi_2' : targetProfile.settings[row.defaultSetting],
  };
}

function valueForSharedRow(sourceValue, sourceRow, targetProfile, targetRow, targetSelection, manual, legacy) {
  if (sourceValue === null) return targetRow.probability ? null : undefined;

  const choices = materialChoices(targetProfile, targetRow.id, targetSelection, manual);
  const offered = value => choices.some(entry => entry.id === value);
  if (offered(sourceValue)) return sourceValue;

  if (sourceRow.kind === 'color' && typeof sourceValue === 'string') {
    const mapped = ownValue(legacy?.colours, sourceValue);
    if (mapped && offered(mapped)) return mapped;
  }
  return undefined;
}

function transferSelection(selection = {}, sourceProfile, targetProfile, manual) {
  const sourceRows = rowsFor(sourceProfile, 'draw');
  const targetRows = rowsFor(targetProfile, 'draw');
  const sourceById = new Map(sourceRows.map(row => [row.id, row]));
  const targetById = new Map(targetRows.map(row => [row.id, row]));
  const targetSelection = Object.create(null);
  const origins = new Map();
  const legacyByVersion = ownValue(targetProfile?.legacy, sourceProfile?.profileVersion);

  const applyShared = colorRows => {
    for (const targetRow of targetRows) {
      if ((targetRow.kind === 'color') !== colorRows) continue;
      const sourceRow = sourceById.get(targetRow.id);
      if (!sourceRow || !Object.hasOwn(selection, sourceRow.id)) continue;
      const value = valueForSharedRow(selection[sourceRow.id], sourceRow, targetProfile,
        targetRow, targetSelection, manual, legacyByVersion);
      if (value === undefined) continue;
      targetSelection[targetRow.id] = value;
      origins.set(targetRow.id, sourceRow.id);
    }
  };
  applyShared(false);

  const legacyMappings = [];
  for (const sourceRow of sourceRows) {
    if (targetById.has(sourceRow.id) || !Object.hasOwn(selection, sourceRow.id)) continue;
    const oldId = selection[sourceRow.id];
    const mapping = ownValue(ownValue(legacyByVersion?.rows, sourceRow.id), oldId);
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) continue;
    const entries = Object.entries(mapping);
    const needsPalette = entries.some(([id]) => targetById.get(id)?.kind === 'color');
    legacyMappings.push({sourceRow, mapping, entries, needsPalette});
  }

  // Resolve palette mappings before dependent colors. A mapping can also supply its own palette.
  legacyMappings.sort((a, b) => Number(a.needsPalette) - Number(b.needsPalette));
  for (const {sourceRow, mapping, entries} of legacyMappings) {
    const candidate = {...mapping, ...targetSelection};
    if (!entries.every(([rowId, value]) => pool(targetProfile, rowId, candidate)?.some(entry => entry.id === value))) continue;
    for (const [rowId, value] of entries) {
      if (Object.hasOwn(targetSelection, rowId)) continue;
      targetSelection[rowId] = value;
      origins.set(rowId, sourceRow.id);
    }
  }

  // A valid direct match takes precedence over a legacy replacement for the same row.
  applyShared(true);

  // A version default fills a target row left absent after direct and legacy matches.
  // Apply it only when its value is available for this selection.
  for (const targetRow of targetRows) {
    if (targetRow.probability || Object.hasOwn(targetSelection, targetRow.id)) continue;
    const defaultValue = ownValue(legacyByVersion?.defaults, targetRow.id);
    if (defaultValue === undefined) continue;
    const choices = materialChoices(targetProfile, targetRow.id, targetSelection, manual);
    if (choices.some(entry => entry.id === defaultValue)
        && rowValueCompatible(targetProfile, targetSelection, targetRow.id, defaultValue, manual)) {
      targetSelection[targetRow.id] = defaultValue;
    }
  }

  // A target-only optional row must stay empty unless a legacy mapping carried it.
  // Leaving it absent would let generate() roll it at its normal probability.
  for (const targetRow of targetRows) {
    if (targetRow.probability && !sourceById.has(targetRow.id)
        && !Object.hasOwn(targetSelection, targetRow.id)) {
      targetSelection[targetRow.id] = null;
    }
  }

  return {selection: {...targetSelection}, origins};
}

export function carrySelectionWithOrigins(selection, sourceProfile, targetProfile, manual = {}) {
  return transferSelection(selection, sourceProfile, targetProfile, manual);
}

export function carrySelection(selection, sourceProfile, targetProfile, manual = {}) {
  return carrySelectionWithOrigins(selection, sourceProfile, targetProfile, manual).selection;
}

export function carryLocks(locks, selection, sourceProfile, targetProfile, manual = {}) {
  const {origins} = transferSelection(selection, sourceProfile, targetProfile, manual);
  const result = new Set();

  for (const sourceId of locks || []) {
    for (const [targetId, origin] of origins) {
      if (origin === sourceId) result.add(targetId);
    }
  }
  return [...result];
}
