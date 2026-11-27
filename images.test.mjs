import assert from 'node:assert/strict';
import {resolveObjectURL} from 'node:buffer';
import test from 'node:test';
import {imageHistoryContainsOriginals} from './image-history.mjs';
import {imageEndpointIdentity, imageJobResultId} from './image-jobs.mjs';
import {createImageResultSlots, dispatchImageJob} from './images.mjs';

class Element {
  children = [];
  dataset = {};
  style = {setProperty() {}};

  constructor(tag) { this.tag = tag; }
  setAttribute() {}
  append(...children) {
    for (const child of children) if (child instanceof Element) child.parent = this;
    this.children.push(...children);
  }
  prepend(child) {
    child.parent = this;
    this.children.unshift(child);
  }
  contains(element) {
    return this === element || this.children.some(child => child instanceof Element && child.contains(element));
  }
  replaceChildren() { this.children = []; }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  focus() { document.activeElement = this; }
}

function resultSlots(t, options) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: {createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const gallery = new Element('div');
  const empty = new Element('p');
  const generate = new Element('button');
  const slots = createImageResultSlots({gallery, empty, focusAnchor: () => generate, ...options});
  return {slots, gallery, empty, generate};
}

function attempt(attempts, frames) {
  return {id: 'job', attempts, frames, snapshot: {options: {}}};
}

function showDownload(t, slots, job) {
  const entry = slots.mount(job);
  const {container} = entry;
  const link = document.createElement('a');
  const original = new Blob(['finished frame'], {type: 'image/png'});
  link.href = URL.createObjectURL(original);
  container.append(link);
  entry.deck = {dispose: () => URL.revokeObjectURL(link.href)};
  entry.record = {id: imageJobResultId(job), images: [original], imageIndices: [0], partialIndices: []};
  t.after(() => URL.revokeObjectURL(link.href));
  return {container, link, record: entry.record};
}

function findHistoryOriginals(readHistory) {
  return async (original, useOriginals) => {
    const candidate = readHistory().find(record => record.id === original.id);
    if (!await imageHistoryContainsOriginals(original, candidate)) return false;
    useOriginals();
    return true;
  };
}

test('retry and failure keep the cancelled attempt’s unsaved original downloadable until discarded', async t => {
  const discarded = [];
  let discardAllowed = false;
  const {slots, gallery, empty, generate} = resultSlots(t, {
    withHistoryOriginals: findHistoryOriginals(() => []),
    onDiscard(...args) { discarded.push(args); return discardAllowed; },
  });
  const first = attempt(1, [{image: {}}, {status: 'cancelled'}]);
  const {container, link} = showDownload(t, slots, first);

  // Saving was disabled, so the original is available only through this result.
  await slots.prepareRetry(first);
  const retry = attempt(2, [{status: 'running'}]);
  const developing = slots.mount(retry).container;
  assert.deepEqual(gallery.children, [container, developing]);
  slots.remove(imageJobResultId(retry));
  slots.removeJob(retry.id);
  assert.deepEqual(gallery.children, [container]);
  assert.equal(await resolveObjectURL(link.href).text(), 'finished frame');
  assert.equal(empty.hidden, true);

  const discard = container.children[0].children.find(child => child.tag === 'button');
  discard.focus();
  await discard.onclick();
  assert.equal(await resolveObjectURL(link.href).text(), 'finished frame');
  discardAllowed = true;
  await discard.onclick();
  assert.deepEqual(discarded, [[first.id, first.attempts], [first.id, first.attempts]]);
  assert.equal(document.activeElement, generate);
  assert.deepEqual(gallery.children, []);
  assert.equal(resolveObjectURL(link.href), undefined);
  assert.equal(empty.hidden, false);
});

test('retry keeps a previously saved original after History evicts it', async t => {
  let history;
  const {slots, gallery} = resultSlots(t, {withHistoryOriginals: findHistoryOriginals(() => history)});
  const first = attempt(1, [{image: {}}]);
  const second = attempt(2, [{image: {}}]);
  const original = showDownload(t, slots, first);
  history = [original.record];
  slots.markSaved(original.record.id);
  // A subsequent batch uses the only slot in History before the cancelled job is retried.
  history = [{...original.record, id: 'newer-batch'}];

  await slots.prepareRetry(first);
  const current = slots.mount(second);
  assert.deepEqual(gallery.children, [original.container, current.container]);
  assert.equal(await resolveObjectURL(original.link.href).text(), 'finished frame');
  assert.equal(original.container.children[0].children.find(child => child.tag === 'button').type, 'button');
});

test('retry releases a previous download only when History has its matching original frames', async t => {
  let history;
  const {slots, gallery} = resultSlots(t, {withHistoryOriginals: findHistoryOriginals(() => history)});
  const first = attempt(1, [{image: {}}]);
  const second = attempt(2, [{image: {}}]);
  const third = attempt(3, [{status: 'running'}]);
  const original = showDownload(t, slots, first);
  history = [{...original.record, images: [new Blob(['different data'], {type: 'image/png'})]}];
  await slots.prepareRetry(first);
  const saved = showDownload(t, slots, second);
  // The partial preview is absent from History, where only original frames are stored.
  saved.record.images.push(new Blob(['partial preview'], {type: 'image/png'}));
  saved.record.imageIndices.push(1);
  saved.record.partialIndices.push(1);
  history = [{...saved.record, images: [saved.record.images[0].slice(0, undefined, 'image/png')], imageIndices: [0]}];
  await slots.prepareRetry(second);
  const current = slots.mount(third);
  assert.deepEqual(gallery.children, [original.container, current.container]);
  assert.equal(resolveObjectURL(saved.link.href), undefined);
  assert.ok(resolveObjectURL(original.link.href));
});

test('retry sends the current key to the captured endpoint with the original request inputs', async () => {
  const captured = {id: 'resource', provider: 'custom', config: {
    key: 'expired-key', format: 'openai', url: 'https://example.test/v1/generate',
  }};
  const options = {size: '1024x1536', n: 3};
  const references = [new File(['reference'], 'reference.png', {type: 'image/png'})];
  const editLayer = {type: 'mask', file: new File(['mask'], 'mask.png', {type: 'image/png'})};
  const snapshot = {resourceId: captured.id, resource: captured, endpointIdentity: imageEndpointIdentity(captured),
    model: 'original-model', options, references, editLayer, context: {prompt: 'Original prompt'}};
  const sent = [];
  let current = captured;
  const dispatch = {
    getResource: id => id === current.id ? current : undefined,
    async request(input, configs) {
      sent.push({input, config: configs.custom});
      if (configs.custom.key === 'expired-key') throw Object.assign(new Error('Unauthorized'), {status: 401});
      return {images: []};
    },
  };
  await assert.rejects(dispatchImageJob({attempts: 1, snapshot}, dispatch), {status: 401});
  current = {...captured, config: {...captured.config, key: 'replacement-key', model: 'new-default'}};
  await dispatchImageJob({attempts: 2, snapshot}, dispatch);
  assert.deepEqual(sent.map(({config}) => [config.url, config.key]), [
    [captured.config.url, 'expired-key'], [captured.config.url, 'replacement-key'],
  ]);
  for (const {input} of sent) {
    assert.deepEqual(input, {provider: 'custom', model: 'original-model', prompt: 'Original prompt',
      options, references, editLayer});
  }

  current = {...current, config: {...current.config, url: 'https://example.test/v1/changed'}};
  await assert.rejects(dispatchImageJob({attempts: 3, snapshot}, dispatch));
  assert.equal(sent.length, 2, 'an endpoint change needs confirmation before any paid request');
});
