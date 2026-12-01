import assert from 'node:assert/strict';
import {test} from 'node:test';
import {imageAspectMatch, imageCapabilities, imageOptionFields} from './image-options.mjs';
import {lang, setLanguage, t} from '../ui/i18n.mjs';

test('image option labels are rebuilt in the current language', () => {
  const originalLanguage = lang;
  const caps = imageCapabilities('openai', 'openai', 'gpt-image-2.6-sunburst');
  try {
    for (const language of ['zh', 'en', 'ja']) {
      setLanguage(language);
      const fields = imageOptionFields(caps);
      const size = fields.find(field => field.key === 'size');
      const quality = fields.find(field => field.key === 'quality');
      const defaultSize = size.values.find(([value]) => value === '');
      const squareSize = size.values.find(([value]) => value === '1024x1024');
      const defaultQuality = quality.values.find(([value]) => value === '');
      const lowQuality = quality.values.find(([value]) => value === 'low');

      assert.equal(size.label, t('尺寸与方向', undefined, language));
      assert.equal(defaultSize[1], t('模型默认', undefined, language));
      assert.equal(squareSize[1], t('方图', undefined, language) + ' · 1024 x 1024');
      assert.equal(defaultQuality[1], t('模型默认', undefined, language));
      assert.equal(lowQuality[1], t('低', undefined, language));
    }
  } finally {
    setLanguage(originalLanguage);
  }
});

test('presentation shapes choose the smallest standard pixel size for the selected model', () => {
  const caps = imageCapabilities('openai', 'openai', 'gpt-image-2.6-sunburst');
  for (const [aspect, size, expected] of [
    ['landscape', '1024x1536', '1536x1024'],
    ['portrait', '1024x1024', '1024x1536'],
    ['square', '2048x1152', '1024x1024'],
  ]) {
    assert.deepEqual(imageAspectMatch(caps, {size}, aspect).option, {key: 'size', value: expected});
  }
  assert.equal(imageAspectMatch(caps, {size: '3840x2160'}, 'landscape'), null);
  assert.equal(imageAspectMatch(caps, {size: 'custom', width: 1280, height: 1600}, 'portrait'), null);
  assert.deepEqual(imageAspectMatch(caps, {size: 'custom', width: 1280, height: 1600}, 'square'), {
    currentAspect: 'portrait', option: {key: 'size', value: '1024x1024'},
  });
});

test('a model default with unknown shape does not match, and a missing shape has no suggestion', () => {
  const openai = imageCapabilities('openai', 'openai', 'gpt-image-1');
  assert.deepEqual(imageAspectMatch(openai, {size: ''}, 'landscape'), {
    currentAspect: undefined, option: {key: 'size', value: '1536x1024'},
  });
  const gemini = imageCapabilities('gemini', 'gemini', 'gemini-3-pro-image');
  assert.deepEqual(imageAspectMatch(gemini, {aspectRatio: '2:3', imageSize: '4K'}, 'landscape').option, {
    key: 'aspectRatio', value: '3:2',
  });
  assert.deepEqual(imageAspectMatch({...gemini, ratios: ['2:3', '1:1']}, {aspectRatio: '2:3'}, 'landscape'), {
    currentAspect: 'portrait', option: undefined,
  });
  assert.equal(imageAspectMatch(null, {}, 'landscape'), null);
  assert.equal(imageAspectMatch(openai, {size: '1024x1536'}, undefined), null);
});
