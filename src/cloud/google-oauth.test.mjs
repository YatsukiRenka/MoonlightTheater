import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  canRequestGoogleToken, isGoogleTokenRequestBusy, loadGoogleOAuth, onGoogleTokenIdle,
  requestGoogleToken, validGoogleClientId,
} from './google-oauth.mjs';

function overrideGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

test('Google Identity Services loader uses exact URL, retries blocked loads, and resolves after activation', async t => {
  const scripts = [];
  const document = {
    createElement(name) {
      assert.equal(name, 'script');
      return {remove() { this.removed = true; }};
    },
    head: {append(script) { scripts.push(script); }},
  };
  const oauth = {};
  overrideGlobal(t, 'document', document);
  overrideGlobal(t, 'google', undefined);

  assert.equal(canRequestGoogleToken(), false);
  const blocked = loadGoogleOAuth();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, 'https://accounts.google.com/gsi/client');
  assert.equal(scripts[0].async, true);
  scripts[0].onerror();
  await assert.rejects(blocked, {message: '无法加载 Google 登录，请检查网络后重试。'});
  assert.equal(scripts[0].removed, true);

  const retry = loadGoogleOAuth();
  assert.equal(scripts.length, 2);
  globalThis.google = {accounts: {oauth2: oauth}};
  scripts[1].onload();
  assert.equal(await retry, oauth);
  assert.equal(canRequestGoogleToken(), true);
});

test('Google OAuth client IDs require a Web application suffix', () => {
  assert.equal(validGoogleClientId('client.apps.googleusercontent.com'), true);
  assert.equal(validGoogleClientId('not a client ID'), false);
  assert.equal(validGoogleClientId('client.example.com'), false);
  assert.equal(validGoogleClientId(null), false);
});

test('Google token helper requests only supplied scope without extending grants', async t => {
  let request;
  const oauth = {
    initTokenClient(options) {
      request = options;
      return {requestAccessToken: options => {
        assert.deepEqual(options, {prompt: 'select_account'});
        request.callback({access_token: 'page-memory-token', expires_in: 60});
      }};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});

  const startedAt = Date.now();
  const authorization = await requestGoogleToken('client.apps.googleusercontent.com',
    'https://www.googleapis.com/auth/drive.appdata', 'Drive permission was not granted.');

  assert.equal(request.client_id, 'client.apps.googleusercontent.com');
  assert.equal(request.scope, 'https://www.googleapis.com/auth/drive.appdata');
  assert.equal(request.include_granted_scopes, false);
  assert.equal(authorization.token, 'page-memory-token');
  assert.ok(authorization.expires >= startedAt + 60_000);
});

test('Google token helper forwards a prompt override to the token request', async t => {
  let requestedPrompt;
  const oauth = {
    initTokenClient(options) {
      return {requestAccessToken: ({prompt}) => {
        requestedPrompt = prompt;
        options.callback({access_token: 'page-memory-token', expires_in: 60});
      }};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});

  await requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {prompt: ''});

  assert.equal(requestedPrompt, '');
});

test('Google token helper rejects missing token or permission', async t => {
  const oauth = {
    initTokenClient(options) {
      return {requestAccessToken: () => options.callback({access_token: '', expires_in: 60})};
    },
    hasGrantedAllScopes: () => false,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});

  await assert.rejects(requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.'),
    {message: 'Permission denied.'});
});

test('Google token helper rejects malformed GIS responses and scope-check failures', async t => {
  let callback;
  let scopeCheck = () => true;
  const oauth = {
    initTokenClient(options) {
      callback = options.callback;
      return {requestAccessToken() {}};
    },
    hasGrantedAllScopes: (...args) => scopeCheck(...args),
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});

  const missingResponse = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.');
  callback(undefined);
  await assert.rejects(missingResponse, {message: 'Permission denied.'});

  scopeCheck = () => { throw new Error('scope check failed'); };
  const failedScopeCheck = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.');
  callback({access_token: 'page-memory-token', expires_in: 60});
  await assert.rejects(failedScopeCheck, {message: 'Permission denied.'});
});

test('Google token helper preserves popup failure code for renewal retry handling', async t => {
  const oauth = {
    initTokenClient(options) {
      return {requestAccessToken() { options.error_callback({type: 'popup_failed_to_open'}); }};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});

  await assert.rejects(
    requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.'),
    error => error.code === 'popup_failed_to_open',
  );
});

test('shared Google token client allows one request and notifies removable idle listeners', async t => {
  let callback;
  let requestCount = 0;
  const oauth = {
    initTokenClient(options) {
      callback = options.callback;
      return {requestAccessToken() { requestCount++; }};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});
  const controller = new AbortController();
  t.after(() => controller.abort());

  assert.equal(canRequestGoogleToken(), true);
  const authorization = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {
    signal: controller.signal,
  });
  assert.equal(canRequestGoogleToken(), false);
  assert.equal(isGoogleTokenRequestBusy(), true);

  let idleCalls = 0;
  let removedListenerCalls = 0;
  onGoogleTokenIdle(() => idleCalls++);
  const remove = onGoogleTokenIdle(() => removedListenerCalls++);
  remove();

  await assert.rejects(
    requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.'),
    error => error.code === 'google_token_busy',
  );
  assert.equal(requestCount, 1);

  callback({access_token: 'page-memory-token', expires_in: 60});
  await authorization;
  assert.equal(idleCalls, 1);
  assert.equal(removedListenerCalls, 0);
  assert.equal(isGoogleTokenRequestBusy(), false);
  assert.equal(canRequestGoogleToken(), true);
});

test('manual Google authorization retires renewal and ignores its late callback', async t => {
  const callbacks = [];
  let requestCount = 0;
  let scopeChecks = 0;
  const oauth = {
    initTokenClient(options) {
      callbacks.push(options.callback);
      return {requestAccessToken() { requestCount++; }};
    },
    hasGrantedAllScopes() {
      scopeChecks++;
      return true;
    },
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});
  const controller = new AbortController();
  t.after(() => controller.abort());
  const manualController = new AbortController();
  t.after(() => manualController.abort());

  const renewal = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {
    renewal: true,
    signal: controller.signal,
    timeoutMs: 10_000,
  });
  let idleCalls = 0;
  onGoogleTokenIdle(() => idleCalls++);
  const manual = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {
    signal: manualController.signal,
  });

  await assert.rejects(renewal, error => error.code === 'google_token_preempted');
  assert.equal(requestCount, 2);
  assert.equal(idleCalls, 0);

  callbacks[0]({access_token: 'retired-token', expires_in: 60});
  await Promise.resolve();
  assert.equal(scopeChecks, 0);
  assert.equal(idleCalls, 0);

  callbacks[1]({access_token: 'manual-token', expires_in: 60});
  const authorization = await manual;
  assert.equal(authorization.token, 'manual-token');
  assert.equal(scopeChecks, 1);
  assert.equal(idleCalls, 1);
});

test('aborting Google renewal releases the shared request slot and ignores late callback', async t => {
  let callback;
  const oauth = {
    initTokenClient(options) {
      callback = options.callback;
      return {requestAccessToken() {}};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});
  const controller = new AbortController();
  t.after(() => controller.abort());

  const renewal = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {
    renewal: true,
    signal: controller.signal,
    timeoutMs: 10_000,
  });
  controller.abort();

  await assert.rejects(renewal, error => error.code === 'google_token_cancelled');
  assert.equal(isGoogleTokenRequestBusy(), false);
  callback({access_token: 'retired-token', expires_in: 60});
  assert.equal(canRequestGoogleToken(), true);
});

test('timed-out Google token request releases slot and ignores late callback', async t => {
  const callbacks = [];
  const oauth = {
    initTokenClient(options) {
      callbacks.push(options.callback);
      return {requestAccessToken() {}};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2: oauth}});

  const renewal = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {
    renewal: true,
    timeoutMs: 0,
  });
  await assert.rejects(renewal, error => error.code === 'google_token_timeout');
  assert.equal(isGoogleTokenRequestBusy(), false);

  callbacks[0]({access_token: 'retired-token', expires_in: 60});
  const controller = new AbortController();
  t.after(() => controller.abort());
  const manual = requestGoogleToken('client.apps.googleusercontent.com', 'scope', 'Permission denied.', {
    signal: controller.signal,
  });
  callbacks[1]({access_token: 'manual-token', expires_in: 60});
  assert.equal((await manual).token, 'manual-token');
});
