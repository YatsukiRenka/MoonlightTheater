import assert from 'node:assert/strict';
import test from 'node:test';
import {createLibraryUpdateActions} from './library-update-dialog.mjs';

class TestElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.textContent = '';
  }

  append(...children) { this.children.push(...children); }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
}

test('the library update dialog separates its action buttons', () => {
  const document = {createElement: tagName => new TestElement(tagName)};
  const translate = source => `localized:${source}`;
  const actions = createLibraryUpdateActions(document, translate);

  assert.equal(actions.tagName, 'div');
  assert.equal(actions.className, 'page-actions');
  assert.deepEqual(actions.children.map(button => ({
    tagName: button.tagName,
    type: button.type,
    className: button.className,
    mode: button.dataset.mode,
    text: button.textContent,
  })), [
    {tagName: 'button', type: 'button', className: 'secondary', mode: 'decline', text: 'localized:暂不更新'},
    {tagName: 'button', type: 'button', className: 'copy', mode: 'accept', text: 'localized:更新设计库'},
  ]);
});
