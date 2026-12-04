import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createDriveRenewal} from './drive-renewal.mjs';

const minute = 60_000;
const hour = 60 * minute;

class FakeTimers {
  now = 1_000_000;
  nextId = 1;
  tasks = new Map();

  setTimeout = (callback, delay) => {
    const id = this.nextId++;
    this.tasks.set(id, {callback, expires: this.now + delay});
    return id;
  };

  clearTimeout = id => this.tasks.delete(id);

  advance(milliseconds) {
    const target = this.now + milliseconds;
    for (;;) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.expires <= target)
        .sort((left, right) => left[1].expires - right[1].expires)[0];
      if (!next) break;
      const [id, task] = next;
      this.tasks.delete(id);
      this.now = task.expires;
      task.callback();
    }
    this.now = target;
  }
}

class FakeDocument {
  visibilityState = 'visible';
  listeners = new Map();

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type, properties = {}) {
    const event = {type, ...properties};
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  listenerCount(type) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function createFixture(options = {}) {
  const timers = new FakeTimers();
  const document = new FakeDocument();
  const authorization = {token: 'old-token', expires: timers.now + hour};
  const requests = [];
  const waiting = [];
  const expired = [];
  const tokenIdleListeners = new Set();
  let tokenRequestBusy = Boolean(options.tokenRequestBusy);
  let requestIndex = 0;

  const renewal = createDriveRenewal({
    requestToken(requestOptions, auth) {
      requests.push({requestOptions, auth});
      const index = requestIndex++;
      return options.requestToken
        ? options.requestToken(index, requestOptions, auth, timers)
        : Promise.resolve({token: `new-token-${index}`, expires: timers.now + hour});
    },
    onRenewed: options.onRenewed ?? ((result, auth) => {
      auth.token = result.token;
      auth.expires = result.expires;
    }),
    onWaiting: options.onWaiting ?? ((_auth, state) => waiting.push(state.reason)),
    onExpired: options.onExpired ?? ((_auth, state) => expired.push(state.reason)),
    isEnabled: options.isEnabled,
    isConnected: options.isConnected,
    isManualSignIn: options.isManualSignIn,
    shouldHandleGesture: options.shouldHandleGesture,
    canRequest: auth => !tokenRequestBusy && (options.canRequest?.(auth) ?? true),
    isTokenRequestBusy: options.isTokenRequestBusy ?? (() => tokenRequestBusy),
    onManualAuthorizationIdle: options.onManualAuthorizationIdle ?? (listener => {
      tokenIdleListeners.add(listener);
      return () => tokenIdleListeners.delete(listener);
    }),
    prepare: options.prepare,
    requestTimeout: options.requestTimeout,
    now: () => timers.now,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    document,
  });

  return {
    authorization,
    document,
    expired,
    requests,
    renewal,
    timers,
    waiting,
    setTokenRequestBusy(busy) {
      tokenRequestBusy = busy;
      if (!busy) {
        for (const listener of [...tokenIdleListeners]) listener();
      }
    },
    tokenIdleListeners,
  };
}

async function flushPromises() {
  for (let count = 0; count < 6; count++) await Promise.resolve();
}

function blockedPopup() {
  return Object.assign(new Error('popup blocked'), {code: 'popup_failed_to_open'});
}

test('disabled renewal never requests a token and leaves expiry behavior to caller', () => {
  const fixture = createFixture({isEnabled: () => false});

  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(hour);

  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.expired.length, 0);
});

test('renewal requests a token five minutes before expiry and re-arms after installing it', async () => {
  const fixture = createFixture();
  fixture.renewal.arm(fixture.authorization);

  fixture.timers.advance(55 * minute - 1);
  assert.equal(fixture.requests.length, 0);
  fixture.timers.advance(1);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].requestOptions.prompt, '');
  assert.ok(fixture.requests[0].requestOptions.signal instanceof AbortSignal);
  assert.equal(fixture.requests[0].requestOptions.signal.aborted, false);
  assert.ok(fixture.requests[0].auth === fixture.authorization);
  await flushPromises();

  assert.equal(fixture.authorization.token, 'new-token-0');
  assert.equal(fixture.renewal.isInFlight, false);
  assert.equal(fixture.expired.length, 0);
  assert.equal(fixture.timers.tasks.size, 1);
});

test('popup failure waits without expiring and mouse pointerdown renews synchronously', async () => {
  const fixture = createFixture({requestToken: index => index === 0
    ? Promise.reject(blockedPopup())
    : Promise.resolve({token: 'renewed', expires: fixture.timers.now + hour})});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();

  assert.equal(fixture.renewal.isWaiting, true);
  assert.deepEqual(fixture.waiting, ['popup-blocked']);
  assert.equal(fixture.expired.length, 0);

  fixture.document.dispatch('pointerdown', {pointerType: 'mouse'});
  assert.equal(fixture.requests.length, 2);
  await flushPromises();

  assert.equal(fixture.authorization.token, 'renewed');
  assert.equal(fixture.renewal.isWaiting, false);
  assert.equal(fixture.document.listenerCount('pointerdown'), 0);
});

test('touch pointerdown is ignored and pointerup renews in the activation event', async () => {
  const fixture = createFixture({requestToken: index => index === 0
    ? Promise.reject(blockedPopup())
    : Promise.resolve({token: 'renewed', expires: fixture.timers.now + hour})});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();

  fixture.document.dispatch('pointerdown', {pointerType: 'touch'});
  assert.equal(fixture.requests.length, 1);
  fixture.document.dispatch('pointerup', {pointerType: 'touch'});
  assert.equal(fixture.requests.length, 2);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'renewed');
});

test('a blocked popup gets one visibility retry when the tab becomes visible', async () => {
  const fixture = createFixture({requestToken: index => index === 0
    ? Promise.reject(blockedPopup())
    : Promise.resolve({token: 'renewed', expires: fixture.timers.now + hour})});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();

  fixture.document.visibilityState = 'hidden';
  fixture.document.dispatch('visibilitychange');
  assert.equal(fixture.requests.length, 1);
  fixture.document.visibilityState = 'visible';
  fixture.document.dispatch('visibilitychange');
  assert.equal(fixture.requests.length, 2);
  await flushPromises();

  assert.equal(fixture.authorization.token, 'renewed');
  assert.equal(fixture.expired.length, 0);
});

test('timer deferred in a hidden tab renews automatically on visibility return', async () => {
  const fixture = createFixture();
  fixture.document.visibilityState = 'hidden';
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);

  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.renewal.isWaiting, true);
  fixture.document.visibilityState = 'visible';
  fixture.document.dispatch('visibilitychange');
  assert.equal(fixture.requests.length, 1);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'new-token-0');
});

test('expired restored session waits for first gesture and ignores visibility-only retries', async () => {
  const fixture = createFixture();
  fixture.authorization.expires = fixture.timers.now - 1;
  fixture.document.visibilityState = 'hidden';
  fixture.renewal.arm(fixture.authorization, {expired: true});

  assert.equal(fixture.renewal.isWaiting, true);
  assert.deepEqual(fixture.waiting, ['expired-session']);
  fixture.document.visibilityState = 'visible';
  fixture.document.dispatch('visibilitychange');
  assert.equal(fixture.requests.length, 0);

  fixture.document.dispatch('pointerdown');
  assert.equal(fixture.requests.length, 1);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'new-token-0');
  assert.equal(fixture.expired.length, 0);
});

test('generic renewal failure gets one gesture attempt, then expires without loops', async () => {
  const fixture = createFixture({requestToken: () => Promise.reject(new Error('network failure'))});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();
  assert.equal(fixture.renewal.isWaiting, true);

  fixture.document.dispatch('keydown', {key: 'Enter'});
  assert.equal(fixture.requests.length, 2);
  await flushPromises();
  assert.equal(fixture.expired.length, 1);
  assert.equal(fixture.renewal.isWaiting, false);

  fixture.document.dispatch('keydown', {key: 'Enter'});
  fixture.timers.advance(hour);
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.expired.length, 1);
});

test('escape and repeated keydowns do not consume the gesture retry', async () => {
  const fixture = createFixture({requestToken: index => index === 0
    ? Promise.reject(blockedPopup())
    : Promise.resolve({token: 'renewed', expires: fixture.timers.now + hour})});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();

  fixture.document.dispatch('keydown', {key: 'Escape'});
  fixture.document.dispatch('keydown', {key: 'Enter', repeat: true});
  assert.equal(fixture.requests.length, 1);
  fixture.document.dispatch('keydown', {key: 'Enter'});
  assert.equal(fixture.requests.length, 2);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'renewed');
});

test('cancel removes waiting listeners and invalidates a pending request', async () => {
  let resolveRequest;
  const fixture = createFixture({requestToken: index => index === 0
    ? Promise.reject(blockedPopup())
    : new Promise(resolve => { resolveRequest = resolve; })});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();
  fixture.document.dispatch('pointerdown', {pointerType: 'mouse'});
  assert.equal(fixture.renewal.isInFlight, true);
  assert.equal(fixture.requests[1].requestOptions.signal.aborted, false);
  assert.equal(fixture.document.listenerCount('pointerdown'), 0);

  fixture.renewal.cancel();
  assert.equal(fixture.requests[1].requestOptions.signal.aborted, true);
  assert.equal(fixture.renewal.isInFlight, false);
  resolveRequest({token: 'stale-token', expires: fixture.timers.now + hour});
  await flushPromises();

  assert.equal(fixture.authorization.token, 'old-token');
  assert.equal(fixture.document.listenerCount('pointerdown'), 0);
  assert.equal(fixture.document.listenerCount('pointerup'), 0);
  assert.equal(fixture.document.listenerCount('keydown'), 0);
  assert.equal(fixture.document.listenerCount('visibilitychange'), 0);
});

test('a gesture waits for GIS preload instead of spending activation or retry budget', async () => {
  let ready = false;
  let resolvePreparation;
  let preparationCount = 0;
  const fixture = createFixture({
    canRequest: () => ready,
    prepare: () => {
      preparationCount++;
      return new Promise(resolve => { resolvePreparation = resolve; });
    },
  });
  fixture.authorization.expires = fixture.timers.now - 1;
  fixture.renewal.arm(fixture.authorization, {expired: true});
  assert.equal(preparationCount, 1);
  fixture.document.dispatch('pointerdown');
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.document.listenerCount('pointerdown'), 1);

  ready = true;
  resolvePreparation();
  await flushPromises();
  fixture.document.dispatch('pointerdown');
  assert.equal(fixture.requests.length, 1);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'new-token-0');
});

test('preparation completion waits while the token request gate remains closed', async () => {
  let prepareCalls = 0;
  const fixture = createFixture({
    canRequest: () => false,
    prepare: () => {
      prepareCalls++;
      return Promise.resolve();
    },
  });
  fixture.authorization.expires = fixture.timers.now - 1;
  fixture.renewal.arm(fixture.authorization, {expired: true});
  await flushPromises();

  assert.equal(prepareCalls, 1);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.document.listenerCount('pointerdown'), 1);
});

test('a waiting automatic renewal reloads GIS and resumes after preparation succeeds', async () => {
  let ready = false;
  let prepareCalls = 0;
  let finishPreparation;
  const fixture = createFixture({
    canRequest: () => ready,
    prepare: () => {
      prepareCalls++;
      if (prepareCalls === 1) return Promise.reject(new Error('initial preload failed'));
      return new Promise(resolve => { finishPreparation = resolve; });
    },
  });
  fixture.renewal.arm(fixture.authorization);
  await flushPromises();

  fixture.timers.advance(55 * minute);
  assert.equal(fixture.renewal.isWaiting, true);
  assert.equal(prepareCalls, 2);
  assert.equal(fixture.requests.length, 0);

  ready = true;
  finishPreparation();
  await flushPromises();
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.authorization.token, 'new-token-0');
});

test('automatic renewal defers during another Google authorization and retries when idle', async () => {
  const fixture = createFixture({tokenRequestBusy: true});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);

  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.renewal.isWaiting, true);
  assert.equal(fixture.tokenIdleListeners.size, 1);

  fixture.setTokenRequestBusy(false);
  assert.equal(fixture.requests.length, 1);
  await flushPromises();

  assert.equal(fixture.authorization.token, 'new-token-0');
  assert.equal(fixture.tokenIdleListeners.size, 0);
});

test('preempted automatic renewal waits for manual authorization, then retries once', async () => {
  let rejectRenewal;
  const fixture = createFixture({requestToken: index => index === 0
    ? new Promise((_resolve, reject) => { rejectRenewal = reject; })
    : Promise.resolve({token: 'renewed', expires: fixture.timers.now + hour})});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  assert.equal(fixture.requests.length, 1);

  fixture.setTokenRequestBusy(true);
  rejectRenewal(Object.assign(new Error('preempted by manual authorization'), {
    code: 'google_token_preempted',
  }));
  await flushPromises();
  assert.equal(fixture.renewal.isWaiting, true);
  assert.equal(fixture.expired.length, 0);
  assert.equal(fixture.requests.length, 1);

  fixture.setTokenRequestBusy(false);
  assert.equal(fixture.requests.length, 2);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'renewed');
});

test('a missing GIS callback times out, releases its request slot and permits gesture retry', async () => {
  const fixture = createFixture({requestToken: (index, _options, _auth, timers) => index === 0
    ? new Promise(() => {})
    : Promise.resolve({token: 'renewed', expires: timers.now + hour})});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  const firstSignal = fixture.requests[0].requestOptions.signal;
  assert.equal(fixture.renewal.isInFlight, true);

  fixture.timers.advance(2 * minute);
  assert.equal(firstSignal.aborted, true);
  assert.equal(fixture.renewal.isInFlight, false);
  assert.equal(fixture.renewal.isWaiting, true);
  assert.equal(fixture.expired.length, 0);

  fixture.document.dispatch('pointerdown', {pointerType: 'mouse'});
  assert.equal(fixture.requests.length, 2);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'renewed');
});

test('validation failure waits for one gesture retry before expiring', async () => {
  const fixture = createFixture({onRenewed: () => false});
  fixture.renewal.arm(fixture.authorization);
  fixture.timers.advance(55 * minute);
  await flushPromises();

  assert.equal(fixture.expired.length, 0);
  assert.equal(fixture.renewal.isWaiting, true);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.authorization.token, 'old-token');

  fixture.document.dispatch('pointerdown', {pointerType: 'mouse'});
  assert.equal(fixture.requests.length, 2);
  await flushPromises();
  assert.equal(fixture.expired.length, 1);
  assert.equal(fixture.authorization.token, 'old-token');
});

test('a delayed hidden-tab timer can renew on the first visibility event', async () => {
  const fixture = createFixture();
  fixture.renewal.arm(fixture.authorization);
  fixture.document.visibilityState = 'hidden';
  fixture.document.dispatch('visibilitychange');

  fixture.timers.now += 55 * minute;
  fixture.document.visibilityState = 'visible';
  fixture.document.dispatch('visibilitychange');

  assert.equal(fixture.requests.length, 1);
  await flushPromises();
  assert.equal(fixture.authorization.token, 'new-token-0');
});
