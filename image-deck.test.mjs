import assert from 'node:assert/strict';
import test from 'node:test';
import {mountImageDeck} from './image-deck.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';

class Element {
  children = [];
  dataset = {};
  attributes = new Map();
  style = {setProperty() {}};
  className = '';
  classList = {
    add: name => this.setClass(name, true),
    remove: name => this.setClass(name, false),
    toggle: (name, force) => this.setClass(name, force ?? !this.classList.contains(name)),
    contains: name => this.className.split(/\s+/).includes(name),
  };

  constructor(tag) { this.tag = tag; }

  setClass(name, enabled) {
    const names = new Set(this.className.split(/\s+/).filter(Boolean));
    if (enabled) names.add(name);
    else names.delete(name);
    this.className = [...names].join(' ');
  }

  append(...children) {
    for (const child of children) {
      if (child instanceof Element) child.parentNode = this;
      this.children.push(child);
    }
  }

  insertBefore(child, reference) {
    child.parentNode = this;
    const index = this.children.indexOf(reference);
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  insertAdjacentHTML() {}
  addEventListener() {}
  removeEventListener() {}
  focus() { document.activeElement = this; }
  get offsetWidth() { return 0; }

  cloneNode() {
    const clone = new Element(this.tag);
    clone.className = this.className;
    clone.textContent = this.text ?? '';
    clone.attributes = new Map(this.attributes);
    clone.dataset = {...this.dataset};
    return clone;
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }

  querySelector(selector) {
    const match = element => selector === 'span' ? element.tag === 'span'
      : selector.startsWith('[data-rate-action=') && element.dataset.rateAction === selector.match(/"([^"]+)"/)[1];
    for (const child of this.children) {
      if (!(child instanceof Element)) continue;
      if (match(child)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }

  contains(target) {
    return this === target || this.children.some(child => child instanceof Element && child.contains(target));
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = undefined;
  }

  set textContent(value) {
    this.children = [];
    this.text = String(value);
  }

  get textContent() {
    return (this.text ?? '') + this.children.map(child => child instanceof Element ? child.textContent : child).join('');
  }
}

function descendants(element) {
  return element.children.flatMap(child => child instanceof Element ? [child, ...descendants(child)] : []);
}

function rateButton(container, rating) {
  return descendants(container).find(element => element.classList.contains('rate') && element.dataset.rate === rating);
}

test('Studio, History and preview rating controls follow saved rating and note state', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const record = {id: 'result-1', model: 'model', language: 'en', seed: 'seed', images: [new Blob(['image'], {type: 'image/png'})]};
  const studio = new Element('div');
  const history = new Element('div');
  const historyRating = new Element('div');
  const preview = new Element('div');
  let feedback = null;
  const options = {
    ratingForImage: () => feedback,
    onRateImage(_record, index, next) {
      feedback = next;
      imageRatingSync.refresh(record.id, index);
      return true;
    },
  };

  const studioDeck = mountImageDeck(studio, record, options);
  const historyDeck = mountImageDeck(history, record, {...options, compact: true, ratingContainer: historyRating});
  const previewDeck = mountImageDeck(preview, record, {...options, preview: true});
  t.after(() => {
    studioDeck.dispose();
    historyDeck.dispose();
    previewDeck.dispose();
  });

  rateButton(historyRating, '喜欢').onclick();
  for (const container of [studio, historyRating, preview]) {
    assert.equal(rateButton(container, '喜欢').getAttribute('aria-pressed'), 'true');
  }

  descendants(historyRating).find(element => element.dataset.rateAction === 'undo').focus();
  rateButton(studio, '一般').onclick();
  assert.equal(feedback.rating, '一般');
  assert.equal(document.activeElement, rateButton(historyRating, '一般'));

  const noteAction = descendants(historyRating).find(element => element.dataset.rateAction === 'note');
  noteAction.onclick();
  const noteInput = descendants(historyRating).find(element => element.tag === 'input');
  noteInput.value = 'Keep the star map';
  noteInput.oninput();
  const noteForm = descendants(historyRating).find(element => element.tag === 'form');
  noteForm.onsubmit({preventDefault() {}});

  assert.equal(feedback.note, 'Keep the star map');
  for (const container of [studio, historyRating, preview]) {
    assert.ok(container.textContent.includes('Keep the star map'));
  }

  const statusItems = descendants(historyRating).filter(element => element.classList.contains('rate-status-item'));
  assert.ok(statusItems.length > 0);
  for (const item of statusItems) {
    assert.equal(item.children.length, 2);
    assert.ok(item.children[0].classList.contains('dot'));
  }

  descendants(historyRating).find(element => element.dataset.rateAction === 'note').focus();
  rateButton(studio, '一般').onclick();
  assert.equal(feedback, null);
  assert.equal(rateButton(historyRating, '喜欢').getAttribute('aria-pressed'), 'false');
  assert.equal(document.activeElement, rateButton(historyRating, '喜欢'));

  historyDeck.dispose();
  assert.equal(historyRating.children.length, 0);
});
