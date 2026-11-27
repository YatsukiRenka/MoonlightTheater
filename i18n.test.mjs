import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {dictionary} from './i18n-dict.mjs';
import {createDocumentTranslator, initialLanguage, materialText, t, translateMixedLabel} from './i18n.mjs';
import {readingOffset, readingPosition} from './prefs.mjs';

test('English counts inflect for one and other; Chinese and Japanese keep their own forms', () => {
  for (const [key, english, japanese] of [
    ['已生成 {n} 张图片。', ['Generated 0 images.', 'Generated 1 image.', 'Generated 2 images.'], '{n} 枚の画像を生成しました。'],
    ['{n} 个模型可用', ['0 models available', '1 model available', '2 models available'], '{n} 個のモデルを利用可能'],
    ['已添加 {n} 张参考图。', ['Added 0 reference images.', 'Added 1 reference image.', 'Added 2 reference images.'], '参照画像を {n} 枚追加しました。'],
    ['{n} 字符', ['0 characters', '1 character', '2 characters'], '{n} 文字'],
  ]) {
    english.forEach((expected, n) => {
      assert.equal(t(key, {n}, 'en').trim(), expected);
      assert.equal(t(key, {n}, 'zh'), key.replace('{n}', String(n)));
      assert.equal(t(key, {n}, 'ja'), japanese.replace('{n}', String(n)));
    });
  }
  assert.equal(t('已生成 {n} 张图片。', undefined, 'en').trim(), 'Generated {n} images.');
});

test('backup messages inflect prompts and imported frame counts independently', () => {
  const added = '已导入 {prompts} 条提示词、{images} 张图片。';
  assert.equal(t(added, {prompts: 1, images: 2}, 'en').trim(), 'Imported 1 prompt and 2 images.');
  assert.equal(t(added, {prompts: 2, images: 1}, 'en').trim(), 'Imported 2 prompts and 1 image.');
  assert.equal(t(added, {prompts: 0, images: 0}, 'en').trim(), 'Imported 0 prompts and 0 images.');
  assert.equal(t(added, {prompts: 1, images: 2}, 'zh'), '已导入 1 条提示词、2 张图片。');
  assert.equal(t(added, {prompts: 1, images: 2}, 'ja'), 'プロンプト 1 件と画像 2 枚を読み込みました。');
  const removed = '清理了 {prompts} 条提示词、{images} 批生图。';
  assert.equal(t(removed, {prompts: 1, images: 1}, 'en'), 'Removed 1 prompt and 1 image batch.');
  assert.equal(t(removed, {prompts: 0, images: 2}, 'en'), 'Removed 0 prompts and 2 image batches.');
});

test('both image count field states use the short English label', () => {
  assert.equal(t('数量', undefined, 'en'), 'Images');
  assert.equal(t('图片数量', undefined, 'en'), 'Images');
});

test('material names use all three locales, with English fallback for old entries', () => {
  const material = {zh: '纯甜软萌', en: 'Sweet and soft', ja: '甘くてふんわり'};
  const branch = {zh: '纯甜软萌'};
  for (const language of ['zh', 'en', 'ja']) assert.equal(materialText(material, language), material[language]);
  assert.equal(materialText({zh: '旧条目', en: 'Old entry'}, 'ja'), 'Old entry');
  assert.equal(materialText({zh: '旧条目'}, 'ja'), '旧条目');
  assert.equal(materialText(branch, 'ja'), '甘くてふんわり');
  assert.equal(t('{name}权重', {name: materialText(material, 'ja')}, 'ja'), '甘くてふんわりの重み');
});

test('mixed Chinese labels isolate Latin words for tracking without separating the translations', () => {
  const element = {
    ownerDocument: {createElement: () => ({})},
    replaceChildren(...parts) { this.parts = parts; },
  };
  translateMixedLabel(element, '已获授权的 JavaScript 来源', 'zh');
  assert.deepEqual(element.parts, ['已获授权的 ', {className: 'latin-fragment', textContent: 'JavaScript'}, ' 来源']);
  translateMixedLabel(element, '已获授权的 JavaScript 来源', 'en');
  assert.equal(element.textContent, 'Authorized JavaScript origin');
  translateMixedLabel(element, '已获授权的 JavaScript 来源', 'ja');
  assert.equal(element.textContent, '承認済みの JavaScript 生成元');
});

test('explicit page preference and legal fragments take precedence over legacy prompt preference', () => {
  assert.equal(initialLanguage({saved: 'ja', legacy: 'zh', browser: 'en-US'}), 'ja');
  assert.equal(initialLanguage({fragment: 'en', saved: 'ja', legacy: 'zh'}), 'en');
  assert.equal(initialLanguage({legacy: 'en', browser: 'zh-CN'}), 'en');
  assert.equal(initialLanguage({saved: 'unknown', browser: 'ja-JP'}), 'ja');
});

function fakeDocument(title, {explicit = [], nodes = [], elements = []} = {}) {
  return {
    title,
    documentElement: {},
    querySelectorAll: selector => selector === '[data-i18n]' ? explicit : elements,
    createTreeWalker() {
      const walk = nodes.values();
      return {nextNode: () => walk.next().value};
    },
  };
}

test('the same nodes, attributes and title switch zh → en → ja → zh in place', () => {
  const copy = {isConnected: true, dataset: {i18n: '复制提示词'}, textContent: '复制提示词'};
  const boot = {isConnected: true, dataset: {i18n: '月光剧场', bootLang: 'ja'}, textContent: '月光劇場'};
  const node = {isConnected: true, nodeValue: '  设置\n', parentElement: {closest: () => null}};
  const fixed = {isConnected: true, nodeValue: '设置', parentElement: {closest: () => true}};
  const attrs = {'aria-label': '复制提示词', title: '复制提示词', placeholder: '搜索素材', content: 'untranslated'};
  const field = {isConnected: true, closest: () => null, getAttribute: key => attrs[key], setAttribute: (key, value) => { attrs[key] = value; }};
  const doc = fakeDocument('设置 · 月光剧场', {explicit: [copy, boot], nodes: [node, fixed], elements: [field]});
  const translate = createDocumentTranslator(doc);
  for (const language of ['en', 'ja', 'zh']) {
    translate(language);
    assert.equal(doc.documentElement.lang, language === 'zh' ? 'zh-CN' : language);
    assert.equal(doc.title, t('设置 · 月光剧场', undefined, language));
    assert.equal(copy.textContent, t('复制提示词', undefined, language));
    assert.equal(node.nodeValue, `  ${t('设置', undefined, language)}\n`);
    assert.equal(fixed.nodeValue, '设置');
    assert.equal(boot.textContent, '月光劇場');
    assert.equal(attrs['aria-label'], copy.textContent);
    assert.equal(attrs.title, copy.textContent);
    assert.equal(attrs.placeholder, t('搜索素材', undefined, language));
    assert.equal(attrs.content, 'untranslated');
  }
});

test('changing locale notifies in place and leaves the stored prompt preference untouched', async context => {
  const storage = new Map([['moonlight-lang', 'zh'], ['yue-atelier-v1', '{"prefs":{"lang":"en"}}']]);
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {value: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  }, configurable: true});
  context.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });
  const locale = await import('./i18n.mjs?in-place');
  const calls = [];
  locale.onLanguageChange((next, previous) => calls.push([next, previous, locale.t('设置')]));
  locale.setLanguage('en');
  locale.setLanguage('invalid');
  locale.setLanguage('ja');
  assert.deepEqual(calls, [['en', 'zh', 'Settings'], ['ja', 'en', '設定']]);
  assert.equal(storage.get('moonlight-lang'), 'ja');
  assert.equal(storage.get('yue-atelier-v1'), '{"prefs":{"lang":"en"}}');
});

test('the catalogue mark is the same on all pages and in every language', () => {
  assert.equal(Object.hasOwn(dictionary, 'Nº'), false);
  const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  assert.match(html, /class="no">Nº<\/span>/);
  assert.match(html, /role="columnheader">Nº<\/th>/);
  assert.doesNotMatch(html, /data-i18n="Nº"/);
});

test('library navigation, title, actions, index, and archive note share one localized name', () => {
  const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('app.mjs', import.meta.url), 'utf8');
  const headings = [...html.matchAll(/<a href="#library" data-page="library">([^<]+)<\/a>/g)]
    .map(([, label]) => label);
  headings.push(html.match(/id="libraryHeading">([^<]+)</)[1]);
  const subtitle = html.match(/id="libraryHeading">[^<]+<\/h1><p>([^<]+)</)[1];
  const title = app.match(/library:'([^']+)'/)[1];
  const index = html.match(/id="libraryIndex" aria-label="([^"]+)"/)[1];
  const actions = ['import', 'exportConfig'].map(id => html.match(new RegExp(`id="${id}"><i[^>]*></i>([^<]+)<`))[1]);
  const archive = app.match(/archivedNote\.textContent=t\('([^']+)'\)/)[1];
  assert.equal(headings.length, 3);

  const expected = {
    zh: ['设计库', '素材、权重与生成规则', '设计库 · 月光剧场', '设计库分类', '导入设计库', '导出设计库', '素材已从设计库删除'],
    en: ['Library', 'Materials, weights and generation rules', 'Library · Moonlight Theater', 'Library categories',
      'Import library', 'Export library', 'Removed from the library'],
    ja: ['ライブラリ', '素材・重み・生成ルール', 'ライブラリ · 月光劇場', 'ライブラリの分類',
      'ライブラリを読み込む', 'ライブラリを書き出す', 'ライブラリから削除されました'],
  };
  for (const [language, [pageName, ...localized]] of Object.entries(expected)) {
    const localize = key => t(key, undefined, language);
    assert.deepEqual(headings.map(localize), Array(3).fill(pageName));
    assert.deepEqual([subtitle, title, index, ...actions, archive].map(localize), localized);
  }
});

test('legend phrases translate on either side of a single break after the separator', () => {
  const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  const legend = html.match(/<dl class="legend"[^>]*>([\s\S]*?)<\/dl>/)[1];
  const phrases = [...legend.matchAll(/<dd><span>([^<]+)<\/span>&nbsp;·<wbr> <span>([^<]+)<\/span><\/dd>/g)]
    .map(([, label, action]) => [label, action]);
  assert.deepEqual(phrases, [['可变', '随机生成时重抽'], ['已锁定', '随机生成时保留']]);
  for (const language of ['en', 'ja']) {
    for (const key of phrases.flat()) assert.notEqual(t(key, undefined, language), key);
  }
});

test('legal page titles name each document in the selected interface language', () => {
  const pages = ['privacy.html', 'terms.html'];
  const sourceTitles = pages.map(page => readFileSync(new URL(page, import.meta.url), 'utf8').match(/<title>([^<]+)<\/title>/)[1]);
  const titles = {
    zh: ['隐私政策 · 月光剧场', '服务条款 · 月光剧场'],
    en: ['Privacy Policy · Moonlight Theater', 'Terms of Service · Moonlight Theater'],
    ja: ['プライバシーポリシー · 月光劇場', '利用規約 · 月光劇場'],
  };
  const documents = sourceTitles.map(title => fakeDocument(title));
  const translators = documents.map(doc => createDocumentTranslator(doc));
  for (const [language, localized] of Object.entries(titles)) {
    documents.forEach((doc, index) => {
      translators[index](language);
      assert.equal(doc.title, localized[index], pages[index]);
      assert.equal(doc.documentElement.lang, language === 'zh' ? 'zh-CN' : language);
    });
  }
});

test('legal language switch preserves position within the corresponding subsection', () => {
  assert.equal(readingPosition([100, 200, 500], 40), null);
  const position = readingPosition([-200, -90, 190, 310], 50);
  assert.deepEqual(position, {index: 1, fraction: .5});
  assert.equal(readingOffset([-250, -40, 700, 850], position), 330);
  assert.deepEqual(readingPosition([-330, -180, 30], 40), {index: 1, fraction: 1});
});

test('the three legal versions expose corresponding reading sections and language fragments', () => {
  for (const page of ['privacy.html', 'terms.html']) {
    const html = readFileSync(new URL(page, import.meta.url), 'utf8');
    const sections = [...html.matchAll(/<section class="panel legal-copy" id="(zh|en|ja)"[^>]*>([\s\S]*?)<\/section>/g)];
    assert.deepEqual(sections.map(([, language]) => language), ['zh', 'en', 'ja']);
    const headingCounts = sections.map(([, language, content]) => {
      assert.match(content, /<h1 class="legal-title"/);
      assert.ok(html.includes(`href="#${language}" data-ui-lang="${language}"`));
      return [...content.matchAll(/<h2>/g)].length;
    });
    assert.ok(headingCounts[0] > 0 && headingCounts.every(count => count === headingCounts[0]));
  }
});
