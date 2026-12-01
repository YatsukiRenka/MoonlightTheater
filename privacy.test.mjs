import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const privacyPolicy = await readFile(new URL('./privacy.html', import.meta.url), 'utf8');

test('AI Autofill privacy notice distinguishes library entries from per-character manual materials in all languages', () => {
  const notices = [
    {
      language: 'zh',
      phrases: [
        '当前设计库的条目清单',
        '包括你添加到或导入到该库的条目',
        '为单个角色手动输入的值（手动素材）不会发送',
      ],
    },
    {
      language: 'en',
      phrases: [
        'the entry list from the current design library',
        'including entries you added to or imported into it',
        'Values you typed by hand for a single character (manual materials) are not sent',
      ],
    },
    {
      language: 'ja',
      phrases: [
        '現在のデザインライブラリの項目一覧',
        '自分で追加またはインポートした項目を含む',
        '1 人のキャラクター用に手入力した値（手動素材）は送信されません',
      ],
    },
  ];

  for (const {language, phrases} of notices) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, `${language} privacy section exists`);
    const section = privacyPolicy.slice(sectionStart, sectionEnd);
    for (const phrase of phrases) {
      assert.ok(section.includes(phrase), `${language} privacy section includes ${phrase}`);
    }
  }
});

test('privacy notice describes storage-pressure snapshot cleanup in all languages', () => {
  const notices = [
    {
      language: 'zh',
      phrases: ['超过 3,000,000 个字符', '仅被历史记录引用的设计库快照', '低于 2,500,000 个字符', '历史记录、提示词和选择内容仍会保留'],
    },
    {
      language: 'en',
      phrases: ['exceed 3,000,000 characters', 'snapshots referenced only by history', 'below 2,500,000 characters', 'history records, prompts, and selections remain'],
    },
    {
      language: 'ja',
      phrases: ['300 万文字を超える', '履歴記録だけが参照している古いデザインライブラリのスナップショット', '250 万文字未満', '履歴記録、プロンプト、選択内容は保持されます'],
    },
  ];

  for (const {language, phrases} of notices) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, `${language} privacy section exists`);
    const section = privacyPolicy.slice(sectionStart, sectionEnd);
    for (const phrase of phrases) {
      assert.ok(section.includes(phrase), `${language} privacy section includes ${phrase}`);
    }
  }
});

test('painted masks stay in session memory and travel only with image jobs in all languages', () => {
  const notices = [
    {language: 'zh', phrase: '在参考图上涂抹的遮罩仅保存在当前会话的内存中，不会保存到下次会话，并且只会随任务发送给你选择的生图接口。'},
    {language: 'en', phrase: 'A mask painted on a reference image stays in memory for the current session, is not saved between sessions, and is sent only with a job to the image API resource you selected.'},
    {language: 'ja', phrase: '参照画像に描いたマスクは現在のセッション中のみメモリに保持され、次のセッションには保存されず、画像生成タスクとともに選択した画像生成 API のみに送信されます。'},
  ];

  for (const {language, phrase} of notices) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, `${language} privacy section exists`);
    assert.ok(privacyPolicy.slice(sectionStart, sectionEnd).includes(phrase),
      `${language} privacy section explains painted-mask handling`);
  }
});
