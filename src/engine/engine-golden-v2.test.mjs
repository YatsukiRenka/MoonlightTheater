import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {renderPrompt, validate} from './engine.mjs';

const readJson = filename => JSON.parse(readFileSync(new URL(filename, import.meta.url), 'utf8'));
const profile = validate(readJson('../../library/official.json'));
const golden = readJson('./engine-golden-v2.json');
const {cases} = golden;

test('schema 2 prompt renderer matches every golden selection in all languages', async t => {
  assert.equal(typeof golden.note, 'string');
  assert.ok(golden.note.includes(`library/official.json ${profile.profileVersion}`),
    `golden fixture should name library version ${profile.profileVersion}`);
  assert.equal(cases.length, 42);
  for (const {name, selection, manual, prompts} of cases) {
    await t.test(name, () => {
      for (const lang of ['zh', 'en', 'ja']) {
        assert.equal(renderPrompt(profile, selection, lang, manual), prompts[lang], `${name} (${lang})`);
      }
    });
  }
});
