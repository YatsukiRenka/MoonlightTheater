import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAnalyticsSettings} from './analytics-settings.mjs';

function settingsControl({enabled = true, privacyBlocked = false, storageFailed = false} = {}) {
  const attributes = new Map();
  const classes = new Set();
  const checkbox = {
    type: 'checkbox',
    tagName: 'INPUT',
    classList: {add: name => classes.add(name), remove: name => classes.delete(name)},
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; },
  };
  const description = {id: 'description'};
  const blockedNote = {id: 'blocked'};
  const status = {};
  const writes = [];
  const refresh = mountAnalyticsSettings({checkbox, description, blockedNote, status}, {
    getEnabled: () => enabled,
    isPrivacyBlocked: () => privacyBlocked,
    setEnabled(value, {persist = true} = {}) {
      enabled = value;
      if (!persist) return;
      if (storageFailed) throw new Error('Storage is unavailable');
      writes.push(value);
    },
  });
  return {checkbox, attributes, blockedNote, classes, status, writes, refresh,
    getEnabled: () => enabled, setPrivacyBlocked(value) { privacyBlocked = value; }};
}

test('the checkbox reflects the current preference and confirms a changed value', context => {
  context.mock.timers.enable({apis: ['setTimeout']});
  const {checkbox, blockedNote, classes, writes} = settingsControl();
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.disabled, false);
  assert.equal(blockedNote.hidden, true);
  checkbox.onchange();
  assert.equal(writes.length, 0);
  assert.equal(classes.has('setting-saved'), false);
  checkbox.checked = false;
  checkbox.onchange();
  assert.deepEqual(writes, [false]);
  assert.equal(checkbox.checked, false);
  assert.equal(classes.has('setting-saved'), true);
});

test('browser privacy disables and explains the checkbox without overwriting the preference', () => {
  const {checkbox, attributes, blockedNote, writes, refresh, setPrivacyBlocked} = settingsControl({privacyBlocked: true});
  assert.equal(checkbox.checked, false);
  assert.equal(checkbox.disabled, true);
  assert.equal(blockedNote.hidden, false);
  assert.equal(attributes.get('aria-describedby'), 'description blocked');
  checkbox.onchange();
  assert.equal(writes.length, 0);

  setPrivacyBlocked(false);
  refresh();
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.disabled, false);
  assert.equal(blockedNote.hidden, true);
  assert.equal(attributes.get('aria-describedby'), 'description');
});

test('a failed preference write keeps the selected value and shows an inline error', () => {
  const {checkbox, attributes, classes, status, refresh, writes, getEnabled} = settingsControl({storageFailed: true});
  checkbox.checked = false;
  checkbox.onchange();
  refresh();
  assert.equal(checkbox.checked, false);
  assert.equal(attributes.get('aria-invalid'), 'true');
  assert.equal(classes.has('setting-saved'), false);
  assert.equal(status.hidden, false);
  assert.ok(status.textContent);

  checkbox.checked = true;
  checkbox.onchange();
  assert.equal(getEnabled(), true);
  assert.equal(status.hidden, true);
  assert.equal(attributes.has('aria-invalid'), false);
  assert.equal(classes.has('setting-saved'), false);
  assert.equal(writes.length, 0);
});
