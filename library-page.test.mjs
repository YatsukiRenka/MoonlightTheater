import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {materialChoices, withBuiltInJapanese} from './engine.mjs';
import {
  deleteLibraryMaterial,
  addLibraryMaterial,
  editLibraryMaterial,
  libraryCategories,
  libraryEditFields,
  libraryMaterialSelection,
  materialShares,
  mountLibraryPage,
  parseMaterialWeight,
  parseRulePercentage,
  ruleValues,
  saveManualLibraryMaterial,
  secondaryMaterialText,
  setLibraryMaterialWeight,
  undoLibraryDeletion,
  updateLibraryRule,
} from './library-page.mjs';
import {materialText, setLanguage, t} from './i18n.mjs';

const sourceProfile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
const cloneProfile = () => JSON.parse(JSON.stringify(sourceProfile));

class TestElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.className = '';
    this._text = '';
    this.classList = {
      add: (...names) => this.setClasses([...this.getClasses(), ...names]),
      remove: (...names) => this.setClasses(this.getClasses().filter(name => !names.includes(name))),
      contains: name => this.getClasses().includes(name),
    };
  }

  getClasses() { return this.className.split(/\s+/u).filter(Boolean); }
  setClasses(names) { this.className = [...new Set(names)].join(' '); }

  set textContent(value) {
    this.children.forEach(child => { child.parentElement = null; });
    this.children = [];
    this._text = String(value);
  }

  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  get scrollHeight() { return this.children.reduce((height, child) => height + child.scrollHeight, 0); }
  get scrollWidth() { return this.children.reduce((width, child) => width + child.scrollWidth, 0); }
  get clientHeight() { return 0; }
  get clientWidth() { return 0; }
  get offsetHeight() { return 0; }
  get offsetWidth() { return 0; }
  get offsetTop() { return 0; }
  get offsetLeft() { return 0; }

  append(...elements) {
    this._text = '';
    for (const element of elements) {
      if (element.parentElement) element.parentElement.children = element.parentElement.children.filter(child => child !== element);
      element.parentElement = this;
      this.children.push(element);
    }
  }

  replaceChildren(...elements) {
    this.children.forEach(child => { child.parentElement = null; });
    this.children = [];
    this._text = '';
    this.append(...elements);
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, target = this) {
    for (const listener of this.listeners.get(type) || []) {
      listener({target, preventDefault() {}});
    }
  }

  focus() { this.ownerDocument.activeElement = this; }
  setSelectionRange() {}

  matches(selector) {
    const tag = selector.match(/^[a-z][\w-]*/iu)?.[0]?.toLowerCase();
    if (tag && this.tagName !== tag) return false;
    for (const [, className] of selector.matchAll(/\.([\w-]+)/gu)) {
      if (!this.classList.contains(className)) return false;
    }
    for (const [, name, expected] of selector.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/gu)) {
      let actual;
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
        actual = this.dataset[key];
      } else actual = name in this ? this[name] : this.getAttribute(name);
      if (actual === undefined || actual === null || (expected !== undefined && actual !== expected)) return false;
    }
    return Boolean(tag || selector.startsWith('.') || selector.startsWith('[') || selector.includes('['));
  }

  closest(selector) {
    for (let element = this; element; element = element.parentElement) {
      if (element.matches(selector)) return element;
    }
    return null;
  }

  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/u);
    const candidates = [];
    const visit = element => {
      for (const child of element.children) {
        if (matchesChain(child, parts)) candidates.push(child);
        visit(child);
      }
    };
    visit(this);
    return candidates;
  }

  querySelector(selector) {
    if (selector === ':scope > .indicator') return this.children.find(child => child.classList.contains('indicator')) || null;
    if (selector.startsWith(':scope > :is(')) {
      return this.children.find(child => ['aria-current', 'aria-pressed', 'aria-selected', 'aria-checked']
        .some(name => child.getAttribute(name) === (name === 'aria-current' ? 'page' : 'true'))) || null;
    }
    return this.querySelectorAll(selector)[0] || null;
  }
}

function matchesChain(element, parts) {
  if (!element.matches(parts.at(-1))) return false;
  let ancestor = element.parentElement;
  for (let index = parts.length - 2; index >= 0; index--) {
    while (ancestor && !ancestor.matches(parts[index])) ancestor = ancestor.parentElement;
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

class TestDocument {
  constructor() {
    this.defaultView = {matchMedia: () => ({matches: true})};
    this.documentElement = {lang: 'zh-CN'};
    this.fonts = {ready: Promise.resolve()};
    this.activeElement = null;
  }

  createElement(tagName) { return new TestElement(tagName, this); }
}

class TestObserver {
  observe() {}
}

test('library opens localized forms and waits for storage before reporting a saved weight', async () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    for (const language of ['zh', 'en', 'ja']) {
      setLanguage(language);
      const doc = new TestDocument();
      const index = doc.createElement('nav');
      const materials = doc.createElement('div');
      const rules = doc.createElement('div');
      const profile = cloneProfile();
      profile.branches[0].ja = 'やわらかなスタイル';
      const selection = {palette: profile.palettes[0].id};
      let acknowledge;
      const saved = new Promise(resolve => { acknowledge = resolve; });
      mountLibraryPage({
        index,
        materials,
        rules,
        getProfile: () => profile,
        getManual: () => ({}),
        getSelection: () => selection,
        getExploration: () => profile.settings.exploration,
        getLanguage: () => language,
        saveProfile: () => saved,
        saveManual: () => true,
        saveExploration: () => true,
      });

      const originalRows = materials.querySelectorAll('tbody tr[data-material-id]')
        .map(row => row.dataset.materialId);
      assert.ok(originalRows.length > 1, language);

      const firstWeight = materials.querySelector('tbody tr[data-material-id] [data-library-weight]');
      firstWeight.value = '2.5';
      materials.dispatch('change', firstWeight);
      const firstShare = materials.querySelector('tbody tr[data-material-id] [data-material-share]');
      assert.notEqual(firstShare.textContent, t('已保存'), language);
      acknowledge(true);
      await saved;
      assert.equal(firstShare.textContent, t('已保存'), language);

      assert.doesNotThrow(() => materials.dispatch('click', materials.querySelector('[data-library-action="add"]')), language);
      assert.ok(materials.querySelector('[data-library-form="add"] [name="ja"]'), language);
      assert.deepEqual(
        materials.querySelectorAll('tbody tr[data-material-id]').map(row => row.dataset.materialId),
        originalRows,
        `${language} add keeps existing rows`,
      );

      const firstRow = materials.querySelector('tbody tr[data-material-id]');
      assert.doesNotThrow(() => materials.dispatch('click', firstRow.querySelector('[data-library-action="edit"]')), language);
      const editForm = materials.querySelector('[data-library-form="edit"]');
      assert.ok(editForm?.querySelector('[name="ja"]'), language);
      assert.equal(editForm.querySelector('[name="en"]').value, t(profile.branches[0].zh, undefined, 'en'), language);
      assert.equal(editForm.querySelector('[name="ja"]').value, profile.branches[0].ja, language);
      assert.deepEqual(
        materials.querySelectorAll('tbody tr[data-material-id]').map(row => row.dataset.materialId),
        originalRows,
        `${language} edit keeps existing rows`,
      );
    }
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    setLanguage('zh');
  }
});

test('saving a built-in branch unchanged is a no-op and clearing translations restores dictionary names', () => {
  const profile = cloneProfile();
  const branch = profile.branches[0];
  const prefill = libraryEditFields(branch, 'branch');
  const expected = {en: t(branch.zh, undefined, 'en'), ja: t(branch.zh, undefined, 'ja')};
  assert.deepEqual(prefill, {zh: branch.zh, ...expected});
  const unchanged = editLibraryMaterial(profile, {}, 'branch', branch.id, {}, prefill);
  assert.strictEqual(unchanged.profile, profile);
  assert.equal(unchanged.unchanged, true);
  assert.equal(materialText(unchanged.profile.branches[0], 'en'), expected.en);
  assert.equal(materialText(unchanged.profile.branches[0], 'ja'), expected.ja);

  branch.en = 'Custom English';
  branch.ja = '別の日本語名';
  const reset = editLibraryMaterial(profile, {}, 'branch', branch.id, {}, {zh: branch.zh, en: '', ja: ''});
  assert.equal(materialText(reset.profile.branches[0], 'en'), expected.en);
  assert.equal(materialText(reset.profile.branches[0], 'ja'), expected.ja);
  const earlierRegression = {...branch, en: branch.zh, ja: ''};
  assert.equal(materialText(earlierRegression, 'en'), expected.en);
  assert.equal(materialText(earlierRegression, 'ja'), expected.ja);
});

test('a manual cast palette can edit a chosen native palette’s color without changing other palettes', () => {
  const profile = cloneProfile();
  const manual = {palette: [{id: 'manual-palette', zh: '新配色', en: 'New palette', manual: true}]};
  const chosen = profile.palettes.at(-1);
  const selection = libraryMaterialSelection(profile, 'hairColor', {palette: 'manual-palette'}, chosen.id);
  const entries = materialChoices(profile, 'hairColor', selection, manual);
  assert.deepEqual(entries.map(entry => entry.zh), chosen.hairColors.map(entry => entry.zh));
  const changed = setLibraryMaterialWeight(profile, manual, 'hairColor', entries[0].id, selection, '27');
  assert.equal(changed.profile.palettes.at(-1).hairColors[0].weight, 27);
  assert.deepEqual(changed.profile.palettes.slice(0, -1), profile.palettes.slice(0, -1));
});

test('material weights accept finite nonnegative numbers and reject invalid text', () => {
  assert.deepEqual(parseMaterialWeight('0'), {valid: true, value: 0});
  assert.deepEqual(parseMaterialWeight('2.75'), {valid: true, value: 2.75});
  assert.deepEqual(parseMaterialWeight('1000000'), {valid: true, value: 1_000_000});
  for (const value of ['', ' ', '-0.1', 'NaN', 'Infinity', '1e999', '1000000.01']) {
    assert.deepEqual(parseMaterialWeight(value), {valid: false});
  }
});

test('color weights allow zero while keeping every color pool drawable', () => {
  const profile = cloneProfile();
  const palette = profile.palettes[0];
  const firstColor = palette.hairColors[0];
  const changed = setLibraryMaterialWeight(profile, {}, 'hairColor', firstColor.zh, {palette: palette.id}, '0');
  assert.equal(changed.profile.palettes[0].hairColors[0].weight, 0);

  const emptyPool = cloneProfile();
  for (const color of emptyPool.palettes[0].eyeColors) color.weight = 0;
  assert.throws(
    () => setLibraryMaterialWeight(emptyPool, {}, 'eyeColor', emptyPool.palettes[0].eyeColors[0].zh, {palette: emptyPool.palettes[0].id}, '0'),
    /至少保留一项正权重素材/u,
  );
});

test('adding optional color weight preserves a valid value and rejects values above the boundary', () => {
  const profile = cloneProfile();
  const palette = profile.palettes[0];
  const added = addLibraryMaterial(profile, {}, 'hairColor', {palette: palette.id}, {
    zh: '测试额外发色',
    en: 'Test additional hair color',
    ja: '追加の髪色テスト',
    weight: 7,
  });
  assert.equal(added.entry.weight, 7);
  assert.equal(added.entry.ja, '追加の髪色テスト');

  assert.throws(
    () => addLibraryMaterial(cloneProfile(), {}, 'hair', {}, {
      zh: '超限发型',
      en: 'Over-limit hairstyle',
      weight: 1_000_001,
    }),
    /素材权重必须是 0 到 1,000,000 之间的有限数值/u,
  );
});

test('library material shares exclude hand-entered values that generation does not sample', () => {
  const shares = materialShares([
    {weight: 3},
    {weight: 1},
    {manual: true, weight: 20},
  ], 'hair');

  assert.deepEqual(shares, [0.75, 0.25, null]);
  assert.deepEqual(materialShares([{weight: 2}], 'style'), [null]);
  assert.deepEqual(
    materialShares([{weight: Number.MAX_VALUE}, {weight: Number.MAX_VALUE}], 'hair'),
    [0.5, 0.5],
  );
});

test('library material names show a distinct secondary language value', () => {
  const material = {zh: '银色编发', en: 'Silver braid'};
  assert.equal(secondaryMaterialText(material, 'zh'), 'Silver braid');
  assert.equal(secondaryMaterialText(material, 'en'), '银色编发');
  assert.equal(secondaryMaterialText(material, 'ja'), '银色编发');
  assert.equal(secondaryMaterialText({zh: '单色', en: '单色'}, 'zh'), '');
  assert.equal(secondaryMaterialText({zh: '只用中文'}, 'zh'), '');
});

test('manual material edits archive old identity so history selections remain resolvable', () => {
  const created = saveManualLibraryMaterial({}, 'hair', {
    zh: '手工编织短发',
    en: 'Hand-woven short hair',
  });
  const id = created.entry.id;
  assert.equal(created.created, true);
  assert.equal(created.entry.weight, undefined);

  const edited = editLibraryMaterial(cloneProfile(), created.manual, 'hair', id, {}, {
    zh: '手工编织长发',
    en: 'Hand-woven long hair',
  });
  assert.notEqual(edited.manual.hair[0].id, id);
  assert.equal(edited.manual.hair[0].zh, '手工编织长发');
  assert.deepEqual(edited.removedEntries, [{category: 'hair', entry: created.entry}]);

  const nativeId = sourceProfile.pools.hair[0].id;
  const weighted = setLibraryMaterialWeight(cloneProfile(), edited.manual, 'hair', nativeId, {}, '2.5');
  assert.equal(weighted.profile.pools.hair[0].weight, 2.5);
  assert.throws(
    () => setLibraryMaterialWeight(cloneProfile(), weighted.manual, 'hair', nativeId, {}, '-1'),
    /素材权重必须是 0 到 1,000,000 之间的有限数值/u,
  );
  assert.throws(
    () => setLibraryMaterialWeight(cloneProfile(), weighted.manual, 'hair', nativeId, {}, '1000001'),
    /素材权重必须是 0 到 1,000,000 之间的有限数值/u,
  );

  const editedId = edited.manual.hair[0].id;
  const deleted = deleteLibraryMaterial(cloneProfile(), weighted.manual, 'hair', editedId, {});
  assert.equal(deleted.manual.hair, undefined);
  assert.equal(deleted.removedEntries[0].entry.id, editedId);

  const restored = undoLibraryDeletion(cloneProfile(), deleted.manual, deleted.undo);
  assert.equal(restored.manual.hair[0].id, editedId);
  assert.equal(restored.manual.hair[0].zh, '手工编织长发');
});

test('Japanese material names remain primary and keep a distinct localized secondary name', () => {
  const translated = {zh: '銀色编发', en: 'Silver braid', ja: '銀色の編み込み'};
  assert.equal(secondaryMaterialText(translated, 'ja'), 'Silver braid');

  const legacy = {zh: '银色编发', en: 'Silver braid'};
  assert.equal(secondaryMaterialText(legacy, 'ja'), '银色编发');

  const sameName = {zh: 'Monochrome', en: 'Monochrome', ja: 'Monochrome'};
  assert.equal(secondaryMaterialText(sameName, 'ja'), '');
});

test('Japanese library edits can update Japanese text and clear unchanged stale translations', () => {
  const profile = cloneProfile();
  const entry = profile.pools.hair[0];
  const changedJapanese = editLibraryMaterial(profile, {}, 'hair', entry.id, {}, {
    zh: entry.zh,
    en: entry.en,
    ja: '新しい日本語の髪型',
  });
  assert.equal(changedJapanese.profile.pools.hair[0].ja, '新しい日本語の髪型');

  const changedPrimary = editLibraryMaterial(profile, {}, 'hair', entry.id, {}, {
    zh: '修改后的中文发型',
    en: entry.en,
    ja: entry.ja,
  });
  assert.equal(changedPrimary.profile.pools.hair[0].ja, '');

  const clearedBuiltInJapanese = editLibraryMaterial(profile, {}, 'hair', entry.id, {}, {
    zh: entry.zh,
    en: entry.en,
    ja: '',
  });
  assert.equal(clearedBuiltInJapanese.profile.pools.hair[0].ja, '');
  assert.equal(withBuiltInJapanese(clearedBuiltInJapanese.profile, sourceProfile).pools.hair[0].ja, '');

  const legacyCaller = editLibraryMaterial(profile, {}, 'hair', entry.id, {}, {
    zh: entry.zh,
    en: entry.en,
  });
  assert.equal(legacyCaller.profile.pools.hair[0].ja, entry.ja);

  const legacyPrimaryEdit = editLibraryMaterial(profile, {}, 'hair', entry.id, {}, {
    zh: '変更後の髪型',
    en: entry.en,
  });
  assert.equal(legacyPrimaryEdit.profile.pools.hair[0].ja, '');

  const manual = saveManualLibraryMaterial({}, 'hair', {
    zh: '手工短发',
    en: 'Handmade short hair',
    ja: '手作りの短い髪',
  });
  const changedManual = editLibraryMaterial(cloneProfile(), manual.manual, 'hair', manual.entry.id, {}, {
    zh: '手工长发',
    en: 'Handmade long hair',
    ja: '手作りの短い髪',
  });
  assert.equal(changedManual.manual.hair[0].ja, undefined);
});

test('adding native material creates valid selectable entries for each library category', () => {
  for (const category of libraryCategories.filter(key => key !== 'rules')) {
    const profile = cloneProfile();
    const selection = {palette: profile.palettes[0].id};
    const added = addLibraryMaterial(profile, {}, category, selection, {
      zh: `测试${category}`,
      en: `Test ${category}`,
    });
    assert.equal(added.source, 'profile', category);
    assert.ok(added.entry, category);
    assert.ok(
      materialChoices(added.profile, category, selection, added.manual).some(entry => (entry.id ?? entry.zh) === (added.entry.id ?? added.entry.zh)),
      category,
    );
    const deleted = deleteLibraryMaterial(added.profile, added.manual, category, added.entry.id ?? added.entry.zh, selection);
    const restored = undoLibraryDeletion(deleted.profile, deleted.manual, deleted.undo);
    assert.deepEqual(restored.profile, added.profile, category);
  }
});

test('native profile material deletion can be undone without changing its original order', () => {
  const profile = cloneProfile();
  const [first, second] = profile.pools.hair;
  const deleted = deleteLibraryMaterial(profile, {}, 'hair', first.id, {});

  assert.equal(deleted.profile.pools.hair[0].id, second.id);
  const restored = undoLibraryDeletion(deleted.profile, {}, deleted.undo);
  assert.deepEqual(restored.profile.pools.hair, profile.pools.hair);
});

test('rule edits keep existing profile keys and defaults while exploration stays in page preferences', () => {
  const profile = cloneProfile();
  const oldSettings = {...profile.settings};
  const savedExploration = profile.settings.exploration;

  assert.deepEqual(ruleValues(profile, savedExploration), {
    exploration: savedExploration,
    accessoryProbability: oldSettings.accessoryProbability,
    nonhumanProbability: oldSettings.nonhumanProbability,
    propProbability: oldSettings.propProbability,
    similarityThreshold: oldSettings.similarityThreshold,
  });
  assert.deepEqual(parseRulePercentage(''), {valid: false});
  assert.deepEqual(parseRulePercentage('101'), {valid: false});
  assert.deepEqual(parseRulePercentage('37.5'), {valid: true, value: 0.375});

  const updated = updateLibraryRule(profile, 'propProbability', '37.5');
  assert.deepEqual(Object.keys(updated.settings).sort(), Object.keys(oldSettings).sort());
  assert.equal(updated.settings.propProbability, 0.375);
  assert.equal(updated.settings.exploration, savedExploration);
  for (const [key, value] of Object.entries(oldSettings)) {
    if (key !== 'propProbability') assert.equal(updated.settings[key], value);
  }
  assert.throws(() => updateLibraryRule(profile, 'exploration', '50'), /页面偏好保存/u);
});
