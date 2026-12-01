import assert from 'node:assert/strict';
import test from 'node:test';
import {moonFramePacing, phaseReadoutIsStable} from './moon-gl.mjs';

test('phase readout waits for lunation to settle', () => {
  assert.equal(phaseReadoutIsStable({kind: 'lunation'}), false);
  assert.equal(phaseReadoutIsStable(null), true);
  assert.equal(phaseReadoutIsStable({kind: 'retint'}), true);
});

function paintedFrames(timestamps) {
  let lastPaintAt = -Infinity;
  const painted = [];
  for (const now of timestamps) {
    const pacing = moonFramePacing(now, lastPaintAt);
    lastPaintAt = pacing.lastPaintAt;
    if (pacing.paint) painted.push(now);
  }
  return painted;
}

test('moon paints at 60 Hz and caps faster refresh rates near 60 fps', () => {
  assert.deepEqual(moonFramePacing(12, -Infinity), {paint: true, lastPaintAt: 12});

  for (const refreshRate of [60, 90, 120, 144]) {
    const timestamps = Array.from(
      {length: refreshRate * 10},
      (_, frame) => frame * 1000 / refreshRate,
    );
    const painted = paintedFrames(timestamps);
    if (refreshRate === 60) {
      assert.equal(painted.length, timestamps.length);
    } else {
      assert.ok(Math.abs(painted.length / 10 - 60) < 0.2, `${refreshRate} Hz painted ${painted.length / 10} fps`);
    }
  }
});

test('moon paints every 60 Hz frame with half-millisecond jitter', () => {
  const timestamps = Array.from(
    {length: 601},
    (_, frame) => 500 + frame * 1000 / 60 + (frame % 2 === 0 ? 0.5 : -0.5),
  );

  assert.deepEqual(paintedFrames(timestamps), timestamps);
});
