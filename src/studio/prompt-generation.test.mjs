import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {captureCast, castChange, createCastSession, createPromptGeneration, restoreCapturedCast} from './cast-session.mjs';
import {drawWithSimilarity} from '../engine/ephemeris.mjs';
import {hasGeneratedPrompt} from '../history/prompt-history.mjs';

const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
const template = {zh: '草稿', en: 'Template', ja: '下書き'};
const writtenPrompt = {zh: '成稿', en: 'Generated prompt', ja: '生成済み'};
const record = (id, fields = {}) => ({
  id, seed: 'SEED', time: 1, profileId: 'profile', profileVersion: profile.profileVersion,
  selection: {hair: 'braids'}, prompt: template, edits: {}, ...fields,
});

function setup(current = null, {generate = async () => writtenPrompt, history = []} = {}) {
  const model = {current, history, prefs: {}, locks: [], manualMaterials: {}, profiles: {profile}};
  const view = {open: hasGeneratedPrompt(current), busy: false, error: null};
  const generatePrompt = createPromptGeneration({
    getState: () => model,
    generate,
    onGenerated: patch => Object.assign(model, patch),
    onOpen: () => { view.open = true; },
    onBusy: busy => { view.busy = busy; },
    onError: error => { view.error = error; },
    now: () => 7,
  });
  return {model, view, generatePrompt};
}

test('a draw closes prompt access without writing History, and Generate records it only once', async () => {
  const old = record('old');
  let calls = 0;
  const {model, view, generatePrompt} = setup(old, {history: [old], generate: async () => {
    calls++;
    return writtenPrompt;
  }});
  Object.assign(model, castChange(model, record('draw')));
  assert.deepEqual(model.history, [old]);
  assert.equal(hasGeneratedPrompt(model.current), false);
  assert.deepEqual(model.current.prompt, template);

  await generatePrompt();
  assert.equal(view.open, true);
  assert.equal(hasGeneratedPrompt(model.current), true);
  assert.equal(model.current.time, 7);
  assert.deepEqual(model.current.prompt, writtenPrompt);
  assert.deepEqual(model.history.map(cast => cast.id), ['old', 'draw']);

  view.open = false;
  await generatePrompt();
  assert.equal(view.open, true);
  assert.equal(calls, 1);
  assert.deepEqual(model.history.map(cast => cast.id), ['old', 'draw']);
});

test('draft edits stay out of History and generated edits write new prompts as variants', async () => {
  const {model, generatePrompt} = setup();
  Object.assign(model, castChange(model, record('draw')));
  Object.assign(model, castChange(model, record('draft-edit', {selection: {hair: 'waves'}}), true));
  assert.equal(model.current.variant, undefined);
  assert.equal(hasGeneratedPrompt(model.current), false);
  assert.deepEqual(model.history, []);
  assert.deepEqual(model.current.selection, {hair: 'waves'});

  await generatePrompt();
  const initial = model.current;
  const rewritten = {zh: '新发型', en: 'New hairstyle', ja: '新しい髪型'};
  Object.assign(model, castChange(model, record('generated-edit', {selection: {hair: 'buns'}, prompt: rewritten}), true));
  assert.equal(hasGeneratedPrompt(model.current), true);
  assert.equal(model.current.variant, 1);
  assert.equal(model.current.parentCast.id, initial.id);
  assert.equal(model.current.seed, initial.seed);
  assert.deepEqual(model.current.prompt, rewritten);
  assert.deepEqual(model.history, [initial, model.current]);
});

test('reload opens for generated casts including legacy data and keeps draft prompts unavailable to copy', () => {
  const reload = fields => JSON.parse(JSON.stringify(record('current', fields)));
  assert.equal(hasGeneratedPrompt(reload({generated: true})), true);
  assert.equal(hasGeneratedPrompt(reload({generated: false})), false);
  assert.equal(hasGeneratedPrompt(reload({})), true);
  assert.equal(hasGeneratedPrompt(null), false);
});

test('Generate ignores a second press while busy and leaves the cast and zone untouched on failure', async () => {
  const draft = record('draw', {generated: false});
  const failure = new Error('Prompt service unavailable');
  let calls = 0, reject;
  const {model, view, generatePrompt} = setup(draft, {generate: () => {
    calls++;
    return new Promise((_, fail) => { reject = fail; });
  }});
  const first = generatePrompt();
  assert.equal(view.busy, true);
  await generatePrompt();
  assert.equal(calls, 1);
  reject(failure);
  await first;
  assert.deepEqual(view, {open: false, busy: false, error: failure});
  assert.equal(model.current, draft);
  assert.deepEqual(model.history, []);
});

test('a slow prompt completion cannot replace or record a cast edited in the meantime', async () => {
  let resolve;
  const {model, view, generatePrompt} = setup(record('draw', {generated: false}), {
    generate: () => new Promise(done => { resolve = done; }),
  });
  const pending = generatePrompt();
  Object.assign(model, castChange(model, record('edit', {selection: {hair: 'waves'}}), true));
  resolve(writtenPrompt);
  await pending;
  assert.equal(model.current.id, 'edit');
  assert.deepEqual(model.history, []);
  assert.deepEqual(view, {open: false, busy: false, error: null});
});

test('undo restores the prompt state of the cast it returns to', async () => {
  const original = record('original');
  const {model, generatePrompt} = setup(original, {history: [original]});
  const beforeDraw = captureCast(model);
  Object.assign(model, castChange(model, record('draw')));
  assert.equal(hasGeneratedPrompt(model.current), false);
  const beforeEdit = captureCast(model);
  Object.assign(model, castChange(model, record('edit'), true));
  await generatePrompt();

  assert.equal(hasGeneratedPrompt(restoreCapturedCast(model, beforeEdit)), false);
  assert.equal(hasGeneratedPrompt(restoreCapturedCast(model, beforeDraw)), true);
  assert.deepEqual(model.history.map(cast => cast.id), ['original', 'edit']);
});

test('undoing a lock made before generation preserves the generated prompt for that cast ID', async () => {
  const {model, generatePrompt} = setup(record('draw', {generated: false}));
  const beforeLock = captureCast(model);
  model.locks.push('hair');
  await generatePrompt();
  const restored = restoreCapturedCast(model, beforeLock);
  assert.deepEqual(model.locks, []);
  assert.equal(hasGeneratedPrompt(restored), true);
  assert.deepEqual(restored.prompt, writtenPrompt);
  assert.deepEqual(model.history, [restored]);
});

test('consecutive draws compare with each other without any generated History', () => {
  const oneCandidate = {...profile, settings: {...profile.settings, candidateCount: 1}};
  const session = createCastSession();
  const first = drawWithSimilarity(oneCandidate, 'same seed', {}, [], session.drawHistory());
  assert.equal(first.similarityWarning, false);
  session.rememberDraw(first.selection);
  const second = drawWithSimilarity(oneCandidate, 'same seed', {}, [], session.drawHistory());
  assert.equal(second.similarityWarning, true);
});

test('similarity keeps only the latest 50 session draws and still compares saved History', () => {
  const oneCandidate = {...profile, settings: {...profile.settings, candidateCount: 1, historySize: 1}};
  const session = createCastSession();
  const seed = 'saved design';
  const {selection} = drawWithSimilarity(oneCandidate, seed, {}, [], []);
  session.rememberDraw(selection);
  for (let n = 0; n < 50; n++) session.rememberDraw({hair: `other-${n}`});
  const draws = session.drawHistory();
  assert.equal(draws.length, 50);
  assert.equal(draws[0].hair, 'other-0');
  assert.equal(drawWithSimilarity(oneCandidate, seed, {}, [], draws).similarityWarning, false);
  assert.equal(drawWithSimilarity(oneCandidate, seed, {}, [record('saved', {selection})], draws).similarityWarning, true);
});
