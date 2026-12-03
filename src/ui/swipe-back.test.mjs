import test from 'node:test';
import assert from 'node:assert/strict';
import {isExcludedSwipeStartTarget, shouldSwipeBack} from './swipe-back.mjs';

const swipe = overrides => shouldSwipeBack({
  pointerType: 'touch',
  direction: 'right',
  distance: 80,
  horizontalRatio: 2,
  duration: 400,
  viewWidth: 390,
  startTarget: {},
  ...overrides,
});

test('swipe back accepts a rightward touch past the smaller width threshold', () => {
  assert.equal(swipe({distance: 64}), true);
  assert.equal(swipe({distance: 63.9}), false);
  assert.equal(swipe({viewWidth: 300, distance: 54}), true);
  assert.equal(swipe({viewWidth: 300, distance: 53.9}), false);
});

test('swipe back requires right direction and 1.5-to-1 horizontal travel', () => {
  assert.equal(swipe({direction: 'left'}), false);
  assert.equal(swipe({direction: 'none'}), false);
  assert.equal(swipe({horizontalRatio: 1.49}), false);
  assert.equal(swipe({horizontalRatio: 1.5}), true);
  assert.equal(swipe({horizontalRatio: Infinity}), true);
});

test('swipe back requires touch input and release within 800 ms', () => {
  assert.equal(swipe({pointerType: 'mouse'}), false);
  assert.equal(swipe({duration: -1}), false);
  assert.equal(swipe({duration: 800}), true);
  assert.equal(swipe({duration: 800.1}), false);
});

test('swipe back rejects excluded start targets', () => {
  const excludedStarts = [
    {textField: true},
    {textarea: true},
    {slider: true},
    {maskPainter: true},
    {horizontallyScrollable: true},
    {openMenuOrPopover: true},
    {textSelected: true},
  ];

  for (const startTarget of excludedStarts) {
    assert.equal(isExcludedSwipeStartTarget(startTarget), true);
    assert.equal(swipe({startTarget}), false);
  }
  assert.equal(isExcludedSwipeStartTarget({}), false);
});
