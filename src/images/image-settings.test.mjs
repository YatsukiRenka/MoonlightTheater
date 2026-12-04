import assert from 'node:assert/strict';
import {test} from 'node:test';
import {API_RESOURCES_KEY, readDesignAPIResources, saveAPIResource} from './api-resources.mjs';
import {
  initializeImageSettings, resourceListState, resourceProviderChoice, seedreamModelOptionRows,
} from './image-settings.mjs';

test('an available empty resource list selects the designed empty state', () => {
  assert.deepEqual(resourceListState([]), {available: true, empty: true, tableVisible: false});
});

test('a populated resource list keeps the table visible', () => {
  assert.deepEqual(resourceListState([{id: 'resource-1'}]), {available: true, empty: false, tableVisible: true});
});

test('an unavailable resource list does not appear empty', () => {
  assert.deepEqual(resourceListState(undefined), {available: false, empty: false, tableVisible: false});
});

test('the in-place image drawer keeps selected resource provider or uses requested provider', () => {
  assert.equal(resourceProviderChoice(undefined, 'custom'), 'custom');
  assert.equal(resourceProviderChoice({provider: 'openai'}, 'custom'), 'openai');
  assert.equal(resourceProviderChoice(undefined, 'unknown'), '');
});

test('Seedream model choices include preset ids and an open model id option', () => {
  const ids = ['doubao-seedream-5-5-261028', 'doubao-seedream-4-0-20260415'];
  const options = seedreamModelOptionRows(ids, '请选择模型', '其他模型 ID');

  assert.deepEqual(options.map(({value}) => value), ['', ...ids, '__other_model__']);
  assert.equal(options[0].disabled, true);
  assert.equal(options.at(-1).text, '其他模型 ID');
});

test('existing name, concurrency and model commit separately without verification', async context => {
  const editor = resourceEditor(context, {rows: [savedResource()]});
  editor.edit();
  editor.fields.name.value = 'Updated name';
  assert.equal(editor.writes.length, 0);
  await editor.fields.name.onblur();
  await editor.commit('concurrency', '3');
  await editor.commit('model', 'model-b');
  await editor.commit('model', 'model-b');

  assert.deepEqual(editor.writes.map(({name, concurrency, values}) => [name, concurrency, values?.model]), [
    ['Updated name', undefined, undefined], [undefined, 3, undefined], [undefined, undefined, 'model-b'],
  ]);
  assert.equal(editor.verifications.length, 0);
  for (const name of ['name', 'concurrency', 'model']) assert.ok(editor.saved(name));
  editor.done();
  assert.equal(editor.dialog.open, false);
});

test('an existing connection change verifies once and saves when the current model is returned', async context => {
  const editor = resourceEditor(context, {rows: [savedResource()]});
  editor.edit();
  editor.fields.key.value = 'new-key';
  assert.equal(editor.verifications.length, 0);
  const committing = editor.fields.key.onblur();
  assert.equal(editor.verify.getAttribute('aria-busy'), 'true');
  await committing;
  assert.equal(editor.verifications.length, 1);
  assert.equal(editor.writes[0].values.key, 'new-key');
  assert.equal(editor.writes[0].values.model, 'model-a');
  assert.ok(editor.saved('key'));
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.verify.getAttribute('aria-busy'), null);
});

test('Done after an existing field loses focus waits for that connection commit', async context => {
  let finishVerification;
  const wait = new Promise(resolve => { finishVerification = resolve; });
  const editor = resourceEditor(context, {rows: [savedResource()], wait});
  editor.edit();
  const saving = editor.commit('key', 'new-key');
  const closing = editor.done();
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.verifications[0].signal.aborted, false);
  finishVerification();
  await Promise.all([saving, closing]);
  assert.equal(editor.writes[0].values.key, 'new-key');
  assert.equal(editor.dialog.open, false);
});

test('a verified connection with a missing old model waits for its replacement', async context => {
  const editor = resourceEditor(context, {rows: [savedResource()], models: ['replacement']});
  editor.edit();
  await editor.commit('key', 'new-key');
  assert.equal(editor.writes.length, 0);
  assert.equal(editor.fields.model.value, '');
  assert.equal(editor.feedback.textContent, '请选择模型');
  await editor.commit('model', 'replacement');
  assert.equal(editor.writes[0].values.model, 'replacement');
  assert.ok(editor.saved('key'));
  assert.ok(editor.saved('model'));
});

test('a new resource appears only after verification and model commitment, then remains editable', async context => {
  const editor = resourceEditor(context);
  editor.add('openai');
  await editor.commit('name', 'Secondary');
  assert.equal(editor.writes.length, 0);
  assert.equal(editor.verifications.length, 0);
  await editor.commit('key', 'new-key');
  assert.equal(editor.verifications.length, 1);
  assert.equal(editor.writes.length, 0);
  await editor.commit('model', 'model-a');
  assert.equal(editor.writes[0].name, 'Secondary');
  assert.equal(editor.list.children.length, 1);
  assert.ok(editor.saved('model'));
  assert.equal(editor.dialog.open, true);
  await editor.commit('concurrency', '2');
  assert.equal(editor.writes[1].id, 'created');
});

test('connection and name edits during creation are saved against the new resource ID', async context => {
  let finishFirstWrite;
  const firstWrite = new Promise(resolve => { finishFirstWrite = resolve; });
  const editor = resourceEditor(context, {firstWrite});
  editor.add('openai');
  await editor.commit('key', 'initial-key');
  const creating = editor.commit('model', 'model-a');
  await Promise.resolve();
  const rotating = editor.commit('key', 'rotated-key');
  const renaming = editor.commit('name', 'Updated name');
  assert.equal(editor.verifications.length, 1);
  finishFirstWrite();
  await Promise.all([creating, rotating, renaming]);
  assert.equal(editor.verifications[1].id, 'created');
  assert.equal(editor.writes.length, 3);
  assert.ok(editor.writes.some(({id, values}) => id === 'created' && values?.key === 'rotated-key'));
  assert.ok(editor.writes.some(({id, name}) => id === 'created' && name === 'Updated name'));
});

test('OAuth requires the explicit verification button, followed by model commitment', async context => {
  const editor = resourceEditor(context);
  editor.add('gemini-oauth');
  await editor.commit('project', 'studio-project');
  await editor.commit('clientId', 'client-id.apps.googleusercontent.com');
  assert.equal(editor.verifications.length, 0);
  assert.equal(editor.writes.length, 0);
  await editor.verify.onclick();
  assert.equal(editor.verifications[0].provider, 'gemini-oauth');
  assert.equal(editor.writes.length, 0);
  await editor.commit('model', 'model-a');
  assert.equal(editor.writes[0].values.project, 'studio-project');
  assert.ok(editor.saved('clientId'));
});

test('Seedream commits a manual model and later connection edits without verification', async context => {
  const editor = resourceEditor(context);
  editor.add('seedream');
  await editor.commit('key', 'seedream-key');
  await editor.commit('model', '__other_model__');
  assert.equal(editor.writes.length, 0);
  await editor.commit('manualModel', 'ep-studio');
  await editor.commit('key', 'rotated-key');
  assert.equal(editor.verifications.length, 0);
  assert.deepEqual(editor.writes.map(({values}) => [values.key, values.model]), [
    ['seedream-key', 'ep-studio'], ['rotated-key', 'ep-studio'],
  ]);
  assert.ok(editor.saved('manualModel'));
});

test('custom design with a typed model saves when its committed endpoint and credentials are complete', async context => {
  const editor = resourceEditor(context);
  await editor.addDesign('custom-openai');
  await editor.commit('key', 'test-key');
  await editor.commit('url', 'https://gateway.example/v1/chat/completions');
  assert.equal(readDesignAPIResources().length, 0);
  await editor.commit('manualModel', 'test-model');
  const [row] = readDesignAPIResources();
  assert.equal(row.config.model, 'test-model');
  assert.ok(editor.saved('url'));
  assert.ok(editor.saved('manualModel'));
  assert.equal(editor.dialog.open, true);
});

test('metadata updates preserve connection settings of older resources without a verified catalog', async () => {
  const original = {id: 'legacy-id', provider: 'openai', name: 'Legacy', config: {key: 'legacy-key'}};
  const storage = resourceStorage();
  storage.setItem(API_RESOURCES_KEY, JSON.stringify([original]));
  const written = await saveAPIResource({
    id: 'legacy-id', provider: 'openai', name: 'Updated', concurrency: 3, metadataOnly: true,
  }, {storage, origin: 'https://theater.example'});
  assert.equal(written.name, 'Updated');
  assert.equal(written.concurrency, 3);
  assert.deepEqual(written.config, original.config);
});

test('connection verification errors retain the entry and mark it invalid', async context => {
  const editor = resourceEditor(context, {rows: [savedResource()], verifyError: new Error('Invalid test key')});
  editor.edit();
  await editor.commit('key', 'invalid-test-key');
  assert.equal(editor.writes.length, 0);
  assert.equal(editor.fields.key.value, 'invalid-test-key');
  assert.equal(editor.fields.key.getAttribute('aria-invalid'), 'true');
  assert.equal(editor.saved('key'), false);
  assert.ok(editor.feedback.textContent);
});

test('a failed metadata write can retry the same typed value', async context => {
  const editor = resourceEditor(context, {rows: [savedResource()], failFirstWrite: true});
  editor.edit();
  await editor.commit('name', 'Updated name');
  assert.equal(editor.fields.name.getAttribute('aria-invalid'), 'true');
  assert.equal(editor.fields.name.value, 'Updated name');
  await editor.fields.name.onblur();
  assert.equal(editor.writes.length, 2);
  assert.equal(editor.fields.name.getAttribute('aria-invalid'), null);
  assert.ok(editor.saved('name'));
});

test('closing an unsaved draft aborts verification and discards the draft', async context => {
  let finishVerification;
  const wait = new Promise(resolve => { finishVerification = resolve; });
  const editor = resourceEditor(context, {wait});
  editor.add('openai');
  const committing = editor.commit('key', 'new-key');
  editor.done();
  assert.equal(editor.dialog.open, false);
  assert.equal(editor.verifications[0].signal.aborted, true);
  finishVerification();
  await committing;
  assert.equal(editor.writes.length, 0);
  editor.add('openai');
  assert.equal(editor.fields.key.value, '');
  assert.equal(editor.fields.model.value, '');
});

test('a newer connection commitment aborts a pending verification and saves only the latest result', async context => {
  let finishFirst;
  const first = new Promise(resolve => { finishFirst = resolve; });
  const editor = resourceEditor(context, {rows: [savedResource()], wait: attempt => attempt === 1 && first});
  editor.edit();
  const obsolete = editor.commit('key', 'old-key');
  await editor.commit('key', 'new-key');
  assert.equal(editor.verifications[0].signal.aborted, true);
  finishFirst();
  await obsolete;
  assert.deepEqual(editor.writes.map(({values}) => values.key), ['new-key']);
});

function savedResource() {
  return {
    id: 'existing', provider: 'openai', name: 'Studio OpenAI', concurrency: 1,
    ready: true, hasSecret: true, config: {model: 'model-a', models: ['model-a', 'model-b']},
  };
}

class MockElement extends EventTarget {
  constructor(doc, tagName = 'div') {
    super();
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.selectors = new Map();
    this.dataset = {};
    this.value = this.defaultValue = '';
    this.textContent = '';
    this.isConnected = true;
    const classes = new Set();
    this.classList = {
      add: value => classes.add(value),
      remove: value => classes.delete(value),
      contains: value => classes.has(value),
      toggle(value, enabled) { if (enabled) classes.add(value); else classes.delete(value); },
    };
  }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
  get options() { return this.children; }
  append(...children) {
    for (const entry of children) {
      const child = typeof entry === 'string' ? Object.assign(new MockElement(this.ownerDocument, '#text'), {textContent: entry}) : entry;
      child.remove?.();
      child.parentElement = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = undefined;
    this.children = [];
    this.append(...children);
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = undefined;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  querySelector(selector) {
    if (selector === '[data-edit-resource]') return this.children[4]?.children[0];
    return this.selectors.get(selector);
  }
  closest(selector) {
    if (selector === 'label') return this.parentElement;
    if (selector === '[hidden], [inert]' && this.hidden) return this;
    return this.parentElement?.closest(selector);
  }
  matches(selector) {
    return selector === ':disabled' && Boolean(this.disabled || this.parentElement?.matches(selector));
  }
  focus() { this.ownerDocument.activeElement = this; }
  showModal() { this.open = true; }
  close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
}

function resourceStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

function resourceEditor(context, options = {}) {
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (id === 'settingSavePolite') return null;
      if (!elements.has(id)) elements.set(id, new MockElement(document));
      return elements.get(id);
    },
    createElement: tag => new MockElement(document, tag),
  };
  const byId = document.getElementById;
  const fixtures = {
    document, localStorage: resourceStorage(), location: {origin: 'https://theater.example'},
    Option: class Option {
      constructor(text, value) { Object.assign(this, {text, value, disabled: false}); }
    },
  };
  for (const [key, value] of Object.entries(fixtures)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable: true});
    context.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const form = byId('apiResourceForm');
  const dialog = byId('apiResourceEditor');
  dialog.setAttribute('aria-labelledby', 'apiResourceEditorTitle');
  const fields = {};
  const selects = ['provider', 'concurrency', 'model', 'format', 'region', 'reuseImageKey'];
  const roots = {
    custom: ['url', 'format', 'modelsURL', 'editsURL'],
    key: ['key', 'region', 'clearKey', 'reuseImageKey'],
    oauth: ['project', 'clientId'],
  };
  for (const name of [...new Set([...selects, 'name', 'manualModel', ...Object.values(roots).flat()])]) {
    const field = new MockElement(document, selects.includes(name) ? 'select' : 'input');
    field.type = name === 'clearKey' ? 'checkbox' : name === 'key' ? 'password' : 'text';
    field.name = name;
    field.checked = false;
    field.id = name;
    field.required = ['url', 'project', 'clientId'].includes(name);
    const label = new MockElement(document, 'label');
    label.append(field);
    fields[name] = field;
  }
  fields.concurrency.defaultValue = '1';
  fields.format.defaultValue = 'openai';
  fields.region.defaultValue = 'intl';
  form.reset = () => {
    for (const field of Object.values(fields)) {
      field.value = field.defaultValue;
      field.checked = false;
    }
  };
  form.elements = {namedItem: name => fields[name]};
  form.querySelectorAll = selector => selector === 'select' ? selects.map(name => fields[name]) : [];
  const fieldset = new MockElement(document, 'fieldset');
  form.selectors.set('[data-resource-fields]', fieldset);
  fieldset.contains = () => false;
  for (const [group, names] of Object.entries(roots)) {
    const parent = new MockElement(document, 'fieldset');
    form.selectors.set('[data-provider-fields="' + group + '"]', parent);
    for (const name of names) parent.append(fields[name].parentElement);
  }
  byId('imageFormatField').selectors.set('select', fields.format);
  const verify = new MockElement(document, 'button');
  verify.selectors.set('[data-busy-label]', new MockElement(document, 'span'));
  verify.selectors.set('[data-busy-indicator]', new MockElement(document, 'span'));
  form.selectors.set('[data-verify]', verify);
  form.selectors.set('[data-price]', new MockElement(document, 'p'));
  const writes = [];
  const verifications = [];
  const rows = options.rows ?? [];
  const settings = initializeImageSettings({
    async verify(provider, values, id, signal) {
      verifications.push({provider, values, id, signal});
      if (options.wait) await (typeof options.wait === 'function' ? options.wait(verifications.length) : options.wait);
      if (options.verifyError) throw options.verifyError;
      return {models: options.models ?? ['model-a', 'model-b']};
    },
    async save(write) {
      writes.push(write);
      if (options.firstWrite && writes.length === 1) await options.firstWrite;
      if (options.failFirstWrite && writes.length === 1) throw new Error('Temporary storage error');
      const index = rows.findIndex(item => item.id === write.id);
      const previous = rows[index];
      const row = {
        id: previous?.id ?? 'created', provider: write.provider,
        name: write.name || previous?.name || 'OpenAI',
        concurrency: write.concurrency ?? previous?.concurrency ?? 1, ready: true,
        hasSecret: Boolean(write.values?.key || previous?.hasSecret),
        config: {...previous?.config, ...write.values, models: write.verification?.models ?? previous?.config.models},
      };
      if (previous) rows[index] = row;
      else rows.push(row);
      settings.update(rows);
      return row;
    },
  });
  settings.update(rows);
  const list = byId('apiResourceList');
  context.after(() => byId('doneApiResource').onclick());
  return {
    fields, verify, writes, verifications, dialog, list, feedback: byId('apiResourceEditorFeedback'),
    add(provider) { settings.openAdd(byId('addApiResource'), {provider}); },
    addDesign(provider) {
      byId('addDesignResource').onclick();
      fields.provider.value = provider;
      return fields.provider.onchange();
    },
    edit() { list.children[0].querySelector('[data-edit-resource]').onclick(); },
    done() { return byId('doneApiResource').onclick(); },
    async commit(name, value) {
      const field = fields[name];
      field.value = value;
      return field.tagName === 'SELECT' ? field.onchange() : field.onblur();
    },
    saved: name => fields[name].classList.contains('setting-saved'),
  };
}
