import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const privacyPolicy = await readFile(new URL('../privacy.html', import.meta.url), 'utf8');

test('image generation privacy notice lists each direct provider host in all languages', () => {
  const hosts = [
    'https://api.x.ai',
    'https://api.minimax.io',
    'https://api.minimaxi.com',
    'https://ark.cn-beijing.volces.com',
    'https://dashscope.aliyuncs.com',
    'https://dashscope-intl.aliyuncs.com',
    'https://image.novelai.net',
    'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com',
    'https://dashscope-result-sh.oss-cn-shanghai.aliyuncs.com',
    'https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com',
    'https://dashscope-result-wlcb.oss-cn-wulanchabu.aliyuncs.com',
    'https://dashscope-result-wlcb-acdr-1.oss-cn-wulanchabu-acdr-1.aliyuncs.com',
  ];

  for (const language of ['zh', 'en', 'ja']) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, `${language} privacy section exists`);
    const section = privacyPolicy.slice(sectionStart, sectionEnd);
    for (const host of hosts) {
      assert.ok(section.includes(`<code>${host}</code>`), `${language} privacy section includes ${host}`);
    }
  }
});

test('anonymous statistics privacy notice covers sent data, storage, and opt-out in all languages', () => {
  const notices = [
    {
      language: 'zh',
      phrases: [
        '匿名访问统计',
        'GoatCounter 匿名统计应用内页面访问次数',
        '页面名称和路径',
        '页面载入后首次统计页面访问时，还会发送来源站点和路径；同源访问时来源字段为空',
        '屏幕宽度',
        'IP 地址和浏览器 User-Agent',
        '提示词、图片、API 密钥及分享链接内容都不会发送',
        'GoatCounter 不保存 IP 地址',
        '每小时的访问计数按路径、浏览器、系统、国家、语言、屏幕宽度和来源网站汇总保存',
        '仅在内存中保留站点、IP 地址和 User-Agent，最多八小时',
        '统计器不设置 Cookie，也不在浏览器中保存访问数据',
        'GoatCounter 不与第三方共享这些数据',
        'Hetzner 位于芬兰和德国',
        '服务在爱尔兰运营',
        '「设置 → 访问统计」关闭统计',
        '全局隐私控制（GPC）或请勿追踪（DNT）',
      ],
    },
    {
      language: 'en',
      phrases: [
        'Anonymous page statistics',
        'uses GoatCounter to count in-app page views anonymously',
        'app page name and path and screen width',
        'On the first tracked page view after each page load',
        "referring site's origin and path",
        'referrer field is empty for same-origin visits',
        'screen width',
        'IP address and browser User-Agent',
        'prompts, images, API keys, and share-link contents are never sent',
        'does not store IP addresses',
        'hourly page-view counts in aggregate by path, browser, system, country, language, screen width, and referrer',
        'keeps the site, IP address, and User-Agent in memory only for up to eight hours',
        'sets no cookies and stores no visit data in the browser',
        'does not share this data with third parties',
        'Hetzner servers in Finland and Germany',
        'service is run from Ireland',
        'turn statistics off in Settings → Visit statistics',
        'Global Privacy Control (GPC) or Do Not Track (DNT)',
      ],
    },
    {
      language: 'ja',
      phrases: [
        '匿名のアクセス統計',
        'GoatCounter を使ってアプリ内のページビューを匿名で集計します',
        'アプリ内のページ名とパス、画面幅',
        'ページ読み込み後に最初に計測されるページビューでは',
        '参照元サイトのオリジンとパスも送信します',
        '同一オリジンの場合、参照元フィールドは空になります',
        '画面幅',
        'IP アドレスとブラウザーの User-Agent',
        'プロンプト、画像、API キー、共有リンクの内容は送信しません',
        'GoatCounter は IP アドレスを保存せず',
        'ページビューは毎時、パス、ブラウザー、システム、国、言語、画面幅、参照元別の集計値として保存されます',
        '最大 8 時間だけメモリ内に保持',
        'Cookie を設定せず、ブラウザー内に訪問データを保存しません',
        'GoatCounter はこのデータを第三者と共有しません',
        'フィンランドとドイツにある Hetzner',
        'サービスはアイルランドで運営されています',
        '「設定 → アクセス統計」で統計をオフにできます',
        'グローバルプライバシーコントロール（GPC）または Do Not Track（DNT）',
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
    assert.ok(section.includes('https://www.goatcounter.com/help/privacy'),
      `${language} privacy section links to GoatCounter privacy policy`);
  }
});

test('analytics and Drive renewal preference storage keys and update date are listed in all languages', () => {
  for (const language of ['zh', 'en', 'ja']) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    const section = privacyPolicy.slice(sectionStart, sectionEnd);
    assert.ok(section.includes('moonlight-analytics-v1'), `${language} lists analytics storage key`);
    assert.ok(section.includes('moonlight-history-drive-keep'), `${language} lists Drive renewal setting key`);
    assert.ok(section.includes('2026-12-04'), `${language} shows policy update date`);
  }
});

test('Drive renewal privacy notice explains token renewal and tab-local account verification in all languages', () => {
  const notices = [
    {language: 'zh', phrases: ['当前访问令牌到期前向 Google 请求新令牌', '不透明的 Drive 账户 ID', '等待续期期间继续保存在此标签页', '续期失败后会移除会话', '<code>sessionStorage</code>']},
    {language: 'en', phrases: ['request a new access token before the current one expires', 'opaque Drive account ID', 'an expired token may remain in this tab while renewal is pending', 'a failed renewal removes the session', '<code>sessionStorage</code>']},
    {language: 'ja', phrases: ['有効期限前に新しいトークンを要求', '不透明な Drive アカウント ID', '更新待ちの間は期限切れのトークンがこのタブに残る', '更新に失敗するとセッションが削除されます', '<code>sessionStorage</code>']},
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

test('Google Identity Services load timing is disclosed for sign-in and opted-in Drive renewal in all languages', () => {
  const notices = [
    {
      language: 'zh',
      heading: '网站托管与 Google 登录',
      phrases: [
        '主动点击 Google Drive 登录',
        'Gemini Google OAuth 授权操作后',
        '页面载入、Drive 卡片进入视口、悬停或获得焦点本身不会触发加载',
        '启用「保持登录状态」后',
        '恢复已过期的 Drive 会话时',
        '当前访问令牌到期前',
      ],
    },
    {
      language: 'en',
      heading: 'Hosting and Google sign-in',
      phrases: [
        'after you activate Google Drive sign-in',
        'Gemini Google OAuth authorization',
        'Page load, Drive-card visibility, hover, and focus do not trigger the request by themselves',
        'When Keep me signed in is enabled',
        'when restoring an expired session',
        'before the access token expires',
      ],
    },
    {
      language: 'ja',
      heading: 'サイトのホスティングと Google ログイン',
      phrases: [
        'Google Drive ログイン',
        'Gemini の Google OAuth 認可を利用者が操作した後',
        'ページ読み込み、Drive 欄の表示、ホバー、フォーカスだけでは読み込みません',
        '「ログイン状態を保持」を有効にすると',
        '期限切れの Drive セッションを復元するとき',
        'アクセストークンの期限が切れる前',
      ],
    },
  ];

  for (const {language, heading, phrases} of notices) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, `${language} privacy section exists`);
    const section = privacyPolicy.slice(sectionStart, sectionEnd);
    const headingIndex = section.indexOf(`<h2>${heading}</h2>`);
    const firstParagraphStart = section.indexOf('<p>', headingIndex);
    const firstParagraphEnd = section.indexOf('</p>', firstParagraphStart);
    const paragraphStart = section.indexOf('<p>', firstParagraphEnd);
    const paragraphEnd = section.indexOf('</p>', paragraphStart);
    assert.ok(headingIndex >= 0 && firstParagraphStart > headingIndex && firstParagraphEnd > firstParagraphStart &&
      paragraphStart > firstParagraphEnd && paragraphEnd > paragraphStart,
      `${language} hosting paragraph exists`);
    const paragraph = section.slice(paragraphStart, paragraphEnd);
    for (const phrase of phrases) {
      assert.ok(paragraph.includes(phrase), `${language} hosting paragraph includes ${phrase}`);
    }
    assert.ok(paragraph.includes('https://accounts.google.com/gsi/client'),
      `${language} hosting paragraph names Google Identity Services script`);
  }
});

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
      phrases: ['模型（不含删除标记）超过 3,000,000 个字符', '仅被历史记录引用的设计库快照', '低于 2,500,000 个字符', '历史记录、提示词和选择内容仍会保留'],
    },
    {
      language: 'en',
      phrases: ['exceed 3,000,000 characters excluding deletion markers', 'snapshots referenced only by history', 'below 2,500,000 characters', 'history records, prompts, and selections remain'],
    },
    {
      language: 'ja',
      phrases: ['削除マーカーを除いて 300 万文字を超える', '履歴記録だけが参照している古いデザインライブラリのスナップショット', '250 万文字未満', '履歴記録、プロンプト、選択内容は保持されます'],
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

test('prompt and mirrored-image deletion marker retention is accurate in all languages', () => {
  const notices = [
    {
      language: 'zh',
      phrases: ['yue-atelier-v1', '提示词删除标记', '90 天后过期', '最多保留 2,000 条', '首次删除带有云端副本的生图记录时',
        'moonlight-image-deletions', '图像标记不会自动过期', '最多保留 5,000 条',
        '不能删除带有云端副本的生图记录', '导入包含该记录的备份，可清除对应的图像标记'],
    },
    {
      language: 'en',
      phrases: ['yue-atelier-v1', 'prompt deletion markers', 'expire after 90 days', 'limited to 2,000 entries',
        'image record with a cloud copy', 'moonlight-image-deletions', 'Image markers do not expire',
        'limited to 5,000 entries', 'cannot delete an image record with a cloud copy',
        'import a backup containing the record to clear its image marker'],
    },
    {
      language: 'ja',
      phrases: ['yue-atelier-v1', 'プロンプト削除マーカー', '90 日後に期限切れ', '2,000 件です',
        'Google Drive のコピーを持つ画像記録', 'moonlight-image-deletions', '画像マーカーは期限切れにならず',
        '5,000 件です', '画像記録を削除できません', 'バックアップをインポートすると画像マーカーを消去'],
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

test('history deletion stays local and preserves cloud copies in all languages', () => {
  const notices = [
    {
      language: 'zh',
      heading: '删除数据与撤销授权',
      phrases: [
        '删除记录会移除本浏览器保存的数据',
        '删除提示词记录会移除这条记录及其编辑内容',
        '仍保留的生图记录评价不受影响',
        '删除生图记录会移除整条记录的本机图像和对应的已完成任务记录',
        '生图评价仍保存在提示词模型中',
        '记录从云端或备份恢复时评价仍在',
        '只有带有云端副本的生图记录会留下本机标记',
        '已保存在 Google Drive 的图像副本和历史备份会保留',
        '如需删除云端副本，请在 Google Drive 中处理',
        '从云端恢复已在本地删除的图像',
        '已导出的历史备份不会被修改',
      ],
    },
    {
      language: 'en',
      heading: 'Deleting data and revoking access',
      phrases: [
        'removes data stored in this browser',
        'Deleting a prompt record removes that record and its edits',
        'Ratings on image records that remain are unchanged',
        'Deleting an image record removes its local images and its finished job record',
        'Its rating stays in the prompt model',
        'including if the image record returns from the cloud or a backup',
        'An image record with a cloud copy leaves a local marker',
        'Image copies and history backups already saved to Google Drive remain there',
        'To remove cloud copies, use Google Drive',
        'Restore locally deleted images from cloud in Settings',
        'Exported history backups are unchanged',
      ],
    },
    {
      language: 'ja',
      heading: 'データの削除とアクセス権の取り消し',
      phrases: [
        'このブラウザーに保存されたデータが削除されます',
        'その記録と編集内容が削除され',
        '残っている画像記録の評価は変わりません',
        'バッチ全体のローカル画像と完了済みタスク記録が削除されます',
        '画像評価はプロンプトモデルに残り',
        '記録をクラウドまたはバックアップから復元した際にも残ります',
        'クラウドのコピーがある画像記録には端末内マーカーが残り',
        'Google Drive に保存済みの画像コピーと履歴バックアップは残ります',
        'クラウドコピーを削除するには Google Drive で操作してください',
        '設定 → 保存とバックアップ」でクラウドから復元するか',
        '書き出し済みの履歴バックアップは変更されません',
      ],
    },
  ];

  for (const {language, heading, phrases} of notices) {
    const sectionStart = privacyPolicy.indexOf(`id="${language}"`);
    const sectionEnd = privacyPolicy.indexOf('</section>', sectionStart);
    assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, `${language} privacy section exists`);
    const section = privacyPolicy.slice(sectionStart, sectionEnd);
    const headingIndex = section.indexOf(`<h2>${heading}</h2>`);
    const paragraphStart = section.indexOf('<p>', headingIndex);
    const paragraphEnd = section.indexOf('</p>', paragraphStart);
    assert.ok(headingIndex >= 0 && paragraphStart > headingIndex && paragraphEnd > paragraphStart,
      `${language} deletion paragraph exists`);
    const paragraph = section.slice(paragraphStart, paragraphEnd);
    for (const phrase of phrases) {
      assert.ok(paragraph.includes(phrase), `${language} deletion paragraph includes ${phrase}`);
    }
  }
});
