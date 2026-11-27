import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {dictionary} from './i18n-dict.mjs';

test('material names use page language and dictionary translations for branches', async context => {
  const material = {zh: '纯甜软萌', en: 'Sweet and soft'};
  const branch = {zh: '纯甜软萌'};
  const document = {documentElement: {}};
  let preference;
  for (const [name, value] of Object.entries({document, localStorage: {getItem: () => preference}})) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    context.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  for (const language of ['zh', 'en', 'ja']) {
    preference = language;
    const {materialText, t} = await import(`./i18n.mjs?material-name=${language}`);
    assert.equal(materialText(material), language === 'zh' ? '纯甜软萌' : 'Sweet and soft');
    assert.equal(materialText(branch), language === 'zh' ? '纯甜软萌' : language === 'ja' ? '甘くてふんわり' : 'Sweet and soft');
    assert.equal(
      t('{name}权重', {name: materialText(material)}),
      language === 'zh' ? '纯甜软萌权重' : language === 'ja' ? 'Sweet and softの重み' : 'Sweet and soft weight',
    );
  }
});

test('the catalogue mark is the same on all pages and in every language', () => {
  assert.equal(Object.hasOwn(dictionary, 'Nº'), false);
  const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  assert.match(html, /class="no">Nº<\/span>/);
  assert.match(html, /role="columnheader">Nº<\/th>/);
  assert.doesNotMatch(html, /data-i18n="Nº"/);
});

test('legal page titles name each document in the selected interface language', async context => {
  const pages = ['privacy.html', 'terms.html'];
  const sourceTitles = pages.map(page => readFileSync(new URL(page, import.meta.url), 'utf8').match(/<title>([^<]+)<\/title>/)[1]);
  const titles = {
    zh: ['隐私政策 · 月光剧场', '服务条款 · 月光剧场'],
    en: ['Privacy Policy · Moonlight Theater', 'Terms of Service · Moonlight Theater'],
    ja: ['プライバシーポリシー · 月光劇場', '利用規約 · 月光劇場'],
  };
  const document = {
    documentElement: {},
    querySelectorAll: () => [],
    createTreeWalker: () => ({nextNode: () => null}),
  };
  let preference;
  for (const [name, value] of Object.entries({document, NodeFilter: {SHOW_TEXT: 4}, localStorage: {getItem: () => preference}})) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    context.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  for (const [language, localized] of Object.entries(titles)) {
    preference = language;
    const {translateDocument} = await import(`./i18n.mjs?legal-title=${language}`);
    sourceTitles.forEach((title, index) => {
      document.title = title;
      translateDocument();
      assert.equal(document.title, localized[index], pages[index]);
      assert.equal(document.documentElement.lang, language === 'zh' ? 'zh-CN' : language);
    });
  }
});
