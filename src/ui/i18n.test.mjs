import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {dictionary} from './i18n-dict.mjs';
import {createDocumentTranslator, initialLanguage, materialText, t, translateMixedLabel} from './i18n.mjs';
import {readingOffset, readingPosition} from './prefs.mjs';

test('a library write conflict asks the user to repeat the change in every language', () => {
  const message = '设计库已在其他标签页更改。请重新进行此修改。';
  assert.equal(t(message, {}, 'zh'), message);
  assert.equal(t(message, {}, 'en'), 'The library changed in another tab. Please repeat your change.');
  assert.equal(t(message, {}, 'ja'), '別のタブでライブラリが変更されました。もう一度変更してください。');
});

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

test('the image count field and its adjustments use a short English label', () => {
  assert.equal(t('数量', undefined, 'en'), 'Images');
  assert.equal(t('图片数量', undefined, 'en'), 'Images');
});

test('the viewer position and cloud mark are localized in every interface language', () => {
  const position = {n: 3, total: 27};
  assert.equal(t('第 {n} / {total} 张', position, 'zh'), '第 3 / 27 张');
  assert.equal(t('第 {n} / {total} 张', position, 'en'), 'Image 3 of 27');
  assert.equal(t('第 {n} / {total} 张', position, 'ja'), '3 / 27 枚目');
  assert.equal(t('已同步到云端', undefined, 'zh'), '已同步到云端');
  assert.equal(t('已同步到云端', undefined, 'en'), 'Synced to the cloud');
  assert.equal(t('已同步到云端', undefined, 'ja'), 'クラウドに同期済み');
});

test('gallery sync localizes preview progress and upgraded frame counts', () => {
  const progress = '正在同步预览图 · {done} / {total}';
  const upgraded = '已将 {n} 张本地缩略图更新为预览图。';
  const counts = {done: 1, total: 3};
  assert.equal(t(progress, counts, 'zh'), '正在同步预览图 · 1 / 3');
  assert.equal(t(progress, counts, 'en'), 'Syncing previews · 1 / 3');
  assert.equal(t(progress, counts, 'ja'), 'プレビューを同期中 · 1 / 3');
  assert.equal(t(upgraded, {n: 2}, 'zh'), '已将 2 张本地缩略图更新为预览图。');
  assert.equal(t(upgraded, {n: 2}, 'en'), 'Upgraded 2 local thumbnails to previews.');
  assert.equal(t(upgraded, {n: 2}, 'ja'), 'ローカルのサムネイル 2 枚をプレビューに更新しました。');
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
  assert.equal(element.parts.length, 3);
  assert.equal(element.parts[0], '已获授权的 ');
  assert.deepEqual(Object.keys(element.parts[1]).sort(), ['className', 'textContent']);
  assert.equal(element.parts[1].className, 'latin-fragment');
  assert.equal(element.parts[1].textContent, 'JavaScript');
  assert.equal(element.parts[2], ' 来源');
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

test('the catalogue mark stays the same in every language', () => {
  for (const language of ['zh', 'en', 'ja']) assert.equal(t('Nº', undefined, language), 'Nº');
});

test('library navigation, title, actions, index, and archive note share one localized name', () => {
  const keys = ['设计库', '素材、权重与生成规则', '设计库 · 月光剧场', '设计库分类', '导入设计库', '导出设计库', '素材已从设计库删除'];
  const expected = {
    zh: ['设计库', '素材、权重与生成规则', '设计库 · 月光剧场', '设计库分类', '导入设计库', '导出设计库', '素材已从设计库删除'],
    en: ['Library', 'Materials, weights and generation rules', 'Library · Moonlight Theater', 'Library categories',
      'Import library', 'Export library', 'Removed from the library'],
    ja: ['ライブラリ', '素材・重み・生成ルール', 'ライブラリ · 月光劇場', 'ライブラリの分類',
      'ライブラリを読み込む', 'ライブラリを書き出す', 'ライブラリから削除されました'],
  };
  for (const [language, localized] of Object.entries(expected)) {
    const localize = key => t(key, undefined, language);
    assert.deepEqual(keys.map(localize), localized);
  }
});

test('draw and prompt controls have localized labels in every interface language', () => {
  const labels = ['抽取', '生成提示词', '收起提示词', '抽取所有未锁定的设定', '抽取时重抽', '抽取时保留',
    '提示词生成失败：{message}', '请先生成提示词'];
  for (const language of ['en', 'ja']) {
    for (const key of labels) assert.notEqual(t(key, undefined, language), key);
  }
});

test('About names the app, describes it, and credits the self-hosted fonts in each locale', () => {
  const keys = [
    '关于', '月光剧场', '搭配原创角色设定，生成中英日三语绘画提示词。', 'GitHub 项目',
    '隐私政策', '服务条款', '字体与许可', 'Cormorant Garamond', 'Noto Serif SC', 'SIL Open Font License 1.1', '关闭',
  ];
  const expected = {
    zh: ['关于', '月光剧场', '搭配原创角色设定，生成中英日三语绘画提示词。', 'GitHub 项目',
      '隐私政策', '服务条款', '字体与许可', 'Cormorant Garamond', 'Noto Serif SC', 'SIL Open Font License 1.1', '关闭'],
    en: ['About', 'Moonlight Theater', 'Compose original characters and get drawing prompts in Chinese, English, or Japanese.',
      'GitHub repository', 'Privacy', 'Terms', 'Fonts and licences', 'Cormorant Garamond', 'Noto Serif SC', 'SIL Open Font License 1.1', 'Close'],
    ja: ['このサイトについて', '月光劇場', 'オリジナルキャラクターの設定を組み合わせ、中国語・英語・日本語で作画プロンプトを生成します。',
      'GitHub リポジトリ', 'プライバシー', '利用規約', 'フォントとライセンス', 'Cormorant Garamond', 'Noto Serif SC', 'SIL Open Font License 1.1', '閉じる'],
  };
  for (const key of keys) assert.ok(Object.hasOwn(dictionary, key), key);
  for (const [language, messages] of Object.entries(expected)) {
    assert.deepEqual(keys.map(key => t(key, undefined, language)), messages);
  }
});

test('legal page titles name each document in the selected interface language', () => {
  const pages = ['../../privacy.html', '../../terms.html'];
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
  for (const page of ['../../privacy.html', '../../terms.html']) {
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
