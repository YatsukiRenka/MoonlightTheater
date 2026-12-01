import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {generate, pool} from './engine/engine.mjs';
import {localizeAppError} from './app-errors.mjs';
import {prepareCastRowEdit} from './studio/cast-session.mjs';
import {t} from './ui/i18n.mjs';

const translate = language => (source, params) => t(source, params, language);
const official = JSON.parse(readFileSync(new URL('../library/official.json', import.meta.url), 'utf8'));

function violatingSelection(profile, rule) {
  const selection = {[rule.when.row]: rule.when.ids[0]};
  const candidates = pool(profile, rule.row, selection) ?? [];
  const target = rule.deny
    ? candidates.find(entry => rule.deny.includes(entry.id))?.id ?? rule.deny[0]
    : rule.checkNull
      ? null
      : candidates.find(entry => !rule.allow.includes(entry.id))?.id ?? '__unsupported__';
  selection[rule.row] = target;
  return selection;
}

test('maps the engine single-candidate error and its attribute label in every language', () => {
  const expected = {
    zh: '展示形式只有一个候选。',
    en: 'Presentation has only one candidate.',
    ja: '構図の候補は1つだけです。',
  };

  for (const language of Object.keys(expected)) {
    assert.equal(localizeAppError(new Error('展示形式仅有一个候选'), {language, translate: translate(language)}), expected[language]);
  }
});

test('translates engine configuration and compatibility errors', () => {
  const en = translate('en');
  assert.equal(localizeAppError(new Error('词库配置有误：展示形式缺少候选项'), {language: 'en', translate: en}),
    'The operation failed. Try again.');
  assert.equal(localizeAppError(new Error('词库配置有误：展示形式缺少候选项'), {
    language: 'en', translate: en, libraryImport: true,
  }), 'The library configuration is invalid. Check the imported data.');
  assert.equal(localizeAppError(new Error('没有可选风格'), {language: 'en', translate: en}),
    'The library has no available style branch.');
  assert.equal(localizeAppError(new Error('当前服装与头饰冲突，请调整或解锁相关项。'), {language: 'en', translate: en}),
    'The current library conflicts with this cast. Adjust its settings or check its materials.');
});

test('localizes schema 2 compatibility messages from the profile', () => {
  const message = {zh: '当前素材规则冲突', en: 'This material rule conflicts.', ja: 'この素材ルールは競合しています。'};
  const profile = {schemaVersion: 2, rules: {compatibility: [{message}]}};

  for (const language of ['zh', 'en', 'ja']) {
    assert.equal(localizeAppError(new Error(message.zh), {
      profile,
      language,
      translate: translate(language),
    }), message[language]);
  }
});

test('localizes schema 2 object row labels in single-candidate engine errors', () => {
  const label = {zh: '测试类别', en: 'Sample category', ja: 'テスト分類'};
  const profile = {
    schemaVersion: 2,
    groups: [{id: 'group', label}],
    rows: [{id: 'category', label, group: 'group', draw: 0}],
  };

  for (const language of ['zh', 'en', 'ja']) {
    const expected = translate(language)('{label}只有一个候选。', {label: label[language]});
    assert.equal(localizeAppError(new Error(`${label.zh}仅有一个候选`), {
      profile,
      language,
      translate: translate(language),
    }), expected);
  }
});

test('localizes schema 2 rule errors thrown by generate with translated suffix', () => {
  const rule = official.rules.compatibility[0];
  const selection = violatingSelection(official, rule);
  let failure;
  try {
    generate(official, 'invalid-rule-selection', {fixed: selection});
  } catch (error) {
    failure = error;
  }

  assert.ok(failure instanceof Error);
  assert.equal(failure.message, `${rule.message.zh}，请调整或解锁相关项。`);
  for (const language of ['zh', 'en', 'ja']) {
    const expected = translate(language)('{message}，请调整或解锁相关项。', {message: rule.message[language]});
    assert.equal(localizeAppError(failure, {
      profile: official,
      language,
    }), expected);
  }
});

test('a blocked schema 1 row edit displays its rule in all three languages', () => {
  const profile = JSON.parse(readFileSync(new URL('../profile.json', import.meta.url), 'utf8'));
  const expected = {
    zh: '这套服装要求袜装选择「不单独指定」，请调整或解锁相关项。',
    en: 'This outfit requires legwear to be set to “Not specified separately”. Adjust or unlock related items.',
    ja: 'この衣装では靴下を「個別に指定しない」にする必要があります。関連項目を調整するか、ロックを解除してください。',
  };
  assert.throws(() => prepareCastRowEdit(profile, {outfit: 'sweet_jsk', legwear: 'white_tights'}, {
    rowId: 'outfit', value: 'tailcoat', lockedRows: ['legwear'], seed: 'locked-legacy-legwear',
  }), error => {
    for (const [language, message] of Object.entries(expected)) {
      assert.equal(localizeAppError(error, {profile, language}), message);
    }
    return true;
  });
});

test('an AI Fill draw failure names the row that has no drawable candidate in every language', () => {
  const profile = JSON.parse(readFileSync(new URL('../profile.json', import.meta.url), 'utf8'));
  profile.pools.outfit.find(entry => entry.id === 'tailcoat').weight = 0;
  profile.pools.legwear.find(entry => entry.id === 'none').weight = 0;
  const fixed = {outfit: 'tailcoat'};
  const expected = {
    zh: '袜装没有兼容的其他候选，请调整或解锁相关项。',
    en: 'No other compatible candidates for Legwear. Adjust or unlock related items.',
    ja: '靴下に互換性のある他の候補がありません。関連項目を調整するか、ロックを解除してください。',
  };
  assert.throws(() => generate(profile, 'no-drawable-legwear', {fixed}), error => {
    assert.equal(error.message, expected.zh);
    for (const [language, message] of Object.entries(expected)) {
      assert.equal(localizeAppError(error, {profile, language, describeDrawFailure: true}), message);
    }
    return true;
  });
});

test('preserves schema 2 row labels in translated error parameters', () => {
  const label = {zh: '测试类别', en: 'Sample category', ja: 'テスト分類'};
  const profile = {
    schemaVersion: 2,
    groups: [{id: 'group', label}],
    rows: [{id: 'category', label, group: 'group', draw: 0}],
  };

  for (const language of ['zh', 'en', 'ja']) {
    const source = translate(language)('当前设计库没有可用的{label}，请选择其他素材。', {label: label[language]});
    assert.equal(localizeAppError(new Error(source), {
      profile,
      language,
      translate: translate(language),
    }), source);
  }
});

test('localizes library deletion guards in every supported language', () => {
  for (const language of ['zh', 'en', 'ja']) {
    const localize = translate(language);
    const defaultStyle = localize('这是默认画风，无法删除。可以编辑它的名称和内容。');
    const defaultPresentation = localize('这是默认展示形式，无法删除。可以编辑它的名称和内容。');
    const presentation = localize('{label}至少保留一项。请先添加其他选项，再删除此项。', {
      label: localize('展示形式'),
    });
    assert.equal(localizeAppError(new Error(defaultStyle), {language, translate: localize}), defaultStyle);
    assert.equal(localizeAppError(new Error(defaultPresentation), {language, translate: localize}), defaultPresentation);
    assert.equal(localizeAppError(new Error(presentation), {language, translate: localize}), presentation);
  }
});

test('preserves app errors already translated for the active language', () => {
  for (const language of ['zh', 'en', 'ja']) {
    const message = translate(language)('请先输入随机种子');
    assert.equal(localizeAppError(new Error(message), {language, translate: translate(language)}), message);

    const label = translate(language)('发型');
    const labelledMessage = translate(language)('请先解锁{label}', {label});
    assert.equal(localizeAppError(new Error(labelledMessage), {language, translate: translate(language)}), labelledMessage);

    const range = translate(language)('{label}需在 {min} 到 {max} 之间，步长为 {step}。', {label, min: 1, max: 500, step: .5});
    assert.equal(localizeAppError(new Error(range), {language, translate: translate(language)}), range);
  }
});

test('localizes nested error details before preserving their translated app wrapper', () => {
  const en = translate('en');
  const importError = en('导入失败：{message}', {message: '展示形式仅有一个候选'});
  assert.equal(localizeAppError(new Error(importError), {language: 'en', translate: en}),
    'Import failed: Presentation has only one candidate.');

  const providerError = en('导入失败：{message}', {message: 'Failed to fetch'});
  assert.equal(localizeAppError(new Error(providerError), {language: 'en', translate: en}),
    'Import failed: The operation failed. Try again.');
});

test('preserves the exact allowed reference count in localized validation errors', () => {
  const localize = message => localizeAppError(new Error(message), {language: 'en', translate: translate('en')});
  assert.equal(localize('This model accepts at most 1 reference image.'), 'This model accepts at most 1 reference image.');
  assert.equal(localize('This model accepts at most 2 reference images.'), 'This model accepts at most 2 reference images.');
});

test('uses a localized generic message for unknown, browser and provider errors', () => {
  const expected = {
    zh: '操作失败，请重试。',
    en: 'The operation failed. Try again.',
    ja: '操作に失敗しました。もう一度お試しください。',
  };

  for (const language of Object.keys(expected)) {
    const localize = error => localizeAppError(error, {language, translate: translate(language)});
    assert.equal(localize(new Error('Failed to fetch')), expected[language]);
    assert.equal(localize(new Error('展示形式仅有一个候选。')), expected[language]);
    assert.equal(localize({}), expected[language]);
  }
});

test('localizes the complete local-network connection guidance as one message', () => {
  const source = '无法从浏览器直连接口。请检查网络，以及接口是否允许本站跨域访问（CORS）。本机服务还需在浏览器网站设置中允许本站访问本地网络。';
  const expected = {
    zh: source,
    en: 'The browser could not reach the API. Check the network and whether the API allows this site through CORS. For local services, also allow this site to access the local network in browser site settings.',
    ja: 'ブラウザーから API に接続できませんでした。ネットワークと、API がこのサイトからのクロスオリジンアクセス（CORS）を許可しているか確認してください。ローカルサービスでは、ブラウザーのサイト設定でこのサイトのローカルネットワークへのアクセスも許可してください。',
  };

  for (const language of Object.keys(expected)) {
    const localize = translate(language);
    const message = localize(source);
    assert.equal(message, expected[language]);
    assert.equal(localizeAppError(new Error(message), {language, translate: localize}), expected[language]);
  }
});

test('localizes IPv6 loopback guidance in all supported languages', () => {
  const source = '不支持 IPv6 回环地址，请改用 127.0.0.1。';
  const expected = {
    zh: source,
    en: 'IPv6 loopback addresses are not supported. Use 127.0.0.1 instead.',
    ja: 'IPv6 ループバックアドレスには対応していません。代わりに 127.0.0.1 を使用してください。',
  };

  for (const language of Object.keys(expected)) {
    const localize = translate(language);
    const message = localize(source);
    assert.equal(message, expected[language]);
    assert.equal(localizeAppError(new Error(message), {language, translate: localize}), expected[language]);
  }
});
