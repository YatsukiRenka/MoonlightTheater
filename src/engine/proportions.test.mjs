import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {isFixedCastPreset, seededPreset} from './ephemeris.mjs';
import {
  compatible,
  generate,
  renderPrompt,
  renderPromptRow,
  rowValueCompatible,
  rowsFor,
  validate,
} from './engine.mjs';

const official = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
const profile = validate(official);
const chibiProportions = ['chibi_2', 'chibi_3'];
const allowedSilhouettes = new Set(['unspecified', 'petite', 'compact']);

test('normal proportion adds no prompt text and generated casts use it by default', () => {
  const row = rowsFor(profile).find(candidate => candidate.id === 'proportion');
  assert.ok(row);
  assert.equal(row.preferenceLock, true);
  assert.equal(row.seeded, false);
  assert.equal(isFixedCastPreset(row), true);
  assert.equal(profile.settings[row.defaultSetting], 'normal');
  assert.ok(row.omittedIds.includes('normal'));
  for (const seed of ['first', 'second', 'third']) {
    assert.equal(seededPreset(profile, row.id, seed), 'normal');
  }

  const {selection} = generate(profile, 'default-proportion');
  assert.equal(selection.proportion, 'normal');
  const withoutProportion = {...selection};
  delete withoutProportion.proportion;

  for (const language of ['zh', 'en', 'ja']) {
    assert.equal(renderPromptRow(profile, selection, 'proportion', language), '');
    assert.equal(
      renderPrompt(profile, selection, language),
      renderPrompt(profile, withoutProportion, language),
    );
  }
});

test('chibi proportions render after each art style and before presentation in every language', () => {
  const styles = profile.styles.map(style => style.id);
  assert.ok(styles.length > 0);

  for (const style of styles) {
    for (const proportion of chibiProportions) {
      const {selection: generated} = generate(profile, `${style}-${proportion}`);
      const selection = {
        ...generated,
        style,
        proportion,
        silhouette: 'petite',
      };

      for (const language of ['zh', 'en', 'ja']) {
        const prompt = renderPrompt(profile, selection, language);
        const styleText = renderPromptRow(profile, selection, 'style', language);
        const proportionText = renderPromptRow(profile, selection, 'proportion', language);
        const presentationText = renderPromptRow(profile, selection, 'presentation', language);
        const stylePosition = prompt.indexOf(styleText);
        const proportionPosition = prompt.indexOf(proportionText);
        const presentationPosition = prompt.indexOf(presentationText);

        assert.ok(styleText, `${style} has localized text in ${language}`);
        assert.ok(proportionText, `${proportion} has localized text in ${language}`);
        assert.ok(presentationText, `presentation has localized text in ${language}`);
        assert.ok(stylePosition >= 0 && stylePosition < proportionPosition,
          `${proportion} follows ${style} in ${language}`);
        assert.ok(proportionPosition < presentationPosition,
          `${proportion} precedes presentation in ${language}`);
      }
    }
  }
});

test('chibi proportion is fixed across draws and constrains silhouette choices', () => {
  const silhouetteIds = profile.pools.silhouette.map(entry => entry.id);
  const allowed = silhouetteIds.filter(id => allowedSilhouettes.has(id));
  const disallowed = silhouetteIds.filter(id => !allowedSilhouettes.has(id));
  assert.deepEqual(new Set(allowed), allowedSilhouettes);
  assert.ok(disallowed.length > 0);

  for (const proportion of chibiProportions) {
    for (let index = 0; index < 100; index++) {
      const {selection} = generate(profile, `chibi-${proportion}-${index}`, {
        fixed: {proportion},
      });
      assert.equal(selection.proportion, proportion);
      assert.ok(allowedSilhouettes.has(selection.silhouette),
        `${proportion} draw selected ${selection.silhouette}`);
    }

    for (const silhouette of allowed) {
      const selection = {proportion, silhouette};
      assert.equal(rowValueCompatible(profile, selection, 'silhouette', silhouette), true);
      assert.equal(compatible(profile, selection), '');
    }

    for (const silhouette of disallowed) {
      const selection = {proportion, silhouette};
      assert.equal(rowValueCompatible(profile, selection, 'silhouette', silhouette), false);
      for (const language of ['zh', 'en', 'ja']) {
        assert.equal(compatible(profile, selection, undefined, language),
          profile.rules.compatibility.find(rule => rule.row === 'silhouette'
            && rule.when?.row === 'proportion').message[language]);
      }
    }
  }
});
