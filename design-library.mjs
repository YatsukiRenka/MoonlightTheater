import {nativeEntries, profileRuleFields, rowsFor, validate} from './engine.mjs';
import {importManualMaterials} from './manual-materials.mjs';
import {t} from './i18n.mjs';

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
  return {
    schemaVersion: profile.schemaVersion,
    profileVersion: profile.profileVersion,
    note: profile.note,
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

function onlyFields(entry, fields) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(entry, field)
    && (field !== 'ja' || typeof entry.ja === 'string')).map(field => [field, entry[field]]));
}

function fillMissingJapanese(local, incoming) {
  if (typeof local.ja === 'string' || typeof incoming.ja !== 'string'
    || local.zh !== incoming.zh || local.en !== incoming.en) return local;
  return {...local, ja: incoming.ja};
}

function stripUnknownMaterialFields(profile) {
  const copyEntries = (entries, fields) => entries.map(entry => onlyFields(entry, fields));
  const rows = rowsFor(profile);
  const weightedFields = ['id', 'zh', 'en', 'ja', 'weight', 'tags'];
  const pools = {...profile.pools};
  for (const row of rows.filter(item => item.kind === 'pool')) {
    pools[row.id] = copyEntries(nativeEntries(profile, row.id), weightedFields);
  }
  const paletteRow = rows.find(row => row.kind === 'palette');
  const paletteEntries = nativeEntries(profile, paletteRow.id);
  const colorRows = rows.filter(row => row.kind === 'color');
  const safeProfile = {...profile};
  for (const row of rows) {
    if (row.kind === 'branch') {
      safeProfile[row.collection] = copyEntries(nativeEntries(profile, row.id), ['id', 'zh', 'en', 'ja', 'weight', 'preferredTags']);
    } else if (row.kind === 'palette') {
      safeProfile[row.collection] = paletteEntries.map(entry => {
        const palette = onlyFields(entry, weightedFields);
        for (const colorRow of colorRows) {
          palette[colorRow.collection] = stripColorWeights(nativeEntries(profile, colorRow.id, {[colorRow.source]: entry.id}));
        }
        return palette;
      });
    } else if (!row.weighted) {
      safeProfile[row.collection] = copyEntries(nativeEntries(profile, row.id), ['id', 'zh', 'en', 'ja']);
    }
  }
  safeProfile.pools = pools;
  return safeProfile;
}

function stripColorWeights(colors) {
  const hasPositive = colors.some(color => !Object.hasOwn(color, 'weight') || color.weight > 0);
  return colors.map(color => {
    const safe = onlyFields(color, ['zh', 'en', 'ja']);
    if (hasPositive && Object.hasOwn(color, 'weight')) safe.weight = color.weight;
    return safe;
  });
}

export function importDesignLibrary(current, manual, file, mode, knownProfiles = [current]) {
  const {manualMaterials, ...incoming} = file;
  validateLibraryWeights(incoming, {knownProfiles});
  validate(incoming);
  const safeIncoming = stripUnknownMaterialFields(incoming);
  if (mode === 'replace') {
    return {profile: safeIncoming, manual: importManualMaterials({}, manualMaterials, safeIncoming)};
  }
  if (mode !== 'merge') throw new Error(t('请选择导入方式。'));
  const rules = {...current.rules};
  for (const {key, merge} of profileRuleFields(current)) {
    if (merge === 'ids') rules[key] = union(rules[key], safeIncoming.rules[key]);
    if (merge === 'byId') {
      const byId = new Map(Object.entries(rules[key]));
      for (const [id, ids] of Object.entries(safeIncoming.rules[key])) {
        byId.set(id, union(byId.get(id) || [], ids));
      }
      rules[key] = Object.fromEntries(byId);
    }
  }
  const rows = rowsFor(current);
  const colorRows = rows.filter(row => row.kind === 'color');
  const profile = {...current, pools: {...current.pools}, rules};
  for (const row of rows) {
    if (row.kind === 'color') continue;
    const localEntries = nativeEntries(current, row.id);
    const incomingEntries = nativeEntries(safeIncoming, row.id);
    if (!Array.isArray(localEntries) || !Array.isArray(incomingEntries)) continue;
    const mergeEntry = row.kind === 'palette'
      ? (local, added) => {
        const merged = {...fillMissingJapanese(local, added)};
        for (const colorRow of colorRows) {
          merged[colorRow.collection] = addUnique(
            nativeEntries(current, colorRow.id, {[colorRow.source]: local.id}),
            nativeEntries(safeIncoming, colorRow.id, {[colorRow.source]: added.id}),
            byColor,
            fillMissingJapanese,
          );
        }
        return merged;
      }
      : fillMissingJapanese;
    const mergedEntries = addUnique(localEntries, incomingEntries, byId, mergeEntry);
    if (row.kind === 'pool') profile.pools[row.id] = mergedEntries;
    else profile[row.collection] = mergedEntries;
  }
  const checkedProfile = validate(profile);
  return {profile: checkedProfile, manual: importManualMaterials(manual, manualMaterials, checkedProfile)};
}
