import assert from 'node:assert/strict';
import {resolveObjectURL} from 'node:buffer';
import test from 'node:test';
import {imageJobResultId} from './image-jobs.mjs';
import {createImageResultSlots} from './images.mjs';

class Element {
  children = [];
  dataset = {};
  style = {setProperty() {}};

  constructor(tag) { this.tag = tag; }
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

function attempt(attempts, frames) {
  return {id: 'job', attempts, frames, snapshot: {options: {}}};
}

function showDownload(t, slots, job) {
  const {container} = slots.mount(job);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['finished frame']));
  container.append(link);
  slots.get(imageJobResultId(job)).deck = {dispose: () => URL.revokeObjectURL(link.href)};
  t.after(() => URL.revokeObjectURL(link.href));
  return {container, link};
}

test('retry and failure keep the cancelled attempt’s unsaved original downloadable until discarded', async t => {
  const {slots, gallery, empty, generate} = resultSlots(t);
  const first = attempt(1, [{image: {}}, {status: 'cancelled'}]);
  const {container, link} = showDownload(t, slots, first);

  // Saving was disabled, so the original is available only through this result.
  slots.prepareRetry(first);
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
  discard.onclick();
  assert.equal(document.activeElement, generate);
  assert.deepEqual(gallery.children, []);
  assert.equal(resolveObjectURL(link.href), undefined);
  assert.equal(empty.hidden, false);
});

test('only a save for the matching attempt releases its retained download', t => {
  const {slots, gallery} = resultSlots(t);
  const first = attempt(1, [{image: {}}]);
  const second = attempt(2, [{image: {}}]);
  const third = attempt(3, [{image: {}}]);
  const original = showDownload(t, slots, first);
  slots.prepareRetry(first);
  const saved = showDownload(t, slots, second);
  slots.markSaved(imageJobResultId(second));
  slots.prepareRetry(second);
  const current = showDownload(t, slots, third);
  assert.deepEqual(gallery.children, [original.container, current.container]);
  assert.equal(resolveObjectURL(saved.link.href), undefined);
  assert.ok(resolveObjectURL(original.link.href));

  slots.markSaved(imageJobResultId(first));
  assert.deepEqual(gallery.children, [current.container]);
  assert.equal(resolveObjectURL(original.link.href), undefined);
  assert.ok(resolveObjectURL(current.link.href));
});
