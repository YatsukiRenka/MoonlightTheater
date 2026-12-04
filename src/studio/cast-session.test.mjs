import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {archiveLockedLibraryValues, canRollCast, captureCast, castChange, castEditAdjustment, castLocksChanged,
  castUndoLimit, createCastSession, createPromptGeneration, editCastRecord, isArchivedLockedValue, missingLockedValues,
  markCurrentCastGenerated, prepareCastRowEdit, prepareLockedPrompt, ratePromptHistorySelection,
  importSharedCast, restoreCapturedCast, restoreHistoricalStyle, restoreHistoryCast,
  saveCastDesignFeedback, setCastLock, studioCastSelection, undoShortcut, withArchivedManualMaterials} from './cast-session.mjs';
import {prepareAiFill} from './ai-fill-cast.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {availableSelection, compatibilityIssue, generate, hasCastRowReroll, materialChoices, validate} from '../engine/engine.mjs';
import {initializeLibraryModel} from '../engine/library-session.mjs';
import {archivedManualMaterialKey, resolveManualMaterial} from '../engine/manual-materials.mjs';
import {makePromptBackup, mergePromptBackup, trimPromptHistory, validatePromptBackup} from '../history/prompt-history.mjs';

const officialProfile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));

test('the legend shows just the current platform’s undo shortcut', () => {
  assert.equal(undoShortcut('MacIntel'), 'Command+Z');
  assert.equal(undoShortcut('Win32'), 'Ctrl+Z');
  assert.equal(undoShortcut('Linux x86_64'), 'Ctrl+Z');
});

test('editing an unseeded presentation redraws an unlocked background that new presentation forbids', () => {
  const initial = generate(officialProfile, 'presentation-edit-before', {
    fixed: {presentation: 'avatar', background: 'white'},
  }).selection;
  const result = prepareCastRowEdit(officialProfile, initial, {
    rowId: 'presentation', value: 'scene_fullbody', seed: 'presentation-edit-after',
  });
  assert.deepEqual(result.redrawn, ['background']);
  assert.equal(initial.background, 'white');
  assert.equal(result.selection.presentation, 'scene_fullbody');
  assert.ok(!['white', 'soft_solid', 'gradient', 'shapes', 'bokeh'].includes(result.selection.background));
  assert.equal(compatibilityIssue(officialProfile, result.selection), undefined);
});

test('editing presentation preserves a locked forbidden background and reports its rule message', () => {
  const initial = generate(officialProfile, 'presentation-edit-locked-before', {
    fixed: {presentation: 'avatar', background: 'white'},
  }).selection;
  const unchanged = {...initial};
  assert.throws(() => prepareCastRowEdit(officialProfile, initial, {
    rowId: 'presentation', value: 'scene_fullbody', lockedRows: ['background'], seed: 'presentation-edit-locked-after',
  }), error => {
    assert.equal(error.message, '场景插画需要一个场景作为背景，请调整或解锁相关项。');
    assert.equal(localizeAppError(error, {language: 'en'}),
      'A scene illustration needs a scene as its background. Adjust or unlock related items.');
    return true;
  });
  assert.deepEqual(initial, unchanged);
});

test('presentation reroll stays available when only released unlocked rule rows allow alternatives', () => {
  const profile = structuredClone(officialProfile);
  const alternatives = profile.presentations.filter(entry => entry.id !== 'avatar').map(entry => entry.id);
  profile.rules.compatibility.push({
    when: {row: 'presentation', ids: alternatives},
    row: 'background',
    deny: ['white'],
    message: {zh: '测试展示需要非白色背景', en: 'This test presentation needs a non-white background', ja: 'このテスト構図には白以外の背景が必要です'},
  });
  validate(profile);
  const current = generate(profile, 'presentation-reroll-before', {
    fixed: {presentation: 'avatar', background: 'white'},
  }).selection;
  const rowId = 'presentation';
  assert.ok(hasCastRowReroll(profile, current, {rowId}));
  assert.ok(!hasCastRowReroll(profile, current, {rowId, lockedRows: ['background']}));
  const result = prepareCastRowEdit(profile, current, {
    rowId, random: true, seed: 'presentation-reroll-after',
  });
  assert.deepEqual(result.redrawn, ['background']);
  assert.notEqual(result.selection.presentation, current.presentation);
  assert.notEqual(result.selection.background, 'white');
  assert.equal(compatibilityIssue(profile, result.selection), undefined);
});

test('one undo restores the edited row, both automatic redraws, the prompt and the locks', () => {
  const profile = officialProfile, seed = 'hair-edit-undo';
  const initial = generate(profile, seed, {
    fixed: {hairLength: 'long', hairTie: 'high_twins', hairTexture: 'ringlets', bangs: 'airy'},
  }).selection;
  const previous = editCastRecord(profile, 'library', initial, {}, {id: 'before', seed, language: 'en', time: 1});
  previous.generated = true;
  previous.edits.en = 'Keep this prompt edit on undo';
  const state = {...model(previous), profiles: {library: profile}};
  const session = createCastSession();
  const {selection, redrawn} = prepareCastRowEdit(profile, state.current.selection, {
    rowId: 'hairLength', value: 'short', lockedRows: state.locks, seed: 'short-hair',
  });
  session.remember('edit', captureCast(state));
  const next = editCastRecord(profile, 'library', selection, {}, {id: 'after', seed, language: 'en', time: 2});
  Object.assign(state, castChange(state, next, true));
  setCastLock(state, 'hairLength', true);

  assert.deepEqual(new Set(redrawn), new Set(['hairTie', 'hairTexture']));
  assert.equal(state.current.selection.hairLength, 'short');
  assert.notEqual(state.current.selection.hairTie, 'high_twins');
  assert.notEqual(state.current.selection.hairTexture, 'ringlets');
  assert.notEqual(state.current.prompt.en, previous.prompt.en);
  assert.ok(state.locks.includes('hairLength'));

  restoreCapturedCast(state, session.restore());
  assert.deepEqual(state.current, previous);
  assert.deepEqual(state.locks, ['prop']);
  assert.equal(session.restore(), null);
});

test('row edit feedback names only the redrawn rows in each page language', () => {
  const expected = {
    zh: ['扎法已随之调整。', '扎法和发质已随之调整。'],
    en: ['Hairstyle was adjusted too.', 'Hairstyle and Hair texture were adjusted too.'],
    ja: ['結び方も調整しました。', '結び方、髪質も調整しました。'],
  };
  for (const [language, [one, two]] of Object.entries(expected)) {
    assert.equal(castEditAdjustment(officialProfile, ['hairTie'], language), one);
    assert.equal(castEditAdjustment(officialProfile, ['hairTie', 'hairTexture'], language), two);
    assert.equal(castEditAdjustment(officialProfile, [], language), '');
  }
});

function cast(n) {
  return {id: `cast-${n}`, profileId: 'library', seed: `seed-${n}`, variant: n,
    selection: {hair: `hair-${n}`, style: 'ink', branch: 'dream', prop: null},
    prompt: {zh: `提示词 ${n}`, en: `Prompt ${n}`}, edits: {en: `Edited prompt ${n}`}};
}

function model(record = cast(1)) {
  return {current: record, active: 'library', library: 'library', history: [record], locks: ['prop'],
    prefs: {branch: '', style: 'ink', styleAuto: true, exploration: .5}, profiles: {library: {}}, manualMaterials: {}};
}

const entry = n => captureCast(model(cast(n)));

test('roll, reroll, edit, AI fill, unlock-all and History restore leave undo points, and undo never adds one', () => {
  const session = createCastSession();
  session.remember('roll', null);
  ['roll', 'reroll', 'edit', 'ai-fill', 'unlock-all', 'history-restore'].forEach((operation, index) => {
    session.remember(operation, entry(index + 1));
  });
  for (let n = 6; n >= 1; n--) assert.deepEqual(session.restore().record, cast(n));
  assert.equal(session.restore(), null);
});

test('all undo points protect their cast and parent library IDs until they leave the stack', () => {
  const session = createCastSession(8);
  const state = model();
  state.profiles = {'parent-library': officialProfile};
  for (let index = 0; index < 9; index++) {
    const profileId = `library-${index}`;
    state.profiles[profileId] = officialProfile;
    state.current = {...cast(index), profileId,
      parentCast: {...cast(0), profileId: 'parent-library'}};
    session.remember('edit', captureCast(state));
  }

  assert.ok(!session.profileIds().has('library-0'));
  assert.ok(session.profileIds().has('library-1'));
  assert.ok(session.profileIds().has('parent-library'));
  assert.equal(session.profileIds().size, 9);
  session.restore(0);
  assert.equal(session.profileIds().size, 0);
});

test('restoring history without its snapshot uses current library IDs and preserves original prompt and rating identity', () => {
  const seed = 'pruned-library-restore';
  const original = generate(officialProfile, seed, {fixed: {presentation: 'avatar', background: 'bokeh'}}).selection;
  const record = {...cast(1), profileId: 'pruned-library', profileVersion: officialProfile.profileVersion,
    selection: {...original, hair: 'removed-hair', style: 'removed-style', presentation: 'removed-presentation',
      oldOnlyRow: 'old-only-value'}};
  const state = model();
  state.history = [record];
  state.profiles.library = officialProfile;
  const before = structuredClone(record);

  restoreHistoryCast(state, record, officialProfile);
  const selection = studioCastSelection(state, officialProfile);
  assert.equal(state.current.id, record.id);
  assert.equal(state.active, state.library);
  assert.deepEqual(state.current.prompt, before.prompt);
  assert.deepEqual(state.current.edits, before.edits);
  assert.deepEqual(state.history[0], before);
  assert.equal(selection.outfit, original.outfit);
  assert.equal(selection.palette, original.palette);
  assert.equal(selection.style, officialProfile.settings.defaultStyle);
  assert.equal(selection.presentation, officialProfile.settings.defaultPresentation);
  assert.equal(state.prefs.style, selection.style);
  assert.ok(!Object.hasOwn(selection, 'hair'));
  assert.ok(!Object.hasOwn(selection, 'oldOnlyRow'));
  assert.equal(compatibilityIssue(officialProfile, selection), undefined);
  assert.deepEqual(state.locks, []);

  const feedback = {rating: '喜欢', target: 'design', time: 23, selection: record.selection};
  assert.equal(saveCastDesignFeedback(state, state.current, feedback), true);
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].feedbackByTarget.design.rating, '喜欢');
  assert.deepEqual(state.history[0].selection, before.selection);
  assert.deepEqual(state.history[0].prompt, before.prompt);
});

test('archived manual materials remain own properties for prototype-named rows', () => {
  const selection = JSON.parse('{"__proto__":"manual-proto","constructor":"manual-constructor"}');
  const archive = {
    [archivedManualMaterialKey('__proto__', 'manual-proto')]: {
      id: 'manual-proto', zh: '原型行', en: 'Prototype row', manual: true,
    },
    [archivedManualMaterialKey('constructor', 'manual-constructor')]: {
      id: 'manual-constructor', zh: '构造行', en: 'Constructor row', manual: true,
    },
  };

  const manual = withArchivedManualMaterials({}, archive, selection, ['__proto__', 'constructor']);

  assert.ok(Object.hasOwn(manual, '__proto__'));
  assert.ok(Object.hasOwn(manual, 'constructor'));
  assert.equal(manual['__proto__'][0].en, 'Prototype row');
  assert.equal(manual.constructor[0].en, 'Constructor row');
});

test('importing a shared cast creates history entry, archives missing materials and supports undo', () => {
  const current = cast(2);
  const state = {...model(current), active: 'library', library: 'library', history: [current],
    profiles: {library: officialProfile},
    manualMaterials: {hair: [{id: 'manual-local', zh: '本地发型', en: 'Local hair', manual: true}]},
    archivedManualMaterials: {
      'manual-legacy-hair': {id: 'manual-legacy-hair', zh: 'Legacy unrelated value',
        en: 'Legacy unrelated value', manual: true},
    },
    apiResources: {resourceId: 'keep-local'}};
  const resources = state.apiResources;
  const preferences = state.prefs;
  const locks = state.locks;
  const selection = {...generate(officialProfile, 'shared-cast-selection').selection,
    face: 'unknown-normal-entry', hair: 'manual-shared-hair'};
  const payload = {
    cast: {seed: 'F3B9B0BC', selection, language: 'ja', prompt: '共有された日本語プロンプト',
      profileVersion: '0.1.0', algorithmVersion: 1},
    materials: {hair: [{id: 'manual-shared-hair', zh: '共享发型', en: 'Shared hair',
      ja: '共有ヘア', manual: true}]},
    image: {model: 'informational-only', size: '1024x1024'},
  };
  const session = createCastSession();
  session.remember('history-restore', captureCast(state));

  const imported = importSharedCast(state, payload, officialProfile, {id: 'imported-cast', now: 123});

  assert.equal(imported.id, 'imported-cast');
  assert.equal(imported.time, 123);
  assert.equal(imported.profileId, 'library');
  assert.equal(imported.profileVersion, '0.1.0');
  assert.equal(imported.algorithmVersion, 1);
  assert.equal(imported.seed, 'F3B9B0BC');
  assert.equal(imported.language, 'ja');
  assert.equal(imported.selection.face, 'unknown-normal-entry');
  assert.equal(imported.prompt.ja, payload.cast.prompt);
  assert.equal(state.current.id, imported.id);
  assert.equal(state.current.generated, true);
  assert.equal(state.current.selection.face, 'unknown-normal-entry');
  assert.equal(state.history.some(record => record.id === imported.id), true);
  assert.equal(state.archivedManualMaterials['manual-shared-hair'].en, 'Shared hair');
  assert.equal(state.archivedManualMaterials['manual-legacy-hair'].en, 'Legacy unrelated value');
  const resolvedManual = withArchivedManualMaterials(state.manualMaterials, state.archivedManualMaterials,
    selection, ['hair'], officialProfile);
  assert.equal(resolvedManual.hair.find(entry => entry.id === 'manual-shared-hair').en, 'Shared hair');
  assert.deepEqual(state.manualMaterials, {hair: [{id: 'manual-local', zh: '本地发型', en: 'Local hair', manual: true}]});
  assert.ok(state.apiResources === resources);
  assert.ok(state.prefs === preferences);
  assert.ok(state.locks === locks);

  restoreCapturedCast(state, session.restore());

  assert.equal(state.current.id, current.id);
  assert.deepEqual(state.manualMaterials.hair.map(entry => entry.id), ['manual-local']);
  assert.equal(state.archivedManualMaterials['manual-shared-hair'].id, 'manual-shared-hair');
  assert.ok(state.apiResources === resources);
  assert.ok(state.prefs === preferences);
});

test('imported manual materials survive trimming, reload, backup export and restore', () => {
  const material = {id: 'manual-shared-roundtrip', zh: 'Braids', en: 'Braids', ja: 'Braids', manual: true};
  const current = {...cast(2), id: 'before-shared-roundtrip', time: 1,
    selection: generate(officialProfile, 'before-shared-roundtrip').selection};
  const state = {...model(current), schemaVersion: 1, active: 'library', library: 'library', history: [current],
    profiles: {library: officialProfile}, manualMaterials: {}, archivedManualMaterials: {}};
  const selection = {...generate(officialProfile, 'shared-cast-roundtrip').selection, headAccessory: material.id};
  const payload = {
    cast: {seed: 'F3B9B0BC', selection, language: 'en', prompt: 'Shared prompt',
      profileVersion: officialProfile.profileVersion, algorithmVersion: 1},
    materials: {headAccessory: [material]},
  };

  const imported = importSharedCast(state, payload, officialProfile, {id: 'shared-roundtrip', now: 123});
  const trimmed = trimPromptHistory(state, 1);
  assert.equal(trimmed.history.length, 1);
  assert.equal(trimmed.history[0].id, imported.id);
  assert.equal(trimmed.archivedManualMaterials[material.id].en, material.en);
  assert.equal(Object.hasOwn(trimmed.archivedManualMaterials, archivedManualMaterialKey('headAccessory', material.id)), false);

  const reloaded = initializeLibraryModel(JSON.parse(JSON.stringify({...state, ...trimmed})), officialProfile);
  assert.equal(reloaded.current.selection.headAccessory, material.id);
  assert.equal(reloaded.archivedManualMaterials[material.id].en, material.en);
  assert.equal(reloaded.history[0].id, imported.id);

  const exported = makePromptBackup(reloaded);
  assert.equal(exported.records.length, 1);
  assert.equal(exported.records[0].selection.headAccessory, material.id);
  assert.equal(exported.manualMaterials.headAccessory[0].id, material.id);
  const backup = validatePromptBackup(exported);
  const receiver = initializeLibraryModel(null, officialProfile);
  const restored = mergePromptBackup(receiver, backup, 10).patch;
  assert.equal(restored.history[0].selection.headAccessory, imported.selection.headAccessory);
  assert.equal(restored.archivedManualMaterials[material.id].en, material.en);
});

test('importing a manual ID with different local text remaps only imported cast selection', () => {
  const localMaterial = {id: 'manual-shared-collision', zh: 'Ponytail', en: 'Ponytail', manual: true};
  const previous = {...cast(1), profileId: 'library', time: 1,
    selection: {...generate(officialProfile, 'shared-cast-collision-before').selection, headAccessory: localMaterial.id}};
  const state = {...model(previous), active: 'library', library: 'library', history: [previous], current: previous,
    profiles: {library: officialProfile}, manualMaterials: {headAccessory: [localMaterial]}, archivedManualMaterials: {}};
  const selection = {...generate(officialProfile, 'shared-cast-collision').selection, headAccessory: localMaterial.id};
  const incoming = {id: localMaterial.id, zh: 'Braids', en: 'Braids', ja: 'Braids', manual: true};
  const payload = {
    cast: {seed: 'F3B9B0BC', selection, language: 'en', prompt: 'Shared prompt',
      profileVersion: officialProfile.profileVersion, algorithmVersion: 1},
    materials: {headAccessory: [incoming]},
  };

  const imported = importSharedCast(state, payload, officialProfile, {id: 'shared-collision', now: 123});
  const remappedId = imported.selection.headAccessory;

  assert.notEqual(remappedId, localMaterial.id);
  assert.ok(remappedId.startsWith('manual-'));
  assert.deepEqual({...imported.selection, headAccessory: localMaterial.id}, selection);
  assert.equal(state.history.find(record => record.id === previous.id).selection.headAccessory, localMaterial.id);
  assert.equal(state.manualMaterials.headAccessory[0].en, localMaterial.en);
  assert.equal(state.archivedManualMaterials[remappedId].en, incoming.en);
  assert.equal(Object.hasOwn(state.archivedManualMaterials, localMaterial.id), false);
});

test('importing an identical manual material reuses its existing ID', () => {
  const material = {id: 'manual-shared-identical', zh: 'Ponytail', en: 'Ponytail', manual: true};
  const current = cast(1);
  const state = {...model(current), active: 'library', library: 'library', history: [current],
    profiles: {library: officialProfile}, manualMaterials: {headAccessory: [material]}, archivedManualMaterials: {}};
  const selection = {...generate(officialProfile, 'shared-cast-identical').selection, headAccessory: material.id};
  const payload = {
    cast: {seed: 'F3B9B0BC', selection, language: 'en', prompt: 'Shared prompt',
      profileVersion: officialProfile.profileVersion, algorithmVersion: 1},
    materials: {headAccessory: [{...material}]},
  };

  const imported = importSharedCast(state, payload, officialProfile, {id: 'shared-identical', now: 123});

  assert.equal(imported.selection.headAccessory, material.id);
  assert.equal(state.archivedManualMaterials[material.id].en, material.en);
  assert.equal(state.history[0].selection.headAccessory, current.selection.headAccessory);
});

test('batch design ratings preserve notes, update current, skip deleted rows, and clear design only', () => {
  const current = {...cast(1), feedbackByTarget: {
    design: {rating: '喜欢', target: 'design', note: 'Keep this note', time: 10, selection: {hair: 'hair-1'}},
    image: {rating: '一般', target: 'image', note: 'Keep image rating', time: 11, selection: {hair: 'hair-1'}},
  }};
  const second = {...cast(2), feedbackByTarget: {
    design: {rating: '一般', target: 'design', note: 'Second note', time: 12, selection: {hair: 'hair-2'}},
  }};
  const deleted = {...cast(3), feedbackByTarget: {
    design: {rating: '喜欢', target: 'design', note: 'Deleted row', time: 13, selection: {hair: 'hair-3'}},
  }};
  const state = {...model(current), history: [current, second, deleted],
    promptHistoryDeletions: {[deleted.id]: {deletedAt: Date.now(), restoredAt: 0}}};

  assert.equal(ratePromptHistorySelection(state, [current.id, second.id, deleted.id], '不喜欢', 50), true);
  assert.equal(state.current.feedbackByTarget.design.rating, '不喜欢');
  assert.equal(state.current.feedbackByTarget.design.note, 'Keep this note');
  assert.equal(state.current.feedbackByTarget.design.time, 50);
  assert.equal(state.history[1].feedbackByTarget.design.rating, '不喜欢');
  assert.equal(state.history[1].feedbackByTarget.design.note, 'Second note');
  assert.equal(state.history.length, 2);
  assert.equal(deleted.feedbackByTarget.design.rating, '喜欢');
  assert.equal(deleted.feedbackByTarget.design.note, 'Deleted row');

  assert.equal(ratePromptHistorySelection(state, [current.id], null, 60), true);
  assert.equal(state.current.feedbackByTarget.design, undefined);
  assert.equal(state.current.feedbackByTarget.image.note, 'Keep image rating');
  assert.equal(ratePromptHistorySelection(state, [current.id], null, 61), false);
});

test('editing the displayed deleted cast records only its new generated prompt', () => {
  const current = {...cast(1), generated: true};
  const state = {...model(current), promptHistoryDeletions: {
    [current.id]: {deletedAt: Date.now(), restoredAt: 0},
  }};
  const next = {...cast(2), generated: true};

  const changed = castChange(state, next, true);

  assert.equal(changed.history.some(record => record.id === current.id), false);
  assert.deepEqual(changed.history.map(record => record.id), [next.id]);
});

test('marking the current cast generated stores prompt and time, and appends its history record once', () => {
  const current = {...cast(7), generated: false};
  const state = {...model(current), history: [], promptHistoryDeletions: {}};
  const prompt = {zh: '锁定提示词', en: 'Locked prompt', ja: 'ロック済みのプロンプト'};

  const marked = markCurrentCastGenerated(state, prompt, 123);

  assert.equal(marked.current.generated, true);
  assert.equal(marked.current.time, 123);
  assert.deepEqual(marked.current.prompt, prompt);
  assert.deepEqual(marked.history, [marked.current]);
  assert.equal(current.generated, false);
  assert.equal(state.history.length, 0);

  const repeated = markCurrentCastGenerated({...state, ...marked}, prompt, 123);
  assert.equal(repeated.history.length, 1);
  assert.ok(repeated.history === marked.history);
});

test('locked prompt preparation generates only for a locked draft cast', () => {
  const current = {...cast(8), generated: false};
  const state = {...model(current), history: [], promptHistoryDeletions: {}};
  const prompt = {zh: '锁定提示词', en: 'Locked prompt', ja: 'ロック済みのプロンプト'};
  let calls = 0;
  const generate = castRecord => {
    calls++;
    assert.ok(castRecord === current);
    return prompt;
  };

  const prepared = prepareLockedPrompt(state, true, generate, 456);
  assert.equal(calls, 1);
  assert.equal(prepared.current.generated, true);
  assert.equal(prepared.current.time, 456);
  assert.deepEqual(prepared.current.prompt, prompt);
  assert.deepEqual(prepared.history, [prepared.current]);
  assert.equal(prepareLockedPrompt(state, false, generate, 789), null);
  assert.equal(prepareLockedPrompt({...state, current: {...current, generated: true}}, true, generate, 789), null);
  assert.equal(calls, 1);
});

test('marking a deleted current cast generated does not reattach its prompt to History', () => {
  const current = {...cast(9), generated: false};
  const state = {...model(current), history: [], promptHistoryDeletions: {
    [current.id]: {deletedAt: Date.now(), restoredAt: 0},
  }};

  const marked = markCurrentCastGenerated(state, current.prompt, 321);

  assert.equal(marked.current.generated, true);
  assert.equal(marked.history.length, 0);
});

test('generating prompt for a deleted current cast does not reattach it to history', async () => {
  const current = {...cast(4), generated: false};
  const state = {current, history: [], promptHistoryDeletions: {
    [current.id]: {deletedAt: Date.now(), restoredAt: 0},
  }};
  let generated;
  const generatePrompt = createPromptGeneration({
    getState: () => state,
    generate: async () => ({zh: '生成的提示词', en: 'Generated prompt'}),
    onGenerated(value) { generated = value; Object.assign(state, value); },
    onOpen() {}, onBusy() {}, onError() {}, now: () => 200,
  });

  await generatePrompt();

  assert.equal(generated.current.id, current.id);
  assert.deepEqual(generated.history, []);
});

test('undo restores a deleted cast as current but removes its stale history copy', () => {
  const deleted = {...cast(1), generated: true};
  const state = {...model(deleted), promptHistoryDeletions: {
    [deleted.id]: {deletedAt: Date.now(), restoredAt: 0},
  }};
  const snapshot = captureCast(state);
  state.current = cast(2);
  state.history = [state.current, structuredClone(deleted)];

  restoreCapturedCast(state, snapshot);

  assert.equal(state.current.id, deleted.id);
  assert.deepEqual(state.history.map(record => record.id), ['cast-2']);
});

test('a deleted locked library value stays archived, locked, selectable and marked for display', () => {
  const state = model({...cast(1), selection: {...cast(1).selection, hair: 'shared-id', expression: 'shared-id'}});
  state.locks = ['hair', 'expression'];
  const oldProfile = {pools: {hair: [{id: 'shared-id', zh: '旧发型', en: 'Old hairstyle'}]}};
  const nextProfile = {pools: {
    hair: [{id: 'new-hair', zh: '新发型', en: 'New hairstyle'}],
    expression: [{id: 'shared-id', zh: '明亮', en: 'Bright'}],
  }};

  archiveLockedLibraryValues(state, nextProfile, [oldProfile], ['hair']);

  const manual = withArchivedManualMaterials({}, state.archivedManualMaterials,
    {hair: 'shared-id', expression: 'shared-id'}, ['hair', 'expression']);
  const fixed = availableSelection(nextProfile, {hair: 'shared-id'}, manual);
  assert.deepEqual(fixed, {hair: 'shared-id'});
  assert.deepEqual(manual.hair.map(entry => entry.en), ['Old hairstyle']);
  assert.equal(manual.expression, undefined);
  assert.equal(isArchivedLockedValue(state, 'hair'), true);
  assert.equal(isArchivedLockedValue(state, 'expression'), false);
  assert.equal(state.locks.includes('hair'), true);
  nextProfile.pools.hair.push(oldProfile.pools.hair[0]);
  archiveLockedLibraryValues(state, nextProfile, [oldProfile], ['hair']);
  assert.equal(isArchivedLockedValue(state, 'hair'), false);
  setCastLock(state, 'hair', false);
  assert.equal(isArchivedLockedValue(state, 'hair'), false);
});

test('restoring a historical style removed from the library archives and locks it for every roll', () => {
  const oldProfile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const removedStyle = oldProfile.styles.find(entry => entry.id !== oldProfile.settings.defaultStyle);
  const selection = {...generate(oldProfile, 'historical-style').selection, style: removedStyle.id};
  const record = {...cast(1), profileId: 'old-library', selection};
  const state = model(record);
  state.profiles['old-library'] = oldProfile;
  state.prefs.style = oldProfile.settings.defaultStyle;

  const libraryProfile = structuredClone(oldProfile);
  libraryProfile.styles = libraryProfile.styles.filter(entry => entry.id !== removedStyle.id);

  assert.equal(restoreHistoricalStyle(state, record, oldProfile, libraryProfile), true);
  assert.equal(state.prefs.style, removedStyle.id);
  assert.equal(state.prefs.styleAuto, undefined);
  assert.equal(isArchivedLockedValue(state, 'style'), true);

  const manual = withArchivedManualMaterials(state.manualMaterials, state.archivedManualMaterials,
    selection, ['style']);
  const archived = state.archivedManualMaterials[JSON.stringify(['style', removedStyle.id])];
  assert.deepEqual(manual.style, [{...removedStyle, archivedFromLibrary: true}]);
  assert.equal(archived.id, removedStyle.id);

  for (const seed of ['historical-style-roll-1', 'historical-style-roll-2']) {
    const selected = {style: state.prefs.style};
    const fixed = availableSelection(libraryProfile, selected, manual);
    assert.deepEqual(fixed, selected);
    assert.deepEqual(missingLockedValues(state, selected, fixed), []);
    assert.equal(generate(libraryProfile, seed, {fixed, manual}).selection.style, removedStyle.id);
  }
});

test('restoring an already archived style works when historical profile no longer contains it', () => {
  const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const removedStyle = profile.styles.find(entry => entry.id !== profile.settings.defaultStyle);
  const libraryProfile = structuredClone(profile);
  libraryProfile.styles = libraryProfile.styles.filter(entry => entry.id !== removedStyle.id);
  const selection = {...generate(libraryProfile, 'archived-history').selection, style: removedStyle.id};
  const record = {...cast(1), profileId: 'library', selection};
  const currentSelection = {...generate(libraryProfile, 'current-style').selection,
    style: profile.settings.defaultStyle};
  const state = model({...cast(2), selection: currentSelection});
  state.profiles.library = libraryProfile;
  state.prefs.style = profile.settings.defaultStyle;
  setCastLock(state, 'style', false);
  assert.equal(state.prefs.styleAuto, true);
  state.current = record;
  state.history = [record];
  state.archivedManualMaterials = {
    [JSON.stringify(['style', removedStyle.id])]: {...removedStyle, archivedFromLibrary: true},
  };

  assert.equal(restoreHistoricalStyle(state, record, libraryProfile, libraryProfile), true);
  assert.equal(state.prefs.style, removedStyle.id);
  assert.equal(state.prefs.styleAuto, undefined);
  assert.equal(isArchivedLockedValue(state, 'style'), true);

  const manual = withArchivedManualMaterials(state.manualMaterials, state.archivedManualMaterials,
    selection, ['style']);
  const fixed = availableSelection(libraryProfile, {style: state.prefs.style}, manual);
  assert.deepEqual(fixed, {style: removedStyle.id});
  assert.equal(generate(libraryProfile, 'archived-history-roll', {fixed, manual}).selection.style, removedStyle.id);
});

test('restoring a missing legacy style keeps its lock when no material definition survives', () => {
  const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const missingStyle = 'legacy-style-without-definition';
  const selection = {...generate(profile, 'missing-legacy-style').selection, style: missingStyle};
  const record = {...cast(1), selection};
  const state = model(record);
  state.prefs.style = profile.settings.defaultStyle;

  assert.equal(restoreHistoricalStyle(state, record, profile, profile), true);
  assert.equal(state.prefs.style, missingStyle);
  assert.equal(state.prefs.styleAuto, undefined);
  assert.equal(isArchivedLockedValue(state, 'style'), false);

  const fixed = availableSelection(profile, {style: state.prefs.style}, state.manualMaterials);
  assert.deepEqual(fixed, {});
  assert.deepEqual(missingLockedValues(state, {style: state.prefs.style}, fixed), ['style']);
});

test('restoring a style that remains available updates the preference without changing its lock', () => {
  const profile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const style = profile.settings.defaultStyle;
  const selection = {...generate(profile, 'available-history-style').selection, style};
  const record = {...cast(1), selection};
  const state = model(record);
  state.prefs.style = 'another-style';

  assert.equal(restoreHistoricalStyle(state, record, profile, profile), false);
  assert.equal(state.prefs.style, style);
  assert.equal(state.prefs.styleAuto, true);
  assert.equal(isArchivedLockedValue(state, 'style'), false);
});

test('a locked value with no recoverable library entry blocks a roll without releasing its lock', () => {
  const state = model({...cast(1), selection: {...cast(1).selection, hair: 'missing-hair'}});
  state.locks = ['hair'];

  assert.deepEqual(missingLockedValues(state, {hair: 'missing-hair'}, {}), ['hair']);
  assert.deepEqual(state.locks, ['hair']);
});

test('a roll keeps an archived locked value and retains its lock', () => {
  const state = model();
  const previousProfile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const removed = previousProfile.pools.hair[0];
  state.current.selection.hair = removed.id;
  state.locks = ['hair'];

  const nextProfile = structuredClone(previousProfile);
  nextProfile.pools.hair = nextProfile.pools.hair.filter(entry => entry.id !== removed.id);
  archiveLockedLibraryValues(state, nextProfile, [previousProfile], ['hair']);

  const manual = withArchivedManualMaterials({}, state.archivedManualMaterials, {hair: removed.id}, ['hair']);
  for (const seed of ['locked-archive-test-1', 'locked-archive-test-2']) {
    const fixed = availableSelection(nextProfile, {hair: removed.id}, manual);
    const result = generate(nextProfile, seed, {fixed, manual});
    state.locks = state.locks.filter(key => Object.hasOwn(fixed, key));

    assert.equal(result.selection.hair, removed.id);
    assert.deepEqual(state.locks, ['hair']);
  }
});

test('a deleted locked palette keeps its locked hair color during generation', () => {
  const previousProfile = JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8'));
  const palette = previousProfile.palettes[0];
  const hairColor = palette.hairColors[0].zh;
  const state = model({...cast(1), selection: {...cast(1).selection, palette: palette.id, hairColor}});
  state.locks = ['palette', 'hairColor'];
  const nextProfile = structuredClone(previousProfile);
  nextProfile.palettes = nextProfile.palettes.filter(entry => entry.id !== palette.id);

  archiveLockedLibraryValues(state, nextProfile, [previousProfile], ['palette', 'hairColor']);
  const manual = withArchivedManualMaterials({}, state.archivedManualMaterials, state.current.selection, ['palette', 'hairColor']);
  const fixed = availableSelection(nextProfile, state.current.selection, manual);
  const result = generate(nextProfile, 'locked-palette-test', {fixed, manual});

  assert.equal(result.selection.palette, palette.id);
  assert.equal(result.selection.hairColor, hairColor);
  assert.equal(isArchivedLockedValue(state, 'palette'), true);
  assert.equal(isArchivedLockedValue(state, 'hairColor'), true);
});

test('History restore captures the replaced cast for Undo and the recent-cast strip', () => {
  const state = model(cast(2));
  const session = createCastSession();
  const replaced = captureCast(state);

  session.remember('history-restore', replaced);
  state.current = cast(1);

  assert.deepEqual(session.recent(state.current).map(({record}) => record.id), ['cast-2', 'cast-1']);
  restoreCapturedCast(state, session.restore());
  assert.equal(state.current.id, 'cast-2');
});

test('undo keeps only the most recent bounded entries', () => {
  const session = createCastSession();
  for (let n = 1; n <= castUndoLimit + 2; n++) session.remember('roll', entry(n));
  for (let n = castUndoLimit + 2; n >= 3; n--) assert.equal(session.restore().record.seed, `seed-${n}`);
  assert.equal(session.restore(), null);
});

test('manual edit auto-lock and undo restore the exact value, variant, prompt edit and previous lock state', () => {
  for (const beforeLocked of [false, true]) {
    const state = model();
    state.current.selection.hair = 'manual-hair';
    state.manualMaterials.hair = [{id: 'manual-hair', zh: '短发', en: 'Short hair', manual: true}];
    setCastLock(state, 'hair', beforeLocked);
    const session = createCastSession();
    session.remember('edit', captureCast(state));

    const {entry, replaced} = resolveManualMaterial(state.manualMaterials.hair, '短发', 'Short cropped hair');
    state.manualMaterials.hair = [entry];
    state.archivedManualMaterials = {[replaced.id]: replaced};
    state.current = {...cast(2), selection: {...state.current.selection, hair: entry.id}};
    setCastLock(state, 'hair', true);
    assert.ok(state.locks.includes('hair'));
    const restored = restoreCapturedCast(state, session.restore());
    assert.deepEqual(restored, {...cast(1), selection: {...cast(1).selection, hair: 'manual-hair'}});
    assert.equal(state.locks.includes('hair'), beforeLocked);
    assert.notEqual(entry.id, replaced.id);
    assert.equal(state.archivedManualMaterials[restored.selection.hair].en, 'Short hair');
    assert.deepEqual(state.manualMaterials.hair, [entry]);
  }
});

test('one undo keeps newly saved materials from either a row edit or AI Fill', () => {
  const profile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));
  const row = 'faceShape';
  const zh = '星形脸', en = 'Star-shaped face', ja = '星形の顔';
  for (const change of ['edit', 'ai-fill']) {
    const previous = {...cast(1), selection: generate(profile, 'before-custom-edit').selection};
    const state = model(previous);
    state.profiles.library = profile;
    state.locks = [];
    const session = createCastSession();
    session.remember(change, captureCast(state));

    const entry = change === 'edit'
      ? resolveManualMaterial(materialChoices(profile, row, previous.selection), zh, en).entry
      : prepareAiFill(profile, {[row]: {id: '', zh, en, ja}}).materialChanges[0].entry;
    state.manualMaterials[row] = [entry];
    state.current = {...cast(2), selection: {...previous.selection, [row]: entry.id}};
    setCastLock(state, row, true);

    restoreCapturedCast(state, session.restore());
    assert.deepEqual(state.current.selection, previous.selection, change);
    assert.equal(state.locks.includes(row), false, change);
    assert.equal(state.manualMaterials[row][0].id, entry.id, change);
    assert.equal(session.restore(), null, change);
  }
});

test('external locks invalidate the controls even when current cast and library are unchanged', () => {
  const previous = model();
  const next = structuredClone(previous);
  const slots = ['hair', 'prop', 'branch', 'style'];
  next.locks.push('hair');
  assert.equal(castLocksChanged(slots, previous, next), true);
  next.locks = previous.locks.slice();
  next.prefs.exploration = .9;
  assert.equal(castLocksChanged(slots, previous, next), false);
  setCastLock(next, 'style', true);
  assert.equal(castLocksChanged(slots, previous, next), true);
});

test('undo restores cast state while preserving current design and per-image feedback', () => {
  const state = model();
  const original = state.current;
  original.feedback = {rating: '喜欢', target: 'design', note: 'Design note', time: 10};
  original.feedbackByTarget = {design: original.feedback};
  original.imageFeedbackByResult = {
    'image-before-roll': {'0': {rating: '一般', target: 'image', note: 'First image', time: 11}},
  };
  const session = createCastSession();
  session.remember('roll', captureCast(state));

  state.current = cast(2);
  state.history = [state.current, {...original, imageFeedbackByResult: {
    ...original.imageFeedbackByResult,
    'image-after-roll': {'1': {rating: '不喜欢', target: 'image', note: 'Second image', time: 12}},
  }}];
  state.current.feedback = {rating: '一般', target: 'design', note: 'Updated note', time: 13};
  state.history[1].feedback = state.current.feedback;
  state.current.feedbackByTarget = {design: state.current.feedback};
  state.history[1].feedbackByTarget = state.current.feedbackByTarget;

  const restored = restoreCapturedCast(state, session.restore());
  assert.equal(restored.id, original.id);
  assert.equal(restored.selection.hair, original.selection.hair);
  assert.equal(restored.feedback.note, 'Updated note');
  assert.deepEqual(Object.keys(restored.imageFeedbackByResult).sort(), ['image-after-roll', 'image-before-roll']);
  assert.equal(restored.imageFeedbackByResult['image-after-roll']['1'].note, 'Second image');
  assert.equal(state.history[1].imageFeedbackByResult['image-after-roll']['1'].note, 'Second image');
});

test('branch Auto and style use their existing lock preferences and restore with other locks', () => {
  const state = model();
  setCastLock(state, 'branch', true);
  const before = captureCast(state);
  setCastLock(state, 'branch', false);
  setCastLock(state, 'style', true);
  setCastLock(state, 'prop', false);
  state.prefs.exploration = .8;
  assert.deepEqual(state.prefs, {branch: '', style: 'ink', exploration: .8});
  restoreCapturedCast(state, before);
  assert.deepEqual(state.prefs, {branch: 'dream', style: 'ink', styleAuto: true, exploration: .8});
  assert.deepEqual(state.locks, ['prop']);
});

test('restoring a pruned cast recovers its profile and archived materials without altering the active library', () => {
  const state = model({...cast(1), profileId: 'old-profile', selection: {hair: 'manual-hair'}});
  state.profiles['old-profile'] = {profileVersion: 'old'};
  state.archivedManualMaterials = {'manual-hair': {id: 'manual-hair', zh: '短发', en: 'Short hair', manual: true}};
  const snapshot = captureCast(state);
  state.current = cast(2);
  state.history = [state.current];
  delete state.profiles['old-profile'];
  delete state.archivedManualMaterials['manual-hair'];
  restoreCapturedCast(state, snapshot);
  assert.equal(state.active, 'old-profile');
  assert.equal(state.library, 'library');
  assert.deepEqual(state.profiles['old-profile'], {profileVersion: 'old'});
  assert.equal(state.archivedManualMaterials['manual-hair'].en, 'Short hair');
});

test('Roll is disabled only when every slot including style is locked', () => {
  const keys = ['branch', 'hair', 'style'];
  const locked = new Set(keys);
  assert.equal(canRollCast(keys, key => locked.has(key)), false);
  for (const key of keys) {
    locked.delete(key);
    assert.equal(canRollCast(keys, slot => locked.has(slot)), true);
    locked.add(key);
  }
});

test('Undo retains the latest image notes even when retention has archived that cast', () => {
  const state = model();
  const first = state.current;
  const old = {rating: '一般', target: 'image', note: 'Cleared after the roll'};
  first.imageFeedbackByResult = {'old-batch': {0: old}};
  const snapshot = captureCast(state);
  state.current = cast(2);
  state.history = [state.current];
  const latest = {rating: '喜欢', target: 'image', note: 'Rated after the cast was archived'};
  state.imageRatingOwners = {[first.id]: {imageFeedbackByResult: {'new-batch': {0: latest}}}};

  const restored = restoreCapturedCast(state, snapshot);

  assert.equal(restored.id, first.id);
  assert.deepEqual(restored.imageFeedbackByResult, {'new-batch': {0: latest}});
});

test('recent casts show at most seven distinct casts including current and restore to the selected point', () => {
  const session = createCastSession();
  session.remember('unlock-all', entry(1));
  assert.deepEqual(session.recent(cast(1)), []);
  for (let n = 1; n <= 9; n++) session.remember('roll', entry(n));
  session.remember('unlock-all', entry(10));
  const entries = session.recent(cast(10));
  assert.deepEqual(entries.map(({record}) => record.id), [4, 5, 6, 7, 8, 9, 10].map(n => `cast-${n}`));
  assert.equal(entries.at(-1).current, true);
  const restored = session.restore(entries.find(({record}) => record.id === 'cast-6').index);
  assert.equal(restored.record.id, 'cast-6');
  assert.equal(session.recent(restored.record).at(-1).record.id, 'cast-6');
  assert.equal(session.restore().record.id, 'cast-5');
});
