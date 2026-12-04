import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAnalyticsSettings} from './analytics-settings.mjs';

function settingsControl({enabled = true, privacyBlocked = false} = {}) {
  const checkbox = new EventTarget();
  const attributes = new Map();
  checkbox.setAttribute = (name, value) => attributes.set(name, value);
  const description = {id: 'description'};
  const blockedNote = {id: 'blocked'};
  const writes = [];
  const refresh = mountAnalyticsSettings({checkbox, description, blockedNote}, {
    getEnabled: () => enabled,
    isPrivacyBlocked: () => privacyBlocked,
    setEnabled(value) { writes.push(value); enabled = value; },
  });
  return {checkbox, attributes, blockedNote, writes, refresh, setPrivacyBlocked(value) { privacyBlocked = value; }};
}

test('the checkbox reflects the current preference and saves on change', () => {
  const {checkbox, blockedNote, writes} = settingsControl();
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.disabled, false);
  assert.equal(blockedNote.hidden, true);
  checkbox.checked = false;
  checkbox.dispatchEvent(new Event('change'));
  assert.deepEqual(writes, [false]);
  assert.equal(checkbox.checked, false);
});

test('browser privacy disables and explains the checkbox without overwriting the preference', () => {
  const {checkbox, attributes, blockedNote, writes, refresh, setPrivacyBlocked} = settingsControl({privacyBlocked: true});
  assert.equal(checkbox.checked, false);
  assert.equal(checkbox.disabled, true);
  assert.equal(blockedNote.hidden, false);
  assert.equal(attributes.get('aria-describedby'), 'description blocked');
  checkbox.dispatchEvent(new Event('change'));
  assert.equal(writes.length, 0);

  setPrivacyBlocked(false);
  refresh();
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.disabled, false);
  assert.equal(blockedNote.hidden, true);
  assert.equal(attributes.get('aria-describedby'), 'description');
});
