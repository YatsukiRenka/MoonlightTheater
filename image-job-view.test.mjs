import assert from 'node:assert/strict';
import test from 'node:test';
import {setLanguage, t as translate} from './i18n.mjs';
import {formatImageJobElapsed, imageJobProgress, mountImageJobView} from './image-job-view.mjs';
import {ImageJobQueue} from './image-jobs.mjs';
import {createImageJobHistorySaver} from './images.mjs';

class TestElement {
  children = [];
  dataset = {};
  classList = {toggle() {}};
  style = {setProperty() {}, removeProperty() {}};
  attributes = new Map();
  hidden = false;
  textContent = '';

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
  addEventListener() {}
  focus() { document.activeElement = this; }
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
  const values = {
    document: {hidden: true, activeElement: null,
      createElement: tag => Object.assign(new TestElement(), {tagName: tag}), addEventListener() {}},
    IntersectionObserver: class { observe() {} },
  };
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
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

test('keeps one job status visible through start and shows localized failure reason under header', t => {
  installDom(t);
  const list = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0, onWaiting() {},
  });
  const job = {
    id: 'status-job',
    snapshot: {context: {seed: '1234'}, model: 'gpt-image-2'},
    status: 'queued', frames: [{status: 'queued'}, {status: 'queued'}], progress: null,
  };

  view.update(job);
  const row = list.children[0];
  const header = row.children[0];
  const status = header.children.find(child => child.className === 'image-job-status');
  const actions = header.children.find(child => child.className === 'image-job-actions');
  const visibleActions = () => actions.children.filter(button => !button.hidden).map(button => button.textContent);
  assert.equal(status.textContent, '排队中');
  view.warn('status-job', '请先完成 Google 授权。');
  assert.equal(row.children.find(child => child.className === 'note' && child.hidden === false).textContent,
    '请先完成 Google 授权。');

  const running = {...job, status: 'running', startedAt: Date.now()};
  view.update(running);
  view.warn('status-job', '');
  assert.equal(status.textContent, '生成中');
  assert.equal(header.children.filter(child => child.className === 'image-job-status').length, 1);
  assert.deepEqual(visibleActions(), ['取消']);
  assert.equal(row.children.find(child => child.className === 'image-job-progress').hidden, true);
  assert.equal(row.attributes.has('aria-busy'), false);

  const reason = '接口返回 HTTP 500。';
  view.update({...running, status: 'failed', error: new Error(reason), frames: [{status: 'failed'}, {status: 'failed'}]});
  const detail = row.children[1];
  assert.equal(status.textContent, '失败');
  assert.equal(row.attributes.has('aria-busy'), false);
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
  const view = mountImageJobView({plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0, onWaiting() {}});
  const reason = '已达到接口速率限制或配额，请稍后再试。';
  setLanguage('en');
  view.update({id: 'upstream-failure', snapshot: {context: {seed: 'S'}, model: 'image-model'},
    status: 'failed', result: {warningStatus: 429}, error: translate(reason), frames: [{status: 'failed'}]});
  const detail = list.children[0].children[1];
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
    plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0, onWaiting() {},
  });
  const job = {id: 'paused-job', snapshot: {context: {seed: '1234'}, model: 'image-model'},
    status: 'queued', frames: [{status: 'queued'}], progress: null};
  let translated = 'Authorize Google first.';
  view.update(job);
  view.warn(job.id, () => translated);
  const warning = list.children[0].children.find(child => child.className === 'note' && !child.hidden);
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
    plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() {
      retries++;
      if (retries === 1) return new Promise(resolve => { resolveRetry = resolve; });
      return Promise.resolve();
    }, confirmEndpointChange() { confirmations++; },
    remove() {}, elapsed: () => 0, onWaiting() {},
  });
  const job = {
    id: 'endpoint-job', snapshot: {context: {seed: 'ABCD'}, model: 'image-model'},
    status: 'interrupted', frames: [{status: 'interrupted'}], progress: null,
  };

  view.update(job);
  const row = list.children[0];
  const actions = row.children[0].children.find(child => child.className === 'image-job-actions');
  const retry = actions.children[1];
  assert.equal(retry.textContent, '重试');
  const retryTask = retry.onclick();
  assert.equal(retry.disabled, true);
  resolveRetry();
  await retryTask;
  assert.equal(retry.disabled, false);
  assert.equal(retries, 1);

  assert.equal(view.requireEndpointConfirmation('endpoint-job'), true);
  assert.equal(retry.textContent, '确认使用当前接口');
  assert.equal(row.children[1].textContent, '目标接口已更改。确认使用当前接口重试？');
  await retry.onclick();
  assert.equal(confirmations, 1);

  view.clearEndpointConfirmation('endpoint-job');
  assert.equal(retry.textContent, '重试');
  assert.equal(row.children[1].hidden, true);

  for (const status of ['cancelled', 'failed']) {
    view.update({...job, status});
    assert.equal(view.requireEndpointConfirmation('endpoint-job'), true);
    await retry.onclick();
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

  const warning = row.children[3];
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
    plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry(id) { retried.push(id); }, remove(id) { removed.push(id); },
    elapsed: () => 0, onWaiting() {},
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
  const status = row.children[0].children.find(child => child.className === 'image-job-status');
  const actions = row.children[0].children.find(child => child.className === 'image-job-actions');
  const [cancel, retry, remove, discard, keep, notice] = actions.children;
  assert.equal(status.textContent, '部分完成');
  assert.equal(row.children[1].textContent, '1/2 张完成。第 2 张未返回图片');
  assert.equal(retry.hidden, false);
  assert.equal(remove.hidden, false);
  assert.equal(notice.hidden, true);
  assert.equal(view.requireEndpointConfirmation(job.id), true);
  assert.match(row.children[1].textContent, /1\/2 张完成。第 2 张未返回图片/);
  assert.match(row.children[1].textContent, /目标接口已更改/);
  view.clearEndpointConfirmation(job.id);

  retry.onclick();
  assert.deepEqual(retried, ['partial-job']);
  remove.onclick();
  assert.deepEqual(removed, []);
  assert.equal(remove.hidden, true);
  assert.equal(discard.hidden, false);
  assert.equal(keep.hidden, false);
  assert.equal(notice.textContent, '未保存的原图将被丢弃。');
  assert.equal(notice.hidden, false);

  setLanguage('en');
  view.refreshLanguage();
  assert.equal(status.textContent, 'Partially complete');
  assert.equal(row.children[1].textContent, 'Completed 1 of 2 images. Image 2 was not returned.');
  assert.equal(translate('{done}/{total} 张完成', {done: 1, total: 1}, 'en'), 'Completed 1 of 1 image');

  setLanguage('ja');
  view.refreshLanguage();
  assert.equal(status.textContent, '一部完了');
  assert.equal(row.children[1].textContent, '2枚中1枚完了。画像2枚目が返されませんでした。');
  setLanguage('zh');
  view.refreshLanguage();
  assert.equal(row.children[1].textContent, '1/2 张完成。第 2 张未返回图片');

  keep.onclick();
  assert.equal(remove.hidden, false);
  assert.equal(discard.hidden, true);
  assert.equal(notice.hidden, true);
  remove.onclick();
  discard.onclick();
  assert.deepEqual(removed, ['partial-job']);
  assert.equal(cancel.hidden, true);
});

test('cleared History loses its confirmation after an unsuccessful save and the partial job asks before Remove', async t => {
  installDom(t);
  setLanguage('zh');
  const list = new TestElement();
  const removed = [];
  const view = mountImageJobView({plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() {}, remove(id) { removed.push(id); }, elapsed: () => 0, onWaiting() {}});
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
  const actions = list.children[0].children[0].children.find(child => child.className === 'image-job-actions');
  const [, , remove, discard, keep, notice] = actions.children;
  remove.onclick();
  assert.deepEqual(removed, []);
  assert.equal(notice.textContent, '未保存的原图将被丢弃。');
  assert.equal(notice.hidden, false);
  assert.equal(discard.hidden, false);
  assert.equal(document.activeElement, keep);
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
    const queue = new ImageJobQueue({storage, ownerId: 'owner', run,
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

  const list = new TestElement();
  const view = mountImageJobView({plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() {}, remove: id => reloaded.queue.remove(id), elapsed: () => 0, onWaiting() {},
  });
  view.update(reloaded.queue.get(id));
  const actions = list.children[0].children[0].children.find(child => child.className === 'image-job-actions');
  const [, , remove, discard, , notice] = actions.children;
  remove.onclick();
  assert.equal(discard.hidden, true);
  assert.equal(notice.hidden, true);
  await waitFor(() => !reloaded.queue.get(id) && !records.has(id));
});

test('remove confirmation focuses Keep and removal moves focus to the next row or queue heading', t => {
  installDom(t);
  const list = new TestElement();
  const section = new TestElement();
  const queueHeading = Object.assign(new TestElement(), {tagName: 'h3'});
  section.append(queueHeading);
  const generate = Object.assign(new TestElement(), {tagName: 'button', disabled: false});
  const knownJobs = new Map();
  let view;
  const viewOptions = {
    plate: new TestElement(), section, list,
    focusAnchor: () => generate.disabled ? queueHeading : generate,
    cancel() {}, retry() {}, remove(id) {
      view.update({...knownJobs.get(id), removing: true});
      document.activeElement = new TestElement();
      view.remove(id);
    },
    elapsed: () => 0, onWaiting() {},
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

  const firstActions = list.children[0].children[0].children.find(child => child.className === 'image-job-actions');
  const [, , removeFirst, discardFirst, keepFirst] = firstActions.children;
  removeFirst.onclick();
  assert.equal(document.activeElement, keepFirst);
  discardFirst.onclick();
  assert.equal(list.children.length, 1);
  const nextActions = list.children[0].children[0].children.find(child => child.className === 'image-job-actions');
  assert.equal(document.activeElement, nextActions.children[0]);

  const finalJob = {...second, status: 'partial', hasUnsavedFrames: true, frames: [{index: 0, status: 'completed'}]};
  knownJobs.set(second.id, finalJob);
  view.update(finalJob);
  const lastActions = list.children[0].children[0].children.find(child => child.className === 'image-job-actions');
  const [, , removeLast, discardLast, keepLast] = lastActions.children;
  removeLast.onclick();
  assert.equal(document.activeElement, keepLast);
  generate.disabled = true;
  discardLast.onclick();
  assert.equal(list.children.length, 0);
  assert.equal(document.activeElement, queueHeading);
  assert.equal(section.hidden, false);
});

test('retry rejection preserves partial count and frame reason', async t => {
  installDom(t);
  t.after(() => setLanguage('zh'));
  const list = new TestElement();
  const view = mountImageJobView({
    plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry: async () => { throw new Error('接口返回 HTTP 500。'); },
    remove() {}, elapsed: () => 0, onWaiting() {},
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
  const retry = row.children[0].children.find(child => child.className === 'image-job-actions').children[1];
  await retry.onclick();
  assert.equal(row.children[1].textContent, '1/2 张完成。第 2 张未返回图片');

  setLanguage('en');
  view.refreshLanguage();
  assert.equal(row.children[1].textContent, 'Completed 1 of 2 images. Image 2 was not returned.');
  setLanguage('zh');
});
