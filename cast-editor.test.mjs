import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {castEditorKeyAction, castEntryText, castPopoverHorizontalBounds, castPopoverViewport, castSheetBottomInset, castSheetTabOrder,
  castSheetTabWrap, filterCastChoices, moveCastEditorActive, paletteChoicePresentation, prefillManualEditor, renderPaletteChoice} from './cast-editor.mjs';
import {localizedText, validate} from './engine.mjs';

class MockElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.className = '';
    this.title = '';
    this.textContent = '';
    this.style = {};
    this.children = [];
    this.attributes = new Map();
    this.classes = new Set();
    this.classList = {
      add: name => this.classes.add(name),
      contains: name => this.classes.has(name),
    };
  }

  append(...children) {
    this.children.push(...children);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return '<' + this.tagName + '>';
  }
}

const displayProfile = validate(JSON.parse(readFileSync(new URL('./library/official.json', import.meta.url), 'utf8')));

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

test('palette choices expose localized names, swatches, and searchable long descriptions', () => {
  const palette = {
    id: 'quiet-lake',
    name: {zh: '静湖', en: 'Quiet lake', ja: '静かな湖'},
    zh: '浅湖蓝与奶白，少量金色点缀',
    en: 'pale lake blue and ivory with small gold accents',
    ja: '淡い湖の青とアイボリーに、少量の金色',
    colors: {
      main: {hex: '#a1c7d7'},
      sub: {hex: '#f5f0e4'},
      accent: {hex: '#c7a654'},
    },
  };
  const present = (choice, language) => paletteChoicePresentation(choice, language, (item, lang) => item[lang]);
  const displayText = (choice, language) => present(choice, language)?.name ?? choice[language];

  assert.deepEqual(present(palette, 'en'), {
    name: 'Quiet lake',
    description: palette.en,
    inks: ['#a1c7d7', '#f5f0e4', '#c7a654'],
  });
  assert.equal(displayText(palette, 'ja'), '静かな湖');
  assert.deepEqual(filterCastChoices([palette], '静かな', displayText), [palette]);
  assert.deepEqual(filterCastChoices([palette], 'gold accents', displayText), [palette]);
  assert.deepEqual(present({...palette, colors: {main: palette.colors.main}}, 'en').inks,
    ['#a1c7d7', 'transparent', 'transparent']);
  assert.equal(paletteChoicePresentation({id: 'plain', zh: '旧配色'}, 'zh'), null);
});

test('palette option markup includes shared swatches, localized name, and long description', () => {
  const palette = {
    id: 'quiet-lake',
    name: {zh: '静湖', en: 'Quiet lake', ja: '静かな湖'},
    zh: '浅湖蓝与奶白，少量金色点缀',
    en: 'pale lake blue and ivory with small gold accents',
    ja: '淡い湖の青とアイボリーに、少量の金色',
    colors: {
      main: {hex: '#a1c7d7'},
      sub: {hex: '#f5f0e4'},
      accent: {hex: '#c7a654'},
    },
  };
  const previousDocument = globalThis.document;
  globalThis.document = {createElement: tagName => new MockElement(tagName)};
  try {
    const option = new MockElement('div');
    const name = new MockElement('span');
    name.textContent = 'Quiet lake';
    const presentation = paletteChoicePresentation(palette, 'en', (choice, language) => choice[language]);

    assert.equal(renderPaletteChoice(option, name, presentation), true);
    assert.ok(option.classList.contains('cast-editor__option--palette'));
    assert.equal(option.title, palette.en);
    assert.equal(option.attributes.get('aria-description'), palette.en);
    assert.equal(option.children.length, 2);
    assert.equal(option.children[0].className, 'swatches');
    assert.equal(option.children[0].attributes.get('aria-hidden'), 'true');
    assert.equal(option.children[0].children.length, 3);
    assert.equal(option.children[0].children[0].style.backgroundColor, '#a1c7d7');
    assert.equal(option.children[0].children[1].style.backgroundColor, '#f5f0e4');
    assert.equal(option.children[0].children[2].style.backgroundColor, '#c7a654');
    assert.equal(option.children[1].className, 'cast-editor__palette-copy');
    assert.ok(option.children[1].children[0] === name, 'palette option keeps its localized name');
    assert.equal(option.children[1].children[0].textContent, 'Quiet lake');
    assert.equal(option.children[1].children[1].className, 'cast-editor__palette-description');
    assert.equal(option.children[1].children[1].textContent, palette.en);

    const plainOption = new MockElement('div');
    assert.equal(renderPaletteChoice(plainOption, name, null), false);
    assert.equal(plainOption.children.length, 0);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('cast entry display replaces streak placeholders with selected palette names in every language', () => {
  const entry = displayProfile.pools.streak.find(item => item.id === 'bangs_streak');
  const palette = displayProfile.palettes.find(item => item.id === 'strawberry');
  const selection = {palette: palette.id, streak: entry.id};

  assert.ok(entry.zh.includes('{accent}'));
  for (const language of ['zh', 'en', 'ja']) {
    const shown = castEntryText({
      key: 'streak',
      selection,
      entry,
      profile: displayProfile,
      language,
      preferName: true,
    });
    const expected = entry[language].replaceAll('{accent}', localizedText(palette.colors.accent, language));
    assert.equal(shown, expected, language);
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
