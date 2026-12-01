import assert from 'node:assert/strict';
import test from 'node:test';
import {describeHistoryDeletion, openHistoryDeletion, renderHistoryDeletion} from './history-deletion.mjs';

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.ownerDocument = {createElement: tag => new Element(tag)};
  }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name) { this.listeners.delete(name); }
  focus() { this.focused = true; }
  close() {
    this.open = false;
    this.listeners.get('close')?.();
  }
}

function fixture() {
  const dialog = new Element('dialog');
  const title = new Element('h2');
  const body = new Element('div');
  const closeButton = new Element('button');
  const status = () => body.children[0];
  const form = () => body.children.find(child => child.tagName === 'form')
    ?? body.children.find(child => child.tagName === 'div').children[0];
  const actions = () => form().children.at(-1).children;
  const messages = () => form().children.slice(0, -1).map(child => child.textContent);
  let renderer;
  return {
    dialog, title, body, closeButton, form, actions, messages, status,
    show(render) {
      renderer = render;
      render();
      dialog.open = true;
    },
    shown: render => render === renderer,
    clearError() {},
    onError(message) { assert.fail(message()); },
    restoreFocus() {},
  };
}

const images = (records, options) => ({kind: 'image', records, ...options});
const batch = (values = {}) => ({id: 'batch', historyCount: 0, jobOnlyCount: 0, ...values});

test('confirmation counts only physical history pictures in the title', () => {
  assert.equal(describeHistoryDeletion(images([batch({historyCount: 2, jobOnlyCount: 4})])),
    '删除这组图像（2 张）？');
  assert.equal(describeHistoryDeletion(images([batch({historyCount: 2}), batch({historyCount: 1})], {batch: true})),
    '删除 2 组生图记录（共 3 张）？');
  assert.equal(describeHistoryDeletion({kind: 'prompt', records: [{}]}), '删除这条提示词记录？');
});

test('confirmation describes job-only images and previews, cloud copies and exported backups', () => {
  const ui = fixture();
  const focus = renderHistoryDeletion({...ui, request: images([
    batch({historyCount: 2, jobOnlyCount: 1, mirrored: true}),
    batch({id: 'preview', previewOnly: true}),
  ], {batch: true})});
  assert.deepEqual(ui.messages(), [
    '另有 1 张未进入历史的图片也会一并删除。',
    '这组任务没有已保存的图片，将移除任务记录。',
    '云端备份中的副本会保留，可在设置的“保存与备份”中恢复；如需清空云端，请在 Google Drive 中处理。',
    '已导出的历史备份文件不受影响。',
  ]);
  assert.ok(focus === ui.actions()[0]);
  assert.equal(focus.autofocus, true);
  assert.equal(focus.textContent, '取消');
});

test('single confirmation succeeds on the first click and blocks duplicate submission while busy', async () => {
  const ui = fixture();
  const request = images([batch({historyCount: 1})]);
  let resolve, calls = 0;
  const pending = new Promise(done => { resolve = done; });
  const completion = openHistoryDeletion(request, {...ui, deleteImages() { calls++; return pending; }});
  const [cancel, confirm] = ui.actions();
  assert.equal(cancel.focused, true);
  assert.deepEqual(ui.messages(), ['删除后无法恢复。', '已导出的历史备份文件不受影响。']);
  const deletion = confirm.onclick();
  await confirm.onclick();
  assert.equal(calls, 1);
  assert.equal(ui.form().getAttribute('aria-busy'), 'true');
  let intercepted = false;
  ui.dialog.listeners.get('cancel')({preventDefault() { intercepted = true; }});
  assert.ok(intercepted);
  resolve({deleted: 1, failed: []});
  await deletion;
  assert.equal(await completion, true);
});

test('a changed image record refreshes the title and explains why another confirmation is needed', async () => {
  const ui = fixture();
  const request = images([batch({historyCount: 1})]);
  const replacement = images([batch({historyCount: 2})]);
  const seen = [];
  const completion = openHistoryDeletion(request, {...ui, deleteImages(current) {
    seen.push(current);
    return current === request ? {deleted: 0, failed: [], current: replacement} : {deleted: 1, failed: []};
  }});
  const status = ui.status();
  assert.equal(status.textContent, '');
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  await ui.actions()[1].onclick();
  assert.equal(ui.title.textContent, '删除这组图像（2 张）？');
  assert.ok(ui.status() === status, 'the live region stays mounted');
  assert.equal(status.textContent, '这组图像刚刚发生了变化，请再确认一次。');
  assert.equal(ui.actions()[0].getAttribute('aria-describedby'), status.id);
  assert.equal(ui.actions()[0].focused, true);
  await ui.actions()[1].onclick();
  assert.equal(await completion, true);
  assert.deepEqual(seen, [request, replacement]);
});

test('a stale prompt uses the same change message and has no confirm when the record disappeared', async () => {
  const ui = fixture();
  const request = {kind: 'prompt', records: [{id: 'prompt', time: 1, prompt: 'First text'}]};
  const completion = openHistoryDeletion(request, {...ui, deletePrompts: () => ({...request, records: []})});
  await ui.actions()[1].onclick();
  assert.equal(ui.actions().length, 1);
  assert.equal(ui.status().textContent, '这组图像刚刚发生了变化，请再确认一次。');
  ui.actions()[0].onclick();
  assert.equal(await completion, false);
});

test('image batch result reports deleted and skipped counts with reasons', async () => {
  const ui = fixture();
  const request = images([batch({historyCount: 1})], {batch: true, skipped: [{id: 'running', reason: 'active'}]});
  const completion = openHistoryDeletion(request, {...ui, deleteImages: () => ({deleted: 1, failed: []})});
  await ui.actions()[1].onclick();
  assert.equal(ui.title.textContent, '删除结果');
  assert.deepEqual(ui.messages(), ['已删除 1 项，跳过 1 项。', 'running：任务仍在排队或运行中。']);
  assert.equal(ui.actions().length, 1);
  ui.actions()[0].onclick();
  assert.equal(await completion, true);
});

test('reconfirming one changed image keeps earlier batch successes and failures in the final report', async () => {
  const ui = fixture();
  const request = images([batch(), batch({id: 'changed'}), batch({id: 'limited'})], {batch: true});
  const refreshed = images([batch({id: 'changed', historyCount: 2})], {batch: true});
  const cap = new Error('已在本机隐藏的云端图像过多，请先在设置中恢复一部分。');
  const completion = openHistoryDeletion(request, {...ui, deleteImages(current) {
    if (current === request) {
      return {deleted: 1, failed: [{id: 'changed', reason: 'changed'}, {id: 'limited', error: cap}], current: refreshed};
    }
    return {deleted: 1, failed: []};
  }});
  await ui.actions()[1].onclick();
  assert.equal(ui.status().textContent, '这组图像刚刚发生了变化，请再确认一次。');
  await ui.actions()[1].onclick();
  assert.deepEqual(ui.messages(), [
    '已删除 2 项，跳过 1 项。',
    'limited：已在本机隐藏的云端图像过多，请先在设置中恢复一部分。',
  ]);
  ui.actions()[0].onclick();
  assert.equal(await completion, true);
});
