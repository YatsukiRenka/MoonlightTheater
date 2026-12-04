import test from 'node:test';
import assert from 'node:assert/strict';
import {createImageShareLink} from '../images/image-share-link.mjs';
import {t} from '../ui/i18n.mjs';
import {mountSharedCastDialog} from './shared-cast-dialog.mjs';

class MockElement extends EventTarget {
  constructor(tagName) {
    super();
    this.tagName = tagName;
    this.children = [];
  }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
  replaceChildren(...children) { this.children = children; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  click() { this.dispatchEvent(new Event('click')); }
}

function fixture(selection) {
  const dialog = new MockElement('dialog');
  dialog.ownerDocument = {createElement: name => new MockElement(name)};
  const seed = new MockElement('p'), rows = new MockElement('ul'), prompt = new MockElement('blockquote'), image = new MockElement('p');
  const accept = new MockElement('button'), cancel = new MockElement('button');
  const outcomes = [];
  const sharedCast = mountSharedCastDialog({dialog, seed, rows, prompt, image, accept, cancel,
    getRowKeys: () => Object.keys(selection),
    describeSelection: values => Object.keys(values).map((key, index) => ({label: key, value: index === 0 ? undefined : values[key]})),
    onAccept: payload => outcomes.push(payload.cast.seed),
    onInvalid: () => outcomes.push('invalid'),
  });
  return {sharedCast, dialog, seed, rows, prompt, image, accept, cancel, outcomes};
}

async function shareFragment(selection, prompt, image) {
  const cast = {seed: 'F3B9B0BC', selection, prompt, language: 'ja', profileVersion: '0.2.2', algorithmVersion: 1};
  const link = await createImageShareLink({v: 1, cast, image}, {origin: 'https://example.test', pathname: '/studio/'});
  return new URL(link).hash;
}

test('share confirmation previews up to eight recipient values and 240 prompt characters as text', async () => {
  const selection = Object.fromEntries(Array.from({length: 9}, (_, index) => [`row${index}`, `<b>${index}</b>`]));
  const view = fixture(selection);
  const prompt = '月'.repeat(236) + '<i>夜' + '空'.repeat(4);
  await view.sharedCast.receive(await shareFragment(selection, prompt, {model: 'example', size: '1024x768'}));
  assert.equal(view.dialog.open, true);
  assert.match(view.seed.textContent, /F3B9B0BC/);
  assert.equal(view.rows.children.length, 8);
  assert.ok(view.rows.children[0].textContent.includes(t('当前设计库中没有这一项')));
  assert.ok(view.rows.children[1].textContent.includes('<b>1</b>'));
  assert.equal(view.prompt.textContent, prompt.slice(0, 240));
  assert.equal(view.prompt.lang, 'ja');
  assert.match(view.image.textContent, /example.*1024x768/);
  assert.deepEqual(view.outcomes, []);
  view.accept.click();
  view.accept.click();
  assert.deepEqual(view.outcomes, ['F3B9B0BC']);
  assert.equal(view.dialog.open, false);
});

test('cancel and malformed links leave the cast alone', async () => {
  const view = fixture({style: 'paper'});
  await view.sharedCast.receive(await shareFragment({style: 'paper'}, '夜'));
  assert.equal(view.image.hidden, true);
  view.cancel.click();
  view.accept.click();
  await view.sharedCast.receive('#share=1.bad!');
  assert.equal(view.dialog.open, false);
  assert.deepEqual(view.outcomes, ['invalid']);
});
