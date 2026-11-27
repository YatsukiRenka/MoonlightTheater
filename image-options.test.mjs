import assert from 'node:assert/strict';
import {test} from 'node:test';
import {imageCapabilities, imageOptionFields} from './image-options.mjs';
import {lang, setLanguage, t} from './i18n.mjs';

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
