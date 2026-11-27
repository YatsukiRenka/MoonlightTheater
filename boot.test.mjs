import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {bootArcOffset, bootFlip, bootLiftTimeout} from './boot-controller.mjs';
import {advanceBootState, bootMilestones, bootProgress, bootTimings, createBootState, nextBootDeadline} from './boot-state.mjs';
import {dictionary} from './i18n-dict.mjs';

const completeReadiness = state => {
  let next = state;
  for (const milestone of ['dom', 'fonts', 'app', 'moon']) {
    next = advanceBootState(next, 'milestone', 800, milestone);
  }
  return next;
};

function curtainWithPendingPortrait({motion = true} = {}) {
  const source = readFileSync(new URL('./boot-curtain.js', import.meta.url), 'utf8');
  const decoding = Promise.withResolvers();
  const curtain = new EventTarget();
  curtain.dataset = {};
  curtain.querySelector = () => ({decode: () => decoding.promise});
  const root = {dataset: {bootMode: 'first'}};
  let now = 0;
  const document = new EventTarget();
  document.documentElement = root;
  document.getElementById = () => curtain;
  const window = {};
  runInNewContext(source, {
    document, window, Event, clearTimeout, setTimeout: () => 0,
    performance: {now: () => now}, requestAnimationFrame: () => 0,
    getComputedStyle: () => ({getPropertyValue: () => '900ms'}),
    matchMedia: () => ({matches: motion, addEventListener() {}, removeEventListener() {}}),
  });
  return {
    curtain, controls: window.moonlightBootCurtain,
    async decodeAt(time) {
      now = time;
      decoding.resolve();
      await decoding.promise;
    },
  };
}

test('the curtain reveals the page and crossfades both edges before the 900 ms flight ends', () => {
  const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
  const timing = key => Number(css.match(new RegExp(`--boot-${key}: (\\d+)ms;`))?.[1]);
  assert.equal(timing('flight-duration'), 900);
  assert.equal(timing('reveal-delay'), 300);
  assert.equal(timing('reveal-duration'), 600);
  assert.equal(timing('edge-delay'), 600);
  assert.equal(timing('edge-duration'), 300);
  assert.match(css, /boot-ground \{\s*animation: boot-fade var\(--boot-reveal-duration\) var\(--ease\) var\(--boot-reveal-delay\)/u);
  assert.match(css, /boot-aperture::after \{\s*animation: boot-fade var\(--boot-edge-duration\) linear var\(--boot-edge-delay\)/u);
  assert.match(css, /\.aperture::after \{\s*animation: boot-edge-in var\(--boot-edge-duration\) linear var\(--boot-edge-delay\)/u);
});

test('waxing takes at least 900 ms with mechanical easing and is disabled under reduced motion', () => {
  const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
  const duration = Number(css.match(/--boot-wax-duration:\s*(\d+)ms;/u)?.[1]);
  assert.ok(duration >= 900);
  const waxing = css.match(/@media \(prefers-reduced-motion: no-preference\) and \(forced-colors: none\) \{([\s\S]*?)\n  \}/u)?.[1] ?? '';
  assert.match(waxing, /mask-image: url\("#boot-wax"\)/u);
  assert.equal([...css.matchAll(/mask-image: url\("#boot-wax"\)/gu)].length, 1);
  assert.match(waxing, /\[data-boot-wax="active"\] \.boot-wax-shadow\s*\{\s*animation: boot-wax-shadow var\(--boot-wax-duration\) var\(--ease-mech\)/u);
  assert.match(waxing, /\[data-boot-wax="active"\] \.boot-wax-light\s*\{\s*animation: boot-wax-light var\(--boot-wax-duration\) var\(--ease-mech\)/u);
  assert.match(waxing, /\[data-boot-wax="active"\] \.boot-portrait img\s*\{\s*animation: boot-portrait-settle var\(--boot-wax-duration\)/u);
});

test('waxing waits for the portrait to decode and then runs to its animation end', async () => {
  const {curtain, controls, decodeAt} = curtainWithPendingPortrait();
  assert.equal(curtain.dataset.bootWax, 'pending');
  await decodeAt(865);
  assert.equal(curtain.dataset.bootWax, 'active');
  controls.show();
  assert.equal(curtain.dataset.bootWax, 'active');

  const waxingEnded = new Event('animationend');
  Object.defineProperty(waxingEnded, 'animationName', {value: 'boot-portrait-settle'});
  curtain.dispatchEvent(waxingEnded);
  assert.equal(curtain.dataset.bootWax, 'done');
});

test('the portrait uses its static full phase when motion is off or waxing would overrun the cap', async () => {
  const reduced = curtainWithPendingPortrait({motion: false});
  await reduced.decodeAt(100);
  assert.equal(reduced.curtain.dataset.bootWax, 'done');

  const late = curtainWithPendingPortrait();
  await late.decodeAt(5200);
  assert.equal(late.curtain.dataset.bootWax, 'done');
});

test('readiness and minimum curtain time cannot interrupt waxing', () => {
  const state = completeReadiness(createBootState({firstLoad: true, startedAt: 0}));
  const waxing = {...state, waxPending: true};
  assert.equal(advanceBootState(waxing, 'deadline', 1200).phase, 'visible');
  assert.equal(advanceBootState(waxing, 'deadline', 1764).phase, 'visible');
  assert.equal(nextBootDeadline(waxing), 6000);
  assert.equal(advanceBootState({...waxing, waxPending: false}, 'deadline', 1765).phase, 'lifting');
});

test('first session load remains visible for at least 1.2 seconds after readiness', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = completeReadiness(state);
  assert.equal(state.phase, 'visible');
  assert.equal(nextBootDeadline(state), bootTimings.minimumVisible);
  state = advanceBootState(state, 'deadline', bootTimings.minimumVisible);
  assert.equal(state.phase, 'lifting');
});

test('subsequent load skips curtain when all readiness milestones finish before 300 ms', () => {
  let state = createBootState({firstLoad: false, startedAt: 0});
  for (const milestone of ['dom', 'fonts', 'app', 'moon']) {
    state = advanceBootState(state, 'milestone', 299, milestone);
  }
  state = advanceBootState(state, 'delay', 300);
  assert.equal(state.phase, 'done');
});

test('subsequent load reveals after 300 ms even when timer callback runs late', () => {
  let state = createBootState({firstLoad: false, startedAt: 0});
  for (const milestone of ['dom', 'fonts', 'app', 'moon']) {
    state = advanceBootState(state, 'milestone', 310, milestone);
  }
  state = advanceBootState(state, 'delay', 310);
  assert.equal(state.phase, 'visible');
  assert.equal(state.readyAt, 310);
});

test('subsequent load reveals curtain after 300 ms and applies minimum from reveal', () => {
  let state = createBootState({firstLoad: false, startedAt: 0});
  state = advanceBootState(state, 'milestone', 200, 'dom');
  state = advanceBootState(state, 'delay', 300);
  assert.equal(state.phase, 'visible');
  assert.equal(state.visibleAt, 300);
  state = completeReadiness(state);
  assert.equal(state.phase, 'visible');
  state = advanceBootState(state, 'deadline', 1499);
  assert.equal(state.phase, 'visible');
  state = advanceBootState(state, 'deadline', 1500);
  assert.equal(state.phase, 'lifting');
});

test('curtain is gone at six seconds with incomplete readiness or unfinished waxing', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  assert.equal(advanceBootState(state, 'deadline', 5999).phase, 'visible');
  assert.equal(advanceBootState(state, 'deadline', 6000).phase, 'done');
  assert.equal(bootProgress(state), 0);
  state = {...completeReadiness(state), waxPending: true};
  assert.equal(advanceBootState(state, 'deadline', 6000).phase, 'done');
});

test('progress counts completed readiness milestones exactly once', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = advanceBootState(state, 'milestone', 100, 'dom');
  state = advanceBootState(state, 'milestone', 150, 'dom');
  assert.equal(bootProgress(state), 0.25);
  state = advanceBootState(state, 'milestone', 200, 'fonts');
  assert.equal(bootProgress(state), 0.5);
});

test('progress stays at its last contiguous milestone when readiness arrives out of order', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = advanceBootState(state, 'milestone', 100, 'app');
  state = advanceBootState(state, 'milestone', 150, 'fonts');
  assert.equal(bootProgress(state), 0);
  state = advanceBootState(state, 'milestone', 200, 'dom');
  assert.equal(bootProgress(state), 0.75);
});

test('first-load minimum and hard cap begin at first rendered visibility', () => {
  const state = createBootState({firstLoad: true, startedAt: 0, visibleAt: 50});
  assert.equal(nextBootDeadline(state), 6050);
});

test('readiness advances the normalized progress arc by a quarter per milestone', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  const offsets = [bootArcOffset(bootProgress(state))];
  for (const milestone of bootMilestones) {
    state = advanceBootState(state, 'milestone', 100, milestone);
    offsets.push(bootArcOffset(bootProgress(state)));
  }
  assert.deepEqual(offsets, [1, .75, .5, .25, 0]);
});

test('center-origin FLIP lands every aperture edge on the eyepiece', () => {
  const source = {left: 483, top: 138, width: 400, height: 400};
  const eyepiece = {left: 170, top: 80, width: 120, height: 100};
  const {x, y, scaleX, scaleY} = bootFlip(source, eyepiece);
  const width = source.width * scaleX;
  const height = source.height * scaleY;
  assert.deepEqual({
    left: source.left + x + (source.width - width) / 2,
    top: source.top + y + (source.height - height) / 2,
    width,
    height,
  }, eyepiece);
});

test('FLIP has no destination when either aperture has no painted area', () => {
  const square = {left: 0, top: 0, width: 100, height: 100};
  assert.equal(bootFlip({...square, width: 0}, square), null);
  assert.equal(bootFlip(square, {...square, height: 0}), null);
  assert.equal(bootFlip(square, null), null);
});

test('the curtain timeout allows either exit motion within the remaining time', () => {
  assert.equal(bootLiftTimeout(900), 950);
  assert.equal(bootLiftTimeout(280), 330);
  assert.equal(bootLiftTimeout(-1), 50);
  assert.equal(bootLiftTimeout(280, 100), 100);
  assert.equal(bootLiftTimeout(280, -1), 0);
});

test('session skip bypasses the curtain without consuming the first visible load', () => {
  const source = readFileSync(new URL('./boot.js', import.meta.url), 'utf8');
  const session = new Map([['moonlight-boot-skip', '1']]);
  const boot = () => {
    const root = {dataset: {}, hasAttribute: name => name === 'data-boot-page'};
    runInNewContext(source, {
      document: {documentElement: root},
      sessionStorage: {getItem: key => session.get(key), setItem: (key, value) => session.set(key, value)},
      localStorage: {getItem: key => key === 'moonlight-theme' ? 'dark' : 'zh'},
      performance: {now: () => 0},
    });
    return [root.dataset.bootMode, root.dataset.bootState];
  };
  assert.deepEqual(boot(), ['skip', 'done']);
  session.delete('moonlight-boot-skip');
  assert.deepEqual(boot(), ['first', 'visible']);
  assert.deepEqual(boot(), ['repeat', 'pending']);
});

test('prepaint reads the legal fragment first and migrates only a missing page locale', () => {
  const script = readFileSync(new URL('./boot.js', import.meta.url), 'utf8');
  const oldValue = '{"prefs":{"lang":"en"}}';
  const storage = new Map([['moonlight-theme', 'dark'], ['yue-atelier-v1', oldValue]]);
  const bootLegal = hash => {
    const root = {dataset: {}, hasAttribute: () => false, classList: {add() {}}};
    runInNewContext(script, {
      document: {documentElement: root},
      location: {hash},
      navigator: {language: 'zh-CN'},
      localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)},
    });
    assert.equal(root.dataset.legalLanguage, root.lang === 'zh-CN' ? 'zh' : root.lang);
    return root.lang;
  };
  assert.equal(bootLegal('#ja'), 'ja');
  assert.equal(storage.has('moonlight-lang'), false);
  assert.equal(bootLegal(''), 'en');
  assert.equal(storage.get('moonlight-lang'), 'en');
  assert.equal(storage.get('yue-atelier-v1'), oldValue);
  assert.equal(bootLegal('#zh'), 'zh-CN');
  assert.equal(storage.get('moonlight-lang'), 'en');
});

test('boot copy shown before translation modules load matches the dictionary', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const copies = [...html.matchAll(/data-boot-lang="(zh|en|ja)" lang="(zh-CN|en|ja)" data-i18n="([^"]+)">([^<]+)</g)]
    .map(([, lang, documentLanguage, key, fallback]) => {
      assert.equal(documentLanguage, lang === 'zh' ? 'zh-CN' : lang);
      return [lang, key, fallback];
    });
  const expected = ['月光剧场', '角色提示词生成器'].flatMap(key => [
    ['zh', key, key],
    ['en', key, dictionary[key][0]],
    ['ja', key, dictionary[key][1]],
  ]);
  assert.deepEqual(copies, expected);
});
