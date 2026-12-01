import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import * as engine from './engine.mjs';

const readJson = filename => JSON.parse(readFileSync(new URL(filename, import.meta.url), 'utf8'));
const profile = engine.validate(readJson('../../profile.json'));
const {cases} = readJson('./engine-golden-v1.json');

test('schema 1 engine replays the golden fixture', async t => {
  assert.equal(cases.length, 707);
  for (const {name, fn, args, result, error} of cases) {
    await t.test(name, () => {
      const call = () => engine[fn](profile, ...args);
      if (error !== undefined) assert.throws(call, {message: error});
      else assert.deepEqual(JSON.parse(JSON.stringify(call())), result);
    });
  }
});
