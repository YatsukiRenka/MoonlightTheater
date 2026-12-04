export const ANALYTICS_STORAGE_KEY = 'moonlight-analytics-v1';
export const ANALYTICS_SITE_CODE = 'yatsukirenka';

const TITLES = Object.freeze({
  studio: 'Studio',
  library: 'Library',
  history: 'History',
  tools: 'Tools',
  settings: 'Settings',
});
const PRIVATE_HOST = /(localhost$|^127\.|^10\.|^172\.(1[6-9]|2[0-9]|3[0-1])\.|^192\.168\.|^0\.0\.0\.0$)/;

export function createAnalytics({
  window: win = globalThis.window,
  document: doc = globalThis.document,
  navigator: nav = win?.navigator ?? globalThis.navigator,
  storage: store,
  siteCode = ANALYTICS_SITE_CODE,
} = {}) {
  const endpoint = siteCode ? `https://${siteCode}.goatcounter.com/count` : '';
  let enabled = true;
  let unsavedPreference = false;
  let hasHit = false;
  let pending = [];
  let listening = false;

  function getEnabled() {
    try {
      const saved = JSON.parse((store ?? win.localStorage).getItem(ANALYTICS_STORAGE_KEY) ?? 'null');
      if (typeof saved?.enabled === 'boolean') {
        if (!unsavedPreference) enabled = saved.enabled;
        else if (saved.enabled === enabled) unsavedPreference = false;
      }
    } catch {}
    return enabled;
  }

  function setEnabled(value, {persist = true, throwOnStorageError = false} = {}) {
    enabled = value === true;
    if (!enabled) pending = [];
    unsavedPreference = persist;
    if (!persist) return enabled;
    try {
      (store ?? win.localStorage).setItem(ANALYTICS_STORAGE_KEY, JSON.stringify({enabled}));
      unsavedPreference = false;
    } catch (error) {
      if (throwOnStorageError) throw error;
    }
    return enabled;
  }

  const privacyBlocked = () => nav?.globalPrivacyControl === true || nav?.doNotTrack === '1';
  const prerendering = () => doc?.prerendering === true || doc?.visibilityState === 'prerender';

  function canTrack() {
    const host = String(win?.location?.hostname ?? '').toLowerCase();
    return Boolean(endpoint && win && doc && nav && getEnabled() && !privacyBlocked()
      && win.location?.protocol !== 'file:' && !PRIVATE_HOST.test(host)
      && host !== '[::1]' && host !== '::1' && win.top === win);
  }

  function send(key) {
    if (!canTrack() || prerendering()) return false;
    const params = new URLSearchParams({p: `/${key}`, t: TITLES[key], s: String(win.screen.width)});
    if (nav.webdriver === true) params.set('b', '153');
    if (!hasHit) {
      try {
        const referrer = new URL(doc.referrer);
        params.set('r', ['http:', 'https:'].includes(referrer.protocol)
          && referrer.origin !== win.location.origin
          ? `${referrer.origin}${referrer.pathname}` : '');
      } catch { params.set('r', ''); }
    }
    params.set('rnd', String(Math.random()));
    const url = `${endpoint}?${params}`;
    let queued = false;
    try { queued = nav.sendBeacon(url) === true; } catch {}
    if (!queued) {
      try { win.fetch(url, {method: 'POST', mode: 'no-cors', keepalive: true, credentials: 'omit'})?.catch?.(() => {}); } catch {}
    }
    hasHit = true;
    return true;
  }

  function flush() {
    if (!pending.length || prerendering() || doc.visibilityState !== 'visible') return;
    const pages = pending;
    pending = [];
    for (const key of pages) send(key);
  }

  function trackPage(key) {
    if (typeof key !== 'string' || !Object.hasOwn(TITLES, key)) return false;
    if (prerendering() || (pending.length && doc.visibilityState !== 'visible')) {
      if (!canTrack()) return false;
      pending.push(key);
      if (!listening) {
        doc.addEventListener('visibilitychange', flush);
        doc.addEventListener('prerenderingchange', flush);
        listening = true;
      }
      return false;
    }
    flush();
    return send(key);
  }

  return {
    trackPage,
    getAnalyticsEnabled: getEnabled,
    setAnalyticsEnabled: setEnabled,
    isAnalyticsPrivacyBlocked: privacyBlocked,
  };
}

const analytics = createAnalytics();
export const trackPage = key => analytics.trackPage(key);
export const getAnalyticsEnabled = () => analytics.getAnalyticsEnabled();
export const setAnalyticsEnabled = (enabled, options) => analytics.setAnalyticsEnabled(enabled, options);
export const isAnalyticsPrivacyBlocked = () => analytics.isAnalyticsPrivacyBlocked();
