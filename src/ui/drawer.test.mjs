import test from 'node:test';
import assert from 'node:assert/strict';
import {drawerFocusTarget, drawerTabOrder, drawerTabStop} from './drawer.mjs';

test('keyboard traversal wraps around the drawer in either direction', () => {
  const controls = ['close', 'title', 'save'];
  assert.equal(drawerTabStop(controls, 'save', false), 'close');
  assert.equal(drawerTabStop(controls, 'close', true), 'save');
  assert.equal(drawerTabStop(controls, 'title', false), undefined);
  assert.equal(drawerTabStop(controls, 'heading', false), 'close');
  assert.equal(drawerTabStop(controls, 'heading', true), 'save');
  assert.equal(drawerTabStop([], 'heading', true), undefined);
});

test('the drawer skips unavailable fields and only tabs to the current radio choice', () => {
  const choices = [
    {tabIndex: -1, id: 'drawn-select-native-control'},
    {tabIndex: 0, id: 'first'},
    {tabIndex: 0, id: 'hidden', hidden: true},
    {tabIndex: 0, id: 'submit', disabled: true},
    {tabIndex: 1, id: 'priority'},
    {tabIndex: 0, id: 'radio-a', radioGroup: 'example'},
    {tabIndex: 0, id: 'radio-b', radioGroup: 'example', checked: true},
    {tabIndex: 0, id: 'select-trigger'},
  ];
  assert.deepEqual(drawerTabOrder(choices).map(({id}) => id), ['priority', 'first', 'radio-b', 'select-trigger']);
});

test('closing restores focus to the opener or its replacement after a table update', () => {
  const original = {isConnected: true};
  const replacement = {isConnected: true};
  assert.ok(drawerFocusTarget(original, replacement) === original, 'use the connected opener');
  assert.ok(drawerFocusTarget(() => replacement) === replacement, 'resolve the opener callback');
  original.isConnected = false;
  assert.ok(drawerFocusTarget(original, () => replacement) === replacement, 'use the replacement for the detached opener');
  replacement.disabled = true;
  assert.ok(drawerFocusTarget(original, replacement) === undefined, 'skip the disabled replacement');
});
