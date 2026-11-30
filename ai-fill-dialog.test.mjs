import assert from 'node:assert/strict';
import test from 'node:test';
import {AI_FILL_SELECTION_KEY, mountAiFillDialog, readAiFillSelection, saveAiFillSelection} from './ai-fill-dialog.mjs';

class TestElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.textContent = '';
    this.value = '';
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  focus() { this.focused = true; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
}

function fixture(transport, hooks = {}) {
  const doc = {createElement: tagName => new TestElement(tagName)};
  const names = ['Unavailable', 'Form', 'Fields', 'Resource', 'Model', 'ManualField', 'ManualModel', 'ModelStatus',
    'Description', 'Picture', 'File', 'ChooseFile', 'RemoveFile', 'FileName', 'UseReference', 'Progress',
    'Submit', 'Cancel', 'Review', 'Empty', 'Rows', 'Apply', 'Dismiss'];
  const controls = Object.fromEntries(names.map(name => [name, new TestElement(name)]));
  const settings = doc.createElement('a');
  controls.Unavailable.querySelector = selector => selector === 'a' ? settings : null;
  const fragment = {
    querySelector: selector => controls[selector.slice('#aiFill'.length)],
    querySelectorAll: () => [],
  };
  const dialog = {open: false};
  const template = {content: {cloneNode: () => fragment}};
  const title = doc.createElement('h2');
  const body = doc.createElement('div');
  body.ownerDocument = doc;
  const status = doc.createElement('p');
  const data = new Map();
  const storage = {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
  const library = {id: 'test-library', profile: {}};
  const showDialog = render => {
    render();
    dialog.open = true;
  };
  const closeDialog = () => {
    dialog.open = false;
    modal.clear();
  };
  const modal = mountAiFillDialog({
    dialog, template, title, body, status, showDialog, closeDialog, storage,
    getLibrary: () => library, ...hooks,
  }, transport);
  return {modal, controls, dialog, title, body, status, settings, storage, data};
}

const configured = () => [{id: 'my-api', name: 'My API', provider: 'openai'}];
const listed = async () => ['assistant-1'];
const submission = () => ({preventDefault() {}});

test('AI Autofill remembers only its resource and model in its own localStorage key', () => {
  const {storage, data} = fixture({});
  data.set('yue-atelier-v1', 'existing cast');
  assert.deepEqual(readAiFillSelection(storage), {resourceId: '', model: ''});
  saveAiFillSelection('resource-2', 'assistant-3', storage);
  assert.deepEqual(readAiFillSelection(storage), {resourceId: 'resource-2', model: 'assistant-3'});
  assert.deepEqual([...data.keys()], ['yue-atelier-v1', AI_FILL_SELECTION_KEY]);
  assert.equal(data.get('yue-atelier-v1'), 'existing cast');
});

test('opening without a usable resource shows Settings and does not fetch a model list', () => {
  const {modal, controls, dialog, title, settings} = fixture({
    getResources: () => [],
    getModels: () => assert.fail('no resource should mean no model request'),
  });
  modal.open();
  assert.equal(title.textContent, 'AI 填写');
  assert.equal(controls.Unavailable.hidden, false);
  assert.equal(controls.Form.hidden, true);
  assert.equal(settings.focused, true);
  settings.onclick();
  assert.equal(dialog.open, false);
});

test('AI Autofill reviews rows before committing and adds the original file only on Apply', async () => {
  const original = new File(['original'], 'reference.png', {type: 'image/png'});
  const prepared = {dataUrl: 'data:image/jpeg;base64,AA=='};
  const answer = {hair: {id: 'short', zh: '', en: '', ja: ''}};
  const preview = {selected: 'short'};
  const effects = [];
  const {modal, controls, dialog, storage, data} = fixture({
    getResources: configured,
    getModels: listed,
    prepareImage: async file => {
      assert.ok(file === original, 'the original file goes to image preparation');
      return prepared;
    },
    request: async input => {
      assert.equal(input.model, 'custom-assistant');
      assert.equal(input.description, 'short hair');
      assert.ok(input.image === prepared, 'only the processed image goes to the request');
      return answer;
    },
  }, {
    preparePreview: result => {
      assert.equal(result.hair.id, 'short');
      return preview;
    },
    describePreview: () => [{label: '发长', value: '短发', type: '库内素材'}],
    apply: result => effects.push(result.selected),
    addReference: file => {
      assert.ok(file === original, 'the original file becomes the reference');
      effects.push(file.name);
    },
  });
  modal.open();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'assistant-1');
  controls.Model.value = '';
  controls.Model.onchange();
  controls.ManualModel.value = 'custom-assistant';
  controls.Description.value = '  short hair ';
  controls.File.files = [original];
  controls.File.onchange();
  assert.equal(controls.UseReference.disabled, false);
  controls.UseReference.checked = true;
  await controls.Form.onsubmit(submission());
  assert.equal(controls.Review.hidden, false);
  assert.equal(controls.Form.hidden, true);
  assert.equal(controls.Rows.children[0].children[0].textContent, '发长：短发');
  assert.deepEqual(effects, []);
  assert.deepEqual(readAiFillSelection(storage), {resourceId: 'my-api', model: 'custom-assistant'});
  assert.deepEqual([...data.keys()], [AI_FILL_SELECTION_KEY]);
  controls.Apply.onclick();
  assert.deepEqual(effects, ['short', 'reference.png']);
  assert.equal(dialog.open, false);
});

test('cancelling a pending request aborts it and ignores any late answer', async () => {
  let signal, finish;
  const {modal, controls, dialog, body} = fixture({
    getResources: configured,
    getModels: listed,
    request: input => {
      signal = input.signal;
      return new Promise(resolve => { finish = resolve; });
    },
  }, {
    preparePreview: () => assert.fail('a cancelled response should never reach review'),
    apply: () => assert.fail('a cancelled response should never apply'),
  });
  modal.open();
  await Promise.resolve();
  controls.Description.value = 'short hair';
  const pending = controls.Form.onsubmit(submission());
  assert.equal(controls.Progress.hidden, false);
  assert.equal(controls.Fields.disabled, true);
  controls.Cancel.onclick();
  assert.equal(signal.aborted, true);
  finish({hair: {id: 'short', zh: '', en: '', ja: ''}});
  await pending;
  assert.equal(dialog.open, false);
  assert.equal(body.children.length, 0);
});

test('a changed cast or library setting requires confirming the updated preview', async () => {
  let preview = {value: '短发'};
  let applied;
  const {modal, controls, dialog, status} = fixture({
    getResources: configured,
    getModels: listed,
    request: async () => ({hair: {id: 'short', zh: '', en: '', ja: ''}}),
  }, {
    preparePreview: () => preview,
    describePreview: ({value}) => [{label: '发长', value, type: '库内素材'}],
    apply: ({value}) => { applied = value; },
  });
  modal.open();
  await Promise.resolve();
  controls.Description.value = 'short hair';
  await controls.Form.onsubmit(submission());
  preview = {value: '长发'};
  controls.Apply.onclick();
  assert.equal(applied, undefined);
  assert.equal(dialog.open, true);
  assert.equal(controls.Rows.children[0].children[0].textContent, '发长：长发');
  assert.match(status.textContent, /请检查更新后的结果/);
  controls.Apply.onclick();
  assert.equal(applied, '长发');
  assert.equal(dialog.open, false);
});
