import assert from 'node:assert/strict';
import test from 'node:test';
import {API_RESOURCES_KEY, DESIGN_API_RESOURCES_KEY, designResourceFormat, readDesignAPIResources} from '../images/api-resources.mjs';
import {AI_FILL_SELECTION_KEY, aiFillLibraryChanged, mountAiFillDialog, readAiFillSelection, saveAiFillSelection} from './ai-fill-dialog.mjs';
import {AI_FILL_RESOURCE_CHANGED} from './ai-fill-client.mjs';
import {imageEndpointIdentity} from '../images/image-jobs.mjs';
import {lang, setLanguage} from '../ui/i18n.mjs';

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

class TestWindow {
  listeners = new Map();
  compact = false;
  finePointer = true;

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener({...event, type});
  }

  matchMedia(query) {
    return {matches: query === '(pointer: fine)' ? this.finePointer : this.compact};
  }
}

class TestDocument {
  listeners = new Map();

  constructor(defaultView) {
    this.defaultView = defaultView;
  }

  createElement(tagName) { return new TestElement(tagName); }

  addEventListener(type, listener, {signal} = {}) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push({listener, signal});
    this.listeners.set(type, listeners);
  }

  dispatch(type, event) {
    for (const {listener, signal} of this.listeners.get(type) ?? []) {
      if (!signal?.aborted) listener(event);
    }
  }
}

function fixture(transport, hooks = {}, designResources = [{
  id: 'my-api', name: 'My API', provider: 'openai', config: {key: 'test-key', model: 'assistant-1'},
}], imageResources = []) {
  const page = new TestWindow();
  const doc = new TestDocument(page);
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
  const dialog = {open: false, ownerDocument: doc};
  const template = {content: {cloneNode: () => fragment}};
  const title = doc.createElement('h2');
  const body = doc.createElement('div');
  body.ownerDocument = doc;
  const status = doc.createElement('p');
  const data = new Map();
  const storage = {
    getItem: key => key === DESIGN_API_RESOURCES_KEY ? JSON.stringify(designResources)
      : key === API_RESOURCES_KEY ? JSON.stringify(imageResources) : data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  const library = {id: 'test-library', profile: {}};
  let renderDialog;
  const showDialog = render => {
    renderDialog = render;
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
  return {modal, controls, dialog, title, body, status, settings, storage, data, page, doc, designResources,
    renderDialog: () => renderDialog?.()};
}

const configured = ({storage} = {}) => readDesignAPIResources(storage).map(resource => {
  const compatible = resource.provider.startsWith('custom-')
    ? {...resource, provider: 'custom', config: {...resource.config, format: designResourceFormat(resource.provider)}}
    : resource;
  return {
    id: resource.id,
    name: resource.name,
    provider: resource.provider,
    format: designResourceFormat(resource.provider),
    model: resource.config.model ?? '',
    endpointIdentity: imageEndpointIdentity(compatible),
    key: resource.config.key ?? '',
  };
});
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

test('legacy selection for an image resource is ignored and malformed selection remains overwriteable', async () => {
  const {modal, controls, storage, data} = fixture({
    getResources: configured,
    getModels: async () => ['assistant-1', 'assistant-2', 'image-model'],
  }, {}, [
    {id: 'design-primary', name: 'Primary Design API', provider: 'openai', config: {key: 'design-key', model: 'assistant-1'}},
    {id: 'image-api', name: 'Other Design API', provider: 'openai', config: {key: 'other-key', model: 'assistant-2'}},
  ],
  [{id: 'image-api', name: 'Image API', provider: 'openai', config: {key: 'image-key'}}]);
  data.set(AI_FILL_SELECTION_KEY, JSON.stringify({resourceId: 'image-api', model: 'image-model'}));
  modal.open();
  await Promise.resolve();
  assert.equal(controls.Resource.value, 'design-primary');
  assert.equal(controls.Model.value, 'assistant-1');
  controls.Resource.value = 'image-api';
  controls.Resource.onchange();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'assistant-2');
  modal.close();

  data.set(AI_FILL_SELECTION_KEY, '{malformed');
  saveAiFillSelection('my-api', 'assistant-custom', storage);
  assert.deepEqual(readAiFillSelection(storage), {resourceId: 'my-api', model: 'assistant-custom'});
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

test('image resources alone do not make AI Fill available', () => {
  const {modal, controls} = fixture({}, {
    getModels: () => assert.fail('image resources must not trigger a design model request'),
  }, [], [{id: 'image-api', name: 'Image API', provider: 'openai', config: {key: 'image-key'}}]);
  modal.open();
  assert.equal(controls.Unavailable.hidden, false);
  assert.equal(controls.Form.hidden, true);
  modal.close();
});

test('AI Fill paste uses first desktop clipboard image and releases listener on close', async () => {
  const first = new File(['first'], 'first.png', {type: 'image/png'});
  const second = new File(['second'], 'second.png', {type: 'image/png'});
  const {modal, controls, doc, page} = fixture({getResources: configured, getModels: listed});
  modal.open();
  await Promise.resolve();

  const event = {
    clipboardData: {files: [first, second], items: []},
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  doc.dispatch('paste', event);

  assert.equal(event.prevented, true);
  assert.equal(controls.FileName.textContent, 'first.png');
  assert.equal(controls.RemoveFile.hidden, false);

  page.compact = true;
  const compactEvent = {
    clipboardData: {files: [second], items: []},
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  doc.dispatch('paste', compactEvent);
  assert.equal(compactEvent.prevented, false);
  assert.equal(controls.FileName.textContent, 'first.png');

  modal.close();
  page.compact = false;
  const closedEvent = {
    clipboardData: {files: [second], items: []},
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  doc.dispatch('paste', closedEvent);
  assert.equal(closedEvent.prevented, false);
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
      assert.equal(input.expectedResourceIdentity.id, 'my-api');
      assert.equal(input.expectedResourceIdentity.key, 'test-key');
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
  controls.ManualModel.oninput();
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

test('model picker restores a listed preference and retains an unavailable explicit model as typed input', async () => {
  const {modal, controls, storage} = fixture({
    getResources: configured,
    getModels: async () => ['assistant-1', 'newest-model', 'older-model'],
  });
  saveAiFillSelection('my-api', 'removed-model', storage);
  modal.open();
  await Promise.resolve();
  assert.equal(controls.Model.value, '');
  assert.equal(controls.ManualModel.value, 'removed-model');

  modal.close();
  saveAiFillSelection('my-api', 'older-model', storage);
  modal.open();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'older-model');
  modal.close();
});

test('saved resource model stays selected when catalog omits it or lookup fails', async () => {
  for (const getModels of [async () => ['newest-model'], async () => { throw new Error('offline'); }]) {
    const {modal, controls} = fixture({getResources: configured, getModels});
    modal.open();
    await Promise.resolve();
    assert.equal(controls.Model.value, '');
    assert.equal(controls.ManualModel.value, 'assistant-1');
    modal.close();
  }
});

test('each design resource remembers its own model override across switches and reopen', async () => {
  const resources = [
    {id: 'design-a', name: 'Design A', provider: 'openai', config: {key: 'key-a', model: 'assistant-a'}},
    {id: 'design-b', name: 'Design B', provider: 'openai', config: {key: 'key-b', model: 'assistant-b'}},
  ];
  const {modal, controls, storage} = fixture({
    getModels: async id => id === 'design-a' ? ['assistant-a', 'override-a'] : ['assistant-b', 'override-b'],
  }, {}, resources);
  modal.open();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'assistant-a');

  controls.Model.value = 'override-a';
  controls.Model.onchange();
  controls.Resource.value = 'design-b';
  controls.Resource.onchange();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'assistant-b');

  controls.Model.value = 'override-b';
  controls.Model.onchange();
  controls.Resource.value = 'design-a';
  controls.Resource.onchange();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'override-a');
  controls.Resource.value = 'design-b';
  controls.Resource.onchange();
  await Promise.resolve();
  assert.equal(controls.Model.value, 'override-b');
  assert.deepEqual(readAiFillSelection(storage), {resourceId: 'design-b', model: 'override-b'});
  modal.close();

  modal.open();
  await Promise.resolve();
  assert.equal(controls.Resource.value, 'design-b');
  assert.equal(controls.Model.value, 'override-b');
  modal.close();
});

test('resource changes during image preparation stop send, refresh models, and require another submit', async () => {
  const original = new File(['original'], 'reference.png', {type: 'image/png'});
  const apiResources = [{id: 'my-api', name: 'My API', provider: 'openai', config: {key: 'old-key', model: 'assistant-1'}}];
  let lookups = 0;
  let requests = 0;
  let sent = 0;
  const {modal, controls, status, storage} = fixture({
    getResources: configured,
    getModels: async () => {
      lookups++;
      return ['assistant-1'];
    },
    prepareImage: async () => {
      await Promise.resolve();
      apiResources[0].config.key = 'new-key';
      return {dataUrl: 'data:image/jpeg;base64,AA=='};
    },
    request: async input => {
      requests++;
      const current = configured({storage})[0];
      if (input.expectedResourceIdentity.key !== current.key) {
        throw Object.assign(new Error(''), {code: AI_FILL_RESOURCE_CHANGED});
      }
      sent++;
      return {hair: {id: '', zh: '', en: '', ja: ''}};
    },
  }, {
    preparePreview: () => assert.fail('changed resource must not reach preview'),
  }, apiResources);

  modal.open();
  await Promise.resolve();
  controls.Description.value = 'short hair';
  controls.File.files = [original];
  controls.File.onchange();
  await controls.Form.onsubmit(submission());
  await Promise.resolve();

  assert.equal(requests, 1);
  assert.equal(sent, 0);
  assert.equal(lookups, 2);
  assert.equal(controls.Form.hidden, false);
  assert.equal(status.textContent, '所选接口配置已更改，请重新提交。');
  modal.close();
});

test('design resource storage events refresh choices, preserve drafts, and require confirmation after identity change', async () => {
  const designResources = [{
    id: 'my-api', name: 'My API', provider: 'openai', config: {key: 'old-key', model: 'assistant-1'},
  }];
  let lookups = 0;
  const requests = [];
  const {modal, controls, status, page} = fixture({
    getResources: configured,
    getModels: async () => {
      lookups++;
      return ['assistant-1'];
    },
    request: async input => {
      requests.push(input);
      return {hair: {id: '', zh: '', en: '', ja: ''}};
    },
  }, {}, designResources);

  modal.open();
  await Promise.resolve();
  controls.Description.value = 'blue hair';
  controls.Model.value = '';
  controls.Model.onchange();
  controls.ManualModel.value = 'draft-model';
  controls.ManualModel.oninput();

  designResources[0].name = 'Renamed API';
  page.dispatch('storage', {key: DESIGN_API_RESOURCES_KEY});
  assert.equal(controls.ManualModel.value, 'draft-model');
  assert.equal(lookups, 1);

  designResources[0].config.key = 'new-key';
  page.dispatch('storage', {key: DESIGN_API_RESOURCES_KEY});
  assert.equal(status.textContent, '所选接口配置已更改，请重新提交。');
  await controls.Form.onsubmit(submission());
  assert.equal(requests.length, 0);
  await Promise.resolve();
  assert.equal(controls.ManualModel.value, 'draft-model');

  await controls.Form.onsubmit(submission());
  assert.equal(requests.length, 1);
  assert.equal(requests[0].expectedResourceIdentity.key, 'new-key');
  assert.equal(requests[0].model, 'draft-model');
  modal.close();
});

test('image resource storage events do not refresh design choices', async () => {
  let lookups = 0;
  const {modal, controls, page} = fixture({
    getResources: configured,
    getModels: async () => {
      lookups++;
      return ['assistant-1'];
    },
  });
  modal.open();
  await Promise.resolve();
  page.dispatch('storage', {key: API_RESOURCES_KEY});
  assert.equal(lookups, 1);
  assert.equal(controls.Model.value, 'assistant-1');
  modal.close();
});

test('closing and pagehide abort model lookup, then reopening starts a fresh lookup', () => {
  const signals = [];
  const {modal, dialog, page} = fixture({
    getResources: configured,
    getModels: (_resourceId, {signal}) => {
      signals.push(signal);
      return new Promise(() => {});
    },
  });

  modal.open();
  const firstSignal = signals[0];
  modal.close();
  assert.equal(firstSignal.aborted, true);
  assert.equal(dialog.open, false);

  modal.open();
  const secondSignal = signals[1];
  assert.ok(firstSignal !== secondSignal, 'reopening creates a new lookup signal');
  page.dispatch('pagehide');
  assert.equal(secondSignal.aborted, true);
  assert.equal(dialog.open, false);
});

test('pagehide during image preparation aborts fill and ignores a late prepared image', async () => {
  const original = new File(['original'], 'reference.png', {type: 'image/png'});
  let signal;
  let finishImage;
  let sent = false;
  const {modal, controls, page} = fixture({
    getResources: configured,
    getModels: listed,
    prepareImage: (_file, options) => {
      signal = options.signal;
      return new Promise(resolve => { finishImage = resolve; });
    },
    request: async () => {
      sent = true;
      return {};
    },
  }, {
    preparePreview: () => assert.fail('closed dialog must ignore a late image result'),
  });

  modal.open();
  await Promise.resolve();
  controls.Description.value = 'short hair';
  controls.File.files = [original];
  controls.File.onchange();
  const pending = controls.Form.onsubmit(submission());
  page.dispatch('pagehide');
  assert.equal(signal.aborted, true);
  finishImage({dataUrl: 'data:image/jpeg;base64,AA=='});
  await pending;
  assert.equal(sent, false);
});

test('missing-model and changed-library messages follow language at render time', async () => {
  const previousLanguage = lang;
  try {
    setLanguage('en');
    const missingModel = fixture({
      getResources: configured,
      getModels: async () => [],
    }, {}, [{id: 'my-api', name: 'My API', provider: 'openai', config: {key: 'test-key'}}]);
    missingModel.modal.open();
    await Promise.resolve();
    await missingModel.controls.Form.onsubmit(submission());
    assert.equal(missingModel.status.textContent, 'Choose an assistant model or enter its ID.');
    setLanguage('ja');
    missingModel.renderDialog();
    assert.equal(missingModel.status.textContent, 'アシスタントモデルを選ぶか、モデル ID を入力してください。');
    missingModel.modal.close();

    setLanguage('en');
    const libraryChanged = fixture({
      getResources: configured,
      getModels: listed,
      request: async () => ({hair: {id: 'short', zh: '', en: '', ja: ''}}),
    }, {
      preparePreview: (_answer, _library, previous) => {
        if (previous) throw Object.assign(new Error(''), {code: aiFillLibraryChanged});
        return {};
      },
    });
    libraryChanged.modal.open();
    await Promise.resolve();
    libraryChanged.controls.Description.value = 'short hair';
    await libraryChanged.controls.Form.onsubmit(submission());
    libraryChanged.controls.Apply.onclick();
    assert.equal(libraryChanged.status.textContent, 'The design library changed. Run Autofill again.');
    setLanguage('ja');
    libraryChanged.renderDialog();
    assert.equal(libraryChanged.status.textContent, 'デザインライブラリが変更されました。自動入力をやり直してください。');
    libraryChanged.modal.close();

    for (const [code, english, japanese] of [
      ['ai-fill-refused', 'The model refused this request.', 'モデルがこのリクエストを拒否しました。'],
      ['ai-fill-incomplete', 'The answer was cut off. Try again or use another model.', '回答が途中で切れました。もう一度試すか、別のモデルを使用してください。'],
    ]) {
      setLanguage('en');
      const failedResponse = fixture({
        getResources: configured,
        getModels: listed,
        request: async () => { throw Object.assign(new Error(''), {code}); },
      });
      failedResponse.modal.open();
      await Promise.resolve();
      failedResponse.controls.Description.value = 'short hair';
      await failedResponse.controls.Form.onsubmit(submission());
      assert.equal(failedResponse.status.textContent, english);
      setLanguage('ja');
      failedResponse.renderDialog();
      assert.equal(failedResponse.status.textContent, japanese);
      failedResponse.modal.close();
    }
  } finally {
    setLanguage(previousLanguage);
  }
});

test('dropped answer rows show localized reason beside row name without empty value punctuation', async () => {
  const {modal, controls} = fixture({
    getResources: configured,
    getModels: listed,
    request: async () => ({hair: {id: '', zh: '', en: '', ja: ''}}),
  }, {
    preparePreview: () => ({}),
    describePreview: () => [{label: '发色', value: '', type: '', note: '违反设定规则'}],
  });

  modal.open();
  await Promise.resolve();
  controls.Description.value = 'blue hair';
  await controls.Form.onsubmit(submission());
  const item = controls.Rows.children[0];
  assert.equal(item.children[0].textContent, '发色');
  assert.equal(item.children[2].textContent, '违反设定规则');
  modal.close();
});
