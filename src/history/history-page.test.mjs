import assert from 'node:assert/strict';
import test from 'node:test';
import {formatSeed} from '../engine/ephemeris.mjs';
import {t} from '../ui/i18n.mjs';
import {filterImageHistory, filterPromptHistory, findImageRating, findImageRatings, imageHistoryDesignation, imageHistorySearchText, mountHistoryManagement, patchPromptHistorySelection, promptHistorySearchText, renderPromptHistory} from './history-page.mjs';
import {trimPromptHistory, withFeedbackForImageResult} from './prompt-history.mjs';

function promptRecord(id, seed, metadata = {}) {
  return {
    id,
    seed,
    time: 1,
    profileId: 'initial',
    selection: {hair: 'Silver braid', outfit: 'Star coat'},
    prompt: {zh: '银色发辫与星空外套', en: 'silver braid and star coat'},
    edits: {},
    ...metadata,
  };
}

const records = [
  promptRecord('cast-a', 'A42', {variant: 2, feedbackByTarget: {
    design: {rating: '喜欢', target: 'design'},
    image: {rating: '一般', target: 'image', imageResultId: 'image-a'},
  }}),
  promptRecord('cast-b', 'B14', {feedback: {rating: '不喜欢', target: 'design'}}),
  promptRecord('cast-c', 'C9'),
];

class HistoryDomElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = new Map();
    this.parentElement = null;
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this._text = '';
    this.classList = {
      add: name => this.toggleClass(name, true),
      remove: name => this.toggleClass(name, false),
      toggle: (name, force) => this.toggleClass(name, force),
      contains: name => this.className.split(/\s+/u).includes(name),
    };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  get firstElementChild() { return this.children.find(child => child instanceof HistoryDomElement) ?? null; }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent() { return this._text + this.children.map(child => child.textContent ?? '').join(''); }
  set textContent(value) { this.replaceChildren(); this._text = String(value ?? ''); }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  prepend(...nodes) { for (const node of [...nodes].reverse()) this.insertBefore(node, this.children[0] ?? null); }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  insertBefore(node, reference) {
    const oldParent = node.parentElement;
    if (oldParent) oldParent.children.splice(oldParent.children.indexOf(node), 1);
    const index = reference ? this.children.indexOf(reference) : -1;
    this.children.splice(index < 0 ? this.children.length : index, 0, node);
    node.parentElement = this;
    return node;
  }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  dispatch(type, options = {}) {
    const event = {
      target: this,
      shiftKey: false,
      stopped: false,
      defaultPrevented: false,
      stopPropagation() { this.stopped = true; },
      preventDefault() { this.defaultPrevented = true; },
      ...options,
    };
    for (const listener of this.listeners.get(type) || []) listener(event);
    return event;
  }
  focus(options) { this.focusOptions = options; }
  closest(selector) {
    const selectors = selector.split(',').map(value => value.trim());
    for (let element = this; element; element = element.parentElement) {
      if (selectors.some(value => value === 'tr' && element.tagName === 'TR'
        || value === 'button' && element.tagName === 'BUTTON'
        || value === 'input' && element.tagName === 'INPUT'
        || value === 'a' && element.tagName === 'A'
        || value === '[role="button"]' && element.attributes.role === 'button'
        || value.startsWith('.') && element.className.split(/\s+/u).includes(value.slice(1)))) return element;
    }
    return null;
  }
  querySelector(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : '';
    const pending = [...this.children];
    while (pending.length) {
      const element = pending.shift();
      if (className && element.className.split(/\s+/u).includes(className)) return element;
      pending.push(...element.children);
    }
    return null;
  }
  toggleClass(name, force) {
    const classes = new Set(this.className.split(/\s+/u).filter(Boolean));
    const enabled = force === undefined ? !classes.has(name) : Boolean(force);
    if (enabled) classes.add(name);
    else classes.delete(name);
    this.className = [...classes].join(' ');
    return enabled;
  }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
}

function historyDomDocument() {
  const listeners = new Map();
  return {
    documentElement: {lang: 'en'},
    listeners,
    addEventListener(type, listener) {
      const entries = listeners.get(type) ?? [];
      entries.push(listener);
      listeners.set(type, entries);
    },
    removeEventListener(type, listener) {
      const entries = listeners.get(type) ?? [];
      listeners.set(type, entries.filter(entry => entry !== listener));
    },
    dispatch(type, options = {}) {
      const event = {
        target: this,
        shiftKey: false,
        stopped: false,
        defaultPrevented: false,
        stopPropagation() { this.stopped = true; },
        preventDefault() { this.defaultPrevented = true; },
        ...options,
      };
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
      return event;
    },
    createElement: tagName => new HistoryDomElement(tagName),
    createTextNode: value => {
      const node = new HistoryDomElement('#text');
      node._text = String(value);
      node.nodeType = 3;
      return node;
    },
  };
}

test('changing, clearing, and undoing a rating updates batch summary and filter membership', () => {
  const batch = {id: 'rated-image', castId: 'cast', seed: 'A42'};
  let owner = promptRecord(batch.castId, batch.seed);
  const visible = () => filterImageHistory([batch], {rating: '喜欢',
    ratingForRecord: record => findImageRatings([owner], record)});
  const summarize = () => findImageRating([owner], batch)?.rating;
  const liked = {rating: '喜欢', time: 1};
  owner = withFeedbackForImageResult(owner, batch.id, 0, liked);
  assert.deepEqual(visible(), [batch]);
  assert.equal(summarize(), '喜欢');
  owner = withFeedbackForImageResult(owner, batch.id, 0, {rating: '不喜欢', time: 2});
  assert.deepEqual(visible(), []);
  assert.equal(summarize(), '不喜欢');
  owner = withFeedbackForImageResult(owner, batch.id, 0, null);
  assert.deepEqual(visible(), []);
  assert.equal(summarize(), undefined);
  owner = withFeedbackForImageResult(owner, batch.id, 0, liked);
  assert.deepEqual(visible(), [batch]);
  assert.equal(summarize(), '喜欢');
});

test('prompt ledger renders row header, cast, style, time, rating, and restore in shared desktop order', () => {
  class TestElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.textContent = '';
    }

    setAttribute(name, value) { this.attributes[name] = value; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
  }

  const previousDocument = globalThis.document;
  const previousNode = globalThis.Node;
  globalThis.Node = TestElement;
  globalThis.document = {
    documentElement: {lang: 'zh-CN'},
    createElement: tagName => new TestElement(tagName),
    createTextNode: text => ({nodeType: 3, textContent: text}),
  };

  try {
    const body = new TestElement('tbody');
    const standardNumber = promptRecord('cast-standard-number', 'A1B2C3D4');
    const variantNumber = promptRecord('cast-variant-number', 'A1B2C3D4', {variant: Number.MAX_SAFE_INTEGER});
    const customNumber = promptRecord('cast-custom-number', 'midnight-observatory-2026');
    const wideCustomNumber = promptRecord('cast-wide-custom-number', 'WWWWWWWW');
    const spacedCustomNumber = promptRecord('cast-spaced-custom-number', '  midnight  observatory  ');
    const descriptions = new Map([
      ['cast-a', {number: 'Nº A42·2', character: '银色发辫', style: '柔和彩绘'}],
    ]);
    renderPromptHistory(body, [records[0], standardNumber, variantNumber, customNumber, wideCustomNumber, spacedCustomNumber], {
      describe: record => descriptions.get(record.id), locale: 'en',
    });

    const [row] = body.children;
    assert.equal(row.attributes.role, 'row');
    assert.deepEqual(row.children.map(cell => cell.tagName), ['th', 'td', 'td', 'td', 'td', 'td']);
    assert.equal(row.children[0].attributes.role, 'rowheader');
    assert.equal(row.children[0].attributes['aria-label'], 'Nº A42·2');
    assert.equal(body.children[1].children[0].className, 'history-ledger-number-standard');
    assert.equal(body.children[1].children[0].attributes['aria-label'], 'Nº A1B2C3D4');
    assert.equal(body.children[2].children[0].className, 'history-ledger-number-wrappable');
    assert.equal(body.children[2].children[0].attributes['aria-label'], 'Nº A1B2C3D4·9007199254740991');
    assert.equal(body.children[3].children[0].className, 'history-ledger-number-wrappable');
    assert.equal(body.children[3].children[0].attributes['aria-label'], 'Nº midnight-observatory-2026');
    assert.equal(body.children[3].children[0].children[0].children[1].textContent.trim(), 'midnight-observatory-2026');
    assert.equal(body.children[4].children[0].className, 'history-ledger-number-wrappable');
    assert.equal(body.children[5].children[0].children[0].children[1].textContent, '   midnight  observatory  ');
    assert.equal(row.children[1].textContent, '银色发辫');
    assert.equal(row.children[3].children[0].attributes['aria-label'] !== undefined, true);
    assert.deepEqual(row.children[3].children[0].children.map(span => span.className), ['history-time-full', 'history-time-compact']);
    for (const [cell, label, value] of [
      [row.children[2], '绘制画风', '柔和彩绘'],
      [row.children[4], '评价', '喜欢'],
    ]) {
      assert.equal(cell.attributes.role, 'cell');
      assert.equal(cell.className, 'history-ledger-meta');
      assert.deepEqual(cell.children.map(child => child.textContent), [label, value]);
      assert.equal(cell.children[0].attributes['aria-hidden'], 'true');
    }
    assert.equal(row.children[5].children[0].children[0].dataset.restore, 'cast-a');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousNode === undefined) delete globalThis.Node;
    else globalThis.Node = previousNode;
  }
});

test('prompt history search matches Nº, selected values, prompt text, and edits case-insensitively', () => {
  const edited = promptRecord('cast-edit', 'E1', {edits: {en: 'Moonlit cape'}});
  const searchable = [...records, edited];
  assert.deepEqual(filterPromptHistory(searchable, {query: 'Nº A42·2'}).map(record => record.id), ['cast-a']);
  assert.deepEqual(filterPromptHistory(searchable, {query: 'Nº'}), searchable);
  assert.deepEqual(filterPromptHistory(searchable, {query: 'SILVER BRAID'}), searchable);
  assert.deepEqual(filterPromptHistory(searchable, {query: '星空外套'}), searchable);
  assert.deepEqual(filterPromptHistory(searchable, {query: 'moonlit cape'}).map(record => record.id), ['cast-edit']);
  assert.match(promptHistorySearchText(records[0]), /A42·2/);
});

test('history with an unavailable library remains searchable and keeps its design rating', () => {
  const unavailable = promptRecord('cast-without-library', 'L8', {
    profileId: 'removed-library-version',
    selection: {skinTone: 'unspecified', background: 'bokeh'},
    prompt: {zh: '保留的提示词', en: 'Saved prompt without its library'},
    feedbackByTarget: {design: {rating: '喜欢', target: 'design'}},
  });

  assert.deepEqual(filterPromptHistory([unavailable], {profiles: {}, query: 'bokeh'}), [unavailable]);
  assert.deepEqual(filterPromptHistory([unavailable], {profiles: {}, query: 'saved prompt'}), [unavailable]);
  assert.deepEqual(filterPromptHistory([unavailable], {profiles: {}, rating: '喜欢'}), [unavailable]);
  assert.match(promptHistorySearchText(unavailable, {}), /unspecified bokeh/);
});

test('Japanese prompt text stays searchable and legacy image ratings match the recorded language', () => {
  const japanese = promptRecord('cast-ja', 'JA42', {
    language: 'ja',
    prompt: {zh: '月下的庭院', en: 'A moonlit garden', ja: '月明かりの庭'},
    edits: {ja: '手動で編集した庭のプロンプト'},
    feedback: {rating: '喜欢', target: 'image'},
  });
  const image = {
    id: 'image-ja',
    seed: japanese.seed,
    language: 'ja',
    prompt: japanese.edits.ja,
    time: 2,
  };

  assert.deepEqual(filterPromptHistory([japanese], {query: '手動で編集した庭'}), [japanese]);
  assert.match(promptHistorySearchText(japanese), /月明かりの庭/);
  assert.equal(findImageRating([japanese], image), japanese.feedback);
});

test('an empty prompt search does not read searchable record fields', () => {
  assert.deepEqual(filterPromptHistory(records, {searchText() { throw new Error('unexpected search'); }}), records);
});

test('prompt rating filters use only selected target and preserve all records for All', () => {
  assert.deepEqual(filterPromptHistory(records, {target: 'design', rating: '喜欢'}).map(record => record.id), ['cast-a']);
  assert.deepEqual(filterPromptHistory(records, {target: 'design', rating: '一般'}), []);
  assert.deepEqual(filterPromptHistory(records, {target: 'image', rating: '一般'}).map(record => record.id), ['cast-a']);
  assert.deepEqual(filterPromptHistory(records, {target: 'image', rating: '喜欢'}), []);
  assert.deepEqual(filterPromptHistory(records, {rating: ''}), records);
});

test('image history search matches seed and generated prompt', () => {
  const images = [
    {id: 'image-a', seed: 'A42', prompt: 'Draw a silver braid', model: 'image-model'},
    {id: 'image-b', seed: 'B14', prompt: 'Draw a moonlit cape', model: 'image-model'},
  ];
  assert.deepEqual(filterImageHistory(images, {query: 'A42'}).map(record => record.id), ['image-a']);
  assert.deepEqual(filterImageHistory(images, {query: 'MOONLIT CAPE'}).map(record => record.id), ['image-b']);
  assert.match(imageHistorySearchText(images[0]), /image-model/);
});

test('image history search matches denoise tag in each interface language', () => {
  const processed = {id: 'processed', model: 'image-model', prompt: 'silver braid',
    processing: {kind: 'denoise', preset: 'recommended', ratio: 0.6, lambda: 0.001}};
  const original = {id: 'original', model: 'image-model', prompt: 'silver braid'};

  assert.deepEqual(filterImageHistory([processed, original], {query: '去噪'}), [processed]);
  assert.deepEqual(filterImageHistory([processed, original], {
    query: 'Denoise', searchText: record => imageHistorySearchText(record, 'en'),
  }), [processed]);
  assert.deepEqual(filterImageHistory([processed, original], {
    query: 'ノイズ除去', searchText: record => imageHistorySearchText(record, 'ja'),
  }), [processed]);
  assert.deepEqual(filterImageHistory([processed, original], {query: 'silver braid'}), [processed, original]);
});

test('image history keeps catalogue variants searchable and falls back to seed for older records', () => {
  const variant = {id: 'image-variant', seed: 'A42', castNo: formatSeed('A42', 2), prompt: 'Draw a silver braid'};
  const legacy = {id: 'image-legacy', seed: 'B14', prompt: 'Draw a moonlit cape'};

  assert.deepEqual(filterImageHistory([variant, legacy], {query: 'A42·2'}), [variant]);
  assert.equal(imageHistoryDesignation(variant), 'Nº A42·2');
  assert.equal(imageHistoryDesignation({...variant, castNo: 'Nº A42·2'}), 'Nº A42·2');
  assert.equal(imageHistoryDesignation(legacy), 'Nº B14');
});

test('image rating filter uses feedback supplied for each image batch', () => {
  const images = [{id: 'image-a'}, {id: 'image-b'}];
  const matched = filterImageHistory(images, {
    rating: '不喜欢',
    ratingForRecord: record => record.id === 'image-a' ? {rating: '不喜欢'} : {rating: '喜欢'},
  });
  assert.deepEqual(matched.map(record => record.id), ['image-a']);
});

test('image rating filter matches any image rating in a batch', () => {
  const images = [
    {id: 'batch-with-like', ratings: [{rating: '喜欢'}, {rating: '一般'}]},
    {id: 'batch-with-dislike', ratings: [{rating: '不喜欢'}]},
  ];
  const filtered = filterImageHistory(images, {rating: '一般', ratingForRecord: record => record.ratings});
  assert.deepEqual(filtered.map(record => record.id), ['batch-with-like']);
});

test('unfiltered image history skips rating lookups', () => {
  const images = [{id: 'image-a'}];
  assert.deepEqual(filterImageHistory(images, {ratingForRecord() { throw new Error('unexpected lookup'); }}), images);
});

test('image rating lookup follows image result ID', () => {
  const unrelated = promptRecord('cast-old', 'A42', {feedbackByTarget: {
    image: {rating: '喜欢', target: 'image', imageResultId: 'image-old'},
  }});
  const related = promptRecord('cast-new', 'A42', {feedbackByTarget: {
    image: {rating: '不喜欢', target: 'image', imageResultId: 'image-a'},
  }});
  assert.equal(findImageRating([unrelated, related], {id: 'image-a'}), related.feedbackByTarget.image);
  assert.equal(findImageRating([unrelated, related], {id: 'image-missing'}), null);
  assert.equal(findImageRating([related], null), null);
});

test('image rating lookup follows original result index within one batch', () => {
  const owner = promptRecord('cast-image-index', 'A42');
  const rated = withFeedbackForImageResult(owner, 'image-batch', 0, {
    rating: '喜欢', target: 'image', note: 'First', time: 2, selection: {...owner.selection},
  });
  const both = withFeedbackForImageResult(rated, 'image-batch', 2, {
    rating: '不喜欢', target: 'image', note: 'Third', time: 3, selection: {...owner.selection},
  });
  const image = {id: 'image-batch', castId: owner.id};

  assert.equal(findImageRating([both], image, 0).note, 'First');
  assert.equal(findImageRating([both], image, 2).note, 'Third');
  assert.equal(findImageRating([both], image, 1), null);
  assert.equal(findImageRating([both], image).note, 'Third');
  assert.deepEqual(findImageRatings([both], image).map(feedback => feedback.imageIndex), [0, 2]);
});

test('legacy image ratings match an unambiguous seed and prompt without rewriting history', () => {
  const old = promptRecord('cast-old', 'A42', {feedback: {rating: '喜欢', target: 'image'}});
  const duplicate = promptRecord('cast-copy', 'A42', {feedback: {rating: '不喜欢', target: 'image'}});
  const image = {id: 'image-a', seed: 'A42', language: 'en', prompt: old.prompt.en, time: 2};
  assert.equal(findImageRating([old], image), old.feedback);
  assert.equal(findImageRating([old], image, 0), old.feedback);
  assert.equal(findImageRating([old, duplicate], image), null);
  assert.equal(findImageRating([old], {...image, prompt: 'Another prompt'}), null);
});

test('legacy image ratings stay findable after cast history pruning', () => {
  const old = promptRecord('cast-pruned-image', 'A42', {feedback: {rating: '喜欢', target: 'image'}});
  const image = {id: 'image-old', seed: 'A42', language: 'en', prompt: old.prompt.en, time: 2};
  const trimmed = trimPromptHistory({history: [old], profiles: {}, library: 'initial'}, 0);

  assert.equal(trimmed.history.length, 0);
  assert.equal(findImageRating([trimmed.imageRatingOwners[old.id]], image).rating, '喜欢');
});

test('a new result with an owner does not inherit unbound legacy feedback or another cast rating', () => {
  const owner = promptRecord('cast-original', 'A42', {feedback: {rating: '喜欢', target: 'image'}});
  const unrelated = promptRecord('cast-other', 'A42', {feedbackByTarget: {
    image: {rating: '一般', target: 'image', imageResultId: 'new-image'},
  }});
  const image = {id: 'new-image', castId: owner.id, seed: owner.seed, language: 'en', prompt: owner.prompt.en, time: 2};
  assert.deepEqual(findImageRatings([owner, unrelated], image), []);
  assert.equal(findImageRating([owner, unrelated], image, 0), null);
});

test('Sync now appears beside Manage only in image history with the cloud gallery enabled', () => {
  const document = historyDomDocument();
  const host = document.createElement('section');
  const toolbar = document.createElement('div');
  host.append(toolbar);
  const manager = mountHistoryManagement({container: host, toolbar, document});
  const {manageButton, cloudSyncButton} = manager;
  assert.ok(manageButton.nextSibling === cloudSyncButton, 'Sync now follows Manage in the same header');
  manager.setCloudSyncEnabled(true);
  assert.equal(cloudSyncButton.hidden, true);
  manager.setKind('image');
  assert.equal(cloudSyncButton.hidden, false);
  manager.enter('image');
  assert.equal(cloudSyncButton.hidden, false);
  manager.setCloudSyncEnabled(false);
  assert.equal(cloudSyncButton.hidden, true);
  manager.exit({focus: false});
});

test('history batch selection supports shift ranges, filtered select-all, and clears on search changes', () => {
  const document = historyDomDocument();
  const host = document.createElement('section');
  const toolbar = document.createElement('div');
  host.append(toolbar);
  const changes = [];
  const manager = mountHistoryManagement({
    container: host,
    toolbar,
    document,
    onChange: change => changes.push(change),
  });
  assert.equal(manager.bar.attributes.role, 'toolbar');
  assert.equal(manager.count.attributes['aria-live'], 'polite');
  assert.equal(manager.manageButton.dataset.label, '管理');
  assert.equal(manager.manageButton.textContent, t('管理'));

  manager.updateVisible(['cast-a', 'cast-b', 'cast-c', 'hidden-cast'], 'prompt:all', 'prompt');
  manager.enter('prompt');
  assert.ok(manager.buttons.selectAll.focusOptions?.preventScroll, 'entering mode focuses first toolbar action');
  manager.toggle('cast-a', true);
  manager.toggle('cast-c', true, {shiftKey: true});
  assert.deepEqual([...manager.selectedIds], ['cast-a', 'cast-b', 'cast-c']);
  assert.deepEqual(changes.at(-1).addedIds, ['cast-b', 'cast-c']);

  manager.updateVisible(['cast-b', 'cast-c'], 'prompt:query=moon', 'prompt');
  assert.equal(manager.active, true);
  assert.deepEqual([...manager.selectedIds], []);
  assert.equal(changes.at(-1).reason, 'context');

  manager.buttons.selectAll.dispatch('click');
  assert.deepEqual([...manager.selectedIds], ['cast-b', 'cast-c']);
  assert.equal(manager.buttons.selectAll.disabled, true);
  manager.updateVisible(['cast-b', 'cast-c', 'new-cast'], 'prompt:query=moon', 'prompt');
  assert.equal(manager.buttons.selectAll.disabled, false);
  manager.buttons.selectAll.dispatch('click');
  assert.deepEqual([...manager.selectedIds], ['cast-b', 'cast-c', 'new-cast']);
  manager.buttons.clearSelection.dispatch('click');
  assert.deepEqual([...manager.selectedIds], []);
  manager.buttons.done.dispatch('click');
  assert.equal(manager.active, false);
  assert.equal(changes.at(-1).reason, 'exit');
  assert.ok(manager.focus() === manager.manageButton, 'focus returns to Manage after mode exits');

  manager.enter('prompt');
  assert.equal(document.listeners.get('keydown').length, 1, 'Escape listener is active on the document');
  document.querySelector = () => ({tagName: 'DIALOG'});
  const dialogEscape = document.dispatch('keydown', {key: 'Escape'});
  assert.equal(manager.active, true);
  assert.equal(dialogEscape.defaultPrevented, false);
  document.querySelector = () => null;
  const escape = document.dispatch('keydown', {key: 'Escape'});
  assert.equal(manager.active, false);
  assert.equal(document.listeners.get('keydown').length, 0, 'Escape listener is removed after mode exits');
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.stopped, true);
  assert.ok(manager.manageButton.focusOptions?.preventScroll, 'Escape returns focus to Manage');

  manager.updateVisible([], 'prompt:empty', 'prompt');
  manager.enter('prompt');
  assert.ok(manager.focus({first: true}) === manager.buttons.done, 'empty result set focuses usable Done action');
  manager.exit();
});

test('prompt and image batch toolbars dispatch rating, clearing, delete, and download actions', () => {
  const document = historyDomDocument();
  const host = document.createElement('section');
  const toolbar = document.createElement('div');
  host.append(toolbar);
  const deleted = [];
  const rated = [];
  const downloaded = [];
  const manager = mountHistoryManagement({
    container: host,
    toolbar,
    document,
    onDelete: value => deleted.push(value),
    onRate: value => rated.push(value),
    onDownload: value => downloaded.push(value),
  });

  manager.updateVisible(['cast-a', 'cast-b'], 'prompt:rating=all', 'prompt');
  manager.enter('prompt');
  manager.toggle('cast-a', true);
  manager.buttons.rate.get('喜欢').dispatch('click');
  manager.buttons.clearRating.dispatch('click');
  manager.buttons.delete.dispatch('click');
  assert.deepEqual(rated, [
    {kind: 'prompt', ids: ['cast-a'], rating: '喜欢'},
    {kind: 'prompt', ids: ['cast-a'], rating: null},
  ]);
  assert.deepEqual(deleted[0], {kind: 'prompt', ids: ['cast-a']});

  manager.buttons.done.dispatch('click');
  manager.updateVisible(['image-a', 'image-b'], 'image:query=portrait', 'image');
  manager.enter('image');
  manager.buttons.selectAll.dispatch('click');
  assert.equal(manager.buttons.delete.hidden, true, 'image deletion waits for readable job storage');
  assert.equal(manager.buttons.download.hidden, false, 'job storage does not disable batch downloads');
  manager.buttons.download.dispatch('click');
  manager.buttons.delete.dispatch('click');
  assert.deepEqual(downloaded[0], {kind: 'image', ids: ['image-a', 'image-b']});
  assert.equal(deleted.length, 1, 'hidden deletion action refuses activation');
  manager.setDeleteAvailable(true);
  manager.buttons.delete.dispatch('click');
  assert.deepEqual(deleted[1], {kind: 'image', ids: ['image-a', 'image-b']});
  assert.equal(manager.buttons.download.hidden, false);
  assert.equal(manager.buttons.clearRating.hidden, true);
  assert.ok(manager.focus() === manager.buttons.done, 'active mode has stable focus target');
});

test('single image download keeps existing button state and does not offer batch cancellation', async () => {
  const document = historyDomDocument();
  const host = document.createElement('section');
  const toolbar = document.createElement('div');
  host.append(toolbar);
  let options;
  let finishDownload;
  const manager = mountHistoryManagement({
    container: host,
    toolbar,
    document,
    onDownload: (_request, nextOptions) => {
      options = nextOptions;
      return new Promise(resolve => { finishDownload = resolve; });
    },
  });

  manager.updateVisible(['image-a'], 'image:all', 'image');
  manager.enter('image');
  manager.toggle('image-a', true);
  manager.buttons.download.dispatch('click');

  assert.equal(manager.buttons.download.textContent, t('下载所选'));
  assert.equal(manager.buttons.cancelDownload.hidden, true);
  assert.equal(manager.buttons.clearSelection.disabled, false);
  assert.equal(manager.buttons.done.disabled, false);
  options.onProgress({done: 0, total: 1});
  assert.equal(manager.buttons.download.textContent, t('下载所选'));
  assert.equal(manager.buttons.cancelDownload.hidden, true);
  assert.equal(manager.cancelDownload(), false, 'single downloads do not expose the batch cancel path');
  assert.equal(options.signal.aborted, false);

  finishDownload();
  await Promise.resolve();
  assert.equal(manager.buttons.download.disabled, false);
});

test('image batch progress exposes polite status and cancel aborts without clearing selection', async () => {
  const document = historyDomDocument();
  const host = document.createElement('section');
  const toolbar = document.createElement('div');
  host.append(toolbar);
  let options;
  let finishDownload;
  const manager = mountHistoryManagement({
    container: host,
    toolbar,
    document,
    onDownload: (_request, nextOptions) => {
      options = nextOptions;
      return new Promise(resolve => { finishDownload = resolve; });
    },
  });

  manager.updateVisible(['image-a', 'image-b'], 'image:all', 'image');
  manager.enter('image');
  manager.toggle('image-a', true);
  manager.toggle('image-b', true);
  manager.buttons.download.dispatch('click');

  const actions = manager.bar.children.find(element => element.className === 'history-batch-download-actions');
  const status = actions.children.find(element => element.className === 'history-batch-download-status');
  const progress = actions.children.find(element => element.className === 'history-batch-download-progress');
  assert.equal(status.attributes.role, 'status');
  assert.equal(status.attributes['aria-live'], 'polite');
  assert.equal(manager.buttons.cancelDownload.hidden, true, 'batch controls wait for the actual selected frame count');

  options.onProgress({done: 0, total: 2});
  assert.equal(manager.buttons.download.textContent, t('正在打包 {done} / {total}', {done: 0, total: 2}));
  assert.equal(manager.buttons.download.attributes['aria-busy'], 'true');
  assert.equal(status.textContent, t('正在打包 {done} / {total}', {done: 0, total: 2}));
  assert.equal(progress.hidden, false);
  assert.equal(progress.max, 2);
  assert.equal(progress.value, 0);
  assert.equal(manager.buttons.cancelDownload.hidden, false);
  assert.equal(manager.buttons.clearSelection.disabled, true);
  assert.equal(manager.buttons.done.disabled, true);

  options.onProgress({done: 1, total: 2});
  assert.equal(manager.buttons.download.textContent, t('正在打包 {done} / {total}', {done: 1, total: 2}));
  assert.equal(progress.value, 1);
  manager.toggle('image-a', false);
  manager.clearSelection();
  assert.deepEqual([...manager.selectedIds], ['image-a', 'image-b'], 'row and direct selection changes stay blocked while packing');
  manager.buttons.cancelDownload.dispatch('click');
  assert.equal(options.signal.aborted, true);
  assert.equal(manager.buttons.cancelDownload.hidden, true);
  assert.equal(manager.buttons.clearSelection.disabled, false);
  assert.deepEqual([...manager.selectedIds], ['image-a', 'image-b']);

  finishDownload();
  await Promise.resolve();
  assert.equal(manager.buttons.download.disabled, false);
  assert.deepEqual([...manager.selectedIds], ['image-a', 'image-b']);
});

test('leaving image management aborts and restores its selection after placeholder refresh', async () => {
  const document = historyDomDocument();
  const host = document.createElement('section');
  const toolbar = document.createElement('div');
  host.append(toolbar);
  const changes = [];
  let options;
  let finishDownload;
  const manager = mountHistoryManagement({
    container: host,
    toolbar,
    document,
    onChange: change => changes.push(change),
    onDownload: (_request, nextOptions) => {
      options = nextOptions;
      return new Promise(resolve => { finishDownload = resolve; });
    },
  });

  manager.updateVisible(['image-a', 'image-b'], 'image:all', 'image');
  manager.enter('image');
  manager.toggle('image-a', true);
  manager.toggle('image-b', true);
  manager.buttons.download.dispatch('click');
  options.onProgress({done: 0, total: 2});

  manager.exit({focus: false});
  assert.equal(options.signal.aborted, true);
  manager.setKind('prompt');
  manager.updateVisible(['prompt-a'], 'prompt:all', 'prompt');
  assert.equal(manager.selectedIds.size, 0, 'image selection stays out of prompt management');
  manager.setKind('image');
  manager.updateVisible([], 'image:all', 'image');
  assert.equal(manager.selectedIds.size, 0, 'empty refresh placeholder does not discard saved image selection');
  manager.updateVisible(['image-a', 'image-b'], 'image:all', 'image');
  assert.deepEqual([...manager.selectedIds], ['image-a', 'image-b']);
  assert.equal(manager.active, true);
  assert.equal(changes.at(-1).reason, 'context');
  assert.equal(changes.at(-1).active, true);
  assert.deepEqual(changes.at(-1).selectedIds, ['image-a', 'image-b']);

  finishDownload();
  await Promise.resolve();
  assert.equal(manager.buttons.download.disabled, false);
  assert.deepEqual([...manager.selectedIds], ['image-a', 'image-b']);
});

test('prompt rows expose named selection checkboxes, row toggles, delete, and localized selection patches', () => {
  const previousDocument = globalThis.document;
  const previousNode = globalThis.Node;
  const document = historyDomDocument();
  globalThis.document = document;
  globalThis.Node = HistoryDomElement;
  try {
    const table = document.createElement('table');
    table.className = 'history-ledger';
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    const selectionHeading = document.createElement('th');
    selectionHeading.className = 'history-ledger-selection-heading';
    selectionHeading.hidden = true;
    headerRow.append(selectionHeading);
    head.append(headerRow);
    const body = document.createElement('tbody');
    table.append(head, body);
    const toggles = [];
    const record = promptRecord('prompt-select', 'A42');
    const checkboxes = renderPromptHistory(body, [record], {
      selectionMode: true,
      onToggleSelection: (...args) => toggles.push(args),
    });
    const row = body.children[0];
    const checkbox = checkboxes.get(record.id);
    assert.equal(checkbox.type, 'checkbox');
    assert.match(checkbox.attributes['aria-label'], /A42/u);
    assert.equal(row.attributes['aria-selected'], 'false');
    assert.equal(table.classList.contains('is-managing'), true);
    assert.equal(row.children[0].className, 'history-selection-cell');
    assert.equal(row.children[0].children[0].className, 'history-selection-hit-area');
    assert.ok(row.children[0].children[0].children[0] === checkbox, 'checkbox has a separate column and hit area');
    assert.equal(selectionHeading.hidden, false, 'selection column header appears with selection mode');
    assert.equal(row.children[6].children[0].children.length, 0, 'row actions are absent while selecting');
    row.dispatch('click', {target: row.children[2], shiftKey: true});
    assert.equal(toggles.length, 1);
    assert.equal(toggles[0][0], record.id);
    assert.equal(toggles[0][1], true);
    assert.equal(toggles[0][2].shiftKey, true);

    patchPromptHistorySelection(checkboxes, new Set([record.id]), [record.id]);
    assert.equal(checkbox.checked, true);
    assert.equal(row.attributes['aria-selected'], 'true');

    const removed = [];
    renderPromptHistory(body, [record], {onDelete: (deleted, opener) => removed.push([deleted, opener])});
    assert.equal(selectionHeading.hidden, true, 'selection column header hides after selection mode');
    const actions = body.children[0].children[5].children[0];
    const deleteButton = actions.children[1];
    assert.equal(deleteButton.dataset.deletePrompt, record.id);
    deleteButton.dispatch('click');
    assert.ok(removed[0][0] === record, 'delete callback receives record');
    assert.ok(removed[0][1] === deleteButton, 'delete callback receives focus opener');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousNode === undefined) delete globalThis.Node;
    else globalThis.Node = previousNode;
  }
});
