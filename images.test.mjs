import assert from 'node:assert/strict';
import {resolveObjectURL} from 'node:buffer';
import test from 'node:test';
import {imageEndpointIdentity, imageJobResultId} from './image-jobs.mjs';
import {cacheImageFrameBlob, canGenerateImage, createImageResultSlots, dispatchImageJob, updateImageResultDeck} from './images.mjs';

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
  contains(element) {
    return this === element || this.children.some(child => child instanceof Element && child.contains(element));
  }
  replaceChildren() { this.children = []; }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  focus() { document.activeElement = this; }
}

function resultSlots(t) {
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
  const slots = createImageResultSlots({gallery, empty, focusAnchor: () => generate});
  return {slots, gallery, empty, generate};
}

function imageJob(id = 'job') {
  return {id, resultId: imageJobResultId({id}), snapshot: {options: {}}};
}

test('image generation requires a generated prompt, a ready resource and a model', () => {
  const drawnCast = {prompt: 'Rendered prompt', generated: false};
  const generatedCast = {prompt: 'Rendered prompt', generated: true};
  const legacyCast = {prompt: 'Rendered prompt'};

  assert.equal(canGenerateImage(drawnCast, true, 'image-model'), false);
  assert.equal(canGenerateImage(null, true, 'image-model'), false);
  assert.equal(canGenerateImage(generatedCast, true, 'image-model'), true);
  assert.equal(canGenerateImage(legacyCast, true, 'image-model'), true);
  assert.equal(canGenerateImage(generatedCast, false, 'image-model'), false);
  assert.equal(canGenerateImage(generatedCast, true, ''), false);
});

function showDownload(t, slots, job) {
  const entry = slots.mount(job);
  const {container} = entry;
  const link = document.createElement('a');
  const original = new Blob(['finished frame'], {type: 'image/png'});
  link.href = URL.createObjectURL(original);
  container.append(link);
  entry.deck = {dispose: () => URL.revokeObjectURL(link.href)};
  entry.record = {id: job.resultId, images: [original], imageIndices: [0], partialIndices: []};
  t.after(() => URL.revokeObjectURL(link.href));
  return {entry, container, link};
}

test('Studio keeps one result slot and its original download across retry and partial failure', async t => {
  const {slots, gallery, empty} = resultSlots(t);
  const job = imageJob();
  const {entry, container, link} = showDownload(t, slots, {...job, status: 'partial'});
  assert.equal(slots.mount({...job, status: 'running'}), entry);
  assert.equal(slots.mount({...job, status: 'partial'}), entry);
  assert.deepEqual(gallery.children, [container]);
  assert.equal(await resolveObjectURL(link.href).text(), 'finished frame');
  assert.equal(empty.hidden, true);
});

test('removing a Studio job releases its result and preview URLs and leaves other jobs mounted', t => {
  const {slots, gallery, empty, generate} = resultSlots(t);
  const first = imageJob('first');
  const second = imageJob('second');
  const {entry, link} = showDownload(t, slots, first);
  const other = showDownload(t, slots, second);
  const preview = URL.createObjectURL(new Blob(['preview'], {type: 'image/png'}));
  entry.sourceURL = preview;
  t.after(() => URL.revokeObjectURL(preview));
  link.focus();
  slots.removeJob(first.id);
  assert.equal(document.activeElement, generate);
  assert.equal(slots.get(first.resultId), undefined);
  assert.equal(entry.record, undefined);
  assert.equal(resolveObjectURL(link.href), undefined);
  assert.equal(resolveObjectURL(preview), undefined);
  assert.deepEqual(gallery.children, [other.container]);
  assert.ok(resolveObjectURL(other.link.href));
  slots.removeJob(second.id);
  assert.deepEqual(gallery.children, []);
  assert.equal(empty.hidden, false);
});

test('Studio reuses each decoded frame Blob and releases it with the removed job', async t => {
  const {slots} = resultSlots(t);
  const job = imageJob('cached-frame');
  const entry = slots.mount(job);
  const cache = entry.frameBlobs;
  const source = {base64: Buffer.from('decoded frame').toString('base64'), mime: 'image/png'};
  const first = cacheImageFrameBlob(cache, 2, source, true);
  const second = cacheImageFrameBlob(cache, 2, source, true);
  assert.equal(first, second);
  assert.equal(await first.text(), 'decoded frame');
  const replacementSource = {base64: Buffer.from('retried frame').toString('base64'), mime: 'image/png'};
  const replacement = cacheImageFrameBlob(cache, 2, replacementSource, true);
  assert.notEqual(replacement, first);
  assert.equal(await replacement.text(), 'retried frame');
  const historySource = {base64: Buffer.from('history thumbnail').toString('base64'), mime: 'image/png'};
  assert.equal(cacheImageFrameBlob(cache, 2, historySource), replacement);

  const url = URL.createObjectURL(replacement);
  entry.deck = {dispose: () => URL.revokeObjectURL(url)};
  entry.record = {id: job.resultId, images: [replacement], imageIndices: [2], partialIndices: []};
  slots.removeJob(job.id);
  assert.equal(resolveObjectURL(url), undefined);
  assert.equal(entry.frameBlobs, undefined);
  assert.equal(entry.record, undefined);
});

test('Studio updates an existing image deck in place during job progress', () => {
  const image = new Blob(['unchanged frame'], {type: 'image/png'});
  const record = {images: [image], imageIndices: [0], partialIndices: []};
  const updates = [];
  let mounts = 0;
  const deck = {updateRecord: next => updates.push(next)};
  const entry = {deck};

  const created = updateImageResultDeck(entry, record, () => {
    mounts++;
    return {updateRecord() {}};
  });

  assert.equal(created, false);
  assert.equal(entry.deck, deck);
  assert.deepEqual(updates, [record]);
  assert.equal(mounts, 0);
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
  await assert.rejects(dispatchImageJob({snapshot}, dispatch), {status: 401});
  current = {...captured, config: {...captured.config, key: 'replacement-key', model: 'new-default'}};
  await dispatchImageJob({retried: true, snapshot}, dispatch);
  assert.deepEqual(sent.map(({config}) => [config.url, config.key]), [
    [captured.config.url, 'expired-key'], [captured.config.url, 'replacement-key'],
  ]);
  for (const {input} of sent) {
    assert.deepEqual(input, {provider: 'custom', model: 'original-model', prompt: 'Original prompt',
      options, references, editLayer});
  }

  current = {...current, config: {...current.config, url: 'https://example.test/v1/changed'}};
  await assert.rejects(dispatchImageJob({retried: true, snapshot}, dispatch));
  assert.equal(sent.length, 2, 'an endpoint change needs confirmation before any paid request');
});
