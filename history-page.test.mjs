import assert from 'node:assert/strict';
import test from 'node:test';
import {formatSeed} from './ephemeris.mjs';
import {filterImageHistory, filterPromptHistory, findImageRating, findImageRatings, imageHistoryDesignation, imageHistorySearchText, promptHistorySearchText, reconcileImageHistoryCards, renderPromptHistory} from './history-page.mjs';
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

test('background history refresh reuses edited batch card and removes records pruned by retention', () => {
  class Card {
    constructor(id, parentNode = null) {
      this.dataset = {imageId: id};
      this.parentNode = parentNode;
      this.deck = {currentIndex: 1, frame: 'local original', disposeCount: 0, dispose() { this.disposeCount++; }};
      this.noteForm = {hidden: false};
      this.noteInput = {value: 'keep this note'};
    }

    get nextElementSibling() {
      if (!this.parentNode) return null;
      return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null;
    }

    remove() {
      if (!this.parentNode) return;
      if (this.parentNode.activeElement === this.noteInput) this.parentNode.activeElement = null;
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    }
  }

  const container = {
    children: [],
    insertBefore(card, next) {
      card.remove();
      const index = next ? this.children.indexOf(next) : this.children.length;
      this.children.splice(index, 0, card);
      card.parentNode = this;
    },
  };
  const edited = new Card('edited', container);
  const pruned = new Card('pruned', container);
  container.children.push(edited, pruned);
  container.activeElement = edited.noteInput;
  const localRecord = {id: 'edited', castNo: 'Nº A42', seed: 'A42', provider: 'openai', model: 'image-model',
    time: 20, language: 'en', prompt: 'stable prompt', metrics: null, text: '', sources: [],
    images: ['local original'], imageIndices: [0], partialIndices: []};
  const entries = new Map([
    ['edited', {record: localRecord, card: edited, deck: edited.deck}],
    ['pruned', {record: {id: 'pruned'}, card: pruned, deck: pruned.deck}],
  ]);
  const refreshedRecord = {...localRecord, images: ['cloud thumbnail'], cloud: {manifestId: 'new-manifest'}};
  const newRecord = {id: 'new', time: 30, cloud: {manifestId: 'new-batch'}};
  const mounted = [];
  let cardUpdates = 0;
  let ratingUpdates = 0;

  reconcileImageHistoryCards(container, entries, [newRecord, refreshedRecord], record => {
    const card = new Card(record.id);
    const entry = {record, card, deck: card.deck};
    entries.set(record.id, entry);
    mounted.push(entry);
    return entry;
  }, () => { cardUpdates++; }, () => { ratingUpdates++; });

  assert.deepEqual(container.children.map(card => card.dataset.imageId), ['new', 'edited']);
  assert.equal(entries.get('edited').card, edited);
  assert.equal(entries.get('edited').record, refreshedRecord);
  assert.equal(edited.noteForm.hidden, false);
  assert.equal(edited.noteInput.value, 'keep this note');
  assert.equal(edited.deck.currentIndex, 1);
  assert.equal(edited.deck.frame, 'local original');
  assert.equal(container.activeElement, edited.noteInput);
  assert.equal(pruned.deck.disposeCount, 1);
  assert.equal(entries.has('pruned'), false);
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0].record, newRecord);
  assert.equal(cardUpdates, 0);
  assert.equal(ratingUpdates, 1);
});

test('History reconciles an open batch when a new frame index arrives', () => {
  const card = {
    dataset: {imageId: 'batch'},
    parentNode: null,
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    },
    get nextElementSibling() {
      if (!this.parentNode) return null;
      return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null;
    },
  };
  const container = {
    children: [card],
    insertBefore(node, next) {
      node.remove();
      const index = next ? this.children.indexOf(next) : this.children.length;
      this.children.splice(index, 0, node);
      node.parentNode = this;
    },
  };
  card.parentNode = container;
  const original = {
    id: 'batch', seed: 'A42', provider: 'openai', model: 'image-model', time: 20,
    language: 'en', prompt: 'stable prompt', metrics: null, text: '', sources: [],
    images: ['frame zero'], imageIndices: [0], partialIndices: [],
  };
  const later = {...original, images: ['frame zero', 'frame two'], imageIndices: [0, 2]};
  const deck = {currentIndex: 0, updates: 0, updateRecord(record) { this.record = record; this.updates++; }, dispose() {}};
  const entry = {record: original, card, deck};
  const entries = new Map([['batch', entry]]);
  let mounts = 0;

  reconcileImageHistoryCards(container, entries, [later], () => {
    mounts++;
    throw new Error('existing History card should be reused');
  }, (current, record) => current.deck.updateRecord(record));

  assert.equal(mounts, 0);
  assert.equal(deck.updates, 1);
  assert.equal(deck.record, later);
  assert.equal(entry.record, later);
  assert.equal(container.children[0], card);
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
    assert.equal(body.children[3].children[0].children[1].textContent.trim(), 'midnight-observatory-2026');
    assert.equal(body.children[4].children[0].className, 'history-ledger-number-wrappable');
    assert.equal(body.children[5].children[0].children[1].textContent, '   midnight  observatory  ');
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
    assert.equal(row.children[5].children[0].dataset.restore, 'cast-a');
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
