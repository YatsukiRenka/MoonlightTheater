import assert from 'node:assert/strict';
import test from 'node:test';
import {ANALYTICS_STORAGE_KEY, createAnalytics} from './analytics.mjs';

function harness(options = {}) {
  const values = new Map();
  const listeners = new Map();
  const requests = {beacon: [], fetch: []};
  const location = {
    protocol: options.protocol ?? 'https:',
    hostname: options.hostname ?? 'moonlight.example',
    origin: options.origin ?? 'https://moonlight.example',
    search: '?prompt=private-prompt',
    hash: '#share=private-share',
  };
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
  };
  const window = {
    location,
    screen: {width: 1440},
    top: null,
    fetch(url, requestOptions) {
      requests.fetch.push({url, requestOptions});
      return Promise.resolve();
    },
  };
  window.top = options.framed ? {} : window;
  const navigator = {
    globalPrivacyControl: options.gpc ?? false,
    doNotTrack: options.dnt ?? '0',
    webdriver: options.webdriver ?? false,
    sendBeacon: options.sendBeacon === false ? undefined : url => {
      requests.beacon.push(url);
      return options.beaconResult ?? true;
    },
  };
  const document = {
    visibilityState: options.visibilityState ?? 'visible',
    prerendering: options.prerendering ?? false,
    referrer: options.referrer ?? '',
    addEventListener(name, listener) {
      const group = listeners.get(name) ?? [];
      group.push(listener);
      listeners.set(name, group);
    },
  };
  const analytics = createAnalytics({
    window,
    document,
    navigator,
    screen: window.screen,
    storage,
    siteCode: options.siteCode,
  });
  return {
    analytics,
    document,
    location,
    listeners,
    navigator,
    requests,
    storage,
    window,
  };
}

function beaconParams(testHarness, index = 0) {
  return new URL(testHarness.requests.beacon[index]).searchParams;
}

test('tracks only allowlisted page keys and never copies location query or hash', () => {
  const testHarness = harness();

  assert.equal(testHarness.analytics.trackPage('studio'), true);

  const url = new URL(testHarness.requests.beacon[0]);
  assert.equal(url.pathname, '/count');
  assert.equal(url.searchParams.get('p'), '/studio');
  assert.equal(url.searchParams.get('t'), 'Studio');
  assert.equal(url.searchParams.get('s'), '1440');
  assert.equal(url.searchParams.has('b'), false);
  assert.equal(url.searchParams.has('r'), true);
  assert.equal(url.searchParams.has('rnd'), true);
  assert.equal(Number(url.searchParams.get('rnd')) >= 0, true);
  assert.equal(Number(url.searchParams.get('rnd')) < 1, true);
  assert.equal(url.href.includes('private-prompt'), false);
  assert.equal(url.href.includes('private-share'), false);
  assert.equal(testHarness.analytics.trackPage('studio?prompt=secret'), false);
  assert.equal(testHarness.requests.beacon.length, 1);
});

test('does not send on local or private hosts, file pages, frames, or with empty site code', () => {
  const cases = [
    ['localhost', {hostname: 'localhost'}],
    ['localhost subdomain', {hostname: 'preview.localhost'}],
    ['loopback IPv4', {hostname: '127.0.0.1'}],
    ['private 10/8 address', {hostname: '10.0.0.4'}],
    ['private 172.16/12 address', {hostname: '172.31.255.2'}],
    ['private 192.168/16 address', {hostname: '192.168.1.20'}],
    ['unspecified IPv4 address', {hostname: '0.0.0.0'}],
    ['loopback IPv6 address', {hostname: '[::1]'}],
    ['file URL', {protocol: 'file:'}],
    ['framed page', {framed: true}],
    ['empty site code', {siteCode: ''}],
  ];

  for (const [name, settings] of cases) {
    const testHarness = harness(settings);
    assert.equal(testHarness.analytics.trackPage('studio'), false, name);
    assert.equal(testHarness.requests.beacon.length, 0, name);
    assert.equal(testHarness.requests.fetch.length, 0, name);
  }
});

test('respects GPC, DNT, and the saved opt-out on each page hit', () => {
  for (const settings of [{gpc: true}, {dnt: '1'}]) {
    const testHarness = harness(settings);
    assert.equal(testHarness.analytics.isAnalyticsPrivacyBlocked(), true);
    assert.equal(testHarness.analytics.trackPage('studio'), false);
    assert.equal(testHarness.requests.beacon.length, 0);
  }

  const testHarness = harness();
  assert.equal(testHarness.analytics.getAnalyticsEnabled(), true);
  assert.equal(testHarness.analytics.setAnalyticsEnabled(false), false);
  assert.equal(testHarness.storage.getItem(ANALYTICS_STORAGE_KEY), '{"enabled":false}');
  assert.equal(testHarness.analytics.getAnalyticsEnabled(), false);

  const anotherTab = createAnalytics({
    window: testHarness.window,
    document: testHarness.document,
    navigator: testHarness.navigator,
    storage: testHarness.storage,
  });
  assert.equal(anotherTab.getAnalyticsEnabled(), false);

  assert.equal(testHarness.analytics.trackPage('studio'), false);
  assert.equal(testHarness.requests.beacon.length, 0);

  testHarness.analytics.setAnalyticsEnabled(true);
  assert.equal(testHarness.analytics.getAnalyticsEnabled(), true);
  assert.equal(testHarness.analytics.trackPage('studio'), true);
  assert.equal(testHarness.requests.beacon.length, 1);
});

test('reads opt-out state again before each hit so another tab can change it', () => {
  const testHarness = harness();
  testHarness.analytics.trackPage('studio');
  testHarness.storage.setItem(ANALYTICS_STORAGE_KEY, '{"enabled":false}');

  assert.equal(testHarness.analytics.trackPage('library'), false);
  assert.equal(testHarness.requests.beacon.length, 1);

  testHarness.storage.setItem(ANALYTICS_STORAGE_KEY, '{"enabled":true}');
  assert.equal(testHarness.analytics.trackPage('library'), true);
  assert.equal(testHarness.requests.beacon.length, 2);
});

test('keeps a saved opt-out active in the current tab when storage reads temporarily fail', () => {
  const testHarness = harness();
  testHarness.analytics.setAnalyticsEnabled(false);
  testHarness.storage.getItem = () => { throw new Error('storage temporarily unavailable'); };

  assert.equal(testHarness.analytics.getAnalyticsEnabled(), false);
  assert.equal(testHarness.analytics.trackPage('studio'), false);
  assert.equal(testHarness.requests.beacon.length, 0);
});

test('keeps a same-tab opt-out when saving fails and storage still has an older opt-in', () => {
  const testHarness = harness();
  testHarness.storage.setItem(ANALYTICS_STORAGE_KEY, '{"enabled":true}');
  testHarness.storage.setItem = () => { throw new Error('storage write unavailable'); };

  assert.equal(testHarness.analytics.setAnalyticsEnabled(false), false);
  assert.equal(testHarness.analytics.getAnalyticsEnabled(), false);
  assert.equal(testHarness.analytics.trackPage('studio'), false);
  assert.equal(testHarness.requests.beacon.length, 0);
});

test('does not require a document when page tracking is called outside a browser', () => {
  const analytics = createAnalytics({window: null, document: null, navigator: null, storage: null});
  assert.equal(analytics.trackPage('studio'), false);
});

test('keeps only an external referrer origin and path on the first hit', () => {
  const testHarness = harness({
    referrer: 'https://referrer.example/article?token=private-token#share=private-share',
  });
  testHarness.analytics.trackPage('studio');
  testHarness.analytics.trackPage('library');

  assert.equal(beaconParams(testHarness, 0).get('r'), 'https://referrer.example/article');
  assert.equal(beaconParams(testHarness, 1).has('r'), false);
  assert.equal(testHarness.requests.beacon[0].includes('private-token'), false);
  assert.equal(testHarness.requests.beacon[0].includes('private-share'), false);
});

test('sets first referrer to empty for same-origin and invalid referrers', () => {
  const sameOrigin = harness({
    referrer: 'https://moonlight.example/private?prompt=private-prompt#share=private-share',
  });
  sameOrigin.analytics.trackPage('history');
  assert.equal(beaconParams(sameOrigin).has('r'), true);
  assert.equal(beaconParams(sameOrigin).get('r'), '');

  const invalid = harness({referrer: 'javascript:private-prompt'});
  invalid.analytics.trackPage('history');
  assert.equal(beaconParams(invalid).get('r'), '');
});

test('uses bot marker only when webdriver is true', () => {
  const bot = harness({webdriver: true});
  bot.analytics.trackPage('tools');
  assert.equal(beaconParams(bot).get('b'), '153');

  const regular = harness();
  regular.analytics.trackPage('tools');
  assert.equal(beaconParams(regular).has('b'), false);
});

test('falls back to fetch without credentials when beacon is unavailable or refuses the hit', () => {
  for (const settings of [{sendBeacon: false}, {beaconResult: false}]) {
    const testHarness = harness(settings);
    testHarness.analytics.trackPage('settings');
    assert.equal(testHarness.requests.fetch.length, 1);
    assert.deepEqual(testHarness.requests.fetch[0].requestOptions, {
      method: 'POST',
      mode: 'no-cors',
      keepalive: true,
      credentials: 'omit',
    });
  }

  const acceptedBeacon = harness();
  acceptedBeacon.analytics.trackPage('settings');
  assert.equal(acceptedBeacon.requests.fetch.length, 0);
});

test('queues prerendered page changes and sends them after the document becomes visible', () => {
  const testHarness = harness({visibilityState: 'prerender', prerendering: true});
  testHarness.analytics.trackPage('studio');
  testHarness.analytics.trackPage('library');
  assert.equal(testHarness.requests.beacon.length, 0);

  testHarness.document.prerendering = false;
  for (const listener of testHarness.listeners.get('prerenderingchange')) listener();
  assert.equal(testHarness.requests.beacon.length, 0);

  testHarness.document.visibilityState = 'hidden';
  for (const listener of testHarness.listeners.get('visibilitychange')) listener();
  assert.equal(testHarness.requests.beacon.length, 0);

  testHarness.document.visibilityState = 'visible';
  for (const listener of testHarness.listeners.get('visibilitychange')) listener();

  assert.equal(testHarness.requests.beacon.length, 2);
  assert.equal(beaconParams(testHarness, 0).get('p'), '/studio');
  assert.equal(beaconParams(testHarness, 1).get('p'), '/library');
  assert.equal(beaconParams(testHarness, 1).has('r'), false);
});
