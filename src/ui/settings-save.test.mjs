import test from 'node:test';
import assert from 'node:assert/strict';
import {t} from './i18n.mjs';
import {bindFieldCommit, createSaveFeedback} from './settings-save.mjs';

function mockElement(tagName) {
  const classes = new Set();
  const attributes = new Map();
  return {
    tagName,
    classList: {add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name)},
    getAttribute: name => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; },
  };
}

test('text and number edits commit on blur and Enter, excluding unchanged or composing input', () => {
  for (const type of ['text', 'number']) {
    const field = {tagName: 'INPUT', type, value: '1'};
    const commits = [];
    bindFieldCommit(field, {commit: value => commits.push(value)});
    field.onblur();
    field.value = '2';
    const enter = {key: 'Enter', preventDefault() { this.prevented = true; }};
    field.onkeydown({...enter, isComposing: true});
    field.onkeydown({...enter, keyCode: 229});
    field.onkeydown({...enter, key: '2'});
    assert.deepEqual(commits, []);
    assert.equal(field.oninput, undefined);
    field.onkeydown(enter);
    assert.equal(enter.prevented, true);
    field.onblur();
    assert.deepEqual(commits, ['2']);
    field.value = '3';
    field.onblur();
    assert.deepEqual(commits, ['2', '3']);
  }
});

test('checkboxes, checked radios and selects commit only on changed values', () => {
  for (const type of ['checkbox', 'radio']) {
    const field = {tagName: 'INPUT', type, checked: false};
    const commits = [];
    bindFieldCommit(field, {commit: checked => commits.push(checked)});
    field.onchange();
    field.checked = true;
    field.onchange();
    field.onchange();
    field.checked = false;
    field.onchange();
    assert.deepEqual(commits, type === 'radio' ? [true] : [true, false]);
    assert.equal(field.onblur, undefined);
  }
  const field = {tagName: 'SELECT', value: 'a'};
  const commits = [];
  bindFieldCommit(field, {commit: value => commits.push(value)});
  field.value = 'b';
  assert.equal(field.onblur, undefined);
  field.onchange();
  field.onchange();
  assert.deepEqual(commits, ['b']);
});

test('a pending Enter commit does not start again on blur and failure allows retry', async () => {
  const field = {tagName: 'INPUT', value: 'a'};
  let attempts = 0;
  let finish;
  bindFieldCommit(field, {
    getSavedValue: () => 'a',
    commit() {
      attempts++;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  field.value = 'b';
  const first = field.onkeydown({key: 'Enter', preventDefault() {}});
  field.onblur();
  assert.equal(attempts, 1);
  finish(false);
  await first;
  const retry = field.onblur();
  assert.equal(attempts, 2);
  finish(true);
  await retry;
});

for (const reducedMotion of [false, true]) {
  test(`saved marker and underline clear about two seconds after a commit (reduced motion ${reducedMotion})`, context => {
    context.mock.timers.enable({apis: ['setTimeout']});
    const field = mockElement('SELECT');
    field.id = 'field';
    const trigger = mockElement('BUTTON');
    trigger.classList.add('fs-trigger');
    field.nextElementSibling = trigger;
    const marker = mockElement('SPAN');
    const liveRegion = mockElement('DIV');
    field.ownerDocument = {
      getElementById: id => ({fieldSaved: marker, settingSavePolite: liveRegion}[id]),
      defaultView: {matchMedia: () => ({matches: reducedMotion})},
    };
    const {saved} = createSaveFeedback();
    saved(field);
    assert.equal(marker.classList.contains('setting-save-visible'), true);
    assert.equal(trigger.classList.contains('setting-saved'), true);
    assert.equal(liveRegion.textContent, t('已保存'));
    context.mock.timers.tick(1999);
    assert.equal(marker.classList.contains('setting-save-visible'), true);
    context.mock.timers.tick(1);
    assert.equal(marker.classList.contains('setting-save-visible'), false);
    assert.equal(trigger.classList.contains('setting-saved'), false);
  });
}

test('save feedback uses the live region inside the modal resource editor', context => {
  context.mock.timers.enable({apis: ['setTimeout']});
  const field = mockElement('INPUT');
  const pageRegion = mockElement('SPAN');
  const modalRegion = mockElement('P');
  field.closest = selector => selector === 'dialog' ? {
    querySelector: name => name === '[data-setting-save-announcement]' ? modalRegion : null,
  } : null;
  field.ownerDocument = {getElementById: () => pageRegion};
  createSaveFeedback().saved(field);
  assert.equal(modalRegion.textContent, t('已保存'));
  assert.equal(pageRegion.textContent, undefined);
});

test('invalid input keeps its typed value and has no save marker or success announcement', context => {
  context.mock.timers.enable({apis: ['setTimeout']});
  const field = mockElement('INPUT');
  field.id = 'field';
  field.value = 'typed';
  const marker = mockElement('SPAN');
  field.ownerDocument = {getElementById: () => marker};
  const announcements = [];
  const {saved, invalid} = createSaveFeedback({announce: message => announcements.push(message)});
  saved(field);
  invalid(field);
  assert.equal(field.value, 'typed');
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  assert.equal(marker.classList.contains('setting-save-visible'), false);
  assert.deepEqual(announcements, [t('已保存')]);
  saved(field);
  assert.equal(field.getAttribute('aria-invalid'), undefined);
});

test('a field without an id has no marker and does not break clear, invalid or saved', context => {
  context.mock.timers.enable({apis: ['setTimeout']});
  const field = Object.assign(mockElement('INPUT'), {id: '', type: 'checkbox', ownerDocument: {getElementById() { throw new Error('no lookup for an empty id'); }}});
  const {saved, invalid, clear} = createSaveFeedback({announce() {}});
  clear(field);
  invalid(field);
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  saved(field);
  assert.equal(field.getAttribute('aria-invalid'), undefined);
  assert.equal(field.classList.contains('setting-saved'), true);
  context.mock.timers.tick(2000);
  assert.equal(field.classList.contains('setting-saved'), false);
});
