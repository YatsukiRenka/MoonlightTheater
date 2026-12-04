import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {generate, renderPrompt, validate} from '../engine/engine.mjs';
import {generateImage} from './image-client.mjs';
import {readImageHistoryRecord} from './image-history.mjs';
import {createFakeIndexedDB} from './image-history.test-support.mjs';
import {ImageJobQueue, imageEndpointIdentity} from './image-jobs.mjs';
import {dispatchImageJob, imageJobResultRecord, saveImageJobBatch, submitImageJob} from './images.mjs';
import {t} from '../ui/i18n.mjs';
import {imageMaskContentRows, imagePromptForJob, imagePromptWithReferenceCharacter, REFERENCE_CHARACTER_SENTENCE} from './image-reference-prompt.mjs';

const origin = 'https://moonlight.example';
const fixturePNG = 'iVBORw0KGgoAAAANSUhEUg==';
const reference = () => new File([Uint8Array.from(atob(fixturePNG), byte => byte.charCodeAt(0))], 'reference.png', {
  type: 'image/png',
});

const castPrompt = 'A full studio prompt describing an unrelated character.';
const mask = () => ({type: 'mask', file: new File(['mask'], 'mask.png', {type: 'image/png'})});
const maskPhrases = {
  zh: {lead: '只重画参考图中被遮罩标出的区域，其余部分与参考图保持完全一致。在遮罩区域内画：',
    eyes: '蓝色眼睛', hair: '浅粉色的头发', outfit: '白色百褶裙', extra: '粉色缎带镶边', separator: '，', end: '。'},
  en: {lead: 'Repaint only the area of the reference image marked by the mask; keep everything else exactly as in the reference. In the masked area draw: ',
    eyes: 'blue eyes', hair: 'pale pink hair', outfit: 'white pleated skirt', extra: 'pink ribbon trim', separator: ', ', end: '.'},
  ja: {lead: '参考画像のうちマスクで示した部分だけを描き直し、それ以外は参考画像と完全に同じに保ってください。マスク部分に描くもの：',
    eyes: '青の瞳', hair: '淡いピンクの髪', outfit: '白いプリーツスカート', extra: 'ピンクのリボン飾り', separator: '、', end: '。'},
};

function maskCast() {
  const profile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));
  const manual = {
    eyeColor: [{id: 'manual-eyes', zh: '蓝色', en: 'blue', ja: '青', manual: true}],
    hairColor: [{id: 'manual-hair', zh: '浅粉色', en: 'pale pink', ja: '淡いピンク', manual: true}],
    outfit: [{id: 'manual-outfit', zh: '白色百褶裙', en: 'white pleated skirt', ja: '白いプリーツスカート', manual: true}],
  };
  const selection = {...generate(profile, 'redraw-skirt').selection, faceShape: 'unspecified', nonhuman: null,
    eyeColor: 'manual-eyes', hairColor: 'manual-hair', outfit: 'manual-outfit'};
  return language => imageMaskContentRows(profile, selection, language, manual, id => `display value for ${id}`);
}

function transparentCast(language = 'en') {
  const profile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));
  const selection = generate(profile, 'transparent-background', {
    fixed: {presentation: 'white_fullbody', background: 'white'},
  }).selection;
  const prompt = renderPrompt(profile, selection, language);
  const withoutBackground = renderPrompt(profile, {...selection, background: 'unspecified'}, language);
  assert.notEqual(prompt, withoutBackground, 'fixture contains a rendered background sentence');
  return {profile, selection, prompt, withoutBackground};
}

test('masked redraw choices use studio order, localized labels, and only rows with prompt text', () => {
  const rows = maskCast()('en');
  const relevant = rows.filter(row => ['faceShape', 'hairColor', 'outfit', 'nonhuman'].includes(row.id));
  assert.deepEqual(relevant.map(({id, group, label, value}) => [id, group, label, value]), [
    ['hairColor', 'Hair', 'Hair color', 'display value for hairColor'],
    ['outfit', 'Body and outfit', 'Outfit', 'display value for outfit'],
  ]);
});

test('masked prompts use only selected rows in studio order and optional text in each prompt language', () => {
  const getRows = maskCast();
  const inputs = {references: [reference()], referenceCharacterPrompt: true, editLayer: mask()};
  for (const [language, {lead, eyes, hair, outfit, extra, separator, end}] of Object.entries(maskPhrases)) {
    const compose = (rowIds, text = '') => imagePromptForJob(castPrompt, language,
      {...inputs, maskContent: {rowIds, text}}, getRows);
    assert.equal(compose(['outfit']), lead + outfit + end);
    assert.equal(compose(['outfit', 'hairColor', 'eyeColor']), lead + [eyes, hair, outfit].join(separator) + end);
    assert.equal(compose([], ` ${extra} `), lead + extra + end);
    assert.equal(compose(['outfit', 'faceShape', 'nonhuman'], extra), lead + [outfit, extra].join(separator) + end);
    assert.equal(compose(['faceShape', 'nonhuman', 'obsolete'], '  '), null);
  }
});

test('submitting an empty masked redraw shows a localized error, focuses redraw content, and queues nothing', () => {
  const inputs = {references: [reference()], referenceCharacterPrompt: true, editLayer: mask(),
    maskContent: {rowIds: [], text: '  '}};
  const notices = [];
  const enqueued = [];
  let focusCount = 0;
  const context = {prompt: castPrompt, language: 'en'};
  const submission = {context, resource: {id: 'resource'}, model: 'image-model'};
  submitImageJob(submission, {
    controls: {capture: () => inputs, hasActiveMask: () => true, focusMaskContent() { focusCount++; }},
    jobQueue: {enqueue: data => enqueued.push(data)}, getMaskContentRows: maskCast(),
    showStatus: (message, error) => notices.push([message(), error]),
  });

  assert.deepEqual(enqueued, []);
  assert.deepEqual(notices, [[t('请先选择要在涂抹区域里重画的内容。'), true]]);
  assert.equal(focusCount, 1);
  assert.equal(context.prompt, castPrompt);
});

test('removing a mask restores the reference sentence, and markup keeps normal reference behavior', () => {
  const getRows = maskCast();
  const inputs = {references: [reference()], referenceCharacterPrompt: true, editLayer: mask(),
    maskContent: {rowIds: ['outfit'], text: ''}};
  const normal = imagePromptWithReferenceCharacter(castPrompt, 'en', true, true);
  assert.equal(imagePromptForJob(castPrompt, 'en', inputs, getRows), maskPhrases.en.lead + maskPhrases.en.outfit + '.');
  assert.equal(imagePromptForJob(castPrompt, 'en', {...inputs, editLayer: undefined}, getRows), normal);
  assert.equal(imagePromptForJob(castPrompt, 'en', {...inputs, editLayer: {type: 'markup'}}, getRows), normal);
});

test('reference character sentence follows prompt language and separates from prompt body', () => {
  const prompt = 'A short character prompt.';
  const expected = {
    zh: '画参考图中的这位角色，外貌以参考图为准；下文只补充服装、姿势与画风。',
    en: 'Draw the character shown in the reference image; her appearance follows the reference. The text below only adds the outfit, pose and art style.',
    ja: '参考画像のキャラクターを描いてください。外見は参考画像に従い、以下の文は衣装・ポーズ・画風だけを補います。',
  };

  for (const [language, sentence] of Object.entries(expected)) {
    assert.equal(imagePromptWithReferenceCharacter(prompt, language, true, true), `${sentence}\n\n${prompt}`);
  }
});

test('reference character sentence is omitted without references or with switch off, and never doubled', () => {
  const prompt = 'A short character prompt.';
  const prefixed = imagePromptWithReferenceCharacter(prompt, 'zh', true, true);

  assert.equal(imagePromptWithReferenceCharacter(prompt, 'zh', false, true), prompt);
  assert.equal(imagePromptWithReferenceCharacter(prompt, 'zh', true, false), prompt);
  assert.equal(imagePromptWithReferenceCharacter(prefixed, 'zh', true, true), prefixed);
});

test('reference character sentence is recognized in every language before any whitespace', () => {
  const separators = ['\n', ' \n\t', '\r\n', '\t ', '\u0085', '\u3000'];
  const languages = ['zh', 'en', 'ja'];

  for (const sentenceLanguage of languages) {
    const sentence = t(REFERENCE_CHARACTER_SENTENCE, undefined, sentenceLanguage);
    for (const separator of separators) {
      const prompt = `${sentence}${separator}Keep the existing prompt.`;
      assert.equal(imagePromptWithReferenceCharacter(prompt, 'zh', true, true), prompt);
    }
  }
});

test('prefixed prompt reaches OpenAI and Gemini image request bodies with the reference image', async () => {
  const prompt = imagePromptWithReferenceCharacter('A short character prompt.', 'en', true, true);
  const model = 'gpt-image-2.6-flare';
  await generateImage({provider: 'openai', model, prompt, references: [reference()]}, {
    openai: {key: 'fixture-key', models: [model], model},
  }, null, {
    origin,
    async send(_url, request) {
      assert.equal(request.body.get('prompt'), prompt);
      return Response.json({data: [{b64_json: fixturePNG}]});
    },
  });

  const geminiModel = 'gemini-nano-banana-2.1';
  await generateImage({provider: 'gemini', model: geminiModel, prompt, references: [reference()]}, {
    gemini: {key: 'fixture-key', models: [geminiModel], model: geminiModel},
  }, null, {
    origin,
    async send(_url, request) {
      const body = JSON.parse(request.body);
      assert.equal(body.contents[0].parts[0].text, prompt);
      assert.equal(body.contents[0].parts[1].inlineData.data, fixturePNG);
      return Response.json({candidates: [{content: {parts: [{inlineData: {data: fixturePNG}}]}}]});
    },
  });
});

test('stored image job and History record retain prefixed prompt, and retry sends it once', async () => {
  const prompt = imagePromptWithReferenceCharacter('A short character prompt with a pure white background.', 'ja', true, true);
  const stored = new Map();
  const storage = {
    async read() { return []; },
    async write(record) { stored.set(record.id, structuredClone(record)); return true; },
    async delete(id) { stored.delete(id); return true; },
  };
  const queue = new ImageJobQueue({storage, ownerId: 'reference-prompt-test', clock: null,
    id: () => 'reference-prompt-job', canRun: () => false, run: async () => ({images: []})});
  const job = queue.enqueue({resourceId: 'resource', provider: 'openai', model: 'gpt-image-2.6-flare',
    context: {prompt, language: 'ja'}, options: {background: 'transparent'}, references: [reference()]});
  for (let attempt = 0; attempt < 100 && !stored.has(job.id); attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }

  assert.equal(queue.get(job.id).snapshot.context.prompt, prompt);
  assert.equal(stored.get(job.id).snapshot.context.prompt, prompt);
  assert.equal(imageJobResultRecord(queue.get(job.id)).prompt, prompt);

  const resource = {id: 'gateway', provider: 'custom', config: {
    url: 'https://gateway.example/v1/images/generations',
    editsURL: 'https://gateway.example/v1/images/edits', format: 'openai', key: 'fixture-key',
  }};
  const snapshot = {resourceId: resource.id, resource, endpointIdentity: imageEndpointIdentity(resource),
    model: 'image-model', context: {prompt, language: 'ja'}, options: {background: 'transparent'}};
  const sent = [];
  const dispatch = {getResource: () => resource, async request(input) {
    sent.push(input.prompt);
    return {images: []};
  }};
  await dispatchImageJob({snapshot}, dispatch);
  await dispatchImageJob({retried: true, snapshot}, dispatch);
  assert.deepEqual(sent, [prompt, prompt]);
});

test('masked job persists the composed prompt for retry and image History', async t => {
  createFakeIndexedDB(t);
  const resource = {id: 'gateway', provider: 'custom', config: {
    url: 'https://gateway.example/v1/images/generations',
    editsURL: 'https://gateway.example/v1/images/edits', format: 'openai', key: 'fixture-key',
  }};
  const stored = new Map();
  const storage = {
    async read() { return []; },
    async write(record) { stored.set(record.id, structuredClone(record)); return true; },
    async delete(id) { return stored.delete(id); },
  };
  const editLayer = mask();
  const drawChoice = {rowIds: ['outfit'], text: 'pink ribbon trim'};
  const captured = {references: [reference()], editLayer, options: {n: 1, background: 'transparent'}, referenceCharacterPrompt: true,
    maskContent: drawChoice};
  const getRows = maskCast();
  const expected = maskPhrases.en.lead + 'white pleated skirt, pink ribbon trim.';
  const sent = [];
  const dispatch = {getResource: () => resource, async request({prompt, editLayer}) {
    sent.push([prompt, editLayer.type]);
    if (sent.length === 1) throw new Error('First request failed.');
    return {images: [{blob: new Blob(['finished image'], {type: 'image/png'}), mime: 'image/png'}]};
  }};
  const queue = new ImageJobQueue({storage, ownerId: 'redraw-test', clock: null, id: () => 'masked-job',
    run: job => dispatchImageJob(job, dispatch)});
  const context = {prompt: '', language: 'en', seed: 'REDRAW'};
  let promptSourceCalls = 0;
  const job = submitImageJob({context, resource, model: 'image-model'}, {
    controls: {hasActiveMask: () => true, hasPaintedMask: () => false, capture: () => captured},
    jobQueue: queue, getMaskContentRows: getRows,
    getPromptSource() { promptSourceCalls++; return transparentCast(); },
    showStatus: (message, error) => { if (error) assert.fail(message()); },
  });
  assert.ok(job, 'mask content is enough once the cast has a generated prompt');
  assert.equal(promptSourceCalls, 0, 'mask redraw does not ask for the studio prompt source');

  const waitForStatus = async status => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = queue.get(job.id);
      if (current?.status === status && current.settled && stored.get(job.id)?.status === status) return current;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`Expected masked job status ${status}.`);
  };
  await waitForStatus('failed');
  assert.equal(stored.get(job.id).snapshot.context.prompt, expected);
  assert.equal(stored.get(job.id).snapshot.editLayer.type, 'mask');
  assert.equal(Object.hasOwn(stored.get(job.id).snapshot, 'maskContent'), false);
  assert.equal(context.prompt, '');

  drawChoice.text = 'Changed after submission';
  assert.equal(queue.retry(job.id), true);
  const completed = await waitForStatus('completed');
  assert.deepEqual(sent, [[expected, 'mask'], [expected, 'mask']]);

  const record = imageJobResultRecord(completed);
  const limits = {imageCount: 2, imageBytes: 1000};
  const {local, writeError} = await saveImageJobBatch(record, {limits, upload: false});
  assert.ifError(writeError);
  assert.equal(local.saved, true);
  assert.equal((await readImageHistoryRecord(record.id)).prompt, expected);
});

test('transparent studio submission strips background before reference prompt, stores sent text, and retries it once', async t => {
  createFakeIndexedDB(t);
  const {profile, selection, prompt: studioPrompt, withoutBackground} = transparentCast();
  const source = {profile, selection, manual: undefined};
  const context = {prompt: studioPrompt, language: 'en', seed: 'CLEAR', castId: 'transparent-cast',
    castNo: 'CLEAR·0000', castSnapshot: {id: 'transparent-cast', seed: 'CLEAR', selection: {...selection}}};
  const contextBefore = structuredClone(context);
  const selectionBefore = {...selection};
  const resource = {id: 'gateway', provider: 'custom', config: {
    url: 'https://gateway.example/v1/images/generations',
    editsURL: 'https://gateway.example/v1/images/edits', format: 'openai', key: 'fixture-key',
  }};
  const captured = {options: {background: 'transparent'}, references: [reference()],
    referenceCharacterPrompt: true};
  const expected = imagePromptWithReferenceCharacter(withoutBackground, 'en', true, true);
  const sent = [];
  let sourceCalls = 0;
  const dispatch = {getResource: () => resource, async request(input) {
    sent.push(input.prompt);
    if (sent.length === 1) throw new Error('First request failed.');
    return {images: [{blob: new Blob(['finished image'], {type: 'image/png'}), mime: 'image/png'}]};
  }};
  const storage = {
    async read() { return []; },
    async write() { return true; },
    async delete() { return true; },
  };
  const queue = new ImageJobQueue({storage, ownerId: 'transparent-background-test', clock: null,
    id: () => 'transparent-background-job', run: job => dispatchImageJob(job, dispatch)});
  const job = submitImageJob({context, resource, model: 'image-model'}, {
    controls: {hasActiveMask: () => false, hasPaintedMask: () => false, capture: () => captured},
    jobQueue: queue, getMaskContentRows: () => [],
    getPromptSource() { sourceCalls++; return source; },
    showStatus: (message, error) => { if (error) assert.fail(message()); },
  });
  assert.ok(job);

  const waitForStatus = async status => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = queue.get(job.id);
      if (current?.status === status && current.settled) return current;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`Expected transparent job status ${status}.`);
  };
  const failed = await waitForStatus('failed');
  assert.equal(failed.snapshot.context.prompt, expected);
  assert.equal(sent[0], expected, 'provider receives transparent prompt with reference instruction intact');
  assert.equal(sourceCalls, 1, 'background is removed once during submission');
  assert.deepEqual(context, contextBefore, 'studio prompt context stays unchanged');
  assert.deepEqual(selection, selectionBefore, 'cast selection stays unchanged');
  assert.deepEqual(source.selection, selectionBefore, 'prompt source selection stays unchanged');

  assert.equal(queue.retry(job.id), true);
  const completed = await waitForStatus('completed');
  assert.deepEqual(sent, [expected, expected], 'retry sends stored prompt without stripping again');
  assert.equal(sourceCalls, 1, 'retry does not render the cast again');
  assert.equal(context.prompt, studioPrompt, 'studio text still contains original background sentence');

  const record = imageJobResultRecord(completed);
  const {local, writeError} = await saveImageJobBatch(record, {limits: {imageCount: 2, imageBytes: 1000}, upload: false});
  assert.ifError(writeError);
  assert.equal(local.saved, true);
  assert.equal((await readImageHistoryRecord(record.id)).prompt, expected,
    'image History retains prompt sent to provider');
});

test('an image prompt emptied by background omission shows the incomplete-prompt error', () => {
  const source = transparentCast();
  const messages = [];
  const jobs = [];
  const submit = (prompt, references = []) => submitImageJob({
    context: {prompt, language: 'en', generated: true}, resource: {id: 'resource'}, model: 'image-model',
  }, {
    controls: {hasActiveMask: () => false, hasPaintedMask: () => false,
      capture: () => ({options: {background: 'transparent'}, references, referenceCharacterPrompt: true})},
    jobQueue: {enqueue: ({context}) => { jobs.push(context.prompt); }},
    getPromptSource: () => source,
    showStatus: (message, error = false) => messages.push([typeof message === 'function' ? message() : message, error]),
  });

  submit('   ');
  submit('pure white background. ');
  submit('  pure white background. ');
  assert.equal(jobs.length, 0, 'blank final prompts never enter the queue');
  assert.equal(messages.length, 3);
  assert.ok(messages[0][0], 'empty prompt has a visible error');
  assert.equal(messages[0][1], true);
  assert.deepEqual(messages.slice(1), [messages[0], messages[0]], 'omission uses the same incomplete-prompt error');

  submit('pure white background. ', [reference()]);
  assert.deepEqual(jobs, [imagePromptWithReferenceCharacter('', 'en', true, true)],
    'the reference instruction can make the final prompt nonempty');
});

test('opaque, default and transparent options without a current prompt source keep studio text unchanged', () => {
  const {profile, selection, prompt} = transparentCast();
  const context = {prompt, language: 'en', seed: 'UNCHANGED'};
  const source = {profile, selection, manual: undefined};
  const jobs = [];
  const optionCases = [
    {name: 'opaque', options: {background: 'opaque'}, getPromptSource: () => source},
    {name: 'default', options: {}, getPromptSource: () => source},
    {name: 'missing source', options: {background: 'transparent'}},
  ];
  for (const {name, options, getPromptSource} of optionCases) {
    const contextBefore = structuredClone(context);
    submitImageJob({context, resource: {id: 'resource'}, model: 'image-model'}, {
      controls: {hasActiveMask: () => false, hasPaintedMask: () => false,
        capture: () => ({options, references: [], referenceCharacterPrompt: false})},
      jobQueue: {enqueue: input => { jobs.push({name, ...input}); return input; }},
      getMaskContentRows: () => [], getPromptSource,
      showStatus: (_message, error) => { if (error) assert.fail('Unexpected image submission error.'); },
    });
    assert.deepEqual(context, contextBefore, `${name} submission leaves editable prompt unchanged`);
  }
  assert.deepEqual(jobs.map(({name, context: submitted}) => [name, submitted.prompt]), [
    ['opaque', prompt], ['default', prompt], ['missing source', prompt],
  ]);
});
