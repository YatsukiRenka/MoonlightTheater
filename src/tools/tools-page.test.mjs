import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mountToolListbox} from './tools-page.mjs';

class Option extends EventTarget {
  tagName = 'DIV';
  attributes = new Map();
  tabIndex = -1;
  focusCount = 0;

  setAttribute(name, value) { this.attributes.set(name, value); }
  focus() { this.focusCount++; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
}

function press(option, key) {
  const event = Object.assign(new Event('keydown', {cancelable: true}), {key});
  option.dispatchEvent(event);
  return event.defaultPrevented;
}

test('tool listbox follows arrow and boundary keys and leaves Tab to the browser', () => {
  const options = [new Option(), new Option(), new Option()];
  const selected = [];
  mountToolListbox(options, index => selected.push(index));

  assert.deepEqual(options.map(option => option.tabIndex), [0, -1, -1]);
  assert.equal(press(options[0], 'ArrowDown'), true);
  assert.equal(options[1].focusCount, 1);
  assert.deepEqual(options.map(option => option.attributes.get('aria-selected')), ['false', 'true', 'false']);
  assert.equal(press(options[1], 'End'), true);
  assert.deepEqual(options.map(option => option.tabIndex), [-1, -1, 0]);
  assert.equal(press(options[2], 'ArrowDown'), true);
  assert.equal(press(options[2], 'ArrowUp'), true);
  assert.equal(press(options[1], 'Home'), true);
  assert.equal(press(options[0], 'Tab'), false);
  assert.deepEqual(selected, [0, 1, 2, 1, 0]);
});

test('the desktop and compact navigation place the Tools link immediately before Settings', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const navs = [...html.matchAll(/<nav class="(?:nav|sheet-nav)"[^>]*>([\s\S]*?)<\/nav>/g)];
  assert.equal(navs.length, 2);
  for (const [, nav] of navs) {
    const links = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*data-page="([^"]+)"/g)]
      .map(([, href, page]) => ({href, page}));
    const settings = links.findIndex(link => link.page === 'settings');
    assert.deepEqual(links[settings - 1], {href: '#tools', page: 'tools'});
  }
});
