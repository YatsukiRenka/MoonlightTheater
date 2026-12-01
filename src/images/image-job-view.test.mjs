import assert from 'node:assert/strict';
import test from 'node:test';
import {setLanguage, t as translate} from '../ui/i18n.mjs';
import {formatImageJobElapsed, imageJobProgress, mountImageJobView} from './image-job-view.mjs';
import {imageFeedTileAccessibleName} from './image-feed.mjs';
import {imageFrameSourceKey} from './image-deck.mjs';
import {ImageJobQueue} from './image-jobs.mjs';
import {createImageJobHistorySaver} from './images.mjs';

class TestElement {
  tagName = 'div';
  children = [];
  dataset = {};
  classList = {toggle() {}};
  style = (values => ({values, setProperty: (name, value) => values.set(name, value), removeProperty: name => values.delete(name)}))(new Map());
  attributes = new Map();
  listeners = new Map();
  hidden = false;
  textContent = '';

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  append(...children) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parent = undefined;
    this.children = [];
    this.append(...children);
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  removeEventListener(name) { this.listeners.delete(name); }
  dispatch(name, event = {}) { return this.listeners.get(name)?.(event); }
  focus() { document.activeElement = this; }
  getClientRects() { return []; }
  getBoundingClientRect() { return {top: 0, bottom: 0, left: 0, right: 0}; }
  contains(element) { return this === element || this.children.some(child => child.contains?.(element)); }
  querySelector(selector) {
    if (selector !== 'button:not([hidden]):not([disabled])') return null;
    return this.children.find(child => child.tagName === 'button' && !child.hidden && !child.disabled)
      ?? this.children.map(child => child.querySelector?.(selector)).find(Boolean)
      ?? null;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = undefined;
  }
  get nextElementSibling() {
    if (!this.parent) return null;
    const siblings = this.parent.children;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
}

function installDom(t) {
  let nextURL = 0;
  const created = [];
  const revoked = [];
  class TestURL extends URL {
    static createObjectURL(blob) {
      const value = 'blob:test/' + (++nextURL);
      created.push({value, blob});
      return value;
    }
    static revokeObjectURL(value) { revoked.push(value); }
  }
  const values = {
    document: {hidden: true, activeElement: null,
      createElement: tag => Object.assign(new TestElement(), {tagName: tag}), addEventListener() {}},
    IntersectionObserver: class { observe() {} disconnect() {} },
    URL: TestURL,
    window: {addEventListener() {}, removeEventListener() {}},
  };
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return {created, revoked};
}

function byClass(root, className) {
  if (String(root.className).split(/\s+/).includes(className)) return root;
  for (const child of root.children) {
    const found = byClass(child, className);
    if (found) return found;
  }
  return null;
}

function click(button) {
  return button.dispatch('click');
}

function visibleJobActions(root) {
  return byClass(root, 'image-job-actions').children
    .filter(child => child.tagName === 'button' && !child.hidden && !child.disabled)
    .map(button => button.textContent);
}

test('elapsed time displays tabular minutes and seconds without rounding up', () => {
  assert.equal(formatImageJobElapsed(999), '00:00');
  assert.equal(formatImageJobElapsed(64_999), '01:04');
  assert.equal(formatImageJobElapsed(3600_000), '60:00');
  assert.equal(formatImageJobElapsed(-1000), '00:00');
});

test('progress stays indeterminate until the provider reports a fraction or a split request finishes', () => {
  assert.equal(imageJobProgress(), null);
  assert.equal(imageJobProgress({current: 1, total: 3, fraction: null}), null);
  assert.equal(imageJobProgress({current: 2, total: 3, fraction: null}), 1 / 3);
  assert.equal(imageJobProgress({current: 1, total: 3, fraction: .15}), .15);
  assert.equal(imageJobProgress({current: 2, total: 3, fraction: .6}), .6);
  assert.equal(imageJobProgress({current: 3, total: 3, fraction: 1}), 1);
});

test('job cards expose status-specific actions and a concrete reason for terminal failures and interruptions', t => {
  installDom(t);
  t.after(() => setLanguage('zh'));
  const container = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const base = {
    id: 'status-actions', resultId: 'batch-status-actions',
    snapshot: {context: {seed: 'S-1'}, model: 'image-model'},
    frames: [{index: 0, status: 'queued'}], progress: null,
  };
  const cases = [
    ['queued', ['取消'], ''],
    ['running', ['取消'], ''],
    ['partial', ['重试', '移除'], '1/2 张完成。第 2 张未返回图片'],
    ['failed', ['重试', '移除'], '接口返回 HTTP 500。'],
    ['cancelled', ['重试', '移除'], '已发送的请求仍可能计费。'],
    ['interrupted', ['重试', '移除'], '第 1 张因页面重载中断'],
    ['completed', [], ''],
  ];

  for (const [status, actions, reason] of cases) {
    const frames = status === 'partial'
      ? [{index: 0, status: 'completed', image: new Blob(['done'])},
        {index: 1, status: 'failed', errorCode: 'missing-image'}]
      : status === 'interrupted'
        ? [{index: 0, status: 'interrupted', errorCode: 'interrupted'}]
        : status === 'completed'
          ? [{index: 0, status: 'completed', image: new Blob(['done'])}]
          : [{index: 0, status}];
    const job = {
      ...base, status, frames, hasUnsavedFrames: status === 'partial',
      startedAt: status === 'running' || status === 'cancelled' ? Date.now() : null,
      error: status === 'failed' ? new Error('接口返回 HTTP 500。') : null,
      settled: true,
    };
    view.update(job, status === 'cancelled' ? translate('已发送的请求仍可能计费。') : '');
    const card = view.getNode(job.id);
    assert.equal(byClass(card, 'image-job-status').textContent, translate({
      queued: '排队中', running: '生成中', partial: '部分完成', failed: '失败',
      cancelled: '已取消', interrupted: '已中断', completed: '已完成',
    }[status]));
    assert.deepEqual(visibleJobActions(card), actions);
    if (reason) assert.ok(byClass(card, 'image-job-detail').textContent.includes(translate(reason)));
  }

  view.update({...base, status: 'cancelled', startedAt: null, settled: true,
    frames: [{index: 0, status: 'cancelled'}]});
  assert.equal(byClass(view.getNode(base.id), 'image-job-detail').textContent, translate('请求发送前已取消。'));
});

test('terminal job deletion passes record identity and job id, while running jobs only cancel', async t => {
  installDom(t);
  const container = new TestElement();
  const deletions = [];
  const view = mountImageJobView({
    plate: new TestElement(), container,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
    onDeleteRecord(value) {
      deletions.push(value);
      return Promise.resolve(true);
    },
  });
  const base = {
    id: 'job-delete', resultId: 'record-delete',
    snapshot: {context: {seed: 'S-7'}, model: 'image-model'},
    frames: [{index: 0, status: 'queued'}],
  };
  view.update({...base, status: 'running', startedAt: Date.now()});
  const row = view.getNode(base.id);
  assert.deepEqual(visibleJobActions(row), ['取消']);

  const record = {id: base.resultId, images: [new Blob(['frame'])], imageIndices: [0]};
  const failed = {...base, status: 'failed', frames: [{index: 0, status: 'failed'}]};
  view.update(failed, '', false, record);
  const actions = byClass(row, 'image-job-actions');
  const deleteButton = actions.children[2];
  assert.deepEqual(visibleJobActions(row), ['重试', '删除']);
  const pending = click(deleteButton);
  assert.equal(deleteButton.disabled, true);
  await pending;
  assert.equal(deletions.length, 1);
  assert.ok(deletions[0].record === record, 'deletion receives full record metadata');
  assert.equal(deletions[0].jobId, base.id);
  assert.ok(deletions[0].opener === deleteButton, 'deletion identifies its focus-return button');
  assert.equal(deleteButton.disabled, false);

  view.update({...failed, status: 'cancelled', settled: false});
  assert.deepEqual(visibleJobActions(row), ['重试'], 'unfinished cancellation has no deletion action');
  view.update({...failed, status: 'cancelled', settled: true});
  assert.deepEqual(visibleJobActions(row), ['重试', '删除'], 'settled cancellation becomes deletable');

  view.update({...failed, id: 'job-delete-empty', resultId: 'record-delete-empty'});
  const emptyButton = byClass(view.getNode('job-delete-empty'), 'image-job-actions').children[2];
  await click(emptyButton);
  assert.equal(deletions[1].record.id, 'record-delete-empty');
  assert.deepEqual(deletions[1].record.images, []);
  assert.deepEqual(deletions[1].record.imageIndices, []);
});

test('job deletion stays hidden and refuses clicks while storage is unavailable', t => {
  installDom(t);
  const container = new TestElement();
  let storageAvailable = false;
  const deletions = [];
  const record = {id: 'unreadable-job-result', images: [new Blob(['saved'])], imageIndices: [0]};
  const job = {
    id: 'unreadable-job', resultId: record.id,
    snapshot: {context: {seed: 'S-8'}, model: 'image-model'},
    status: 'failed', frames: [{index: 0, status: 'failed'}], settled: true,
  };
  const view = mountImageJobView({
    plate: new TestElement(), container,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
    onDeleteRecord(value) { deletions.push(value); return true; },
    canDeleteRecord: (currentRecord, currentJob) => storageAvailable
      && currentRecord.id === record.id && currentJob.id === job.id,
  });

  view.update(job, '', false, record);
  const row = view.getNode(job.id);
  const deleteButton = byClass(row, 'image-job-actions').children[2];
  assert.deepEqual(visibleJobActions(row), ['重试']);
  click(deleteButton);
  assert.equal(deletions.length, 0, 'hidden action also refuses direct activation');

  storageAvailable = true;
  view.update(job, '', false, record);
  assert.deepEqual(visibleJobActions(row), ['重试', '删除']);
  storageAvailable = false;
  click(deleteButton);
  assert.equal(deletions.length, 0, 'click handler rechecks current storage availability');

  storageAvailable = true;
  view.update(job, '', false, record);
  click(deleteButton);
  assert.equal(deletions.length, 1);
  assert.ok(deletions[0].record === record);
});

test('recovered jobs without their painted mask keep results and hide retry with repaint guidance', t => {
  installDom(t);
  t.after(() => setLanguage('zh'));
  const container = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const job = {
    id: 'painted-mask-expired', resultId: 'painted-mask-expired-batch',
    snapshot: {context: {seed: 'S-1'}, model: 'image-model'},
    status: 'partial', sessionOnlyEditLayerUnavailable: true, hasUnsavedFrames: true,
    frames: [
      {index: 0, status: 'completed', image: new Blob(['kept output'])},
      {index: 1, status: 'failed', errorCode: 'missing-image'},
    ],
    progress: null, settled: true,
  };
  view.update(job);
  const card = view.getNode(job.id);
  const detail = byClass(card, 'image-job-detail');
  assert.deepEqual(visibleJobActions(card), ['移除']);
  assert.ok(detail.textContent.includes('1/2 张完成。'), 'partial completion count stays visible');
  assert.ok(detail.textContent.includes(translate('涂抹遮罩未保存，无法重试此任务。请重新涂抹并新建任务。')));
  assert.equal(byClass(card, 'image-job-status').textContent, translate('部分完成'));

  setLanguage('en');
  view.refreshLanguage();
  assert.ok(detail.textContent.includes('Painted mask was not saved, so this job cannot be retried. Repaint it and start a new job.'));
  assert.deepEqual(visibleJobActions(card), ['Remove']);
});

test('partial and completed image stacks use shared source keys and open at the first finished frame', t => {
  const {created, revoked} = installDom(t);
  const container = new TestElement();
  const messages = Object.assign(new TestElement(), {hidden: true});
  const opened = [];
  const view = mountImageJobView({
    plate: new TestElement(), container, messages, onOpen: value => opened.push(value),
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const imageA = new Blob(['image a'], {type: 'image/png'});
  const imageB = new Blob(['image b'], {type: 'image/png'});
  const record = {
    id: 'batch-stack', images: [imageA, imageB], imageIndices: [0, 1],
    partialIndices: [], cloud: null,
  };
  const job = {
    id: 'job-stack', resultId: record.id,
    snapshot: {context: {seed: 'S-2'}, model: 'image-model'},
    status: 'partial', hasUnsavedFrames: true,
    frames: [{index: 0, status: 'completed'}, {index: 1, status: 'completed'}],
  };

  view.update(job, '', false, record);
  const entry = view.getEntry(job.id);
  const firstFrame = entry.frameImages.get(0);
  assert.equal(firstFrame.source, imageFrameSourceKey(record, 0, imageA));
  assert.equal(entry.openButton.tagName, 'button');
  assert.equal(entry.openButton.hidden, false);
  click(entry.openButton);
  assert.deepEqual(Object.keys(opened[0]).sort(), ['frameIndex', 'jobId', 'opener']);
  assert.equal(opened[0].jobId, job.id);
  assert.equal(opened[0].frameIndex, 0);
  assert.ok(opened[0].opener === entry.openButton, 'the open button is the viewer opener');

  view.setRecord(job.id, {...record, time: 5});
  assert.ok(entry.frameImages.get(0).img === firstFrame.img, 'record refresh keeps the displayed image');
  assert.equal(entry.frameImages.get(0).url, firstFrame.url);
  assert.equal(created.length, 2);
  assert.deepEqual(revoked, []);

  view.update({...job, status: 'completed', hasUnsavedFrames: false}, '', false, record);
  const promoted = view.promote(job.id);
  assert.ok(promoted === entry, 'promotion reuses the live job entry');
  assert.equal(entry.promoted, true);
  assert.equal(firstFrame.transferred, true);
  view.warn(job.id, '无法保存到 History。');
  assert.equal(byClass(messages, 'image-job-message').textContent, '无法保存到 History。');
  view.update({...job, status: 'completed', hasUnsavedFrames: false}, '', false,
    {...record, time: 10});
  assert.ok(entry.frameImages.get(0).img === firstFrame.img, 'updates keep the promoted image');
  assert.equal(revoked.length, 0);
  assert.equal(messages.hidden, false);
});

test('streamed previews update their URL by source identity and disappear on terminal failure', t => {
  const {created, revoked} = installDom(t);
  const container = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const job = {
    id: 'stream-preview', resultId: 'stream-batch',
    snapshot: {context: {seed: 'S-3'}, model: 'image-model'},
    status: 'running', startedAt: Date.now(),
    frames: [{index: 0, status: 'running', partial: new Blob(['one'], {type: 'image/png'})}],
  };
  view.update(job);
  const entry = view.getEntry(job.id);
  const preview = entry.frameImages.get(0);
  const oldURL = preview.url;
  view.update({...job, frames: [{...job.frames[0], partial: new Blob(['two'], {type: 'image/png'})}]});
  assert.ok(entry.frameImages.get(0).img === preview.img, 'streaming updates reuse the preview node');
  assert.notEqual(entry.frameImages.get(0).url, oldURL);
  assert.deepEqual(revoked, [oldURL]);
  assert.equal(created.length, 2);

  view.update({...job, status: 'failed', frames: [{index: 0, status: 'failed'}],
    error: new Error('接口返回 HTTP 500。')});
  assert.equal(entry.previewHost.hidden, true);
  assert.equal(entry.plate.hidden, false);
  assert.equal(entry.plate.contains(entry.detail), true);
  assert.equal(entry.detail.hidden, false);
});

test('keeps one job status visible through start and shows localized failure reason under header', t => {
  installDom(t);
  const list = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container: list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const job = {
    id: 'status-job',
    snapshot: {context: {seed: '1234'}, model: 'gpt-image-2'},
    status: 'queued', frames: [{status: 'queued'}, {status: 'queued'}], progress: null,
  };

  view.update(job);
  const row = list.children[0];
  const plate = byClass(row, 'image-job-plate');
  const header = byClass(row, 'image-job-card-header');
  const status = byClass(header, 'image-job-status');
  const actions = byClass(row, 'image-job-actions');
  const visibleActions = () => actions.children.filter(button => !button.hidden).map(button => button.textContent);
  assert.equal(row.attributes.get('aria-label'), imageFeedTileAccessibleName({
    seed: '1234', model: 'gpt-image-2',
  }));
  assert.equal(plate.contains(status), true);
  assert.equal(plate.contains(actions), true);
  assert.equal(plate.contains(byClass(row, 'image-job-detail')), true);
  assert.equal(status.textContent, '排队中');
  view.warn('status-job', '请先完成 Google 授权。');
  assert.equal(byClass(row, 'image-job-warning').textContent, '请先完成 Google 授权。');

  const running = {...job, status: 'running', startedAt: Date.now()};
  view.update(running);
  view.warn('status-job', '');
  assert.equal(status.textContent, '生成中');
  assert.equal(header.children.filter(child => child.className === 'image-job-status').length, 1);
  assert.deepEqual(visibleActions(), ['取消']);
  assert.equal(byClass(row, 'image-job-progress').hidden, true);
  assert.equal(byClass(row, 'image-job-time').hidden, false);
  assert.equal(plate.attributes.get('aria-busy'), 'true');

  const reason = '接口返回 HTTP 500。';
  view.update({...running, status: 'failed', error: new Error(reason), frames: [{status: 'failed'}, {status: 'failed'}]});
  const detail = byClass(row, 'image-job-detail');
  assert.equal(status.textContent, '失败');
  assert.equal(plate.attributes.get('aria-busy'), 'false');
  assert.equal(plate.contains(detail), true);
  assert.equal(detail.textContent, reason);
  assert.equal(detail.hidden, false);
  assert.equal(detail.attributes.get('role'), 'alert');
  assert.equal(detail.attributes.get('aria-live'), 'assertive');
  assert.deepEqual(visibleActions(), ['重试', '移除']);
  view.refreshLanguage();
  assert.equal(detail.textContent, reason);
});

test('a stored upstream failure keeps its specific reason after switching the page language', t => {
  installDom(t);
  t.after(() => setLanguage('zh'));
  const list = new TestElement();
  const view = mountImageJobView({plate: new TestElement(), container: list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0});
  const reason = '已达到接口速率限制或配额，请稍后再试。';
  setLanguage('en');
  view.update({id: 'upstream-failure', snapshot: {context: {seed: 'S'}, model: 'image-model'},
    status: 'failed', result: {warningStatus: 429}, error: translate(reason), frames: [{status: 'failed'}]});
  const detail = byClass(list.children[0], 'image-job-detail');
  assert.equal(detail.textContent, translate(reason));
  for (const language of ['ja', 'zh', 'en']) {
    setLanguage(language);
    view.refreshLanguage();
    assert.equal(detail.textContent, translate(reason));
  }
});

test('refreshes queued authorization notices through their translation closure', t => {
  installDom(t);
  const list = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container: list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const job = {id: 'paused-job', snapshot: {context: {seed: '1234'}, model: 'image-model'},
    status: 'queued', frames: [{status: 'queued'}], progress: null};
  let translated = 'Authorize Google first.';
  view.update(job);
  view.warn(job.id, () => translated);
  const warning = byClass(list.children[0], 'image-job-warning');
  assert.equal(warning.textContent, 'Authorize Google first.');

  translated = '请先完成 Google 授权。';
  view.refreshLanguage();
  assert.equal(warning.textContent, '请先完成 Google 授权。');
});

test('changes retry into row-local confirmation whenever a retryable endpoint changes', async t => {
  installDom(t);
  const list = new TestElement();
  let retries = 0;
  let confirmations = 0;
  let resolveRetry;
  const view = mountImageJobView({
    plate: new TestElement(), container: list,
    cancel() {}, retry() {
      retries++;
      if (retries === 1) return new Promise(resolve => { resolveRetry = resolve; });
      return Promise.resolve();
    }, confirmEndpointChange() { confirmations++; },
    remove() {}, elapsed: () => 0,
  });
  const job = {
    id: 'endpoint-job', snapshot: {context: {seed: 'ABCD'}, model: 'image-model'},
    status: 'interrupted', frames: [{status: 'interrupted'}], progress: null,
  };

  view.update(job);
  const row = list.children[0];
  const actions = byClass(row, 'image-job-actions');
  const retry = actions.children[1];
  assert.equal(retry.textContent, '重试');
  const retryTask = click(retry);
  assert.equal(retry.disabled, true);
  resolveRetry();
  await retryTask;
  assert.equal(retry.disabled, false);
  assert.equal(retries, 1);

  assert.equal(view.requireEndpointConfirmation('endpoint-job'), true);
  assert.equal(retry.textContent, '确认使用当前接口');
  assert.ok(byClass(row, 'image-job-detail').textContent.includes('目标接口已更改。确认使用当前接口重试？'));
  assert.ok(byClass(row, 'image-job-detail').textContent.includes('第 1 张因页面重载中断'));
  await click(retry);
  assert.equal(confirmations, 1);

  view.clearEndpointConfirmation('endpoint-job');
  assert.equal(retry.textContent, '重试');
  assert.equal(byClass(row, 'image-job-detail').textContent, '第 1 张因页面重载中断');

  for (const status of ['cancelled', 'failed']) {
    view.update({...job, status});
    assert.equal(view.requireEndpointConfirmation('endpoint-job'), true);
    await click(retry);
    assert.equal(retries, 1);
    view.update({...job, status: 'queued'});
    assert.equal(retry.hidden, true);
    assert.equal(retry.textContent, '重试');
  }
  assert.equal(confirmations, 3);

  view.update({...job, status: 'cancelled', settled: false});
  assert.equal(actions.children[2].disabled, true);
  view.update({...job, status: 'cancelled', settled: true});
  assert.equal(actions.children[2].disabled, false);

  const warning = byClass(row, 'image-job-warning');
  view.warn('endpoint-job', 'This task resource was removed.');
  assert.equal(warning.hidden, false);
  assert.equal(warning.textContent, 'This task resource was removed.');
  view.warn('endpoint-job', '');
  assert.equal(warning.hidden, true);
});

test('partial jobs show completed count and missing-frame reason, then confirm only unsaved removal', t => {
  installDom(t);
  t.after(() => setLanguage('zh'));
  const list = new TestElement();
  const retried = [];
  const removed = [];
  const view = mountImageJobView({
    plate: new TestElement(), container: list,
    cancel() {}, retry(id) { retried.push(id); }, remove(id) { removed.push(id); },
    elapsed: () => 0,
  });
  const job = {
    id: 'partial-job',
    snapshot: {context: {seed: 'ABCD'}, model: 'image-model'},
    status: 'partial',
    hasUnsavedFrames: true,
    frames: [
      {index: 0, status: 'completed'},
      {index: 1, status: 'failed', errorCode: 'missing-image'},
    ],
    progress: null,
  };

  view.update(job);
  const row = list.children[0];
  const status = byClass(row, 'image-job-status');
  const actions = byClass(row, 'image-job-actions');
  const plate = byClass(row, 'image-job-plate');
  const [cancel, retry, remove, discard, keep, notice] = actions.children;
  assert.equal(status.textContent, '部分完成');
  assert.equal(byClass(row, 'image-job-detail').textContent, '1/2 张完成。第 2 张未返回图片');
  assert.equal(retry.hidden, false);
  assert.equal(remove.hidden, false);
  assert.equal(notice.hidden, true);
  assert.equal(plate.contains(actions), true);
  assert.equal(plate.contains(notice), true);
  assert.equal(view.requireEndpointConfirmation(job.id), true);
  assert.match(byClass(row, 'image-job-detail').textContent, /1\/2 张完成。第 2 张未返回图片/);
  assert.match(byClass(row, 'image-job-detail').textContent, /目标接口已更改/);
  view.clearEndpointConfirmation(job.id);

  click(retry);
  assert.deepEqual(retried, ['partial-job']);
  click(remove);
  assert.deepEqual(removed, []);
  assert.equal(remove.hidden, true);
  assert.equal(discard.hidden, false);
  assert.equal(keep.hidden, false);
  assert.equal(notice.textContent, '未保存的原图将被丢弃。');
  assert.equal(notice.hidden, false);

  setLanguage('en');
  view.refreshLanguage();
  assert.equal(status.textContent, 'Partially complete');
  assert.equal(byClass(row, 'image-job-detail').textContent, 'Completed 1 of 2 images. Image 2 was not returned.');
  assert.equal(translate('{done}/{total} 张完成', {done: 1, total: 1}, 'en'), 'Completed 1 of 1 image');

  setLanguage('ja');
  view.refreshLanguage();
  assert.equal(status.textContent, '一部完了');
  assert.equal(byClass(row, 'image-job-detail').textContent, '2枚中1枚完了。画像2枚目が返されませんでした。');
  setLanguage('zh');
  view.refreshLanguage();
  assert.equal(byClass(row, 'image-job-detail').textContent, '1/2 张完成。第 2 张未返回图片');

  click(keep);
  assert.equal(remove.hidden, false);
  assert.equal(discard.hidden, true);
  assert.equal(notice.hidden, true);
  click(remove);
  click(discard);
  assert.deepEqual(removed, ['partial-job']);
  assert.equal(cancel.hidden, true);
});

test('job stack count remains inside tile with state and frame actions', t => {
  installDom(t);
  const list = new TestElement();
  const view = mountImageJobView({plate: new TestElement(), container: list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0});
  const completedFrames = Array.from({length: 5}, (_, index) => ({
    index,
    status: 'completed',
    image: new Blob([`frame ${index}`], {type: 'image/png'}),
  }));
  const job = {
    id: 'stack-count-job',
    snapshot: {context: {seed: 'S-5'}, model: 'image-model'},
    status: 'partial',
    hasUnsavedFrames: true,
    frames: [...completedFrames, {index: 5, status: 'failed', errorCode: 'missing-image'}],
  };

  view.update(job);

  const entry = view.getEntry(job.id);
  assert.equal(entry.plate.contains(entry.status), true);
  assert.equal(entry.plate.contains(byClass(entry.node, 'image-job-actions')), true);
  assert.equal(entry.count.textContent, '×5');
  assert.equal(entry.count.hidden, false);
  assert.equal(entry.plate.contains(entry.count), true);
});

test('cleared History loses its confirmation after an unsuccessful save and the partial job asks before Remove', async t => {
  installDom(t);
  setLanguage('zh');
  const list = new TestElement();
  const removed = [];
  const view = mountImageJobView({plate: new TestElement(), container: list,
    cancel() {}, retry() {}, remove(id) { removed.push(id); }, elapsed: () => 0});
  const history = new Map();
  const first = {blob: new Blob(['first original'])};
  let writable = true;
  let requests = 0;
  const queue = new ImageJobQueue({storage: null, ownerId: 'owner',
    onChange({job}) { saver.update(job); view.update(job); },
    run() { return {images: ++requests === 1 ? [first] : [], warning: 'Missing frame'}; },
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    async save(job, {indices}) {
      if (writable) history.set(job.resultId, indices);
      return {confirmedImageIndices: history.get(job.resultId) ?? []};
    },
  });
  async function waitFor(predicate) {
    for (let attempt = 0; attempt < 100 && !predicate(); attempt++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(predicate());
  }

  const {id, resultId} = queue.enqueue({resourceId: 'resource', resource: {}, options: {n: 2}});
  await waitFor(() => queue.get(id).settled && queue.get(id).frames[0].confirmed);
  assert.equal(queue.get(id).hasUnsavedFrames, false);
  history.delete(resultId);
  writable = false;

  assert.equal(queue.retry(id), true);
  await waitFor(() => queue.get(id).settled && requests === 2 && queue.get(id).hasUnsavedFrames);
  assert.equal(queue.get(id).status, 'partial');
  assert.equal(queue.get(id).frames[0].confirmed, false);
  assert.equal(await queue.get(id).frames[0].image.blob.text(), 'first original');
  const actions = byClass(list.children[0], 'image-job-actions');
  const [, , remove, discard, keep, notice] = actions.children;
  click(remove);
  assert.deepEqual(removed, []);
  assert.equal(notice.textContent, '未保存的原图将被丢弃。');
  assert.equal(notice.hidden, false);
  assert.equal(discard.hidden, false);
  assert.ok(document.activeElement === keep, 'the retry confirmation focuses the safe choice');
});

test('a released batch stays out of cleared History after a capacity increase and reload, and removes immediately', async t => {
  installDom(t);
  const records = new Map();
  const storage = {
    async read() { return [...records.values()].map(record => structuredClone(record)); },
    async write(record) { records.set(record.id, structuredClone(record)); },
    async delete(id) { records.delete(id); },
  };
  const history = new Map();
  let saves = 0;
  function setup(run) {
    const queue = new ImageJobQueue({storage, ownerId: 'owner', run, clock: null,
      onChange({type, job}) {
        if (job) saver.update(job, {recover: type === 'recovered'});
      },
    });
    const saver = createImageJobHistorySaver({
      getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
      async save(job, {indices}) {
        saves++;
        if (indices.length) history.set(job.resultId, indices);
        return {confirmedImageIndices: history.get(job.resultId) ?? []};
      },
    });
    return {queue, saver};
  }
  async function waitFor(predicate) {
    for (let attempt = 0; attempt < 100 && !predicate(); attempt++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(predicate());
  }

  const source = setup(() => ({images: [{blob: new Blob(['original'])}]}));
  const {id, resultId} = source.queue.enqueue({resourceId: 'resource', options: {n: 1}});
  await waitFor(() => records.get(id)?.frames[0].confirmed && records.get(id).frames[0].image === null);
  assert.deepEqual(history.get(resultId), [0]);
  history.delete(resultId);
  await source.saver.update(source.queue.get(id), {capacityRaised: true});

  const reloaded = setup(() => assert.fail('Reload must not dispatch.'));
  await reloaded.queue.restore();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saves, 1);
  assert.equal(history.has(resultId), false);
  assert.deepEqual(records.get(id).frames.map(frame => [frame.confirmed, frame.image]), [[true, null]]);

  assert.equal(reloaded.queue.remove(id), true);
  await waitFor(() => !reloaded.queue.get(id) && !records.has(id));
});

test('remove confirmation focuses Keep and removal moves focus to the next card or drawer', t => {
  installDom(t);
  const list = new TestElement();
  const drawer = new TestElement();
  const generate = Object.assign(new TestElement(), {tagName: 'button', disabled: false});
  const knownJobs = new Map();
  let view;
  const viewOptions = {
    plate: new TestElement(), container: list,
    focusAnchor: () => generate.disabled ? drawer : generate,
    cancel() {}, retry() {}, remove(id) {
      view.update({...knownJobs.get(id), removing: true});
      document.activeElement = new TestElement();
      view.remove(id);
    },
    elapsed: () => 0,
  };
  view = mountImageJobView(viewOptions);
  const first = {
    id: 'first-remove', snapshot: {context: {seed: 'A'}, model: 'image-model'},
    status: 'partial', hasUnsavedFrames: true,
    frames: [{index: 0, status: 'completed'}], progress: null,
  };
  const second = {
    id: 'second-remove', snapshot: {context: {seed: 'B'}, model: 'image-model'},
    status: 'running', startedAt: Date.now(), frames: [{index: 0, status: 'running'}], progress: null,
  };
  knownJobs.set(first.id, first);
  knownJobs.set(second.id, second);
  view.update(first);
  view.update(second);

  const firstActions = byClass(list.children[0], 'image-job-actions');
  const [, , removeFirst, discardFirst, keepFirst] = firstActions.children;
  click(removeFirst);
  assert.ok(document.activeElement === keepFirst, 'focus starts on the first safe choice');
  click(discardFirst);
  assert.equal(list.children.length, 1);
  const nextActions = byClass(list.children[0], 'image-job-actions');
  assert.ok(document.activeElement === nextActions.children[0], 'focus moves to the next job action');

  const finalJob = {...second, status: 'partial', hasUnsavedFrames: true, frames: [{index: 0, status: 'completed'}]};
  knownJobs.set(second.id, finalJob);
  view.update(finalJob);
  const lastActions = byClass(list.children[0], 'image-job-actions');
  const [, , removeLast, discardLast, keepLast] = lastActions.children;
  click(removeLast);
  assert.ok(document.activeElement === keepLast, 'focus moves to the last safe choice');
  generate.disabled = true;
  click(discardLast);
  assert.equal(list.children.length, 0);
  assert.ok(document.activeElement === drawer, 'focus falls back to the drawer');
});

test('retry rejection preserves partial count and frame reason', async t => {
  installDom(t);
  t.after(() => setLanguage('zh'));
  const list = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container: list,
    cancel() {}, retry: async () => { throw new Error('接口返回 HTTP 500。'); },
    remove() {}, elapsed: () => 0,
  });
  const job = {
    id: 'partial-retry-error',
    snapshot: {context: {seed: 'ABCD'}, model: 'image-model'},
    status: 'partial',
    frames: [
      {index: 0, status: 'completed'},
      {index: 1, status: 'failed', errorCode: 'missing-image'},
    ],
    progress: null,
  };

  view.update(job);
  const row = list.children[0];
  const retry = byClass(row, 'image-job-actions').children[1];
  await click(retry);
  assert.equal(byClass(row, 'image-job-detail').textContent, '1/2 张完成。第 2 张未返回图片');

  setLanguage('en');
  view.refreshLanguage();
  assert.equal(byClass(row, 'image-job-detail').textContent, 'Completed 1 of 2 images. Image 2 was not returned.');
  setLanguage('zh');
});

test('a waiting tile takes the shape that was asked for, a square when the model chooses, and offers pills', t => {
  installDom(t);
  const list = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), container: list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
  });
  const job = (id, options, status = 'running') => ({
    id, snapshot: {context: {seed: '1234'}, model: 'gpt-image-2', options},
    status, startedAt: status === 'running' ? Date.now() : null, frames: [{status}], progress: null,
  });
  view.update(job('tall', {size: '1024x1536'}));
  view.update(job('wide', {aspectRatio: '16:9'}, 'queued'));
  view.update(job('default', {}));
  view.update(job('failed', {size: '1536x1024'}, 'failed'));
  const ratio = index => Number(list.children[index].style.values.get('--job-aspect-ratio'));
  assert.equal(ratio(0), 1024 / 1536);
  assert.equal(ratio(1), 16 / 9);
  assert.equal(ratio(2), 1);
  assert.equal(ratio(3), 1536 / 1024);
  for (const row of list.children) {
    const buttons = byClass(row, 'image-job-actions').children.filter(child => child.tagName === 'button');
    assert.equal(buttons.length, 5);
    assert.ok(buttons.every(button => button.className === 'pill sm'));
  }
});
