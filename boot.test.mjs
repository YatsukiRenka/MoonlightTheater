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

test('curtain lifts at six seconds even when readiness is incomplete', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = advanceBootState(state, 'deadline', bootTimings.maximumVisible);
  assert.equal(state.phase, 'lifting');
  assert.equal(bootProgress(state), 0);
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

test('curtain timeout gives the copy time to leave before either exit motion', () => {
  assert.equal(bootLiftTimeout(1400, 200), 1650);
  assert.equal(bootLiftTimeout(280, 200), 530);
  assert.equal(bootLiftTimeout(-1, -1), 50);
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
