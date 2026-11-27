import assert from 'node:assert/strict';
import test from 'node:test';
import {formatImageJobElapsed, imageJobProgress, mountImageJobView} from './image-job-view.mjs';

class TestElement {
  children = [];
  dataset = {};
  classList = {toggle() {}};
  style = {setProperty() {}, removeProperty() {}};
  attributes = new Map();
  hidden = false;
  textContent = '';

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
}

function installDom(t) {
  const values = {
    document: {hidden: true, createElement: () => new TestElement(), addEventListener() {}},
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

test('changes retry into row-local confirmation whenever a retryable endpoint changes', t => {
  installDom(t);
  const list = new TestElement();
  let retries = 0;
  let confirmations = 0;
  const view = mountImageJobView({
    plate: new TestElement(), section: new TestElement(), list,
    cancel() {}, retry() { retries++; }, confirmEndpointChange() { confirmations++; },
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
  view.update({...job, retryPending: true});
  assert.equal(retry.disabled, true);
  view.update(job);
  assert.equal(retry.disabled, false);
  retry.onclick();
  assert.equal(retries, 1);

  assert.equal(view.requireEndpointConfirmation('endpoint-job'), true);
  assert.equal(retry.textContent, '确认使用当前接口');
  assert.equal(row.children[1].textContent, '目标接口已更改。确认使用当前接口重试？');
  retry.onclick();
  assert.equal(confirmations, 1);

  view.clearEndpointConfirmation('endpoint-job');
  assert.equal(retry.textContent, '重试');
  assert.equal(row.children[1].hidden, true);

  for (const status of ['cancelled', 'failed']) {
    view.update({...job, status});
    assert.equal(view.requireEndpointConfirmation('endpoint-job'), true);
    retry.onclick();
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
