import {nativeEntries, profileRuleFields, rowsFor, validate} from './engine.mjs';
import {importManualMaterials} from './manual-materials.mjs';
import {t} from '../ui/i18n.mjs';

export const maximumLibraryWeight = 1_000_000;
export function validateLibraryWeights(profile, {knownProfiles = [], archived = false} = {}) {
  function check(entries, findEntries, key) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!entry || !Object.hasOwn(entry, 'weight')) continue;
      const {weight} = entry;
      if (!Number.isFinite(weight) || weight < 0
        || (!archived && weight > maximumLibraryWeight && !knownProfiles.some(known =>
          findEntries(known)?.some(previous => key(previous) === key(entry) && previous.weight === weight)))) {
        throw new Error(t(archived ? '素材权重必须是非负有限数值。' : '素材权重必须是 0 到 1,000,000 之间的有限数值。'));
      }
    }
  }
  const rows = rowsFor(profile);
  for (const row of rows) {
    if (!row.weighted) continue;
    if (row.kind === 'color') {
      const paletteRow = rows.find(candidate => candidate.id === row.source);
      if (!paletteRow) continue;
      const palettes = nativeEntries(profile, paletteRow.id);
      if (!Array.isArray(palettes)) continue;
      for (const palette of palettes) {
        check(palette?.[row.collection], known => {
          const knownPalettes = nativeEntries(known, paletteRow.id);
          if (!Array.isArray(knownPalettes)) return undefined;
          const previousPalette = knownPalettes.find(entry => entry?.id === palette?.id);
          return previousPalette?.[row.collection];
        }, byColor);
      }
    } else {
      check(nativeEntries(profile, row.id), known => nativeEntries(known, row.id), byId);
    }
  }
  return profile;
}

export function exportDesignLibrary(profile, manualMaterials, exploration) {
  const rows = rowsFor(profile, 'library');
  const collections = Object.fromEntries(rows
    .filter(row => row.kind !== 'pool' && row.kind !== 'color')
    .map(row => [row.collection, nativeEntries(profile, row.id)]));
  const declaration = profile.schemaVersion === 2 ? {
    groups: profile.groups,
    rows: profile.rows,
    promptLayout: profile.promptLayout,
    placeholders: profile.placeholders,
    legacy: profile.legacy,
  } : {};
  return {
    schemaVersion: profile.schemaVersion,
    profileVersion: profile.profileVersion,
    note: profile.note,
    ...declaration,
    ...collections,
    pools: profile.pools,
    settings: {...profile.settings, exploration: exploration ?? profile.settings.exploration},
    rules: profile.rules,
    manualMaterials: manualMaterials ?? {},
  };
}

function addUnique(current, incoming, key, combine = entry => entry) {
  const entries = new Map(current.map(entry => [key(entry), entry]));
  for (const entry of incoming) {
    const id = key(entry);
    entries.set(id, entries.has(id) ? combine(entries.get(id), entry) : entry);
  }
  return [...entries.values()];
}

const byId = entry => entry.id;
const byColor = entry => entry.zh;
const union = (a, b) => [...new Set([...a, ...b])];
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function pruneUndeclaredRules(profile) {
  if (profile?.schemaVersion !== 2 || !isRecord(profile.rules)) return;
  const declared = new Set(profileRuleFields(profile).map(({key}) => key));
  for (const key of Object.keys(profile.rules)) {
    if (!declared.has(key)) delete profile.rules[key];
  }
}

export function pruneUnmatchedModelData(profile, {prunePools = true} = {}) {
  pruneUndeclaredRules(profile);
  const rows = rowsFor(profile);
  const rowIds = new Set(rows.map(row => row.id));
  const poolCollections = new Set(rows.filter(row => row.kind === 'pool').map(row => row.collection));
  const weights = profile.rules?.similarityWeights;
  if (isRecord(weights)) {
    profile.rules.similarityWeights = Object.fromEntries(Object.entries(weights)
      .filter(([id]) => rowIds.has(id)));
  }
  if (prunePools && isRecord(profile.pools)) {
    profile.pools = Object.fromEntries(Object.entries(profile.pools)
      .filter(([collection]) => poolCollections.has(collection)));
  }
  return profile;
}

function onlyFields(entry, fields) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(entry, field)
    && (field !== 'ja' || typeof entry.ja === 'string')).map(field => [field, entry[field]]));
}

function fillMissingJapanese(local, incoming) {
  if (typeof local.ja === 'string' || typeof incoming.ja !== 'string'
    || local.zh !== incoming.zh || local.en !== incoming.en) return local;
  return {...local, ja: incoming.ja};
}

function fillMissingOptionalFields(local, incoming, profile) {
  let merged = fillMissingJapanese(local, incoming);
  if (profile.schemaVersion !== 2) return merged;
  for (const field of ['name', 'hex', 'colors', 'aspect']) {
    if (!Object.hasOwn(merged, field) && Object.hasOwn(incoming, field)) {
      if (merged === local) merged = {...local};
      merged[field] = incoming[field];
    }
  }
  return merged;
}

function stripUnknownMaterialFields(profile) {
  const copyEntries = (entries, fields) => entries.map(entry => onlyFields(entry, fields));
  const schemaTwo = profile.schemaVersion === 2;
  const rows = rowsFor(profile);
  const weightedFields = ['id', 'zh', 'en', 'ja', 'weight', 'tags', ...(schemaTwo ? ['name'] : [])];
  const pools = {...profile.pools};
  for (const row of rows.filter(item => item.kind === 'pool')) {
    pools[row.collection] = copyEntries(nativeEntries(profile, row.id), weightedFields);
  }
  const safeProfile = {...profile};
  for (const row of rows) {
    if (row.kind === 'branch') {
      safeProfile[row.collection] = copyEntries(nativeEntries(profile, row.id), [
        'id', 'zh', 'en', 'ja', 'weight', 'preferredTags', ...(schemaTwo ? ['name'] : []),
      ]);
    } else if (row.kind === 'palette') {
      const paletteEntries = nativeEntries(profile, row.id);
      const colorRows = rows.filter(item => item.kind === 'color' && item.source === row.id);
      safeProfile[row.collection] = paletteEntries.map(entry => {
        const palette = onlyFields(entry, [...weightedFields, ...(schemaTwo ? ['colors'] : [])]);
        if (schemaTwo && entry.colors) {
          palette.colors = Object.fromEntries(Object.entries(entry.colors).map(([role, color]) => [
            role,
            onlyFields(color, ['zh', 'en', 'ja', 'hex']),
          ]));
        }
        for (const colorRow of colorRows) {
          palette[colorRow.collection] = stripColorWeights(
            nativeEntries(profile, colorRow.id, {[colorRow.source]: entry.id}),
            schemaTwo,
          );
        }
        return palette;
      });
    } else if (row.kind !== 'color' && !row.weighted) {
      safeProfile[row.collection] = copyEntries(nativeEntries(profile, row.id), [
        'id', 'zh', 'en', 'ja', ...(schemaTwo ? ['name', ...(row.kind === 'presentation' ? ['aspect'] : [])] : []),
      ]);
    }
  }
  safeProfile.pools = pools;
  return safeProfile;
}

function stripColorWeights(colors, schemaTwo = false) {
  const hasPositive = colors.some(color => !Object.hasOwn(color, 'weight') || color.weight > 0);
  return colors.map(color => {
    const safe = onlyFields(color, ['zh', 'en', 'ja', ...(schemaTwo ? ['hex'] : [])]);
    if ((schemaTwo || hasPositive) && Object.hasOwn(color, 'weight')) safe.weight = color.weight;
    return safe;
  });
}

export function importDesignLibrary(current, manual, file, mode, knownProfiles = [current]) {
  const {manualMaterials, ...incoming} = file;
  validateLibraryWeights(incoming, {knownProfiles});
  validate(incoming);
  const safeIncoming = stripUnknownMaterialFields(incoming);
  const recognizedProfiles = [...knownProfiles, current, safeIncoming];
  if (mode === 'replace') {
    return {
      profile: safeIncoming,
      manual: importManualMaterials({}, manualMaterials, safeIncoming, recognizedProfiles, {
        preserveIds: safeIncoming.schemaVersion === 2,
      }),
      skippedRows: [],
    };
  }
  if (mode !== 'merge') throw new Error(t('请选择导入方式。'));
  const rules = {...current.rules};
  if (current.schemaVersion === 1 && safeIncoming.schemaVersion === 1) {
    for (const {key, merge} of profileRuleFields(current)) {
      if (merge === 'ids' && Array.isArray(safeIncoming.rules[key])) {
        rules[key] = union(rules[key], safeIncoming.rules[key]);
      }
      if (merge === 'byId' && safeIncoming.rules[key]) {
        const byId = new Map(Object.entries(rules[key]));
        for (const [id, ids] of Object.entries(safeIncoming.rules[key])) {
          byId.set(id, union(byId.get(id) || [], ids));
        }
        rules[key] = Object.fromEntries(byId);
      }
    }
  }
  const rows = rowsFor(current);
  const incomingRows = rowsFor(safeIncoming);
  const incomingById = new Map(incomingRows.map(row => [row.id, row]));
  const currentById = new Map(rows.map(row => [row.id, row]));
  const sharedRows = rows.filter(row => {
    const matching = incomingById.get(row.id);
    return matching?.kind === row.kind && (row.kind !== 'color' || matching.source === row.source);
  });
  const sharedIds = new Set(sharedRows.map(row => row.id));
  const skippedRows = incomingRows.filter(row => !sharedIds.has(row.id)).map(row => row.id);
  const colorRows = sharedRows.filter(row => row.kind === 'color');
  const profile = {...current, pools: {...current.pools}, rules};
  const preparePalette = (entry, paletteRow, incomingPaletteRow) => {
    const palette = {...entry};
    if (current.schemaVersion !== 2) {
      delete palette.colors;
      delete palette.name;
    }
    const targetColorRows = rows.filter(row => row.kind === 'color' && row.source === paletteRow.id);
    const sourceColorRows = incomingRows.filter(row => row.kind === 'color' && row.source === incomingPaletteRow.id);
    for (const colorRow of sourceColorRows) {
      const targetRow = currentById.get(colorRow.id);
      if (targetRow?.collection !== colorRow.collection || !sharedIds.has(colorRow.id)) {
        delete palette[colorRow.collection];
      }
    }
    const defaultPalette = nativeEntries(current, paletteRow.id)?.[0];
    for (const colorRow of targetColorRows) {
      const sourceRow = incomingById.get(colorRow.id);
      const importedColors = sourceRow?.kind === 'color' && sourceRow.source === incomingPaletteRow.id
        ? nativeEntries(safeIncoming, sourceRow.id, {[incomingPaletteRow.id]: entry.id})
        : undefined;
      const available = Array.isArray(importedColors) && (colorRow.probability
        || (importedColors.length && (!colorRow.weighted || importedColors.some(entry => (entry.weight ?? 1) > 0))));
      palette[colorRow.collection] = available
        ? importedColors
        : defaultPalette ? nativeEntries(current, colorRow.id, {[paletteRow.id]: defaultPalette.id}) || [] : [];
    }
    return palette;
  };
  for (const row of sharedRows) {
    const incomingRow = incomingById.get(row.id);
    if (row.kind === 'color') continue;
    const localEntries = nativeEntries(current, row.id);
    const incomingEntries = nativeEntries(safeIncoming, row.id);
    if (!Array.isArray(localEntries) || !Array.isArray(incomingEntries)) continue;
    const compatibleIncomingEntries = row.kind === 'palette'
      ? incomingEntries.map(entry => preparePalette(entry, row, incomingRow))
      : incomingEntries;
    const mergeOptional = (local, added) => fillMissingOptionalFields(local, added, current);
    const mergeEntry = row.kind === 'palette'
      ? (local, added) => {
          const merged = {...mergeOptional(local, added)};
          for (const colorRow of colorRows.filter(item => item.source === row.id)) {
            const incomingColorRow = incomingById.get(colorRow.id);
            merged[colorRow.collection] = addUnique(
              nativeEntries(current, colorRow.id, {[row.id]: local.id}) || [],
              nativeEntries(safeIncoming, colorRow.id, {[incomingRow.id]: added.id}) || [],
              byColor,
              mergeOptional,
            );
          }
          return merged;
      }
      : mergeOptional;
    const mergedEntries = addUnique(localEntries, compatibleIncomingEntries, byId, mergeEntry);
    if (row.kind === 'pool') profile.pools[row.collection] = mergedEntries;
    else profile[row.collection] = mergedEntries;
  }
  pruneUnmatchedModelData(profile);
  const checkedProfile = validate(profile);
  const sharedManualMaterials = manualMaterials && typeof manualMaterials === 'object' && !Array.isArray(manualMaterials)
    ? Object.fromEntries(sharedRows
      .filter(row => Object.hasOwn(manualMaterials, row.id))
      .map(row => [row.id, manualMaterials[row.id]]))
    : manualMaterials;
  return {
    profile: checkedProfile,
    manual: importManualMaterials(manual, sharedManualMaterials, checkedProfile, [current, checkedProfile]),
    skippedRows,
  };
}
