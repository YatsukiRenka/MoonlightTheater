import {declaredCompatibilityRules, nativeEntries, rowsFor, validate} from './engine.mjs';
import {pruneUnmatchedModelData} from './design-library.mjs';

function clone(value) {
 return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function restorePreviewPresentationAspects(userLibrary, oldRelease) {
 // Early 0.2.0 previews were saved before presentation aspects existed.
 if (oldRelease.profileVersion !== '0.2.0' || !Array.isArray(userLibrary.presentations)) return userLibrary;
 const aspects = new Map(oldRelease.presentations.map(entry => [entry.id, entry.aspect]));
 const presentations = userLibrary.presentations.map(entry => {
  const aspect = aspects.get(entry.id);
  return aspect && !Object.hasOwn(entry, 'aspect') ? {...entry, aspect} : entry;
 });
 return {...userLibrary, presentations};
}

function isObject(value) {
 return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function equalIgnoringMissingJapanese(value, baseline) {
 if (Object.is(value, baseline)) return true;
 if (Array.isArray(value) || Array.isArray(baseline)) {
  return Array.isArray(value) && Array.isArray(baseline) && value.length === baseline.length
   && value.every((item, index) => equalIgnoringMissingJapanese(item, baseline[index]));
 }
 if (isObject(value) || isObject(baseline)) {
  if (!isObject(value) || !isObject(baseline)) return false;
  const keys = new Set([...Object.keys(value), ...Object.keys(baseline)]);
  for (const key of keys) {
   if (key === 'ja' && !Object.hasOwn(value, key) && typeof baseline[key] === 'string') continue;
   if (Object.hasOwn(value, key) !== Object.hasOwn(baseline, key)) return false;
   if (Object.hasOwn(value, key) && !equalIgnoringMissingJapanese(value[key], baseline[key])) return false;
  }
  return true;
 }
 return false;
}

function comparisonRelease(storedLibrary, release, official) {
 // The last local 0.2.0 build already had 0.2.1 content and its new row declarations.
 if (release.profileVersion === '0.2.0' && official.profileVersion === '0.2.1'
  && equalIgnoringMissingJapanese(storedLibrary.rows, official.rows)) {
  return {...official, profileVersion: release.profileVersion};
 }
 return release;
}

function changedFields(value, baseline, prefix = '') {
 if (equalIgnoringMissingJapanese(value, baseline)) return [];
 if (isObject(value) && isObject(baseline)) {
  const fields = [];
  const keys = new Set([...Object.keys(value), ...Object.keys(baseline)]);
  for (const key of keys) {
   if (key === 'ja' && !Object.hasOwn(value, key) && typeof baseline[key] === 'string') continue;
   const path = prefix ? `${prefix}.${key}` : key;
   const valueHas = Object.hasOwn(value, key);
   const baselineHas = Object.hasOwn(baseline, key);
   if (!valueHas || !baselineHas) fields.push(path);
   else fields.push(...changedFields(value[key], baseline[key], path));
  }
  return fields;
 }
 return [prefix || '*'];
}

function mergeObjectChanges(baseline, userValue, newValue, prefix = '') {
 const result = {};
 const changed = [];
 const keys = new Set([
  ...Object.keys(baseline || {}),
  ...Object.keys(userValue || {}),
  ...Object.keys(newValue || {}),
 ]);

 for (const key of keys) {
  const baselineHas = Object.hasOwn(baseline || {}, key);
  const userHas = Object.hasOwn(userValue || {}, key);
  const newHas = Object.hasOwn(newValue || {}, key);
  const path = prefix ? `${prefix}.${key}` : key;

  if (key === 'ja' && baselineHas && !userHas && typeof baseline[key] === 'string') {
   if (newHas) result[key] = clone(newValue[key]);
   continue;
  }

  const unchanged = baselineHas === userHas
   && (!userHas || equalIgnoringMissingJapanese(userValue[key], baseline[key]));
  if (unchanged) {
   if (newHas) result[key] = clone(newValue[key]);
   continue;
  }

  if (!userHas) {
   changed.push(path);
   continue;
  }

  if (isObject(userValue[key]) && (baseline[key] === undefined || isObject(baseline[key]))
   && (newValue[key] === undefined || isObject(newValue[key]))) {
   const nested = mergeObjectChanges(
    baselineHas ? baseline[key] : {},
    userValue[key],
    newHas ? newValue[key] : {},
    path,
   );
   if (Object.keys(nested.value).length || (Object.keys(userValue[key]).length === 0 && !newHas)) {
    result[key] = nested.value;
   }
   changed.push(...nested.changed);
   if (!nested.changed.length) changed.push(path);
   continue;
  }

  result[key] = clone(userValue[key]);
  changed.push(path);
 }

 return {value: result, changed};
}

function omitFields(value, fields) {
 return Object.fromEntries(Object.entries(value || {}).filter(([key]) => !fields.has(key)));
}

function collectionFor(profile, row) {
 const entries = nativeEntries(profile, row.id);
 return Array.isArray(entries) ? entries : [];
}

function setCollection(profile, row, entries) {
 if (row.kind === 'pool') profile.pools[row.collection] = entries;
 else profile[row.collection] = entries;
}

function validateMergedProfile(profile) {
 return validate(pruneUnmatchedModelData(profile));
}

function colorIdentity(entry, legacyColors) {
 if (!entry || typeof entry.zh !== 'string') return entry?.zh;
 return Object.hasOwn(legacyColors, entry.zh) ? legacyColors[entry.zh] : entry.zh;
}

function mapLegacyColors(entries, legacyColors) {
 return entries.map(entry => {
  const mapped = colorIdentity(entry, legacyColors);
  return mapped === entry?.zh ? entry : {...entry, zh: mapped};
 });
}

function addCriticalRules(profile, criticalIds) {
 const add = (rowId, ids) => {
  if (!Array.isArray(ids)) return;
  if (!criticalIds.has(rowId)) criticalIds.set(rowId, new Set());
  for (const id of ids) criticalIds.get(rowId).add(id);
 };

 for (const rule of declaredCompatibilityRules(profile)) {
  if (rule.when) add(rule.when.row, rule.when.ids);
  add(rule.row, rule.allow);
  add(rule.row, rule.deny);
 }
}

function criticalIdsFor(profile) {
 const criticalIds = new Map();
 addCriticalRules(profile, criticalIds);
 for (const row of rowsFor(profile)) {
  const defaultId = row.defaultSetting && profile.settings?.[row.defaultSetting];
  if (defaultId) {
   if (!criticalIds.has(row.id)) criticalIds.set(row.id, new Set());
   criticalIds.get(row.id).add(defaultId);
  }
 }
 return criticalIds;
}

function insertInReleaseOrder(entries, newEntries, keyOf) {
 const byKey = new Map(entries.map(entry => [keyOf(entry), entry]));
 const newKeys = new Set(newEntries.map(keyOf));
 const ordered = newEntries.filter(entry => byKey.has(keyOf(entry))).map(entry => byKey.get(keyOf(entry)));
 return [...ordered, ...entries.filter(entry => !newKeys.has(keyOf(entry)))];
}

function reviseKeptAfterRestore(report, descriptor, replacedFields) {
 report.kept = report.kept.flatMap(entry => {
  if (entry.row !== descriptor.row || entry.id !== descriptor.id
   || (entry.palette && entry.palette !== descriptor.palette)) return [entry];
  if (entry.action === 'deleted' || replacedFields.includes('*')) return [];
  if (!Array.isArray(entry.fields)) return [entry];
  const fields = entry.fields.filter(field => !replacedFields.includes(field));
  return fields.length ? [{...entry, fields}] : [];
 });
}

function mergeCollection({
 row,
 oldEntries,
 userEntries,
 newEntries,
 keyOf,
 criticalIds,
 report,
 describe,
 mergeMatched,
 changedOf = changedFields,
 retiredChangedOf = changedOf,
 prepareUserEntry = clone,
}) {
 const oldById = new Map(oldEntries.map(entry => [keyOf(entry), entry]));
 const userById = new Map(userEntries.map(entry => [keyOf(entry), entry]));
 const newById = new Map(newEntries.map(entry => [keyOf(entry), entry]));
 const result = [];
 const mustKeep = criticalIds.get(row.id) || new Set();

 for (const newEntry of newEntries) {
  const id = keyOf(newEntry);
  const oldEntry = oldById.get(id);
  const userEntry = userById.get(id);

  if (oldEntry && !userEntry) {
   if (mustKeep.has(id)) {
    result.push(clone(newEntry));
    report.notCarriedOver.push({...describe(newEntry), action: 'deleted', reason: 'required'});
   } else {
    report.kept.push({...describe(oldEntry), action: 'deleted'});
   }
   continue;
  }

  if (!oldEntry && userEntry) {
   const merged = mergeMatched({}, userEntry, newEntry, id);
   result.push(merged.value);
   report.kept.push({...describe(userEntry), action: 'added', fields: merged.changed});
   continue;
  }

  if (oldEntry && userEntry) {
   const changes = changedOf(userEntry, oldEntry);
   const merged = mergeMatched(oldEntry, userEntry, newEntry, id);
   result.push(merged.value);
   if (changes.length) {
    report.kept.push({...describe(userEntry), action: 'changed', fields: changes});
   }
   continue;
  }

  result.push(clone(newEntry));
 }

 for (const userEntry of userEntries) {
  const id = keyOf(userEntry);
  if (newById.has(id)) continue;
  const oldEntry = oldById.get(id);
  if (!oldEntry) {
   result.push(prepareUserEntry(userEntry));
   report.kept.push({...describe(userEntry), action: 'added', fields: ['*']});
  } else {
   const changes = retiredChangedOf(userEntry, oldEntry);
   if (changes.length) {
    result.push(prepareUserEntry(userEntry));
    report.kept.push({...describe(userEntry), action: 'preserved-retired', fields: changes});
   }
  }
 }

 let ordered = result;
 const required = !row.probability;
 const positive = entry => (entry.weight ?? (row.kind === 'color' ? 1 : 0)) > 0;
 if (required && row.weighted && !ordered.some(positive)) {
  const eligible = newEntries.filter(positive);
  const present = new Set(ordered.map(keyOf));
  const fallback = eligible.find(entry => !present.has(keyOf(entry))) ?? eligible[0];
  if (fallback) {
   const existing = ordered.find(entry => keyOf(entry) === keyOf(fallback));
   if (!existing) {
    ordered = insertInReleaseOrder([...ordered, clone(fallback)], newEntries, keyOf);
   } else if (Object.hasOwn(fallback, 'weight')) {
    existing.weight = fallback.weight;
   } else {
    delete existing.weight;
   }
   const descriptor = describe(fallback);
   const fields = existing ? ['weight'] : ['*'];
   reviseKeptAfterRestore(report, descriptor, fields);
   report.notCarriedOver.push({...descriptor, action: 'restored', reason: 'required', fields});
  }
 }
 if (required && !ordered.length && newEntries.length) {
  ordered = [clone(newEntries[0])];
  const descriptor = describe(newEntries[0]);
  reviseKeptAfterRestore(report, descriptor, ['*']);
  report.notCarriedOver.push({...descriptor, action: 'restored', reason: 'required'});
 }
 return ordered;
}

function sameRelease(oldRelease, newRelease) {
 return equalIgnoringMissingJapanese(newRelease, oldRelease);
}

const specialCollections = new Set(['branches', 'palettes', 'styles', 'presentations']);

function matchingRow(rows, targetRow) {
 return rows.find(row => row.id === targetRow.id)
  || (specialCollections.has(targetRow.collection)
   ? rows.find(row => row.collection === targetRow.collection)
   : undefined);
}

function colorMappingsFor(targetPaletteRow, targetRows, oldRows, userRows, oldPaletteRow, userPaletteRow) {
 if (!targetPaletteRow || !oldPaletteRow || !userPaletteRow) return [];
 return targetRows.filter(row => row.kind === 'color' && row.source === targetPaletteRow.id)
  .flatMap(row => {
   const oldRow = oldRows.find(candidate => candidate.id === row.id);
   const userRow = userRows.find(candidate => candidate.id === row.id);
   if (!oldRow || !userRow || oldRow.source !== oldPaletteRow.id || userRow.source !== userPaletteRow.id) return [];
   return [{row, oldRow, userRow}];
  });
}

function collectOldOnlyChanges(userLibrary, oldRelease, newRelease, report) {
 const newRows = rowsFor(newRelease);
 const userRows = rowsFor(userLibrary);
 for (const oldRow of rowsFor(oldRelease)) {
  if (matchingRow(newRows, oldRow) || oldRow.kind === 'color') continue;
  const userRow = matchingRow(userRows, oldRow);
  if (!userRow) continue;
  const oldEntries = collectionFor(oldRelease, oldRow);
  const userEntries = collectionFor(userLibrary, userRow);
  const oldById = new Map(oldEntries.map(entry => [entry.id, entry]));
  for (const entry of userEntries) {
   const oldEntry = oldById.get(entry.id);
   const fields = oldEntry ? changedFields(entry, oldEntry) : ['*'];
   if (fields.length) report.notCarriedOver.push({row: oldRow.id, id: entry.id, fields});
  }
 }
}

function mergeColors({paletteId, mapping, oldPalette, userPalette, newPalette, legacyColors, report, criticalIds}) {
 const {row: colorRow, oldRow, userRow} = mapping;
 const oldEntries = mapLegacyColors(oldPalette?.[oldRow.collection] || [], legacyColors);
 const userEntries = mapLegacyColors(userPalette?.[userRow.collection] || [], legacyColors);
 const newEntries = newPalette?.[colorRow.collection] || [];
 return mergeCollection({
  row: colorRow,
  oldEntries,
  userEntries,
  newEntries,
  keyOf: entry => entry.zh,
  criticalIds,
  report,
  describe: entry => ({row: colorRow.id, palette: paletteId, id: entry.zh}),
  mergeMatched: (oldEntry, userEntry, newEntry) => mergeObjectChanges(oldEntry, userEntry, newEntry),
 });
}

function collectionChangeFields(userEntries, oldEntries, keyOf) {
 const oldById = new Map(oldEntries.map(entry => [keyOf(entry), entry]));
 const userById = new Map(userEntries.map(entry => [keyOf(entry), entry]));
 const fields = [];
 for (const entry of userEntries) {
  const id = keyOf(entry);
  const oldEntry = oldById.get(id);
  if (!oldEntry) fields.push(`+${id}`);
  else fields.push(...changedFields(entry, oldEntry).map(field => `${id}.${field}`));
 }
 for (const entry of oldEntries) {
  const id = keyOf(entry);
  if (!userById.has(id)) fields.push(`-${id}`);
 }
 return fields;
}

function paletteChangedFields(userPalette, oldPalette, colorMappings, legacyColors) {
 const colorCollections = colorCollectionNames(colorMappings);
 const fields = changedFields(omitFields(userPalette, colorCollections), omitFields(oldPalette, colorCollections));
 for (const mapping of colorMappings) {
  const oldEntries = mapLegacyColors(oldPalette?.[mapping.oldRow.collection] || [], legacyColors);
  const userEntries = mapLegacyColors(userPalette?.[mapping.userRow.collection] || [], legacyColors);
  fields.push(...collectionChangeFields(userEntries, oldEntries, entry => entry.zh)
   .map(field => `${mapping.row.collection}.${field}`));
 }
 return fields;
}

function mergePalette(oldEntry, userEntry, newEntry, id, colorMappings, legacyColors, report, criticalIds) {
 const colorCollections = colorCollectionNames(colorMappings);
 const oldBase = omitFields(oldEntry, colorCollections);
 const userBase = omitFields(userEntry, colorCollections);
 const newBase = omitFields(newEntry, colorCollections);
 const merged = mergeObjectChanges(oldBase, userBase, newBase);
 const value = merged.value;

 for (const mapping of colorMappings) {
  const {row} = mapping;
  value[row.collection] = mergeColors({
   paletteId: id,
   mapping,
   oldPalette: oldEntry,
   userPalette: userEntry,
   newPalette: newEntry,
   legacyColors,
   report,
   criticalIds,
  });
 }
 return {...merged, value};
}

function colorCollectionNames(colorMappings) {
 return new Set(colorMappings.flatMap(({row, oldRow, userRow}) => [
  row.collection, oldRow.collection, userRow.collection,
 ]));
}

function preparePaletteEntry(entry, colorMappings, legacyColors) {
 const copy = clone(entry);
 for (const mapping of colorMappings) {
  const colors = mapLegacyColors(entry[mapping.userRow.collection] || [], legacyColors);
  if (mapping.userRow.collection !== mapping.row.collection) delete copy[mapping.userRow.collection];
  if (mapping.oldRow.collection !== mapping.row.collection) delete copy[mapping.oldRow.collection];
  copy[mapping.row.collection] = colors;
 }
 return copy;
}

function reportUnsupportedChanges(userLibrary, oldRelease, report) {
 for (const key of ['rules', 'note', 'schemaVersion', 'profileVersion', 'groups', 'rows',
  'promptLayout', 'placeholders', 'legacy']) {
  const fields = changedFields(userLibrary[key], oldRelease[key]);
  if (fields.length) report.notCarriedOver.push({section: key, fields});
 }
}

function mergeSettings(userLibrary, oldRelease, profile, report) {
 const oldSettings = oldRelease.settings || {};
 const userSettings = userLibrary.settings || {};
 const keys = new Set([...Object.keys(oldSettings), ...Object.keys(userSettings)]);
 for (const key of keys) {
  const oldHas = Object.hasOwn(oldSettings, key);
  const userHas = Object.hasOwn(userSettings, key);
  const oldValue = oldSettings[key];
  const value = userSettings[key];
  const changed = oldHas !== userHas || (userHas && !equalIgnoringMissingJapanese(value, oldValue));
  if (!changed) continue;

  if (userHas && typeof value === 'number' && typeof oldValue === 'number'
   && Object.hasOwn(profile.settings, key)) {
   profile.settings[key] = value;
   report.kept.push({kind: 'setting', id: key, value});
  } else {
   report.notCarriedOver.push({section: 'settings', id: key, fields: ['value']});
  }
 }
}

export function mergeOfficialRelease(storedLibrary, release, newRelease) {
 validate(release);
 validate(newRelease);
 const oldRelease = comparisonRelease(storedLibrary, release, newRelease);
 const userLibrary = restorePreviewPresentationAspects(storedLibrary, oldRelease);
 const report = {
  changed: !equalIgnoringMissingJapanese(userLibrary, oldRelease),
  kept: [],
  notCarriedOver: [],
 };

 if (!report.changed) return {profile: validateMergedProfile(clone(newRelease)), report};

 if (sameRelease(oldRelease, newRelease) && report.changed) {
  try {
   validate(userLibrary);
   report.kept.push({section: 'profile', fields: changedFields(userLibrary, oldRelease)});
   return {profile: validateMergedProfile(clone(userLibrary)), report};
  } catch {}
 }

 const profile = clone(newRelease);
 const oldRows = rowsFor(oldRelease);
 const userRows = rowsFor(userLibrary);
 const targetRows = rowsFor(newRelease);
 const legacyColors = newRelease.legacy?.[oldRelease.profileVersion]?.colours || {};
 const criticalIds = criticalIdsFor(newRelease);

 collectOldOnlyChanges(userLibrary, oldRelease, newRelease, report);

 for (const row of targetRows) {
  if (row.kind === 'color') continue;
  const oldRow = matchingRow(oldRows, row);
  const userRow = matchingRow(userRows, row);
  if (!oldRow || !userRow) continue;

  const oldEntries = collectionFor(oldRelease, oldRow);
  const userEntries = collectionFor(userLibrary, userRow);
  const newEntries = collectionFor(newRelease, row);
  const colorMappings = row.kind === 'palette'
   ? colorMappingsFor(row, targetRows, oldRows, userRows, oldRow, userRow)
   : [];
  const paletteColorCollections = colorCollectionNames(colorMappings);
  const mergedEntries = mergeCollection({
   row,
   oldEntries,
   userEntries,
   newEntries,
   keyOf: entry => entry.id,
   criticalIds,
   report,
   describe: entry => ({row: row.id, id: entry.id}),
   changedOf: row.kind === 'palette'
    ? (userEntry, oldEntry) => changedFields(
     omitFields(userEntry, paletteColorCollections),
     omitFields(oldEntry, paletteColorCollections),
    )
    : changedFields,
   retiredChangedOf: row.kind === 'palette'
    ? (userEntry, oldEntry) => paletteChangedFields(userEntry, oldEntry, colorMappings, legacyColors)
    : changedFields,
   prepareUserEntry: row.kind === 'palette'
    ? entry => preparePaletteEntry(entry, colorMappings, legacyColors)
    : clone,
   mergeMatched: row.kind === 'palette'
    ? (oldEntry, userEntry, newEntry, id) => mergePalette(
     oldEntry, userEntry, newEntry, id, colorMappings, legacyColors, report, criticalIds,
    )
    : (oldEntry, userEntry, newEntry) => mergeObjectChanges(oldEntry, userEntry, newEntry),
  });
  setCollection(profile, row, mergedEntries);
 }

 mergeSettings(userLibrary, oldRelease, profile, report);
 reportUnsupportedChanges(userLibrary, oldRelease, report);
 return {profile: validateMergedProfile(profile), report};
}
