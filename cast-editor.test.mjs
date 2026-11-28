import assert from 'node:assert/strict';
import {test} from 'node:test';
import {castEditorKeyAction, castPopoverHorizontalBounds, castPopoverViewport, castSheetBottomInset, castSheetTabOrder,
  castSheetTabWrap, filterCastChoices, moveCastEditorActive, prefillManualEditor} from './cast-editor.mjs';

const choices = [
  {id: 'white-bob', zh: '白色短发', en: 'white bob', ja: '白髪のボブ'},
  {id: 'mint-eyes', zh: '薄荷色眼睛', en: 'mint eyes'},
  {id: 'blue-bob', zh: '蓝色短发', en: 'blue bob'}
];

test('an editor opened beside the drawer fits within the settings zone', () => {
  assert.deepEqual(castPopoverHorizontalBounds(1280), {left: 8, right: 1272, width: 1264});
  assert.deepEqual(castPopoverHorizontalBounds(1280, {left: 282, right: 744}), {
    left: 282, right: 744, width: 462,
  });
  assert.deepEqual(castPopoverHorizontalBounds(1280, {left: 282, right: 488}), {
    left: 282, right: 488, width: 206,
  });
});

test('editor search matches material text in every available language', () => {
  const displayText = choice => choice.en;
  const englishText = choice => choice.id === 'sweet-branch' ? 'Sweet branch' : choice.en;
  const searchable = [...choices, {id: 'sweet-branch', zh: '甜系分支'}];

  assert.deepEqual(filterCastChoices(choices, '短发', displayText).map(choice => choice.id), ['white-bob', 'blue-bob']);
  assert.deepEqual(filterCastChoices(choices, 'MINT', displayText).map(choice => choice.id), ['mint-eyes']);
  assert.deepEqual(filterCastChoices(choices, '白髪', displayText).map(choice => choice.id), ['white-bob']);
  assert.deepEqual(filterCastChoices(searchable, 'sweet', displayText, englishText).map(choice => choice.id), ['sweet-branch']);
  assert.deepEqual(filterCastChoices(choices, '  ', displayText), choices);
});

test('editor search resolves synthetic choice labels for every page language', () => {
  const automatic = {id: null, zh: '自动'};
  const displayText = (choice, language) => ({zh: '自动', en: 'Automatic', ja: '自動'})[language];

  for (const query of ['自动', 'Automatic', '自動']) {
    assert.deepEqual(filterCastChoices([automatic], query, displayText).map(choice => choice.id), [null]);
  }
});

test('editor keyboard navigation wraps arrows and reaches Home and End', () => {
  assert.equal(moveCastEditorActive(-1, 3, 'ArrowDown'), 0);
  assert.equal(moveCastEditorActive(-1, 3, 'ArrowUp'), 2);
  assert.equal(moveCastEditorActive(2, 3, 'ArrowDown'), 0);
  assert.equal(moveCastEditorActive(0, 3, 'ArrowUp'), 2);
  assert.equal(moveCastEditorActive(2, 3, 'Home'), 0);
  assert.equal(moveCastEditorActive(0, 3, 'End'), 2);
  assert.equal(moveCastEditorActive(0, 0, 'ArrowDown'), -1);
});

test('editor key actions leave Escape to the IME during composition', () => {
  assert.equal(castEditorKeyAction({key: 'ArrowDown'}), 'move');
  assert.equal(castEditorKeyAction({key: 'Enter'}), 'activate');
  assert.equal(castEditorKeyAction({key: 'Escape', isComposing: true}), 'ignore');
  assert.equal(castEditorKeyAction({key: 'Escape'}), 'close');
  assert.equal(castEditorKeyAction({key: 'Tab'}), 'leave');
  assert.equal(castEditorKeyAction({key: 'Enter', isComposing: true}), 'ignore');
  assert.equal(castEditorKeyAction({key: 'Enter', keyCode: 229}), 'ignore');
  assert.equal(castEditorKeyAction({key: 'Home', shiftKey: true}), 'ignore');
  assert.equal(castEditorKeyAction({key: 'Enter', ctrlKey: true}), 'ignore');
});

test('the cast popover fits between the shell bars and within the visible viewport', () => {
  for (const height of [720, 900, 1080]) {
    assert.deepEqual(castPopoverViewport(height, {top: 72, bottom: height - 72}), {top: 72, bottom: height - 72});
  }
  assert.deepEqual(castPopoverViewport(600, {top: -20, bottom: 650}), {top: 0, bottom: 600});
});

test('touch sheet wraps Tab through only editor controls', () => {
  const searchMode = castSheetTabOrder('Close', 'Search', [], false);
  const manualMode = castSheetTabOrder('Close', 'Search', ['Back', 'Value', 'English field', 'Use entry'], true);

  assert.deepEqual(searchMode, ['Close', 'Search']);
  assert.equal(castSheetTabWrap(searchMode, 'Search', false), 'Close');
  assert.equal(castSheetTabWrap(searchMode, 'Close', true), 'Search');
  assert.equal(castSheetTabWrap(searchMode, 'Search', true), undefined);
  assert.equal(castSheetTabWrap(searchMode, 'Close', false), undefined);
  assert.equal(castSheetTabWrap(manualMode, 'Use entry', false), 'Close');
  assert.deepEqual(manualMode, ['Close', 'Back', 'Value', 'English field', 'Use entry']);
  assert.equal(castSheetTabWrap(manualMode, 'Close', true), 'Use entry');
  assert.equal(castSheetTabWrap(manualMode, 'Value', true), undefined);
  assert.equal(castSheetTabWrap(manualMode, 'Value', false), undefined);
});

test('touch sheet stays flush with the visual viewport above the keyboard', () => {
  assert.equal(castSheetBottomInset(844, 844, 0), 0);
  assert.equal(castSheetBottomInset(844, 500, 0), 344);
  assert.equal(castSheetBottomInset(844, 500, 60), 284);
  assert.equal(castSheetBottomInset(844, 820, 30), 0);
});

test('manual editor prefill follows the active language and display fallback', () => {
  const branch = {id: 'sweet', zh: '甜系分支', en: 'Sweet style', ja: '甘めのスタイル'};
  const manual = {id: 'manual-hair', zh: '自定义发型', en: 'Custom hairstyle', ja: 'カスタムヘア', manual: true};
  const englishSame = {id: 'manual-latin', zh: 'Moonlight', en: 'Moonlight', ja: 'Moonlight', manual: true};
  const englishText = choice => choice?.en || '';
  const displayText = language => choice => choice?.[language] || choice?.en || '';

  assert.deepEqual(prefillManualEditor(branch, 'zh', displayText('zh'), englishText), {value: branch.zh, english: ''});
  assert.deepEqual(prefillManualEditor(branch, 'en', displayText('en'), englishText), {value: branch.en, english: ''});
  assert.deepEqual(prefillManualEditor(branch, 'ja', displayText('ja'), englishText), {value: branch.ja, english: ''});
  assert.deepEqual(prefillManualEditor(manual, 'zh', displayText('zh'), englishText), {value: manual.zh, english: manual.en});
  assert.deepEqual(prefillManualEditor(manual, 'en', displayText('en'), englishText), {value: manual.en, english: ''});
  assert.deepEqual(prefillManualEditor(manual, 'ja', displayText('ja'), englishText), {value: manual.ja, english: manual.en});
  assert.deepEqual(prefillManualEditor(englishSame, 'ja', displayText('ja'), englishText), {value: englishSame.ja, english: ''});
});

test('manual editor falls back to displayed text when active-language field is absent', () => {
  const manual = {id: 'manual-cjk', zh: '自定义发型', en: 'Custom hairstyle', manual: true};
  const displayText = choice => choice.en;
  const englishText = choice => choice.en;

  assert.deepEqual(prefillManualEditor(manual, 'ja', displayText, englishText), {value: manual.en, english: ''});
  assert.deepEqual(prefillManualEditor({id: 'numeric', zh: '年份', en: '1985'}, 'en', displayText), {value: '1985', english: ''});
});
