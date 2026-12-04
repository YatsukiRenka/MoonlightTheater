import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  imageAspectMatch, imageCapabilities, imageOptionFields, legacyImageOptions,
  prepareImageOptions, validateReferenceImages,
} from './image-options.mjs';
import {seedreamDimensions} from './providers/seedream.mjs';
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

function fieldValues(caps, key, settings = {}, hasReferences = false) {
  const field = imageOptionFields(caps, settings, hasReferences).find(item => item.key === key);
  return field?.values?.map(([value]) => value) ?? [];
}

test('xAI options follow model capabilities and support studio aspect shortcuts', () => {
  const model = imageCapabilities('xai', 'xai', 'grok-imagine-image');
  const imagine2 = imageCapabilities('xai', 'xai', 'grok-imagine-image-2.0');
  const expectedRatios = [
    '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '2:1', '1:2',
    '19.5:9', '9:19.5', '20:9', '9:20',
  ];

  assert.deepEqual(model.ratios, expectedRatios);
  assert.deepEqual(imagine2.ratios, [...expectedRatios, '21:9', '5:2']);
  assert.equal(model.maxReferences, 1);
  assert.equal(imagine2.maxReferences, 5);
  assert.deepEqual(fieldValues(model, 'imageSize'), ['1k', '2k']);
  assert.deepEqual(fieldValues(model, 'quality'), []);
  assert.deepEqual([...new Set(fieldValues(imagine2, 'quality').filter(Boolean))].sort(), ['auto', 'low', 'medium']);
  assert.deepEqual(fieldValues(imagine2, 'n'), Array.from({length: 10}, (_, index) => String(index + 1)));
  assert.deepEqual(prepareImageOptions(imagine2, {
    aspectRatio: '21:9', imageSize: '2k', quality: 'medium', n: '10',
  }), {aspectRatio: '21:9', imageSize: '2k', quality: 'medium', n: '10'});
  assert.deepEqual(legacyImageOptions('xai', 'landscape'), {aspectRatio: '3:2'});
  assert.deepEqual(imageAspectMatch(imagine2, {aspectRatio: '16:9'}, 'portrait').option, {
    key: 'aspectRatio', value: '2:3',
  });
  const png = new File([new Uint8Array([1])], 'reference.png', {type: 'image/png'});
  assert.throws(() => validateReferenceImages([png, png], model));
  assert.doesNotThrow(() => validateReferenceImages(Array.from({length: 5}, () => png), imagine2));
  assert.throws(() => validateReferenceImages(Array.from({length: 6}, () => png), imagine2));
});

test('MiniMax options expose supported ratios, prompt optimization, count and one reference', () => {
  const caps = imageCapabilities('minimax', 'minimax', 'image-01');
  assert.deepEqual(caps.ratios, ['1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9']);
  const aspectChoices = fieldValues(caps, 'aspectRatio');
  assert.equal(aspectChoices[0], '1:1');
  assert.equal(aspectChoices.includes('auto') || aspectChoices.includes(''), false);
  assert.deepEqual(fieldValues(caps, 'n'), Array.from({length: 9}, (_, index) => String(index + 1)));
  assert.ok(fieldValues(caps, 'promptOptimizer').length > 0);
  assert.equal(caps.maxReferences, 1);
  assert.ok(caps.maxReferenceBytes < 10_000_000);
  const png = new File([new Uint8Array([1])], 'reference.png', {type: 'image/png'});
  assert.throws(() => validateReferenceImages([png, png], caps));
  assert.deepEqual(legacyImageOptions('minimax', 'portrait'), {aspectRatio: '2:3'});
  assert.deepEqual(imageAspectMatch(caps, {aspectRatio: '16:9'}, 'portrait').option, {
    key: 'aspectRatio', value: '2:3',
  });
});

test('Seedream sizes stay in model pixel bounds while preserving ratio and tier', () => {
  const models = [
    ['doubao-seedream-5-5-261028', ['1K', '2K'], 8_294_400],
    ['doubao-seedream-5-0-pro-260628', ['1K', '2K'], 4_624_220],
    ['doubao-seedream-5-0-flash-260915', ['1K', '2K'], 4_624_220],
    ['doubao-seedream-4-0-20260415', ['1K', '2K', '4K'], 16_777_216],
  ];
  const ratios = [['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4], ['3:2', 3 / 2],
    ['2:3', 2 / 3], ['16:9', 16 / 9], ['9:16', 9 / 16]];
  const tierPixels = {'1K': 1_048_576, '2K': 4_194_304, '4K': 16_777_216};

  for (const [model, tiers, maximum] of models) {
    for (const tier of tiers) {
      for (const [aspectRatio, ratio] of ratios) {
        const {width, height} = seedreamDimensions(model, aspectRatio, tier);
        const pixels = width * height;
        assert.ok(Number.isInteger(width) && Number.isInteger(height));
        assert.equal(width % 8, 0);
        assert.equal(height % 8, 0);
        assert.ok(pixels >= 921_600, `${model} ${aspectRatio} ${tier} below minimum`);
        assert.ok(pixels <= Math.min(maximum, tierPixels[tier]), `${model} ${aspectRatio} ${tier} above bound`);
        assert.ok(Math.abs(width / height - ratio) / ratio < 0.02, `${model} ${aspectRatio} ratio drift`);
      }
    }
  }

  assert.throws(() => seedreamDimensions('doubao-seedream-5-5-261028', '2:1', '1K'));
  assert.throws(() => seedreamDimensions('doubao-seedream-5-5-261028', '1:1', '4K'));
});

test('Seedream model options keep request count separate from API size and references', () => {
  const seedream5 = imageCapabilities('seedream', 'seedream', 'doubao-seedream-5-5-261028');
  const seedream4 = imageCapabilities('seedream', 'seedream', 'doubao-seedream-4-0-20260415');
  assert.deepEqual(seedream5.ratios, ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16']);
  const aspectChoices = fieldValues(seedream5, 'aspectRatio');
  assert.equal(aspectChoices[0], '1:1');
  assert.equal(aspectChoices.includes('auto') || aspectChoices.includes(''), false);
  assert.deepEqual(fieldValues(seedream5, 'imageSize'), ['1K', '2K']);
  assert.deepEqual(fieldValues(seedream4, 'imageSize'), ['1K', '2K', '4K']);
  assert.deepEqual(fieldValues(seedream5, 'outputFormat').filter(Boolean), ['png', 'jpeg']);
  assert.deepEqual(fieldValues(seedream4, 'outputFormat'), []);
  assert.deepEqual(fieldValues(seedream5, 'n'), ['1', '2', '3', '4']);
  assert.equal(seedream5.maxReferences, 10);
  assert.equal(seedream4.maxReferences, 14);
  assert.deepEqual(legacyImageOptions('seedream', 'landscape'), {aspectRatio: '3:2'});
  assert.deepEqual(imageAspectMatch(seedream5, {aspectRatio: '3:2'}, 'portrait').option, {
    key: 'aspectRatio', value: '2:3',
  });

  const png = new File([new Uint8Array([1])], 'reference.png', {type: 'image/png'});
  assert.throws(() => validateReferenceImages(Array.from({length: 11}, () => png), seedream5));
  assert.throws(() => validateReferenceImages(Array.from({length: 15}, () => png), seedream4));
  const oversized = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.png', {type: 'image/png'});
  assert.throws(() => validateReferenceImages([oversized], seedream5));
});
