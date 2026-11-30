import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateImage} from './image-client.mjs';
import {ImageJobQueue, imageEndpointIdentity} from './image-jobs.mjs';
import {dispatchImageJob, imageJobResultRecord} from './images.mjs';
import {t} from './i18n.mjs';
import {imagePromptWithReferenceCharacter, REFERENCE_CHARACTER_SENTENCE} from './image-reference-prompt.mjs';

const origin = 'https://moonlight.example';
const fixturePNG = 'iVBORw0KGgoAAAANSUhEUg==';
const reference = () => new File([Uint8Array.from(atob(fixturePNG), byte => byte.charCodeAt(0))], 'reference.png', {
  type: 'image/png',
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
  const prompt = imagePromptWithReferenceCharacter('A short character prompt.', 'ja', true, true);
  const stored = new Map();
  const storage = {
    async read() { return []; },
    async write(record) { stored.set(record.id, structuredClone(record)); return true; },
    async delete(id) { stored.delete(id); return true; },
  };
  const queue = new ImageJobQueue({storage, ownerId: 'reference-prompt-test', clock: null,
    id: () => 'reference-prompt-job', canRun: () => false, run: async () => ({images: []})});
  const job = queue.enqueue({resourceId: 'resource', provider: 'openai', model: 'gpt-image-2.6-flare',
    context: {prompt, language: 'ja'}, references: [reference()]});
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
    model: 'image-model', context: {prompt, language: 'ja'}};
  const sent = [];
  const dispatch = {getResource: () => resource, async request(input) {
    sent.push(input.prompt);
    return {images: []};
  }};
  await dispatchImageJob({snapshot}, dispatch);
  await dispatchImageJob({retried: true, snapshot}, dispatch);
  assert.deepEqual(sent, [prompt, prompt]);
});
