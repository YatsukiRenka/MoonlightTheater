import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {generate, localizedText, materialChoices, nativeEntries, renderPrompt, rowsFor, withBuiltInJapanese} from '../engine/engine.mjs';
import {
  deleteLibraryMaterial,
  addLibraryMaterial,
  containedScrollTop,
  editLibraryMaterial,
  libraryEditFields,
  libraryMaterialSelection,
  libraryRuleDescriptors,
  materialShares,
  mountLibraryPage,
  parseMaterialWeight,
  parseRulePercentage,
  preferredBranchTags,
  ruleValues,
  saveManualLibraryMaterial,
  secondaryMaterialText,
  setLibraryMaterialWeight,
  undoLibraryDeletion,
  updateLibraryRule,
} from './library-page.mjs';
import {materialText, setLanguage, t} from '../ui/i18n.mjs';

const sourceProfile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const officialProfile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
const cloneProfile = () => JSON.parse(JSON.stringify(sourceProfile));
const cloneOfficialProfile = () => JSON.parse(JSON.stringify(officialProfile));

test('schema 2 rule labels fall back to their rows and short names accept either text format', () => {
  const profile = cloneOfficialProfile();
  const optional = profile.rows.find(row => row.id === 'streak');
  delete optional.probabilityLabel;
  assert.equal(libraryRuleDescriptors(profile).find(rule => rule.key === optional.probability).label, optional.label);

  const palette = {...profile.palettes[0], name: '发型'};
  assert.equal(secondaryMaterialText(palette, 'ja', profile, 'palette'), t('发型', undefined, 'en'));
  assert.equal(secondaryMaterialText(profile.palettes[0], 'en', profile, 'palette'), profile.palettes[0].name.zh);
});

test('library headings stay within their internal scroll region', () => {
  assert.equal(containedScrollTop(80, 100, 300, 92, 110), 64);
  assert.equal(containedScrollTop(80, 100, 300, 380, 404), 92);
  assert.equal(containedScrollTop(80, 100, 300, 200, 220), 80);
});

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
    this.scrollTop = 0;
    this.className = '';
    this._text = '';
    this.classList = {
      add: (...names) => this.setClasses([...this.getClasses(), ...names]),
      remove: (...names) => this.setClasses(this.getClasses().filter(name => !names.includes(name))),
      contains: name => this.getClasses().includes(name),
    };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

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
  getBoundingClientRect() {
    const headingBounds = this.tagName === 'h2' ? this.ownerDocument.headingBounds : undefined;
    return headingBounds ?? {top: 0, bottom: 0};
  }

  append(...elements) {
    this._text = '';
    for (const element of elements) {
      if (element.parentElement) element.parentElement.children = element.parentElement.children.filter(child => child !== element);
      element.parentElement = this;
      this.children.push(element);
    }
  }

  removeChild(element) {
    this.children = this.children.filter(child => child !== element);
    element.parentElement = null;
    return element;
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
    const id = selector.match(/^#([\w-]+)/u)?.[1];
    if (id && this.id !== id) return false;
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
    return Boolean(id || tag || selector.startsWith('.') || selector.startsWith('[') || selector.includes('['));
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
    if (selector === '.library-material-section > h2') {
      const section = this.querySelector('.library-material-section');
      return section?.children.find(child => child.matches('h2')) || null;
    }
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

test('unreadable library recovery actions follow backup availability, language, export and removal', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    setLanguage('zh');
    let language = 'zh';
    let recoveryCopy = null;
    let exported = 0;
    let removed = 0;
    const profile = cloneOfficialProfile();
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    const actions = doc.createElement('div');
    const exportConfig = doc.createElement('button');
    exportConfig.id = 'exportConfig';
    actions.append(exportConfig);
    const library = mountLibraryPage({
      index,
      materials,
      rules,
      recoveryActions: actions,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({palette: profile.palettes[0].id}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => language,
      getUnreadableLibrary: () => recoveryCopy,
      exportUnreadableLibrary: () => { exported += 1; },
      removeUnreadableLibrary: () => {
        removed += 1;
        recoveryCopy = null;
        return true;
      },
      saveProfile: () => true,
      saveManual: () => true,
      saveExploration: () => true,
    });

    assert.equal(actions.querySelector('[data-unreadable-library-action="export"]'), null);
    assert.equal(actions.querySelector('[data-unreadable-library-action="remove"]'), null);

    recoveryCopy = '{"schemaVersion":1}';
    library.refreshRecoveryActions();
    const exportButton = actions.querySelector('[data-unreadable-library-action="export"]');
    const removeButton = actions.querySelector('[data-unreadable-library-action="remove"]');
    assert.equal(exportButton.textContent, t('导出无法读取的设计库', undefined, 'zh'));
    assert.equal(removeButton.textContent, t('移除已保存的设计库备份', undefined, 'zh'));

    for (language of ['en', 'ja']) {
      setLanguage(language);
      library.refreshLanguage();
      assert.equal(exportButton.textContent, t('导出无法读取的设计库', undefined, language));
      assert.equal(removeButton.textContent, t('移除已保存的设计库备份', undefined, language));
    }

    actions.dispatch('click', exportButton);
    assert.equal(exported, 1);
    assert.equal(recoveryCopy, '{"schemaVersion":1}');

    removeButton.focus();
    actions.dispatch('click', removeButton);
    assert.equal(removed, 1);
    assert.equal(actions.querySelector('[data-unreadable-library-action="export"]'), null);
    assert.equal(actions.querySelector('[data-unreadable-library-action="remove"]'), null);
    assert.ok(doc.activeElement === exportConfig, 'focus moves to stable library export action after removal');

    recoveryCopy = '{"schemaVersion":1}';
    library.refreshRecoveryActions();
    assert.ok(actions.querySelector('[data-unreadable-library-action="export"]'));
    assert.ok(actions.querySelector('[data-unreadable-library-action="remove"]'));
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    setLanguage('zh');
  }
});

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

class TestFormData {
  constructor(form) { this.form = form; }

  get(name) { return this.form.querySelector(`[name="${name}"]`)?.value ?? null; }
}

test('schema 2 library index follows row and group declarations and keeps focus visible after rebuilds', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    let language = 'en';
    let profile = cloneOfficialProfile();
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    const library = mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({palette: profile.palettes[0].id}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => language,
      saveProfile: () => true,
      saveManual: () => true,
      saveExploration: () => true,
    });

    const categories = index.querySelectorAll('[data-library-category]');
    assert.deepEqual(categories.map(button => button.dataset.libraryCategory), [
      ...profile.rows.map(row => row.id),
      'rules',
    ]);
    assert.equal(categories[0].textContent, localizedText(profile.rows[0].label, language));
    assert.equal(categories[0].getAttribute('aria-pressed'), 'true');
    const captions = index.children.filter(child => child.classList.contains('library-index-group'));
    assert.deepEqual(captions.map(caption => caption.textContent), profile.groups.map(group => localizedText(group.label, language)));

    library.show('action');
    index.querySelector('[data-library-category="action"]').focus();
    profile = {
      ...profile,
      groups: profile.groups.map((group, index) => index === 0
        ? {...group, label: {...group.label, en: 'Colour group'}}
        : group),
    };
    assert.equal(library.refreshIndex(), true);
    assert.equal(doc.activeElement.dataset.libraryCategory, 'action');
    assert.equal(index.children.find(child => child.classList.contains('library-index-group')).textContent, 'Colour group');

    language = 'ja';
    library.refreshLanguage();
    assert.equal(doc.activeElement.dataset.libraryCategory, 'action');
    assert.equal(index.children.find(child => child.classList.contains('library-index-group')).textContent, profile.groups[0].label.ja);

    profile = {...profile, rows: profile.rows.filter(row => row.id !== 'action')};
    assert.equal(library.refreshIndex(), true);
    assert.equal(doc.activeElement.dataset.libraryCategory, profile.rows[0].id);

    profile = {...cloneProfile(), groups: 'ignored schema 1 field'};
    assert.equal(library.refreshIndex(), true);
    assert.equal(index.children.some(child => child.classList.contains('library-index-group')), false);
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('unweighted library rows leave weight-share cells empty', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    const profile = cloneOfficialProfile();
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    const library = mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({style: profile.styles[0].id}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => 'en',
      saveProfile: () => true,
      saveManual: () => true,
      saveExploration: () => true,
    });

    library.show('style');
    const shares = materials.querySelectorAll('[data-material-share]');
    assert.ok(shares.length > 0, 'unweighted style entries are rendered');
    assert.ok(shares.every(cell => cell.textContent === ''), 'unweighted style entries show no share');
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('category changes scroll the outer Library in compact and the material view in wide', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    for (const compact of [true, false]) {
      const doc = new TestDocument();
      doc.defaultView.matchMedia = () => ({matches: compact});
      doc.headingBounds = {top: 420, bottom: 440};

      const library = doc.createElement('section');
      library.id = 'library';
      const index = doc.createElement('nav');
      const view = doc.createElement('div');
      const materials = doc.createElement('div');
      const rules = doc.createElement('section');
      library.append(index, view);
      view.append(materials, rules);

      const bounds = (element, top, height) => {
        Object.defineProperty(element, 'clientHeight', {value: height});
        element.getBoundingClientRect = () => ({top, bottom: top + height});
      };
      bounds(library, 100, 300);
      bounds(view, 100, 200);
      library.scrollTop = 11;
      view.scrollTop = 17;

      const profile = cloneProfile();
      mountLibraryPage({
        index,
        materials,
        rules,
        getProfile: () => profile,
        getManual: () => ({}),
        getSelection: () => ({palette: profile.palettes[0].id}),
        getExploration: () => profile.settings.exploration,
        saveProfile: () => true,
        saveManual: () => true,
        saveExploration: () => true,
      });

      const nextCategory = index.querySelectorAll('[data-library-category]')[1];
      index.dispatch('click', nextCategory);

      assert.equal(library.scrollTop, compact ? 59 : 11);
      assert.equal(view.scrollTop, compact ? 17 : 165);
    }
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('first library group caption remains visible at the top of the wide index scroller', () => {
  const stylesheet = readFileSync(new URL('../../styles/library.css', import.meta.url), 'utf8');
  const declarationsFor = (selector, occurrence = 0) => {
    let selectorStart = -1;
    let searchStart = 0;
    for (let index = 0; index <= occurrence; index++) {
      selectorStart = stylesheet.indexOf(selector, searchStart);
      assert.ok(selectorStart >= 0, `CSS rule exists for ${selector}`);
      searchStart = selectorStart + selector.length;
    }
    const blockStart = stylesheet.indexOf('{', selectorStart);
    const blockEnd = stylesheet.indexOf('}', blockStart);
    const declarations = new Map();
    for (const declaration of stylesheet.slice(blockStart + 1, blockEnd).split(';')) {
      const separator = declaration.indexOf(':');
      if (separator < 0) continue;
      declarations.set(declaration.slice(0, separator).trim(), declaration.slice(separator + 1).trim());
    }
    return declarations;
  };
  const wideMask = declarationsFor('.library-index[data-scrollable="true"]');
  const wideGroup = declarationsFor('.library-index-group:first-child {');
  const compactGroup = declarationsFor('.library-index-group:first-child {', 1);
  const gradient = wideMask.get('mask-image') ?? '';
  const gradientStart = gradient.indexOf('(');
  const gradientEnd = gradient.lastIndexOf(')');
  const gradientStops = gradientStart >= 0 && gradientEnd > gradientStart
    ? gradient.slice(gradientStart + 1, gradientEnd).split(',')
    : [];
  assert.equal(gradientStops[1]?.trim().split(' ')[0], 'black', 'wide index mask stays opaque at its top edge');
  assert.equal(wideGroup.get('scroll-snap-align'), 'start');
  assert.equal(compactGroup.get('scroll-snap-align'), 'none');

  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    const profile = cloneOfficialProfile();
    const doc = new TestDocument();
    doc.defaultView.matchMedia = () => ({matches: false});
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({palette: profile.palettes[0].id}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => 'zh',
      saveProfile: () => true,
      saveManual: () => true,
      saveExploration: () => true,
    });

    assert.equal(index.children[0].className, 'library-index-group');
    assert.equal(index.children[0].textContent, localizedText(profile.groups[0].label, 'zh'));
    assert.equal(index.children[1].dataset.libraryCategory, profile.rows[0].id);
    assert.equal(index.scrollTop, 0);
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test('equal active row labels do not rebuild an open library editor', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    let profile = cloneOfficialProfile();
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    const library = mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({palette: profile.palettes[0].id}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => 'en',
      saveProfile: () => true,
      saveManual: () => true,
      saveExploration: () => true,
    });
    library.show('silhouette');
    let row = materials.querySelector('tr[data-category="silhouette"]');
    materials.dispatch('click', row.querySelector('[data-library-action="edit"]'));
    const form = materials.querySelector('[data-library-form="edit"]');
    assert.ok(form);

    profile = JSON.parse(JSON.stringify(profile));
    profile.groups.find(group => group.id === 'body').label.en = 'Body group';
    assert.equal(library.refreshIndex(), true);
    row = materials.querySelector('tr[data-category="silhouette"]');
    assert.ok(row.querySelector('[data-library-form="edit"]') === form, 'the open editor keeps its form element');
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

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

test('required outfits keep their sole legwear choice available for ordinary and locked rolls', () => {
  const profile = cloneProfile();
  const requiredIds = profile.rules.forceLegwearNoneForOutfits;
  const requiredOutfits = requiredIds.map(id => profile.pools.outfit.find(entry => entry.id === id));
  assert.equal(requiredOutfits.length, 2);

  assert.throws(
    () => setLibraryMaterialWeight(profile, {}, 'legwear', 'none', {}, '0'),
    error => error.name === 'RequiredLegwearWeightError'
      && error.outfits.map(entry => entry.id).join(',') === requiredIds.join(','),
  );
  assert.equal(profile.pools.legwear.find(entry => entry.id === 'none').weight, 2);

  const unavailableOutfits = cloneProfile();
  for (const outfit of unavailableOutfits.pools.outfit.filter(entry => requiredIds.includes(entry.id))) outfit.weight = 0;
  const noSeparateLegwear = setLibraryMaterialWeight(unavailableOutfits, {}, 'legwear', 'none', {}, '0');
  assert.equal(noSeparateLegwear.profile.pools.legwear.find(entry => entry.id === 'none').weight, 0);
  for (let index = 0; index < 100; index++) {
    assert.doesNotThrow(() => generate(noSeparateLegwear.profile, `legwear-safe-${index}`));
  }

  assert.throws(
    () => setLibraryMaterialWeight(noSeparateLegwear.profile, {}, 'outfit', requiredIds[0], {}, '1'),
    error => error.name === 'RequiredLegwearWeightError'
      && error.outfits.some(entry => entry.id === requiredIds[0]),
  );
  assert.throws(
    () => setLibraryMaterialWeight(unavailableOutfits, {}, 'legwear', 'none', {}, '0', requiredIds[1]),
    error => error.name === 'RequiredLegwearWeightError'
      && error.outfits.length === 1 && error.outfits[0].id === requiredIds[1],
  );

  const legacyInvalid = cloneProfile();
  legacyInvalid.pools.legwear.find(entry => entry.id === 'none').weight = 0;
  assert.doesNotThrow(() => setLibraryMaterialWeight(legacyInvalid, {}, 'outfit', requiredIds[0], {}, '4'));
});

test('schema 2 edits preserve positive-weight choices allowed by active rules', () => {
  const profile = cloneOfficialProfile();
  const rule = profile.rules.compatibility.find(candidate => candidate.row === 'legwear'
    && candidate.when?.ids.includes('tailcoat'));
  assert.ok(rule);

  assert.throws(
    () => setLibraryMaterialWeight(profile, {}, 'legwear', 'none', {outfit: 'tailcoat'}, '0'),
    {message: rule.message.zh},
  );
  assert.throws(
    () => deleteLibraryMaterial(profile, {}, 'legwear', 'none', {outfit: 'tailcoat'}),
    {message: rule.message.zh},
  );
  assert.equal(nativeEntries(profile, 'legwear').find(entry => entry.id === 'none').weight, 2);
});

test('schema 2 edit guard uses declared rules for any target row', () => {
  const profile = cloneOfficialProfile();
  const candidate = nativeEntries(profile, 'headAccessory')[0];
  const message = {
    zh: '当前服装要求保留可用头饰',
    en: 'This outfit needs an available head accessory',
    ja: '現在の服装には使用可能な頭飾りが必要です',
  };
  profile.rules.compatibility.push({
    when: {row: 'outfit', ids: ['tailcoat']},
    row: 'headAccessory',
    allow: [candidate.id],
    message,
  });

  assert.throws(
    () => setLibraryMaterialWeight(profile, {}, 'headAccessory', candidate.id, {outfit: 'tailcoat'}, '0'),
    {message: message.zh},
  );
});

test('required legwear weight explanation names outfits and survives language changes', async () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    let language = 'zh';
    const profile = cloneProfile();
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    const library = mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({}),
      getLockedOutfit: () => undefined,
      getExploration: () => profile.settings.exploration,
      getLanguage: () => language,
      saveProfile: () => assert.fail('rejected weight must not be saved'),
      saveManual: () => true,
      saveExploration: () => true,
    });

    library.show('legwear');
    const input = materials.querySelector('tr[data-category="legwear"][data-material-id="none"] [data-library-weight]');
    input.value = '0';
    materials.dispatch('change', input);

    const expectedOutfits = profile.rules.forceLegwearNoneForOutfits
      .map(id => materialText(profile.pools.outfit.find(entry => entry.id === id), language));
    const error = materials.querySelector('tr[data-material-id="none"] [data-weight-error]');
    const source = '「{outfits}」需要这项袜装，权重必须大于 0。';
    const format = currentLanguage => t(source, {
      outfits: profile.rules.forceLegwearNoneForOutfits
        .map(id => materialText(profile.pools.outfit.find(entry => entry.id === id), currentLanguage))
        .join(currentLanguage === 'en' ? ', ' : '、'),
    }, currentLanguage);
    assert.equal(error.textContent, format('zh'));
    assert.ok(expectedOutfits.every(outfit => error.textContent.includes(outfit)));

    for (language of ['en', 'ja']) {
      setLanguage(language);
      library.refreshLanguage();
      const translatedError = materials.querySelector('tr[data-material-id="none"] [data-weight-error]');
      assert.equal(translatedError.textContent, format(language));
      assert.ok(profile.rules.forceLegwearNoneForOutfits
        .map(id => materialText(profile.pools.outfit.find(entry => entry.id === id), language))
        .every(outfit => translatedError.textContent.includes(outfit)));
    }
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    setLanguage('zh');
  }
});

test('new and edited branches keep only selected tags from existing material vocabulary', () => {
  const profile = cloneProfile();
  const vocabulary = preferredBranchTags(profile);
  assert.deepEqual(vocabulary, ['airy', 'casual', 'cool', 'doll', 'elegant', 'gothic', 'graphic', 'playful', 'pop', 'soft', 'sweet', 'tailored']);

  const created = addLibraryMaterial(profile, {}, 'branch', {}, {
    zh: '轨道旅行者',
    en: 'Orbital explorer',
    preferredTags: ['cool', 'tailored', 'cool', 'unknown'],
  });
  assert.deepEqual(created.entry.preferredTags, ['cool', 'tailored']);

  const defaulted = addLibraryMaterial(cloneProfile(), {}, 'branch', {}, {
    zh: '森林弓手',
    en: 'Forest archer',
  });
  assert.deepEqual(defaulted.entry.preferredTags, []);

  const builtIn = profile.branches[0];
  const edited = editLibraryMaterial(profile, {}, 'branch', builtIn.id, {}, {
    zh: builtIn.zh,
    en: t(builtIn.zh, undefined, 'en'),
    ja: t(builtIn.zh, undefined, 'ja'),
    preferredTags: ['gothic', 'airy', 'unknown'],
  });
  assert.deepEqual(edited.profile.branches[0].preferredTags, ['gothic', 'airy']);
});

test('library edit rejects an invalid resulting profile without changing its source', () => {
  const profile = cloneProfile();
  profile.rules.similarityWeights.removedRow = 0.25;
  const entry = profile.pools.hair[0];
  const before = JSON.stringify(profile);

  assert.throws(() => editLibraryMaterial(profile, {}, 'hair', entry.id, {}, {
    zh: `${entry.zh} 改`, en: entry.en, ja: entry.ja || '',
  }), /词库配置有误/u);
  assert.equal(JSON.stringify(profile), before);
});

test('library branch tags steer same-seed draws and prompts through existing engine logic', () => {
  const source = cloneProfile();
  source.settings.branchAffinityMultiplier = 30;
  source.settings.candidateCount = 1;
  source.settings.similarityThreshold = 0;
  source.settings.historySize = 0;
  const tagged = addLibraryMaterial(source, {}, 'branch', {}, {
    zh: '轨道旅行者',
    en: 'Orbital explorer',
    ja: '軌道の探検家',
    preferredTags: ['gothic', 'tailored'],
  });
  const untagged = cloneProfile();
  untagged.settings.branchAffinityMultiplier = 30;
  untagged.settings.candidateCount = 1;
  untagged.settings.similarityThreshold = 0;
  untagged.settings.historySize = 0;
  untagged.branches.push({...tagged.entry, preferredTags: []});

  const branchId = tagged.entry.id;
  let promptChanged = false;
  for (let seed = 0; seed < 100 && !promptChanged; seed++) {
    const key = `branch-tags-${seed}`;
    const withoutTags = generate(untagged, key, {fixed: {branch: branchId}, exploration: 0}).selection;
    const withTags = generate(tagged.profile, key, {fixed: {branch: branchId}, exploration: 0}).selection;
    promptChanged = renderPrompt(tagged.profile, withoutTags, 'en') !== renderPrompt(tagged.profile, withTags, 'en');
  }
  assert.equal(promptChanged, true);
});

test('branch add/edit form exposes translated keyboard-operable tag checkboxes and preserves them on language switch', async () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    FormData: globalThis.FormData,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.FormData = TestFormData;
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    let language = 'zh';
    let profile = cloneProfile();
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    const library = mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => language,
      saveProfile: next => { profile = next; return true; },
      saveManual: () => true,
      saveExploration: () => true,
    });

    const branch = profile.branches[0];
    materials.dispatch('click', materials.querySelector(`tr[data-material-id="${branch.id}"] [data-library-action="edit"]`));
    let form = materials.querySelector('[data-library-form="edit"]');
    let tagInputs = form.querySelectorAll('[data-branch-tag]');
    assert.deepEqual(tagInputs.filter(input => input.checked).map(input => input.value).sort(), [...branch.preferredTags].sort());
    assert.equal(tagInputs.length, preferredBranchTags(profile).length);

    const sweet = form.querySelector('[data-branch-tag="sweet"]');
    const cool = form.querySelector('[data-branch-tag="cool"]');
    assert.equal(sweet.type, 'checkbox');
    assert.equal(sweet.parentElement.tagName, 'label');
    assert.equal(sweet.parentElement.textContent, t('甜美'));
    cool.checked = true;
    cool.focus();
    for (language of ['zh', 'en', 'ja']) {
      setLanguage(language);
      library.refreshLanguage();
      form = materials.querySelector('[data-library-form="edit"]');
      tagInputs = form.querySelectorAll('[data-branch-tag]');
      const translatedCool = form.querySelector('[data-branch-tag="cool"]');
      assert.equal(form.querySelector('.library-branch-tag-help').textContent, t('风格分支会通过所选标签影响抽取倾向。', undefined, language));
      assert.equal(form.querySelector('legend').textContent, t('偏好标签（选填）', undefined, language));
      assert.equal(form.querySelector('[data-branch-tag="sweet"]').checked, true);
      assert.equal(translatedCool.checked, true);
      assert.ok(doc.activeElement === translatedCool, 'language change keeps focus on the matching tag');
      assert.equal(form.querySelector('[data-branch-tag="sweet"]').parentElement.textContent, t('甜美', undefined, language));
    }

    library.show('branch');
    materials.dispatch('click', materials.querySelector('[data-library-action="add"]'));
    const addForm = materials.querySelector('[data-library-form="add"]');
    assert.ok(addForm.querySelector('.library-branch-tag-help'));
    assert.ok(addForm.querySelectorAll('[data-branch-tag]').every(input => !input.checked));
    addForm.querySelector('[name="zh"]').value = '森林弓手';
    addForm.querySelector('[name="en"]').value = 'Forest archer';
    addForm.querySelector('[data-branch-tag="cool"]').checked = true;
    addForm.querySelector('[data-branch-tag="tailored"]').checked = true;
    materials.dispatch('submit', addForm);
    await Promise.resolve();
    assert.deepEqual(profile.branches.at(-1).preferredTags, ['cool', 'tailored']);
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    setLanguage('zh');
  }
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
  for (const category of rowsFor(sourceProfile, 'library').map(row => row.id)) {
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

test('deleting the default art style reports how to make it deletable', () => {
  const profile = cloneProfile();
  const defaultStyle = profile.styles.find(entry => entry.id === profile.settings.defaultStyle);

  assert.throws(() => deleteLibraryMaterial(profile, {}, 'style', defaultStyle.id, {}), {
    message: '这是默认画风，无法删除。可以编辑它的名称和内容。',
  });
  assert.ok(profile.styles.some(entry => entry.id === defaultStyle.id));

  const alternative = profile.styles.find(entry => entry.id !== defaultStyle.id);
  const deleted = deleteLibraryMaterial(profile, {}, 'style', alternative.id, {});
  assert.equal(deleted.profile.styles.some(entry => entry.id === alternative.id), false);
});

test('a refused library deletion hides confirmation and leaves cancel beside its reason', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    setLanguage('zh');
    const profile = cloneProfile();
    const defaultStyle = profile.styles.find(entry => entry.id === profile.settings.defaultStyle);
    const doc = new TestDocument();
    const index = doc.createElement('nav');
    const materials = doc.createElement('div');
    const rules = doc.createElement('div');
    mountLibraryPage({
      index,
      materials,
      rules,
      getProfile: () => profile,
      getManual: () => ({}),
      getSelection: () => ({}),
      getExploration: () => profile.settings.exploration,
      getLanguage: () => 'zh',
      saveProfile: () => assert.fail('refused deletion must not be saved'),
      saveManual: () => true,
      saveExploration: () => true,
    }).show('style');

    let row = materials.querySelector(`tr[data-category="style"][data-material-id="${defaultStyle.id}"]`);
    materials.dispatch('click', row.querySelector('[data-library-action="delete"]'));
    row = materials.querySelector(`tr[data-category="style"][data-material-id="${defaultStyle.id}"]`);
    assert.ok(row.querySelector('[data-library-action="confirm-delete"]'));

    materials.dispatch('click', row.querySelector('[data-library-action="confirm-delete"]'));
    row = materials.querySelector(`tr[data-category="style"][data-material-id="${defaultStyle.id}"]`);
    assert.ok(row.querySelector('[data-library-action="confirm-delete"]') === null, 'the refused deletion closes its confirmation');
    assert.ok(row.querySelector('[data-library-action="cancel-delete"]'));
    const reason = row.querySelector('[data-row-error]');
    assert.equal(reason.hidden, false);
    assert.equal(reason.textContent, t('这是默认画风，无法删除。可以编辑它的名称和内容。'));
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    setLanguage('zh');
  }
});

test('library validation refusals show translated reasons in the affected row', () => {
  const savedGlobals = {
    CSS: globalThis.CSS,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.CSS = {escape: value => String(value)};
  globalThis.MutationObserver = TestObserver;
  globalThis.ResizeObserver = TestObserver;

  try {
    const cases = [
      {category: 'outfit', id: 'hoodie', language: 'en', reason: '此素材仍被兼容规则引用，无法删除。'},
      {category: 'legwear', id: 'none', language: 'ja', reason: '袜装中的“无”选项必须保留。'},
      {category: 'hair', language: 'en', reason: '至少保留一项正权重素材。'},
    ];

    for (const {category, id: fixtureId, language, reason} of cases) {
      let id = fixtureId;
      setLanguage(language);
      const profile = cloneProfile();
      if (category === 'hair') {
        for (const entry of profile.pools.hair) entry.weight = entry.id === profile.pools.hair[0].id ? 1 : 0;
        id = profile.pools.hair[0].id;
      }
      const doc = new TestDocument();
      const index = doc.createElement('nav');
      const materials = doc.createElement('div');
      const rules = doc.createElement('div');
      mountLibraryPage({
        index,
        materials,
        rules,
        getProfile: () => profile,
        getManual: () => ({}),
        getSelection: () => ({}),
        getExploration: () => profile.settings.exploration,
        getLanguage: () => language,
        saveProfile: () => assert.fail('refused deletion must not be saved'),
        saveManual: () => true,
        saveExploration: () => true,
      }).show(category);

      let row = materials.querySelector(`tr[data-category="${category}"][data-material-id="${id}"]`);
      assert.ok(row, `${category} refusal fixture should be present`);
      materials.dispatch('click', row.querySelector('[data-library-action="delete"]'));
      row = materials.querySelector(`tr[data-category="${category}"][data-material-id="${id}"]`);
      materials.dispatch('click', row.querySelector('[data-library-action="confirm-delete"]'));
      row = materials.querySelector(`tr[data-category="${category}"][data-material-id="${id}"]`);

      const message = row.querySelector('[data-row-error]');
      assert.equal(message.hidden, false, category);
      assert.equal(message.textContent, t(reason, {}, language), category);
    }
  } finally {
    for (const [name, value] of Object.entries(savedGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
    setLanguage('zh');
  }
});

test('deleting the last required presentation reports how to restore a valid category', () => {
  const profile = cloneProfile();
  const [onlyPresentation] = profile.presentations;
  profile.presentations = [onlyPresentation];
  profile.settings.defaultPresentation = onlyPresentation.id;

  assert.throws(() => deleteLibraryMaterial(profile, {}, 'presentation', onlyPresentation.id, {}), {
    message: '展示形式至少保留一项。请先添加其他选项，再删除此项。',
  });
  assert.deepEqual(profile.presentations, [onlyPresentation]);
});

test('deleting the default presentation among several is refused with an actionable reason', () => {
  const profile = cloneProfile();
  const [defaultPresentation] = profile.presentations;
  profile.presentations = [defaultPresentation, {...defaultPresentation, id: 'second_presentation'}];
  profile.settings.defaultPresentation = defaultPresentation.id;

  assert.throws(() => deleteLibraryMaterial(profile, {}, 'presentation', defaultPresentation.id, {}), {
    message: '这是默认展示形式，无法删除。可以编辑它的名称和内容。',
  });
  const deleted = deleteLibraryMaterial(profile, {}, 'presentation', 'second_presentation', {});
  assert.deepEqual(deleted.profile.presentations.map(entry => entry.id), [defaultPresentation.id]);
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
