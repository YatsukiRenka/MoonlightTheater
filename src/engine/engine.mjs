import {languages, t} from '../ui/i18n.mjs';

// Array order is the library order. Studio and draw ranks preserve their separate orders.
const schemaOneRows = [
 {id: 'branch', label: '风格分支', kind: 'branch', collection: 'branches', studio: 14, draw: 0,
  classLine: true, preferenceLock: true, manualPromptOnly: true},
 {id: 'palette', label: '配色方案', kind: 'palette', collection: 'palettes', studio: 0, draw: 3, lead: true,
  shortNames: Object.freeze({
   strawberry: '草莓奶白', soda: '奶蓝苏打', lilac: '薰衣草紫', mint: '薄荷奶绿', ink_rose: '墨黑玫瑰',
   porcelain: '黑白瓷釉', apricot: '奶油杏黄', navy: '海军灰蓝', black_red: '黑白朱红', pearl: '雾紫珍珠',
   pop_coral: '珊瑚浅蓝', forest: '松石米白',
  })},
 {id: 'silhouette', label: '体态轮廓', studio: 5, draw: 6},
 {id: 'face', label: '面部特征', studio: 6, draw: 7},
 {id: 'hair', label: '发型', studio: 1, draw: 8, lead: true},
 {id: 'hairColor', label: '发色', kind: 'color', collection: 'hairColors', source: 'palette', studio: 7, draw: 4},
 {id: 'eyeColor', label: '瞳色', kind: 'color', collection: 'eyeColors', source: 'palette', studio: 8, draw: 5},
 {id: 'expression', label: '表情', studio: 2, draw: 9, lead: true},
 {id: 'outfit', label: '服装', studio: 3, draw: 10, lead: true},
 {id: 'headAccessory', label: '头饰', studio: 9, draw: 12, probability: 'accessoryProbability',
  probabilityLabel: '头饰出现概率', probabilityExplanation: '设置角色出现独立头饰的概率。'},
 {id: 'nonhuman', label: '非人特征', studio: 10, draw: 11, probability: 'nonhumanProbability',
  probabilityLabel: '非人特征出现概率', probabilityExplanation: '设置角色出现非人特征的概率。'},
 {id: 'legwear', label: '袜装', studio: 11, draw: 13, omittedIds: Object.freeze(['none', 'bare'])},
 {id: 'footwear', label: '鞋型', studio: 12, draw: 14},
 {id: 'prop', label: '随身道具', studio: 13, draw: 15, probability: 'propProbability',
  probabilityLabel: '道具出现概率', probabilityExplanation: '设置角色携带随身道具的概率。'},
 {id: 'pose', label: '姿势', studio: 4, draw: 16, lead: true, ignoreAffinity: true},
 {id: 'style', label: '绘制画风', kind: 'style', collection: 'styles', studio: 15, draw: 1,
  weighted: false, defaultSetting: 'defaultStyle', classLine: true, preferenceLock: true,
  defaultDeleteMessage: '这是默认画风，无法删除。可以编辑它的名称和内容。',
  shortNames: Object.freeze({clean_cel: '干净日系平涂', soft_pastel: '清透水色粉彩', graphic_cel: '平面赛璐璐'})},
 {id: 'presentation', label: '展示形式', kind: 'presentation', collection: 'presentations', studio: 16, draw: 2,
  weighted: false, defaultSetting: 'defaultPresentation',
  defaultDeleteMessage: '这是默认展示形式，无法删除。可以编辑它的名称和内容。',
  shortNames: Object.freeze({white_fullbody: '白底单人全身立绘'})},
];

const schemaOnePrompt = [
 [
  [{text: {zh: '原创日系二次元角色设计', en: 'Original Japanese anime character design', ja: 'オリジナルのアニメキャラクターデザイン'}}],
  [{row: 'branch'}],
  [{row: 'silhouette'}],
  [{row: 'face'}],
  [{row: 'hairColor', format: 'colorName'}, {text: {zh: '的头发，', en: ' hair, ', ja: 'の髪、'}}, {row: 'hair'}],
  [{row: 'eyeColor', format: 'colorName'}, {text: {zh: '眼睛，', en: ' eyes, ', ja: 'の瞳、'}}, {row: 'expression'}],
 ],
 [
  [{row: 'outfit'}], [{row: 'palette'}], [{row: 'headAccessory'}], [{row: 'nonhuman'}],
  [{row: 'legwear'}], [{row: 'footwear'}], [{row: 'prop'}], [{row: 'pose'}],
 ],
 [
  [{row: 'style'}], [{row: 'presentation'}],
  [{text: {zh: '细节服务于整体轮廓，装饰简洁有序', en: 'Keep the silhouette distinct and the decorative details restrained',
   ja: 'シルエットを際立たせ、装飾は控えめに'}}],
 ],
];

function compileLayout(rows, prompt, schemaVersion, ruleFields) {
 const library = Object.freeze(rows.map(row => Object.freeze({kind: 'pool', collection: row.id, weighted: true, ...row})));
 const studio = schemaVersion === 1 ? Object.freeze(library.slice().sort((a, b) => a.studio - b.studio)) : library;
 const draw = Object.freeze(library.slice().sort((a, b) => a.draw - b.draw));
 const byId = new Map(library.map(row => [row.id, row]));
 const branch = draw.find(row => row.kind === 'branch');
 const colorSources = new Map();
 for (const row of library) {
  if (row.kind !== 'color') continue;
  if (!colorSources.has(row.source)) colorSources.set(row.source, []);
  colorSources.get(row.source).push(row);
 }
 const randomRows = draw.filter(row => row !== branch && !row.defaultSetting);
 return {
  library, studio, draw, byId, colorSources, prompt, schemaVersion, ruleFields, branch,
  palette: draw.find(row => row.kind === 'palette'),
  presets: draw.filter(row => row.defaultSetting),
  randomRows,
  optionalRows: randomRows.filter(row => row.probability),
 };
}

const schemaOneLayout = compileLayout(schemaOneRows, schemaOnePrompt, 1, Object.freeze([
  {key: 'headAccessoryExcludeWhenNonhuman', merge: 'ids'},
  {key: 'forceLegwearNoneForOutfits', merge: 'ids'},
  {key: 'outfitHeadAccessoryExclusion', merge: 'byId'},
  {key: 'similarityWeights'},
].map(Object.freeze)));
const schemaTwoRuleFields = Object.freeze([{key: 'compatibility'}, {key: 'similarityWeights'}].map(Object.freeze));
const profileModels = new WeakMap();
const invalidProfile = message => { throw Error('词库配置有误：' + message); };
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const isText = value => typeof value === 'string' && value.length > 0;
const isTranslation = value => isRecord(value) && languages.every(lang => typeof value[lang] === 'string');
const isLabel = value => isText(value) || (isRecord(value) && languages.every(lang => isText(value[lang])));
const hasList = (value, test) => Array.isArray(value) && value.every(test);
const colorRoles = ['main', 'sub', 'accent'];
const validOptionalField = (entry, key, test) => !Object.hasOwn(entry, key) || test(entry[key]);
const validColor = color => isRecord(color) && isText(color.zh) && isText(color.en)
 && validOptionalField(color, 'ja', value => typeof value === 'string')
 && validOptionalField(color, 'hex', value => typeof value === 'string' && /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value));

export function localizedText(text, lang = 'zh') {
 if (typeof text === 'string') return t(text, undefined, lang);
 const translated = text?.[lang];
 if (typeof translated === 'string') return translated;
 return typeof text?.zh === 'string' ? text.zh : '';
}

function schemaTwoLayout(profile) {
 const {rows, groups, promptLayout} = profile;
 const groupIds = new Set();
 if (!Array.isArray(groups)) invalidProfile('分组声明无效');
 for (const group of groups) {
  if (!isRecord(group) || !isText(group.id) || !isLabel(group.label) || groupIds.has(group.id)) invalidProfile('分组声明无效');
  groupIds.add(group.id);
 }
 if (!Array.isArray(rows) || !rows.length) invalidProfile('行声明无效');
 const rowIds = new Set(), ranks = new Set();
 for (const row of rows) {
  if (!isRecord(row) || !isText(row.id) || !isLabel(row.label) || rowIds.has(row.id)) invalidProfile('行编号或标签无效');
  if (!Number.isInteger(row.draw) || row.draw < 0 || ranks.has(row.draw)) invalidProfile('抽取顺序无效');
  if (!groupIds.has(row.group)) invalidProfile('行引用了不存在的分组');
  if (Object.hasOwn(row, 'kind') && !['pool', 'branch', 'palette', 'color', 'style', 'presentation'].includes(row.kind)) {
   invalidProfile('行类型无效');
  }
  for (const field of ['collection', 'probability', 'defaultSetting']) {
   if (Object.hasOwn(row, field) && !isText(row[field])) invalidProfile('行配置无效');
  }
  for (const field of ['probabilityLabel', 'probabilityExplanation', 'defaultDeleteMessage']) {
   if (Object.hasOwn(row, field) && !isLabel(row[field])) invalidProfile('行标签无效');
  }
  for (const field of ['lead', 'ignoreAffinity', 'classLine', 'preferenceLock', 'manualPromptOnly', 'weighted', 'seeded', 'aiFill']) {
   if (Object.hasOwn(row, field) && typeof row[field] !== 'boolean') invalidProfile('行配置无效');
  }
  if (Object.hasOwn(row, 'omittedIds') && !hasList(row.omittedIds, isText)) invalidProfile('行配置无效');
  rowIds.add(row.id);
  ranks.add(row.draw);
 }
 const layout = compileLayout(rows, promptLayout, 2, schemaTwoRuleFields);
 for (const [source] of layout.colorSources) {
  if (layout.byId.get(source)?.kind !== 'palette') invalidProfile('颜色行引用了不存在的配色行');
 }
 return layout;
}

function modelFor(profile) {
 // Legacy archives with no embedded profile still use the schema 1 layout.
 if (!profile || typeof profile !== 'object') return schemaOneLayout;
 let model = profileModels.get(profile);
 if (!model) {
  if (profile.schemaVersion === 2) model = schemaTwoLayout(profile);
  else if (profile.schemaVersion === 1 || !Object.hasOwn(profile, 'schemaVersion')) model = {...schemaOneLayout};
  else invalidProfile('版本不兼容');
  profileModels.set(profile, model);
 }
 return model;
}

export function rowsFor(profile, order = 'library') {
 const model = modelFor(profile);
 if (order === 'studio') return model.studio;
 if (order === 'draw') return model.draw;
 return model.library;
}

export function rowFor(profile, id) {
 return modelFor(profile).byId.get(id);
}

export function rowShortName(profile, id, entry, lang = 'zh') {
 const model = modelFor(profile);
 const row = model.byId.get(id);
 if (!row || !entry) return '';
 if (model.schemaVersion === 2) return localizedText(entry.name, lang);
 const names = row.shortNames;
 return names && Object.hasOwn(names, entry.id) ? localizedText(names[entry.id], lang) : '';
}

export function profileRuleFields(profile) {
 return modelFor(profile).ruleFields;
}

export function rowPromptOmitted(profile, id, value, manual) {
 const row = rowFor(profile, id);
 return Boolean(row?.omittedIds?.includes(value) || (row?.manualPromptOnly && !manualEntry(manual, id, value)));
}

const get = (entries, id) => entries?.find(entry => entry.id === id);
const storedEntries = (profile, row) => row.kind === 'pool' ? profile?.pools?.[row.collection] : profile?.[row.collection];
const valueAt = (selection, key) => selection && Object.hasOwn(selection, key) ? selection[key] : undefined;

export function nativeEntries(profile, key, selection) {
 const row = rowFor(profile, key);
 if (!row) return undefined;
 if (row.kind !== 'color') return storedEntries(profile, row);
 return get(nativeEntries(profile, row.source), valueAt(selection, row.source))?.[row.collection];
}

function validateLayout(layout) {
 const referenced = new Set();
 if (!hasList(layout.prompt, Array.isArray)) invalidProfile('提示词布局无效');
 for (const paragraph of layout.prompt) {
  for (const sentence of paragraph) {
   const parts = Array.isArray(sentence) ? sentence : sentence?.parts;
   if (!Array.isArray(parts) || (!Array.isArray(sentence) && !isTranslation(sentence.join))) {
    invalidProfile('提示词句子无效');
   }
   for (const part of parts) {
    if (!isRecord(part) || Object.hasOwn(part, 'row') === Object.hasOwn(part, 'text')) invalidProfile('提示词片段无效');
    if (Object.hasOwn(part, 'text')) {
     if (!isTranslation(part.text)) invalidProfile('提示词片段无效');
     continue;
    }
    if (!layout.byId.has(part.row)) invalidProfile('提示词布局引用了不存在的行');
    if (Object.hasOwn(part, 'wrap') && (!isTranslation(part.wrap)
      || !languages.every(lang => part.wrap[lang].includes('{}')))) invalidProfile('提示词包装无效');
    referenced.add(part.row);
   }
  }
 }
 if (referenced.size !== layout.library.length) invalidProfile('提示词布局缺少行');
}

function validateLegacy(legacy, profile, layout) {
 if (legacy === undefined) return;
 const recordOf = (value, test) => isRecord(value) && Object.entries(value).every(([id, item]) => isText(id) && test(item, id));
 const validDefaults = defaults => recordOf(defaults, (value, rowId) => {
  const row = layout.byId.get(rowId);
  if (!row || !isText(value)) return false;
  if (row.kind === 'color') {
   const palettes = storedEntries(profile, layout.byId.get(row.source)) || [];
   return palettes.some(palette => palette[row.collection]?.some(color => color.zh === value));
  }
  return storedEntries(profile, row)?.some(entry => entry.id === value) ?? false;
 });
 if (!recordOf(legacy, release => isRecord(release)
   && (!Object.hasOwn(release, 'rows') || recordOf(release.rows, row => recordOf(row, ids => recordOf(ids, isText))))
   && (!Object.hasOwn(release, 'colours') || recordOf(release.colours, isText))
   && (!Object.hasOwn(release, 'defaults') || validDefaults(release.defaults)))) invalidProfile('旧版映射无效');
}

function validateSchemaTwoRules(profile, layout) {
 const ids = new Map(layout.library.map(row => [row.id, new Set(row.kind === 'color'
  ? storedEntries(profile, layout.byId.get(row.source)).flatMap(palette => palette[row.collection].map(color => color.zh))
  : storedEntries(profile, row).map(entry => entry.id))]));
 const refs = (row, values) => ids.has(row) && hasList(values, id => ids.get(row).has(id));
 if (!hasList(profile.rules?.compatibility, rule => {
  if (!isRecord(rule) || !isLabel(rule.message)) return false;
  const {row, when, allow, deny} = rule;
  const allows = Object.hasOwn(rule, 'allow');
  return allows !== Object.hasOwn(rule, 'deny') && refs(row, allows ? allow : deny)
   && (when === undefined || (isRecord(when) && refs(when.row, when.ids)
    && (!Object.hasOwn(when, 'exceptManual') || typeof when.exceptManual === 'boolean')))
   && ['checkNull', 'exceptManual'].every(key => !Object.hasOwn(rule, key) || typeof rule[key] === 'boolean');
 })) invalidProfile('兼容规则无效或引用了不存在的行或候选项');
}

function validateSchemaOneRules(profile, layout) {
 const fail = invalidProfile;
 const rules = profile.rules || {};
 const refs = (list, id) => {
  const row = layout.byId.get(id);
  if (!Array.isArray(list) || !list.every(id => get(storedEntries(profile, row), id))) fail('兼容规则引用了不存在的' + row.label);
 };
 refs(rules.headAccessoryExcludeWhenNonhuman, 'nonhuman');
 refs(rules.forceLegwearNoneForOutfits, 'outfit');
 if (!get(storedEntries(profile, layout.byId.get('legwear')), 'none')) fail('缺少袜装 none');
 if (!rules.outfitHeadAccessoryExclusion || typeof rules.outfitHeadAccessoryExclusion !== 'object') fail('缺少头饰排除规则');
 for (const [id, ids] of Object.entries(rules.outfitHeadAccessoryExclusion)) {
  refs([id], 'outfit');
  refs(ids, 'headAccessory');
 }
}

export function validate(profile) {
 const fail = invalidProfile;
 if (!isRecord(profile) || !Object.hasOwn(profile, 'schemaVersion') || typeof profile.profileVersion !== 'string') fail('版本不兼容');
 const layout = modelFor(profile);
 const declared = layout.schemaVersion === 2;
 const placeholders = profile.placeholders;
 if (declared && !validOptionalField(profile, 'placeholders', value =>
   isRecord(value) && colorRoles.every(role => validOptionalField(value, role, isLabel)))) fail('颜色占位词无效');
 const missingTokens = declared ? colorRoles.filter(role => !placeholders?.[role]).map(role => `{${role}}`) : [];
 const checkPlaceholders = entry => {
  if (missingTokens.some(token => languages.some(lang => typeof entry[lang] === 'string' && entry[lang].includes(token)))) {
   fail('缺少颜色占位词');
  }
 };
 const check = row => {
  const {kind, probability, weighted} = row;
  const label = localizedText(row.label);
  const entries = storedEntries(profile, row);
  if (!Array.isArray(entries) || (!probability && !entries.length)) fail(label + '缺少候选项');
  const seen = new Set();
  for (const entry of entries) {
   if (!entry || !isText(entry.id) || seen.has(entry.id) || !isText(entry.zh)) fail(label + '的编号或文字无效');
   // The official branch labels use the dictionary for English and Japanese.
   const branchLabel = kind === 'branch' && (!declared || (!Object.hasOwn(entry, 'en')
    && localizedText(entry.zh, 'en') !== entry.zh));
   if (!isText(entry.en) && !branchLabel) fail(label + '的编号或文字无效');
   if (declared && (!validOptionalField(entry, 'name', isLabel)
     || !validOptionalField(entry, 'ja', value => typeof value === 'string'))) fail(label + '的名称或日语文字无效');
   if (declared && kind === 'presentation' && !validOptionalField(entry, 'aspect', value =>
     ['landscape', 'portrait', 'square'].includes(value))) fail('Invalid presentation aspect');
   if (declared && kind === 'palette' && !validOptionalField(entry, 'colors', colors =>
     isRecord(colors) && colorRoles.every(role => validOptionalField(colors, role, validColor)))) fail('配色的颜色无效');
   checkPlaceholders(entry);
   seen.add(entry.id);
   if (!weighted) continue;
   if (!Number.isFinite(entry.weight) || entry.weight < 0) fail(label + '权重无效');
   const tags = kind === 'branch' ? entry.preferredTags : entry.tags;
   if (!Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')) fail(label + '标签无效');
  }
  if (weighted && !probability && !entries.some(entry => entry.weight > 0)) fail(label + '没有正权重候选');
 };
 for (const row of layout.library) if (row.kind !== 'color' && row.kind !== 'pool') check(row);
 for (const row of layout.library) if (row.kind === 'pool') check(row);
 for (const [source, rows] of layout.colorSources) {
  for (const palette of storedEntries(profile, layout.byId.get(source))) {
   for (const {collection, probability, weighted} of rows) {
    const colors = palette[collection];
    if (!hasList(colors, color => isText(color?.zh) && isText(color?.en)) || (!colors.length && (!declared || !probability))) {
     fail('配色缺少双语颜色');
    }
    if (declared && (!colors.every(validColor) || new Set(colors.map(color => color.zh)).size !== colors.length
      || colors.some(color => Object.hasOwn(color, 'weight') && (!Number.isFinite(color.weight) || color.weight < 0))
      || (weighted && !probability && !colors.some(color => (color.weight ?? 1) > 0)))) {
     fail('配色的颜色编号或权重无效');
    }
    for (const color of colors) checkPlaceholders(color);
   }
  }
 }
 const settings = profile.settings || {};
 const probabilities = layout.library.flatMap(row => row.probability ? [row.probability] : []);
 for (const key of ['exploration', ...probabilities, 'similarityThreshold']) {
  if (!Number.isFinite(settings[key]) || settings[key] < 0 || settings[key] > 1) fail('概率超出范围');
 }
 if (!Number.isFinite(settings.branchAffinityMultiplier) || settings.branchAffinityMultiplier <= 0
  || !Number.isInteger(settings.candidateCount) || settings.candidateCount < 1 || settings.candidateCount > 1000
  || !Number.isInteger(settings.historySize) || settings.historySize < 0 || settings.historySize > 100) fail('抽样参数无效');
 if (layout.presets.some(row => !get(storedEntries(profile, row), settings[row.defaultSetting]))) fail('默认预设不存在');

 if (declared) {
  validateLayout(layout);
  validateSchemaTwoRules(profile, layout);
  validateLegacy(profile.legacy, profile, layout);
 } else {
  validateSchemaOneRules(profile, layout);
 }
 const weights = profile.rules?.similarityWeights;
 if (!weights || (declared && !isRecord(weights)) || !Object.entries(weights)
  .every(([id, weight]) => layout.byId.has(id) && Number.isFinite(weight) && weight >= 0)) fail('相似度权重无效');
 return profile;
}
export function rngFor(seed){let h=2166136261;for(const ch of String(seed))h=Math.imul(h^ch.charCodeAt(0),16777619);return ()=>{h=(h+0x6d2b79f5)|0;let t=Math.imul(h^(h>>>15),1|h);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296}}
function pick(list,rng,branch,mult=1){
 const weights=list.map(e=>(e.weight??1)*(branch&&e.tags?.some(t=>branch.preferredTags?.includes(t))?mult:1));let n=rng()*weights.reduce((a,b)=>a+b,0);
 for(let i=0;i<weights.length;i++){n-=weights[i];if(n<0)return list[i]}
}
function manualEntries(manual, key) {
 const entries = manual?.[key];
 return Array.isArray(entries) ? entries : [];
}

const manualEntry = (manual, key, id) => manualEntries(manual, key).find(entry => entry.id === id);
export function pool(profile, key, selection, manual) {
 const row = rowFor(profile, key);
 if (!row) return undefined;
 if (row.kind !== 'color') return storedEntries(profile, row);
 const palettes = nativeEntries(profile, row.source) || [];
 const selected = valueAt(selection, row.source);
 const palette = get(palettes, selected);
 let colors = palette?.[row.collection] || [];
 if (!palette && manualEntry(manual, row.source, selected)) {
  const byName = new Map(palettes.flatMap(item => item[row.collection] || []).map(color => [color.zh, color]));
  colors = [...byName.values()];
 }
 return colors.map(color => ({...color, id: color.zh}));
}
export function materialChoices(profile, key, selection, manual) {
 return [...(pool(profile, key, selection, manual) || []), ...manualEntries(manual, key)];
}
function correspondingEntry(entry, candidates) {
 if (!entry || typeof entry !== 'object' || !Array.isArray(candidates)) return undefined;
 if (typeof entry.id === 'string') return candidates.find(candidate => candidate?.id === entry.id);
 if (typeof entry.zh === 'string' && typeof entry.en === 'string') {
  return candidates.find(candidate => candidate?.zh === entry.zh && candidate?.en === entry.en);
 }
 return undefined;
}
export function withBuiltInJapanese(profile, base) {
 if (!profile || !base || profile === base) return profile;
 const enrich = (value, source) => {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
   let result = value;
   for (let index = 0; index < value.length; index++) {
    const entry = value[index];
    const sourceEntry = correspondingEntry(entry, source);
    const next = enrich(entry, sourceEntry);
    if (next !== entry) {
     if (result === value) result = value.slice();
     result[index] = next;
    }
   }
   return result;
  }
  let result = value;
  if (typeof value.zh === 'string' && typeof value.en === 'string'
    && !Object.hasOwn(value, 'ja') && source?.zh === value.zh && source?.en === value.en
    && typeof source.ja === 'string') {
   result = {...value, ja: source.ja};
  }
  for (const [key, child] of Object.entries(value)) {
   const next = enrich(child, source?.[key]);
   if (next !== child) {
    if (result === value) result = {...value};
    result[key] = next;
   }
  }
  return result;
 };
 return enrich(profile, base);
}
function rowHasPool(profile, row, selection) {
 if (!row) return false;
 if (row.kind !== 'color') return Array.isArray(storedEntries(profile, row));
 const palettes = nativeEntries(profile, row.source);
 const palette = get(palettes, valueAt(selection, row.source));
 if (palette) return Array.isArray(palette[row.collection]);
 return palettes?.some(entry => Array.isArray(entry[row.collection])) ?? false;
}

function pruneColors(profile, rows, source, selection, manual) {
 const nativeColors = rows.filter(({id, probability}) => {
  const value = valueAt(selection, id);
  return value !== undefined && !(value === null && probability) && !manualEntry(manual, id, value);
 });
 if (valueAt(selection, source)) {
  for (const {id} of nativeColors) {
   if (!pool(profile, id, selection, manual).some(color => color.id === selection[id])) delete selection[id];
  }
 } else if (nativeColors.length) {
  const palettes = (nativeEntries(profile, source) || []).filter(palette => (palette.weight ?? 1) > 0);
  const hasColor = (palette, row) => palette[row.collection]?.some(color => color.zh === selection[row.id]);
  const existing = nativeColors.filter(row => palettes.some(palette => hasColor(palette, row)));
  const commonPalette = palettes.some(palette => existing.every(row => hasColor(palette, row)));
  for (const row of nativeColors) if (!commonPalette || !existing.includes(row)) delete selection[row.id];
 }
}

export function availableSelection(profile, selection, manual) {
 const fixed = {...selection};
 for (const [key, id] of Object.entries(selection)) {
  const row = rowFor(profile, key);
  if (!rowHasPool(profile, row)) delete fixed[key];
  else if (row.kind !== 'color' && !(id === null && row.probability)
   && !materialChoices(profile, key, selection, manual).some(entry => entry.id === id)) delete fixed[key];
 }
 for (const [source, rows] of modelFor(profile).colorSources) {
  for (const row of rows) if (!rowHasPool(profile, row, fixed)) delete fixed[row.id];
  pruneColors(profile, rows, source, fixed, manual);
 }
 return fixed;
}

function schemaOneCompatibility(profile) {
 const rules = profile.rules || {};
 return [
  {when: {row: 'nonhuman', ids: rules.headAccessoryExcludeWhenNonhuman || []}, row: 'headAccessory',
   allow: [], exceptManual: true, message: '当前非人特征与独立头饰冲突'},
  ...Object.entries(rules.outfitHeadAccessoryExclusion || {}).map(([id, deny]) => ({
   when: {row: 'outfit', ids: [id]}, row: 'headAccessory', deny, message: '当前服装与头饰冲突',
  })),
  {when: {row: 'outfit', ids: rules.forceLegwearNoneForOutfits || []}, row: 'legwear',
   allow: ['none'], checkNull: true, exceptManual: true, message: '这套服装要求袜装选择「不单独指定」'},
 ];
}

export function declaredCompatibilityRules(profile) {
 return modelFor(profile).schemaVersion === 1 ? schemaOneCompatibility(profile) : profile.rules?.compatibility ?? [];
}

const paletteRuleLabel = Symbol('paletteRuleLabel');

function compileCompatibility(profile, model) {
 const declared = declaredCompatibilityRules(profile);
 const relatedRows = new Map();
 const relate = (row, other) => {
  if (!relatedRows.has(row)) relatedRows.set(row, new Set());
  relatedRows.get(row).add(other);
 };
 for (const {row, when} of declared) {
  if (!when || row === when.row) continue;
  relate(row, when.row);
  relate(when.row, row);
 }
 const palettes = [...model.colorSources].map(([source, rows]) => {
  const entries = storedEntries(profile, model.byId.get(source)) || [];
  for (const {id} of rows) {
   relate(source, id);
   relate(id, source);
  }
  const byId = new Map(entries.map(palette => [palette.id, rows.map(row => ({
   row: row.id, triggerRow: source, allow: (palette[row.collection] || []).map(color => color.zh), exceptManual: true,
   message: '配色不包含当前{label}', [paletteRuleLabel]: row.label,
  }))]));
  return {source, byId};
 });
 return {declared, palettes, relatedRows};
}

function violatesRule(rule, selection, manual) {
 const value = valueAt(selection, rule.row);
 if (rule.checkNull ? value === undefined : !value) return false;
 const {when} = rule;
 const trigger = when && valueAt(selection, when.row);
 if (when && !when.ids.includes(trigger)) return false;
 if (rule.exceptManual && manualEntry(manual, rule.row, value)) return false;
 if (when?.exceptManual && manualEntry(manual, when.row, trigger)) return false;
 return rule.allow ? !rule.allow.includes(value) : rule.deny.includes(value);
}

const unknownPalette = {message: '配色不存在'};

function firstViolation({declared, palettes}, selection, manual, collected) {
 for (const rule of declared) {
  if (!violatesRule(rule, selection, manual)) continue;
  if (!collected) return rule;
  collected.add(rule);
 }
 // Only the selected palette's rules can be active for each color source.
 for (const {source, byId} of palettes) {
  const id = valueAt(selection, source);
  if (!id || manualEntry(manual, source, id)) continue;
  const rules = byId.get(id);
  if (!rules) {
   if (!collected) return unknownPalette;
   collected.add(unknownPalette);
   continue;
  }
  for (const rule of rules) {
   if (!violatesRule(rule, selection, manual)) continue;
   if (!collected) return rule;
   collected.add(rule);
  }
 }
}

function ruleMessages(rule) {
 const messageFor = language => rule?.[paletteRuleLabel]
  ? t(rule.message, {label: localizedText(rule[paletteRuleLabel], language)}, language)
  : localizedText(rule.message, language);
 return Object.fromEntries(['zh', 'en', 'ja'].map(language => [language, messageFor(language)]));
}

const ruleTriggerRow = rule => rule.triggerRow ?? rule.when?.row;

function describeCompatibilityIssue(rule, lang = 'zh') {
 const messages = ruleMessages(rule);
 return {
  row: rule.row,
  triggerRow: ruleTriggerRow(rule),
  message: messages[lang] ?? messages.zh,
  messages,
 };
}

export function compatibilityIssue(profile, selection, manual, lang = 'zh') {
 const model = modelFor(profile);
 // Editing reads the static layout while constructing a new profile. Compile its rules on first use.
 model.compatibility ??= compileCompatibility(profile, model);
 const rule = firstViolation(model.compatibility, selection, manual);
 return rule && describeCompatibilityIssue(rule, lang);
}

function missingCandidateRules(profile, compatibility, rowId, selection, manual, exclude) {
 const candidates = (pool(profile, rowId, selection, manual) ?? []).filter(entry =>
  entry.id !== exclude[rowId] && (entry.weight ?? 1) > 0);
 const blockedRules = new Set();
 for (const candidate of candidates) {
  firstViolation(compatibility, {...selection, [rowId]: candidate.id}, manual, blockedRules);
 }
 if (rowFor(profile, rowId)?.probability) {
  firstViolation(compatibility, {...selection, [rowId]: null}, manual, blockedRules);
 }
 return [...blockedRules].map(rule => ({
  row: rule.row,
  triggerRow: rule.triggerRow ?? rule.when?.row,
  messages: ruleMessages(rule),
 }));
}

function missingCandidateError(message, profile, compatibility, rowId, selection, manual, exclude, kind = 'missing-candidate') {
 const error = Error(message);
 error.aiFill = {
  kind,
  row: rowId,
  rules: missingCandidateRules(profile, compatibility, rowId, selection, manual, exclude),
 };
 return error;
}

export function compatible(profile, selection, manual, lang = 'zh') {
 return compatibilityIssue(profile, selection, manual, lang)?.message ?? '';
}

export function rowValueCompatible(profile, selection, rowId, value, manual) {
 const model = modelFor(profile);
 model.compatibility ??= compileCompatibility(profile, model);
 const candidate = {...selection, [rowId]: value};
 for (const rule of model.compatibility.declared) {
  if (rule.row !== rowId && rule.when?.row !== rowId) continue;
  if (violatesRule(rule, candidate, manual)) return false;
 }
 for (const {source, byId} of model.compatibility.palettes) {
  const paletteId = valueAt(candidate, source);
  if (!paletteId || manualEntry(manual, source, paletteId)) continue;
  for (const rule of byId.get(paletteId) || []) {
   if (rule.row !== rowId && rule.triggerRow !== rowId) continue;
   if (violatesRule(rule, candidate, manual)) return false;
  }
 }
 return true;
}

function* rerollCandidateOrder(profile, row, selection, options, seed, manual, exploration) {
 const rng = rngFor(seed);
 const model = modelFor(profile);
 const branchId = model.branch?.id;
 let branch;
 let multiplier = 1;
 if (row.id !== branchId) {
  const branchValue = valueAt(selection, branchId);
  branch = manualEntry(manual, branchId, branchValue) || get(nativeEntries(profile, branchId), branchValue);
  multiplier = rng() < exploration ? 1 : profile.settings.branchAffinityMultiplier;
 }

 const nullOption = options.some(option => option.id === null);
 const omitFirst = nullOption && valueAt(selection, row.id) !== null
  && rng() >= profile.settings[row.probability];
 if (omitFirst) yield null;

 const affinity = row.defaultSetting || row.ignoreAffinity || branch?.manual ? null : branch;
 const entries = options.filter(option => option.id !== null);
 const remaining = row.weighted === false ? entries.map(entry => ({...entry, weight: 1})) : entries;
 while (remaining.length) {
  const choice = pick(remaining, rng, affinity, multiplier);
  if (!choice) break;
  yield choice.id;
  remaining.splice(remaining.indexOf(choice), 1);
 }

 if (nullOption && !omitFirst) yield null;
}

function resolveCompatibleSelection(profile, selection, editedRow, lockedRows, manual, seed, exploration) {
 const model = modelFor(profile);
 model.compatibility ??= compileCompatibility(profile, model);
 const resolve = (current, anchors, redrawn) => {
  const violations = new Set();
  firstViolation(model.compatibility, current, manual, violations);
  if (!violations.size) return {selection: current, redrawn};
  const rules = [...violations];
  const blocked = rules.find(rule => anchors.has(rule.row) && anchors.has(ruleTriggerRow(rule)));
  if (blocked) return {rule: blocked};

  // Resolve outward from the chosen or locked values. A redraw becomes an anchor for
  // the rest of this attempt. If it leads to a dead end, try its next seeded candidate.
  const rule = rules.find(item => anchors.has(item.row) || anchors.has(ruleTriggerRow(item))) ?? rules[0];
  const rowId = anchors.has(rule.row) ? ruleTriggerRow(rule) : rule.row;
  const row = rowFor(profile, rowId);
  if (!row) return {rule};
  const options = rowRerollOptions(profile, row, current, manual);
  const nextAnchors = new Set([...anchors, rowId]);
  const nextRedrawn = [...redrawn, rowId];
  for (const value of rerollCandidateOrder(profile, row, current, options, `${seed ?? ''}|${rowId}`, manual, exploration)) {
   const result = resolve({...current, [rowId]: value}, nextAnchors, nextRedrawn);
   if (result.selection) return result;
  }
  return {rule};
 };
 return resolve(selection, new Set([editedRow, ...lockedRows]), []);
}

function rowRerollOptions(profile, row, selection, manual, choices) {
 const current = valueAt(selection, row.id);
 const allowed = id => id !== current && (!choices || choices.includes(id));
 const candidates = (pool(profile, row.id, selection, manual) ?? []).filter(entry =>
  allowed(entry.id) && (row.weighted === false || (entry.weight ?? 1) > 0));
 if (row.probability && allowed(null)) {
  candidates.push({id: null});
 }
 return candidates;
}

function* rowRerollSelections(profile, row, selection, lockedRows, manual, seed, exploration) {
 if (row.kind !== 'color' || valueAt(selection, row.source) || lockedRows.includes(row.source)) {
  yield selection;
  return;
 }
 // A saved cast can outlive its palette. Find a source for the color when the palette is absent.
 const source = rowFor(profile, row.source);
 const palettes = rowRerollOptions(profile, source, selection, manual);
 for (const id of rerollCandidateOrder(profile, source, selection, palettes, seed, manual, exploration)) {
  if (id !== null) yield {...selection, [source.id]: id};
 }
}

export function hasCastRowReroll(profile, selection, {rowId, lockedRows = [], manual, choices} = {}) {
 const row = rowFor(profile, rowId);
 if (!row || lockedRows.includes(rowId)) return false;
 for (const start of rowRerollSelections(profile, row, selection, lockedRows, manual, '', profile.settings.exploration)) {
  if (rowRerollOptions(profile, row, start, manual, choices).some(({id: value}) =>
   !reconcileRowEdit(profile, start, {rowId, value, lockedRows, manual}).issue)) return true;
 }
 return false;
}

export function reconcileRowEdit(profile, selection, {
 rowId, value, lockedRows = [], manual, seed, exploration = profile.settings.exploration,
} = {}) {
 const candidate = {...selection, [rowId]: value};
 const result = resolveCompatibleSelection(profile, candidate, rowId, lockedRows, manual, seed, exploration);
 return result.rule ? {selection, redrawn: [], issue: describeCompatibilityIssue(result.rule)} : result;
}

export function rerollCastRow(profile, selection, {
 rowId, lockedRows = [], manual, seed, exploration = profile.settings.exploration, choices,
} = {}) {
 const row = rowFor(profile, rowId);
 if (!row || lockedRows.includes(rowId)) return null;
 let issue;
 for (const start of rowRerollSelections(profile, row, selection, lockedRows, manual, seed, exploration)) {
  const options = rowRerollOptions(profile, row, start, manual, choices);
  for (const value of rerollCandidateOrder(profile, row, start, options, seed, manual, exploration)) {
   const result = reconcileRowEdit(profile, start, {rowId, value, lockedRows, manual, seed, exploration});
   if (!result.issue) return result;
   issue ??= result.issue;
  }
 }
 return issue ? {issue} : null;
}

export function similarity(profile, a, b, locked = {}) {
 let score = 0, total = 0;
 for (const [key, weight] of Object.entries(profile.rules.similarityWeights)) {
  const first = valueAt(a, key), second = valueAt(b, key);
  if (Object.hasOwn(locked, key) || (first == null && second == null)) continue;
  const row = rowFor(profile, key);
  if (!rowHasPool(profile, row, a) || (row.kind === 'color' && !rowHasPool(profile, row, b))) continue;
  total += weight;
  if (first === second) score += weight;
 }
 return total ? score / total : 0;
}

export function generate(profile, seed, {fixed = {}, history = [], exploration = profile.settings.exploration, exclude = {}, manual} = {}) {
 const rng = rngFor(seed);
 const settings = profile.settings;
 const model = modelFor(profile);
 const declared = model.schemaVersion === 2;
 const invalid = compatible(profile, fixed, manual);
 if (invalid) throw Error(invalid + '，请调整或解锁相关项。');
 const {compatibility} = model;
 const permits = (id, value, selection) => !firstViolation(compatibility, {...selection, [id]: value}, manual);
 const alternatives = (id, selection) => (pool(profile, id, selection, manual) || []).filter(entry =>
  entry.id !== exclude[id] && permits(id, entry.id, selection));

 const preset = ({id, label, defaultSetting}, selection) => {
  if (Object.hasOwn(fixed, id)) return fixed[id];
  if (!Object.hasOwn(exclude, id)) return settings[defaultSetting];
  const entries = declared ? alternatives(id, selection) : (pool(profile, id, {}) || []).filter(entry => entry.id !== exclude[id]);
  const next = pick(entries, rng);
  if (!next) throw Error(localizedText(label) + '仅有一个候选');
  return next.id;
 };
 const branchId = model.branch?.id;
 const branch = branchId && (Object.hasOwn(fixed, branchId)
  ? get(nativeEntries(profile, branchId), fixed[branchId]) || manualEntry(manual, branchId, fixed[branchId])
  : pick(alternatives(branchId, fixed), rng));
 if (branchId && !branch) {
  throw missingCandidateError('没有可选风格', profile, compatibility, branchId, fixed, manual, exclude, 'missing-branch');
 }
 const multiplier = rng() < exploration ? 1 : settings.branchAffinityMultiplier;

 let best, score = Infinity;
 for (let i = 0; i < settings.candidateCount; i++) {
  const selection = Object.assign(Object.create(null), fixed);
  if (branch) selection[branchId] = branch.id;
  for (const row of model.presets) selection[row.id] = preset(row, selection);
  if (declared) {
   const conflict = compatible(profile, selection, manual);
   if (conflict) throw Error(conflict + '，请调整或解锁相关项。');
  }
  // Decide which optional rows to fill before choosing entries. An earlier row can then favor
  // candidates that leave a compatible choice for an optional row scheduled to appear.
  const planned = declared ? new Set(model.optionalRows.filter(({id, probability}) =>
   !Object.hasOwn(fixed, id) && (rng() < settings[probability] || exclude[id] === null)).map(({id}) => id)) : null;
  for (const {id, label, probability, ignoreAffinity} of model.randomRows) {
   if (Object.hasOwn(fixed, id)) continue;
   const omit = probability && (declared
    ? !planned.has(id) && permits(id, null, selection)
    : rng() >= settings[probability] && exclude[id] !== null);
   if (omit) {
    selection[id] = null;
    continue;
   }
   let entries = alternatives(id, selection);
   const related = planned && compatibility.relatedRows.get(id);
   if (related) {
    const pending = [...related].filter(row => planned.has(row) && !Object.hasOwn(selection, row));
    if (pending.length) {
     const preferred = entries.filter(entry => {
      const next = {...selection, [id]: entry.id};
      return pending.every(row => alternatives(row, next).some(option => (option.weight ?? 1) > 0));
     });
     if (preferred.some(option => (option.weight ?? 1) > 0)) entries = preferred;
    }
   }
   const entry = pick(entries, rng, ignoreAffinity || branch?.manual ? null : branch, multiplier);
   if (!entry && (!probability || (declared && !permits(id, null, selection)))) {
    throw missingCandidateError(
     localizedText(label) + '没有兼容的其他候选，请调整或解锁相关项。',
     profile, compatibility, id, selection, manual, exclude,
    );
   }
   if (!entry && exclude[id] === null) throw Error(localizedText(label) + '暂无兼容候选，请调整相关项。');
   selection[id] = entry?.id ?? null;
  }
  const recent = settings.historySize ? history.slice(-settings.historySize) : [];
  const max = Math.max(0, ...recent.map(other => similarity(profile, selection, other, fixed)));
  if (max < settings.similarityThreshold || !recent.length) return {selection: {...selection}, similarityWarning: false};
  if (max < score) {
   best = {...selection};
   score = max;
  }
 }
 return {selection: best, similarityWarning: true};
}

const colorPlaceholder = /\{(main|sub|accent)\}/g;

export function replaceColorPlaceholders(profile, selection, value, lang, manual) {
 if (typeof value !== 'string' || !value.includes('{')) return value;
 const model = modelFor(profile);
 if (model.schemaVersion === 1) return value;
 const paletteRow = model.palette;
 const paletteId = paletteRow && valueAt(selection, paletteRow.id);
 const palette = paletteRow && !manualEntry(manual, paletteRow.id, paletteId)
  ? get(storedEntries(profile, paletteRow), paletteId)
  : undefined;
 return value.replace(colorPlaceholder, (match, role) =>
  localizedText(palette?.colors?.[role] ?? profile.placeholders?.[role], lang) || match);
}

export function promptValue(profile, selection, key, lang, manual) {
 const model = modelFor(profile);
 const row = model.byId.get(key);
 if (!rowHasPool(profile, row, selection)) return '';
 const id = valueAt(selection, key);
 const entry = manualEntry(manual, key, id) || get(pool(profile, key, selection, manual), id);
 let value = lang === 'ja'
  ? [entry?.ja, entry?.en, entry?.zh].find(value => typeof value === 'string' && value.trim())
  : entry?.[lang];
 if (model.schemaVersion === 2 && row.kind === 'branch' && entry && !entry.en && !entry[lang]) {
  value = localizedText(entry.zh, lang);
 }
 if (typeof value !== 'string') return '';
 return replaceColorPlaceholders(profile, selection, value, lang, manual);
}

function renderPart(profile, model, selection, part, lang, manual) {
 if (part.text) return Object.hasOwn(part.text, lang) ? part.text[lang] : part.text.en;
 const id = valueAt(selection, part.row);
 if (rowPromptOmitted(profile, part.row, id, manual)) return '';
 const value = promptValue(profile, selection, part.row, lang, manual);
 if (model.schemaVersion === 1 && part.format === 'colorName' && lang === 'zh' && !manualEntry(manual, part.row, id)
  && !value.endsWith('色') && !value.includes('挑染')) {
  return value + '色';
 }
 if (value && part.wrap) return localizedText(part.wrap, lang).replaceAll('{}', () => value);
 return value;
}

function promptPartForRow(model, key) {
 for (const paragraph of model.prompt) {
  for (const sentence of paragraph) {
   const parts = Array.isArray(sentence) ? sentence : sentence.parts;
   const index = parts.findIndex(part => part.row === key);
   if (index !== -1) return {parts, index};
  }
 }
 return undefined;
}

function legacyRowWrap(parts, index, lang) {
 let wrap = '';
 for (let next = index + 1; next < parts.length && parts[next].text; next++) {
  wrap += Object.hasOwn(parts[next].text, lang) ? parts[next].text[lang] : parts[next].text.en;
 }
 return wrap.replace(/[\s,，、。.!！?？]+$/u, '');
}

export function renderPromptRow(profile, selection, key, lang, manual) {
 const model = modelFor(profile);
 const promptPart = promptPartForRow(model, key);
 if (!promptPart) return '';
 const part = promptPart.parts[promptPart.index];
 if (!promptValue(profile, selection, key, lang, manual).trim()) return '';
 const value = renderPart(profile, model, selection, part, lang, manual);
 if (!value || model.schemaVersion !== 1 || part.format !== 'colorName') return value;
 return value + legacyRowWrap(promptPart.parts, promptPart.index, lang);
}

const promptPunctuation = {
 zh: {trim: /[。.!]+$/, between: '。', end: '。'},
 ja: {trim: /[。.!！？?]+$/, between: '。', end: '。'},
 en: {trim: /[。.!]+$/, between: '. ', end: '.'},
};

export function renderPrompt(profile, selection, lang, manual) {
 const model = modelFor(profile);
 const {trim, between, end} = Object.hasOwn(promptPunctuation, lang) ? promptPunctuation[lang] : promptPunctuation.en;
 const render = part => renderPart(profile, model, selection, part, lang, manual);
 const paragraphs = model.prompt.map(paragraph => {
  const sentences = paragraph.map(sentence => Array.isArray(sentence)
   ? sentence.map(render).join('')
   : sentence.parts.map(render).filter(Boolean).join(localizedText(sentence.join, lang)));
  const text = sentences.filter(Boolean).map(sentence => sentence.replace(trim, '')).join(between);
  return text || model.schemaVersion === 1 ? text + end : '';
 });
 return paragraphs.filter(Boolean).join('\n\n');
}
