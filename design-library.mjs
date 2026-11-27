import {validate} from './engine.mjs';
import {importManualMaterials} from './manual-materials.mjs';
import {t} from './i18n.mjs';

const maximumLibraryWeight = 1_000_000;
const weightedPoolNames = ['silhouette', 'face', 'hair', 'expression', 'outfit', 'headAccessory', 'nonhuman',
  'legwear', 'footwear', 'prop', 'pose'];

export function validateLibraryWeights(profile) {
  const lists = [profile?.branches, profile?.palettes, ...weightedPoolNames.map(key => profile?.pools?.[key])];
  for (const entries of lists) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && Object.hasOwn(entry, 'weight')
        && (!Number.isFinite(entry.weight) || entry.weight < 0 || entry.weight > maximumLibraryWeight)) {
        throw new Error(t('素材权重必须是 0 到 1,000,000 之间的有限数值。'));
      }
    }
  }
  for (const palette of Array.isArray(profile?.palettes) ? profile.palettes : []) {
    for (const colors of [palette?.hairColors, palette?.eyeColors]) {
      if (!Array.isArray(colors)) continue;
      for (const color of colors) {
        if (color && Object.hasOwn(color, 'weight')
          && (!Number.isFinite(color.weight) || color.weight < 0 || color.weight > maximumLibraryWeight)) {
          throw new Error(t('素材权重必须是 0 到 1,000,000 之间的有限数值。'));
        }
      }
    }
  }
  return profile;
}

export function exportDesignLibrary(profile, manualMaterials, exploration) {
  const {schemaVersion, profileVersion, note, branches, palettes, styles, presentations, pools, settings, rules} = profile;
  return {
    schemaVersion,
    profileVersion,
    note,
    branches,
    palettes,
    styles,
    presentations,
    pools,
    settings: {...settings, exploration: exploration ?? settings.exploration},
    rules,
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
  const weightedFields = ['id', 'zh', 'en', 'ja', 'weight', 'tags'];
  const poolNames = ['silhouette', 'face', 'hair', 'expression', 'outfit', 'headAccessory', 'nonhuman',
    'legwear', 'footwear', 'prop', 'pose'];
  const pools = {...profile.pools};
  for (const key of poolNames) pools[key] = copyEntries(profile.pools[key], weightedFields);
  return {
    ...profile,
    branches: copyEntries(profile.branches, ['id', 'zh', 'en', 'ja', 'weight', 'preferredTags']),
    palettes: profile.palettes.map(entry => ({
      ...onlyFields(entry, weightedFields),
      hairColors: stripColorWeights(entry.hairColors),
      eyeColors: stripColorWeights(entry.eyeColors),
    })),
    styles: copyEntries(profile.styles, ['id', 'zh', 'en', 'ja']),
    presentations: copyEntries(profile.presentations, ['id', 'zh', 'en', 'ja']),
    pools,
  };
}

function stripColorWeights(colors) {
  const valid = colors.every(color => !Object.hasOwn(color, 'weight')
    || (Number.isFinite(color.weight) && color.weight >= 0 && color.weight <= maximumLibraryWeight));
  const hasPositive = colors.some(color => !Object.hasOwn(color, 'weight') || color.weight > 0);
  const preserveWeights = valid && hasPositive;
  return colors.map(color => {
    const safe = onlyFields(color, ['zh', 'en', 'ja']);
    if (preserveWeights && Number.isFinite(color.weight) && color.weight >= 0) safe.weight = color.weight;
    return safe;
  });
}

export function importDesignLibrary(current, manual, file, mode) {
  const {manualMaterials, ...incoming} = file;
  validateLibraryWeights(incoming);
  validate(incoming);
  const safeIncoming = stripUnknownMaterialFields(incoming);
  if (mode === 'replace') {
    return {profile: safeIncoming, manual: importManualMaterials({}, manualMaterials)};
  }
  if (mode !== 'merge') throw new Error(t('请选择导入方式。'));
  const rules = {...current.rules};
  const exclusions = new Map(Object.entries(rules.outfitHeadAccessoryExclusion));
  for (const [outfit, ids] of Object.entries(safeIncoming.rules.outfitHeadAccessoryExclusion)) {
    exclusions.set(outfit, union(exclusions.get(outfit) || [], ids));
  }
  rules.outfitHeadAccessoryExclusion = Object.fromEntries(exclusions);
  for (const key of ['headAccessoryExcludeWhenNonhuman', 'forceLegwearNoneForOutfits']) {
    rules[key] = union(rules[key], safeIncoming.rules[key]);
  }
  const profile = validate({
    ...current,
    branches: addUnique(current.branches, safeIncoming.branches, byId, fillMissingJapanese),
    styles: addUnique(current.styles, safeIncoming.styles, byId, fillMissingJapanese),
    presentations: addUnique(current.presentations, safeIncoming.presentations, byId, fillMissingJapanese),
    palettes: addUnique(current.palettes, safeIncoming.palettes, byId, (local, added) => ({
      ...fillMissingJapanese(local, added),
      hairColors: addUnique(local.hairColors, added.hairColors, byColor, fillMissingJapanese),
      eyeColors: addUnique(local.eyeColors, added.eyeColors, byColor, fillMissingJapanese),
    })),
    pools: Object.fromEntries(Object.keys(current.pools).map(key => [
      key, Array.isArray(safeIncoming.pools[key])
        ? addUnique(current.pools[key], safeIncoming.pools[key], byId, fillMissingJapanese)
        : current.pools[key],
    ])),
    rules,
  });
  return {profile, manual: importManualMaterials(manual, manualMaterials)};
}
