import assert from 'node:assert/strict';
import test from 'node:test';
import {phaseReadoutIsStable} from './moon-gl.mjs';

test('phase readout waits for lunation to settle', () => {
  assert.equal(phaseReadoutIsStable({kind: 'lunation'}), false);
  assert.equal(phaseReadoutIsStable(null), true);
  assert.equal(phaseReadoutIsStable({kind: 'retint'}), true);
});
