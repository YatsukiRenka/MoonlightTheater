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

function compileLayout(rows, prompt) {
 const library = Object.freeze(rows.map(row => Object.freeze({kind: 'pool', collection: row.id, weighted: true, ...row})));
 const studio = Object.freeze(library.slice().sort((a, b) => a.studio - b.studio));
 const draw = Object.freeze(library.slice().sort((a, b) => a.draw - b.draw));
 const byId = new Map(library.map(row => [row.id, row]));
 const colorSources = new Map();
 for (const row of library) {
  if (row.kind !== 'color') continue;
  if (!colorSources.has(row.source)) colorSources.set(row.source, []);
  colorSources.get(row.source).push(row);
 }
 return {
  library, studio, draw, byId, colorSources, prompt,
  branch: draw.find(row => row.kind === 'branch'),
  presets: draw.filter(row => row.defaultSetting),
  randomRows: draw.filter(row => row.kind !== 'branch' && !row.defaultSetting),
 };
}

const schemaOneLayout = {
 ...compileLayout(schemaOneRows, schemaOnePrompt),
 ruleFields: Object.freeze([
  {key: 'headAccessoryExcludeWhenNonhuman', merge: 'ids'},
  {key: 'forceLegwearNoneForOutfits', merge: 'ids'},
  {key: 'outfitHeadAccessoryExclusion', merge: 'byId'},
  {key: 'similarityWeights'},
 ].map(Object.freeze)),
};
const profileModels = new WeakMap();

function modelFor(profile) {
 // Legacy archives with no embedded profile still use the schema 1 layout.
 if (!profile || typeof profile !== 'object') return schemaOneLayout;
 let model = profileModels.get(profile);
 if (!model) {
  model = {...schemaOneLayout};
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

export function profileRuleFields(profile) {
 return modelFor(profile).ruleFields;
}

export function rowPromptOmitted(profile, id, value, manual) {
 const row = rowFor(profile, id);
 return Boolean(row?.omittedIds?.includes(value) || (row?.manualPromptOnly && !manualEntry(manual, id, value)));
}

const get = (entries, id) => entries?.find(entry => entry.id === id);
const storedEntries = (profile, row) => row.kind === 'pool' ? profile?.pools?.[row.collection] : profile?.[row.collection];

export function nativeEntries(profile, key, selection) {
 const row = rowFor(profile, key);
 if (!row) return undefined;
 if (row.kind !== 'color') return storedEntries(profile, row);
 return get(nativeEntries(profile, row.source), selection?.[row.source])?.[row.collection];
}

export function validate(profile) {
 const fail = message => { throw Error('词库配置有误：' + message); };
 if (profile?.schemaVersion !== 1 || typeof profile.profileVersion !== 'string'
   || Object.hasOwn(profile, 'rows') || Object.hasOwn(profile, 'promptLayout')) fail('版本不兼容');
 const layout = schemaOneLayout;
 const check = row => {
  const {kind, label, probability, weighted} = row;
  const entries = storedEntries(profile, row);
  if (!Array.isArray(entries) || (!probability && !entries.length)) fail(label + '缺少候选项');
  const seen = new Set();
  for (const entry of entries) {
   if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id) || !entry.zh || typeof entry.zh !== 'string'
    || (kind !== 'branch' && (!entry.en || typeof entry.en !== 'string'))) fail(label + '的编号或文字无效');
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
   for (const {collection} of rows) {
    const colors = palette[collection];
    if (!Array.isArray(colors) || !colors.length
     || !colors.every(color => typeof color.zh === 'string' && color.zh && typeof color.en === 'string' && color.en)) {
     fail('配色缺少双语颜色');
    }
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
 if (!rules.similarityWeights || !Object.entries(rules.similarityWeights)
  .every(([id, weight]) => layout.byId.has(id) && Number.isFinite(weight) && weight >= 0)) fail('相似度权重无效');
 return profile;
}
export function rngFor(seed){let h=2166136261;for(const ch of String(seed))h=Math.imul(h^ch.charCodeAt(0),16777619);return ()=>{h=(h+0x6d2b79f5)|0;let t=Math.imul(h^(h>>>15),1|h);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296}}
function pick(list,rng,branch,mult=1){
 const weights=list.map(e=>(e.weight??1)*(branch&&e.tags?.some(t=>branch.preferredTags.includes(t))?mult:1));let n=rng()*weights.reduce((a,b)=>a+b,0);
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
 const selected = selection?.[row.source];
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
 const palette = get(palettes, selection?.[row.source]);
 if (palette) return Array.isArray(palette[row.collection]);
 return palettes?.some(entry => Array.isArray(entry[row.collection])) ?? false;
}

function pruneColors(profile, rows, source, selection, manual) {
 const nativeColors = rows.filter(({id}) => selection[id] !== undefined && !manualEntry(manual, id, selection[id]));
 if (selection[source]) {
  for (const {id} of nativeColors) {
   if (!pool(profile, id, selection, manual).some(color => color.id === selection[id])) delete selection[id];
  }
 } else if (nativeColors.length) {
  const palettes = (nativeEntries(profile, source) || []).filter(palette => palette.weight > 0);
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

function schemaOneCompatibility(profile, model) {
 const rules = profile.rules || {};
 const compatibility = [
  {when: {row: 'nonhuman', ids: rules.headAccessoryExcludeWhenNonhuman || []}, row: 'headAccessory',
   allow: [], exceptManual: true, message: '当前非人特征与独立头饰冲突'},
  ...Object.entries(rules.outfitHeadAccessoryExclusion || {}).map(([id, deny]) => ({
   when: {row: 'outfit', ids: [id]}, row: 'headAccessory', deny, message: '当前服装与头饰冲突',
  })),
  {when: {row: 'outfit', ids: rules.forceLegwearNoneForOutfits || []}, row: 'legwear',
   allow: ['none'], checkNull: true, exceptManual: true, message: '这套服装要求袜装选择「不单独指定」'},
 ];
 for (const [source, rows] of model.colorSources) {
  const palettes = storedEntries(profile, model.byId.get(source)) || [];
  compatibility.push({row: source, allow: palettes.map(palette => palette.id), exceptManual: true, message: '配色不存在'});
  for (const palette of palettes) {
   for (const row of rows) {
    compatibility.push({
     when: {row: source, ids: [palette.id], exceptManual: true}, row: row.id,
     allow: (palette[row.collection] || []).map(color => color.zh), exceptManual: true,
     message: '配色不包含当前' + row.label,
    });
   }
  }
 }
 return compatibility;
}

function violatesRule(rule, selection, manual) {
 const value = selection[rule.row];
 if (rule.checkNull ? value === undefined : !value) return false;
 const {when} = rule;
 if (when && !when.ids.includes(selection[when.row])) return false;
 if (rule.exceptManual && manualEntry(manual, rule.row, value)) return false;
 if (when?.exceptManual && manualEntry(manual, when.row, selection[when.row])) return false;
 return rule.allow ? !rule.allow.includes(value) : rule.deny.includes(value);
}

export function compatible(profile, selection, manual) {
 const model = modelFor(profile);
 // Editing reads the static layout while constructing a new profile. Compile its rules on first use.
 model.compatibility ??= schemaOneCompatibility(profile, model);
 return model.compatibility.find(rule => violatesRule(rule, selection, manual))?.message ?? '';
}

export function similarity(profile, a, b, locked = {}) {
 let score = 0, total = 0;
 for (const [key, weight] of Object.entries(profile.rules.similarityWeights)) {
  if (key in locked || (a[key] == null && b[key] == null)) continue;
  const row = rowFor(profile, key);
  if (!rowHasPool(profile, row, a) || (row.kind === 'color' && !rowHasPool(profile, row, b))) continue;
  total += weight;
  if (a[key] === b[key]) score += weight;
 }
 return total ? score / total : 0;
}

export function generate(profile, seed, {fixed = {}, history = [], exploration = profile.settings.exploration, exclude = {}, manual} = {}) {
 const rng = rngFor(seed);
 const settings = profile.settings;
 const model = modelFor(profile);
 const invalid = compatible(profile, fixed, manual);
 if (invalid) throw Error(invalid + '，请调整或解锁相关项。');

 const preset = ({id, label, defaultSetting}) => {
  if (id in fixed) return fixed[id];
  if (!(id in exclude)) return settings[defaultSetting];
  const next = pick((pool(profile, id, {}) || []).filter(entry => entry.id !== exclude[id]), rng);
  if (!next) throw Error(label + '仅有一个候选');
  return next.id;
 };
 const alternatives = (id, selection) => (pool(profile, id, selection, manual) || []).filter(entry =>
  entry.id !== exclude[id] && !compatible(profile, {...selection, [id]: entry.id}, manual));
 const branchId = model.branch.id;
 const branch = branchId in fixed
  ? get(nativeEntries(profile, branchId), fixed[branchId]) || manualEntry(manual, branchId, fixed[branchId])
  : pick(alternatives(branchId, fixed), rng);
 if (!branch) throw Error('没有可选风格');
 const multiplier = rng() < exploration ? 1 : settings.branchAffinityMultiplier;

 let best, score = Infinity;
 for (let i = 0; i < settings.candidateCount; i++) {
  const selection = {...fixed, [branchId]: branch.id};
  for (const row of model.presets) selection[row.id] = preset(row);
  for (const {id, label, probability, ignoreAffinity} of model.randomRows) {
   if (id in fixed) continue;
   if (probability && rng() >= settings[probability] && exclude[id] !== null) {
    selection[id] = null;
    continue;
   }
   const entry = pick(alternatives(id, selection), rng, ignoreAffinity || branch.manual ? null : branch, multiplier);
   if (!entry && !probability) throw Error(label + '没有兼容的其他候选，请调整或解锁相关项。');
   if (!entry && exclude[id] === null) throw Error(label + '暂无兼容候选，请调整相关项。');
   selection[id] = entry?.id ?? null;
  }
  const recent = settings.historySize ? history.slice(-settings.historySize) : [];
  const max = Math.max(0, ...recent.map(other => similarity(profile, selection, other, fixed)));
  if (max < settings.similarityThreshold || !recent.length) return {selection, similarityWarning: false};
  if (max < score) {
   best = selection;
   score = max;
  }
 }
 return {selection: best, similarityWarning: true};
}

export function promptValue(profile, selection, key, lang, manual) {
 if (!rowHasPool(profile, rowFor(profile, key), selection)) return '';
 const id = selection[key];
 const entry = manualEntry(manual, key, id) || get(pool(profile, key, selection, manual), id);
 if (lang === 'ja') return [entry?.ja, entry?.en, entry?.zh].find(value => typeof value === 'string' && value.trim()) || '';
 const value = entry?.[lang];
 return typeof value === 'string' ? value : '';
}

function renderPart(profile, selection, part, lang, manual) {
 if (part.text) return Object.hasOwn(part.text, lang) ? part.text[lang] : part.text.en;
 const id = selection[part.row];
 if (rowPromptOmitted(profile, part.row, id, manual)) return '';
 const value = promptValue(profile, selection, part.row, lang, manual);
 if (part.format === 'colorName' && lang === 'zh' && !manualEntry(manual, part.row, id)
  && !value.endsWith('色') && !value.includes('挑染')) {
  return value + '色';
 }
 return value;
}

const promptPunctuation = {
 zh: {trim: /[。.!]+$/, between: '。', end: '。'},
 ja: {trim: /[。.!！？?]+$/, between: '。', end: '。'},
 en: {trim: /[。.!]+$/, between: '. ', end: '.'},
};

export function renderPrompt(profile, selection, lang, manual) {
 const {trim, between, end} = Object.hasOwn(promptPunctuation, lang) ? promptPunctuation[lang] : promptPunctuation.en;
 return modelFor(profile).prompt.map(paragraph => {
  const sentences = paragraph.map(sentence => sentence.map(part => renderPart(profile, selection, part, lang, manual)).join(''));
  return sentences.filter(Boolean).map(sentence => sentence.replace(trim, '')).join(between) + end;
 }).join('\n\n');
}
