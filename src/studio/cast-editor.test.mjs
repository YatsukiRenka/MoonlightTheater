import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {castEditorKeyAction, castEntryText, castPopoverHorizontalBounds, castPopoverViewport, castSheetBottomInset, castSheetTabOrder,
  castSheetTabWrap, castWeightLabel, filterCastChoices, mountCastEditor, moveCastEditorActive, namedChoicePresentation,
  paletteChoicePresentation, prefillManualEditor, renderNamedChoice, renderPaletteChoice} from './cast-editor.mjs';
import {localizedText, validate} from '../engine/engine.mjs';

class MockElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.className = '';
    this.title = '';
    this.value = '';
    this.textContent = '';
    this.isConnected = true;
    this.dataset = {};
    this.style = {setProperty(name, value) { this[name] = value; }};
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.classes = new Set();
    this.classList = {
      add: name => this.classes.add(name),
      contains: name => this.classes.has(name),
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
    };
  }

  append(...children) {
    this.children.push(...children);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name) { this.attributes.delete(name); }
  replaceChildren() { this.children = []; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  focus() { document.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  remove() { this.isConnected = false; }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return '<' + this.tagName + '>';
  }
}

const displayProfile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));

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

test('named option markup uses localized name and long description without swatches', () => {
  const entry = displayProfile.presentations.find(choice => choice.id === 'white_fullbody');
  const displayText = (choice, language) => namedChoicePresentation(choice, language)?.name || choice[language];
  const previousDocument = globalThis.document;
  globalThis.document = {createElement: tagName => new MockElement(tagName)};

  try {
    for (const language of ['zh', 'en', 'ja']) {
      const presentation = namedChoicePresentation(entry, language);
      assert.equal(presentation.name, entry.name[language], language);
      assert.equal(presentation.description, entry[language], language);
      assert.deepEqual(filterCastChoices([entry], entry.name[language], displayText), [entry], `${language} name`);
      assert.deepEqual(filterCastChoices([entry], entry[language], displayText), [entry], `${language} text`);
    }

    const templatedEntry = {
      ...entry,
      zh: '{accent}背景中的全身立绘',
      en: 'full-body portrait against {accent} background',
      ja: '{accent}背景の全身立ち絵',
    };
    const resolvedDescription = (choice, language) => choice[language].replace('{accent}', 'Vermilion');
    assert.deepEqual(filterCastChoices([templatedEntry], 'vermilion', displayText, undefined, resolvedDescription),
      [templatedEntry], 'search includes the resolved secondary description');

    const option = new MockElement('div');
    const name = new MockElement('span');
    name.textContent = entry.name.en;
    assert.equal(renderNamedChoice(option, name, namedChoicePresentation(entry, 'en')), true);
    assert.ok(option.classList.contains('cast-editor__option--palette'));
    assert.equal(option.title, entry.en);
    assert.equal(option.attributes.get('aria-description'), entry.en);
    assert.equal(option.children.length, 1);
    assert.equal(option.children[0].className, 'cast-editor__palette-copy');
    assert.ok(option.children[0].children[0] === name, 'named option keeps localized name as primary text');
    assert.equal(option.children[0].children[1].className, 'cast-editor__palette-description');
    assert.equal(option.children[0].children[1].textContent, entry.en);
    assert.equal(option.children.some(child => child.className === 'swatches'), false);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('unweighted rows have no weight label in cast options or row share display', () => {
  assert.equal(castWeightLabel({weighted: false}, '13%', '固定'), '');
  assert.equal(castWeightLabel({weighted: true}, '13%', '固定'), '13%');
  assert.equal(castWeightLabel({weighted: true}, null, '固定'), '固定');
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
  assert.deepEqual(castPopoverViewport(330, {top: 56, bottom: 700}, 180), {top: 180, bottom: 510});
});

function mountLongList(t, {width, height, triggerTop, visualViewport}) {
  const rowHeight = 48;
  const chromeHeight = 64;
  const main = {getBoundingClientRect: () => ({top: 56, bottom: height - 56})};
  const row = new MockElement('tr');
  const trigger = new MockElement('button');
  row.getBoundingClientRect = trigger.getBoundingClientRect = () => ({
    top: triggerTop, bottom: triggerTop + rowHeight, left: 80, right: 240,
  });
  row.closest = selector => selector === 'main' ? main : null;
  trigger.closest = () => null;
  trigger.parentElement = row;
  const body = new MockElement('body');
  const viewport = visualViewport && Object.assign(new EventTarget(), visualViewport);
  let list;
  let panel;
  const mockDocument = {
    body,
    addEventListener() {},
    createTextNode: textContent => ({textContent}),
    createElement(tag) {
      const element = new MockElement(tag);
      if (tag === 'dialog' || tag === 'section') {
        panel = element;
        element.getBoundingClientRect = () => {
          const top = parseFloat(element.style.top) || 0;
          const available = viewport?.height ?? parseFloat(element.style['--cast-editor-available-height']);
          const height = Math.min(available, chromeHeight + 87 * rowHeight);
          return {top, height, bottom: top + height, width: 250};
        };
      }
      return element;
    },
  };
  const mockWindow = Object.assign(new EventTarget(), {
    innerWidth: width, innerHeight: height, visualViewport: viewport,
    matchMedia: query => ({matches: query === '(pointer: coarse)' ? Boolean(viewport) : true}),
  });
  let editor;
  const globals = {document: mockDocument, window: mockWindow, Node: MockElement};
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, {configurable: true, value});
  }
  t.after(() => {
    editor?.close({restoreFocus: false});
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const materials = Array.from({length: 86}, (_, index) => ({id: `material-${index}`, zh: `Material ${index}`}));
  editor = mountCastEditor({trigger, row, key: 'palette', choices: materials, current: materials[82],
    renderChoice(choice, language, option) {
      if (!list) {
        list = panel.children.find(child => child.attributes.get('role') === 'listbox');
        list.scrollTop = 0;
        list.getBoundingClientRect = () => ({top: chromeHeight});
        Object.defineProperty(list, 'clientHeight', {get: () => panel.getBoundingClientRect().height - chromeHeight});
      }
      option.offsetHeight = rowHeight;
      option.getBoundingClientRect = () => ({top: chromeHeight + materials.indexOf(choice) * rowHeight - list.scrollTop});
      return false;
    },
  });
  const searchLabel = panel.children.find(child => child.className.includes('cast-editor__search-label'));
  const search = searchLabel.children[1];
  return {panel, list, search, viewport};
}

function assertActiveIsVisible(list, search, index) {
  const active = list.children[index];
  const optionTop = active.getBoundingClientRect().top;
  const listTop = list.getBoundingClientRect().top;
  assert.equal(search.attributes.get('aria-activedescendant'), active.id);
  assert.ok(optionTop >= listTop && optionTop + active.offsetHeight <= listTop + list.clientHeight,
    'active option is inside the list scrollport');
}

test('a long cast popup near the bottom stays above its trigger and scrolls the options on open and ArrowDown', t => {
  const {panel, list, search} = mountLongList(t, {width: 1366, height: 768, triggerTop: 620});

  assert.equal(panel.style['--cast-editor-available-height'], '556px');
  const {top, bottom} = panel.getBoundingClientRect();
  assert.ok(top >= 56 && bottom <= 620, 'popup fits above the trigger within the visible main region');
  assert.equal(search.attributes.get('aria-controls'), list.id);
  assert.ok(panel.children.some(child => child === list), 'options and search are separate panel regions');
  assert.ok(list.scrollTop > 0, 'only the list is scrolled to the selected option');
  assertActiveIsVisible(list, search, 82);

  const initialScrollTop = list.scrollTop;
  let handled = false;
  panel.listeners.get('keydown')({key: 'ArrowDown', target: search, preventDefault() { handled = true; }});
  assert.ok(handled);
  assert.ok(list.scrollTop > initialScrollTop, 'arrow navigation advances the list scroll position');
  assertActiveIsVisible(list, search, 83);
});

test('the touch editor keeps the selected option visible when the keyboard reduces available height', t => {
  const {panel, list, search, viewport} = mountLongList(t, {
    width: 390, height: 844, triggerTop: 300, visualViewport: {height: 500, offsetTop: 0},
  });

  assert.equal(panel.open, true);
  assertActiveIsVisible(list, search, 82);
  viewport.height = 300;
  viewport.offsetTop = 20;
  viewport.dispatchEvent(new Event('resize'));

  assert.equal(panel.style['--keyboard-inset'], '524px');
  assert.equal(panel.style['--sheet-viewport-height'], '300px');
  assertActiveIsVisible(list, search, 82);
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
  const named = {
    id: 'named-entry',
    name: {en: 'White-background full-body portrait'},
    en: 'single-character full-body standing illustration',
  };

  assert.deepEqual(prefillManualEditor(manual, 'ja', displayText, englishText), {value: manual.en, english: ''});
  assert.deepEqual(prefillManualEditor({id: 'numeric', zh: '年份', en: '1985'}, 'en', displayText), {value: '1985', english: ''});
  assert.deepEqual(prefillManualEditor(named, 'ja', choice => choice.en, englishText),
    {value: named.en, english: ''}, 'named entries prefill the prior long-text fallback');
});
