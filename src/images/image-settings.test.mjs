import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withWriteLock} from '../history/storage-locks.mjs';
import {API_RESOURCES_KEY, readAPIResources, readDesignAPIResources, saveAPIResource, verifyAPIResource} from './api-resources.mjs';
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

for (const method of ['close button', 'Escape']) {
  test(`${method} waits for an existing resource's pending connection commit`, async context => {
    const wait = Promise.withResolvers();
    const editor = resourceEditor(context, {rows: [savedResource()], wait: wait.promise});
    editor.edit();
    const saving = editor.commit('key', 'new-key');
    const closed = new Promise(resolve => editor.dialog.addEventListener('close', resolve, {once: true}));
    editor.dismiss(method);
    assert.equal(editor.dialog.open, true);
    assert.equal(editor.verifications[0].signal.aborted, false);
    wait.resolve();
    await Promise.all([saving, closed]);
    assert.equal(editor.writes[0].values.key, 'new-key');
    assert.equal(editor.dialog.open, false);
  });
}

test('Escape keeps the editor open if the pending verification fails', async context => {
  const wait = Promise.withResolvers();
  const editor = resourceEditor(context, {
    rows: [savedResource()], wait: wait.promise, verifyError: new Error('Invalid test key'),
  });
  editor.edit();
  const saving = editor.commit('key', 'invalid-test-key');
  editor.dismiss('Escape');
  wait.resolve();
  await saving;
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.fields.key.value, 'invalid-test-key');
  assert.equal(editor.fields.key.getAttribute('aria-invalid'), 'true');
});

test('an earlier name save leaves a failed connection edit visible after Escape', async context => {
  const writing = Promise.withResolvers();
  const wait = Promise.withResolvers();
  const editor = resourceEditor(context, {
    rows: [savedResource()], firstWrite: writing.promise, wait: wait.promise,
    verifyError: new Error('Invalid test key'),
  });
  editor.edit();
  const renaming = editor.commit('name', 'Updated name');
  await editor.writeRequested;
  const checking = editor.commit('key', 'invalid-test-key');
  editor.dismiss('Escape');
  wait.resolve();
  await checking;
  const errorMessage = editor.feedback.textContent;
  assert.ok(errorMessage);
  writing.resolve();
  await renaming;
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.fields.key.getAttribute('aria-invalid'), 'true');
  assert.equal(editor.feedback.textContent, errorMessage);
});

test('reverting a committed endpoint while its save waits keeps the original stored endpoint', async context => {
  const original = savedCustomResource();
  const editor = resourceEditor(context, {rows: [original], useResourceStorage: true});
  const lock = await holdResourceWriteLock(context);
  editor.edit();
  const blocked = editor.commit('url', 'https://gateway.example/studio/images/generations');
  await Promise.race([editor.writeRequested, blocked.then(() => assert.fail(editor.feedback.textContent))]);
  const reverting = editor.commit('url', original.config.url);
  lock.release();
  await Promise.all([blocked, reverting, lock.finished]);
  assert.equal(readAPIResources()[0].config.url, original.config.url);
  assert.equal(editor.fields.url.value, original.config.url);
});

test('a connection edit retains the model stored when the write lock is granted', async context => {
  const original = savedCustomResource();
  const editor = resourceEditor(context, {rows: [original], useResourceStorage: true});
  const lock = await holdResourceWriteLock(context);
  editor.edit();
  const saving = editor.commit('key', 'rotated-key');
  await Promise.race([editor.writeRequested, saving.then(() => assert.fail(editor.feedback.textContent))]);
  localStorage.setItem(API_RESOURCES_KEY, JSON.stringify([{...original, config: {...original.config, model: 'model-b'}}]));
  lock.release();
  await Promise.all([saving, lock.finished]);
  assert.equal(readAPIResources()[0].config.key, 'rotated-key');
  assert.equal(readAPIResources()[0].config.model, 'model-b');
  assert.equal(editor.fields.model.value, 'model-b');
  await editor.commit('model', 'model-a');
  assert.equal(readAPIResources()[0].config.model, 'model-a');
});

test('a model selected while the connection save waits is committed with the connection', async context => {
  const original = savedCustomResource();
  const editor = resourceEditor(context, {rows: [original], useResourceStorage: true});
  const lock = await holdResourceWriteLock(context);
  editor.edit();
  const rotating = editor.commit('key', 'rotated-key');
  await Promise.race([editor.writeRequested, rotating.then(() => assert.fail(editor.feedback.textContent))]);
  const selecting = editor.commit('model', 'model-b');
  lock.release();
  await Promise.all([rotating, selecting, lock.finished]);
  const [{config}] = readAPIResources();
  assert.equal(config.key, 'rotated-key');
  assert.equal(config.model, 'model-b');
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

test('a first save waiting for storage creates one resource with the latest connection and name', async context => {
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
  assert.equal(editor.verifications[1].id, undefined);
  assert.equal(editor.writes.length, 1);
  assert.equal(editor.writes[0].values.key, 'rotated-key');
  assert.equal(editor.writes[0].name, 'Updated name');
  assert.equal(editor.list.children.length, 1);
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

test('a key commit that reveals an invalid endpoint marks the endpoint and retains both inputs', async context => {
  const editor = resourceEditor(context);
  await editor.addDesign('custom-openai');
  await editor.commit('url', 'invalid-endpoint');
  await editor.commit('manualModel', 'test-model');
  await editor.commit('key', 'test-key');
  assert.equal(readDesignAPIResources().length, 0);
  assert.equal(editor.fields.url.value, 'invalid-endpoint');
  assert.equal(editor.fields.key.value, 'test-key');
  assert.equal(editor.fields.url.getAttribute('aria-invalid'), 'true');
  assert.equal(editor.fields.key.getAttribute('aria-invalid'), null);
  assert.match(editor.feedback.textContent, /chat\/completions/);
  await editor.commit('url', 'https://gateway.example/v1/chat/completions');
  assert.equal(readDesignAPIResources()[0].config.model, 'test-model');
  assert.equal(editor.fields.url.getAttribute('aria-invalid'), null);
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

const seedreamChoices = ['doubao-seedream-5-5-261028', 'doubao-seedream-4-0-20260415'];
const openaiChoices = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'];
const originalKey = 'fixture-original-key';
const enteredKey = 'fixture-entered-key';

for (const [provider, choices] of [['seedream', seedreamChoices], ['openai', openaiChoices]]) {
  const alternative = choices[1];
  for (const existing of [false, true]) {
    const label = `${existing ? 'existing' : 'new'} ${provider}`;
    const modelFirstActions = existing ? ['Done', 'Enter'] : ['Done', 'Enter', 'close button', 'Escape'];
    for (const action of modelFirstActions) {
      test(`${label}: choose model, type key, then ${action}`, async context => {
        const editor = commitFlowEditor(context, provider, choices, existing);
        // A new OpenAI draft needs an initial catalog before a model can be chosen.
        // Hold its first write so typing over that key still happens in a new draft.
        const firstWrite = !existing && provider === 'openai' ? await holdResourceWriteLock(context) : undefined;
        if (firstWrite) await editor.commit('key', originalKey);
        const selecting = editor.commit('model', alternative);
        if (firstWrite) {
          await Promise.race([editor.writeRequested, selecting.then(() => assert.fail(editor.feedback.textContent))]);
          assert.equal(readAPIResources().length, 0);
        } else {
          await selecting;
        }

        editor.type('key', enteredKey);
        const finishing = action === 'Enter' ? editor.enter('key') : editor.dismiss(action);
        if (firstWrite) assert.equal(editor.dialog.open, true);
        firstWrite?.release();
        await Promise.all([selecting, finishing, firstWrite?.finished]);
        await nextTurn();

        assert.equal(editor.dialog.open, action === 'Enter');
        assertResourceCommit(editor, provider, existing, alternative);
      });
    }

    for (const action of ['choose model, then Done immediately', 'choose model without a blur', 'Tab, then choose model']) {
      test(`${label}: type key, ${action}`, async context => {
        const editor = commitFlowEditor(context, provider, choices, existing);
        const tab = action.startsWith('Tab');
        if (!existing && provider === 'openai' && !tab) await editor.commit('key', originalKey);

        editor.type('key', enteredKey);
        if (tab) await editor.tabFrom('key');
        const selecting = editor.commit('model', alternative);
        const done = action.endsWith('Done immediately');
        if (done) {
          const closing = editor.done();
          assert.equal(editor.dialog.open, true);
          await Promise.all([selecting, closing]);
        } else {
          await selecting;
        }

        assert.equal(editor.dialog.open, !done);
        assertResourceCommit(editor, provider, existing, alternative);
      });
    }

    if (existing || provider === 'seedream') {
      test(`${label}: changing concurrency commits a key still focused`, async context => {
        const editor = commitFlowEditor(context, provider, choices, existing);
        const selected = existing ? choices[0] : alternative;
        if (!existing) await editor.commit('model', selected);
        editor.type('key', enteredKey);
        await editor.commit('concurrency', '3');
        const saved = assertResourceCommit(editor, provider, existing, selected);
        assert.equal(saved.concurrency, 3);
      });
    }
  }

  for (const action of ['Done', 'close button', 'Escape']) {
    test(`new ${provider}: ${action} handles a typed key with no model`, async context => {
      const checking = Promise.withResolvers();
      const editor = commitFlowEditor(context, provider, choices, false, checking.promise);
      editor.type('key', enteredKey);
      const finishing = editor.dismiss(action);
      await nextTurn();

      if (provider === 'openai') {
        assert.equal(editor.dialog.open, true);
        assert.equal(editor.verifications.length, 1);
        assert.equal(editor.verifications[0].signal.aborted, false);
      }
      assert.equal(readAPIResources().length, 0);
      checking.resolve();
      await finishing;
      await nextTurn();
      assert.equal(readAPIResources().length, 0);
      assert.equal(editor.dialog.open, action === 'Done');
      if (action === 'Done') {
        assert.equal(editor.feedback.textContent, '请选择模型');
        assert.equal(editor.fields.key.value, enteredKey);
        await editor.commit('model', alternative);
        assertResourceCommit(editor, provider, false, alternative);
      } else {
        editor.add(provider);
        assert.equal(editor.fields.key.value, '');
        assert.equal(editor.fields.model.value, '');
      }
    });
  }
}

test('Done identifies a missing key instead of discarding a new Seedream model selection', async context => {
  const editor = commitFlowEditor(context, 'seedream', seedreamChoices);
  await editor.commit('model', seedreamChoices[0]);
  await editor.done();
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.feedback.textContent, '请填写有效的 API Key。');
  assert.equal(editor.fields.key.getAttribute('aria-invalid'), 'true');
  assert.equal(editor.fields.model.value, seedreamChoices[0]);
  assert.equal(readAPIResources().length, 0);
});

test('Done waits for a complete new Seedream draft to reach storage', async context => {
  const editor = commitFlowEditor(context, 'seedream', seedreamChoices);
  const lock = await holdResourceWriteLock(context);
  await editor.commit('model', seedreamChoices[0]);
  editor.type('key', enteredKey);
  const closing = editor.done();
  await Promise.race([editor.writeRequested, Promise.resolve(closing).then(() => assert.fail('closed before requesting the write'))]);
  assert.equal(editor.dialog.open, true);
  assert.equal(readAPIResources().length, 0);
  lock.release();
  await Promise.all([closing, lock.finished]);
  assert.equal(editor.dialog.open, false);
  assertResourceCommit(editor, 'seedream', false, seedreamChoices[0]);
});

test('a complete draft stays open when its pending write fails, and Done retries the write', async context => {
  const editor = commitFlowEditor(context, 'seedream', seedreamChoices);
  const lock = await holdResourceWriteLock(context);
  const setItem = localStorage.setItem;
  let full = true;
  localStorage.setItem = (key, value) => {
    if (full && key === API_RESOURCES_KEY) throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    setItem(key, value);
  };
  await editor.commit('model', seedreamChoices[0]);
  editor.type('key', enteredKey);
  const closing = editor.done();
  await Promise.race([editor.writeRequested, Promise.resolve(closing).then(() => assert.fail('did not request the write'))]);
  assert.equal(editor.dialog.open, true);
  lock.release();
  await Promise.all([closing, lock.finished]);
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.feedback.textContent, '浏览器无法保存本地配置。');
  assert.equal(editor.fields.key.value, enteredKey);
  assert.equal(editor.fields.model.value, seedreamChoices[0]);
  assert.equal(readAPIResources().length, 0);

  full = false;
  await editor.done();
  assert.equal(editor.dialog.open, false);
  assertResourceCommit(editor, 'seedream', false, seedreamChoices[0]);
});

test('a new draft saves name and concurrency committed while its first write waits for the lock', async context => {
  const editor = commitFlowEditor(context, 'seedream', seedreamChoices);
  const lock = await holdResourceWriteLock(context);
  await editor.commit('model', seedreamChoices[0]);
  const creating = editor.commit('key', enteredKey);
  await Promise.race([editor.writeRequested, creating.then(() => assert.fail(editor.feedback.textContent))]);

  const renaming = editor.commit('name', 'Latest name');
  const changingConcurrency = editor.commit('concurrency', '3');
  assert.equal(readAPIResources().length, 0);
  lock.release();
  await Promise.all([creating, renaming, changingConcurrency, lock.finished]);

  const saved = assertResourceCommit(editor, 'seedream', false, seedreamChoices[0]);
  assert.equal(saved.name, 'Latest name');
  assert.equal(saved.concurrency, 3);
});

test('a locked connection write keeps the key and newer name for an existing resource', async context => {
  const editor = commitFlowEditor(context, 'openai', openaiChoices, true);
  const lock = await holdResourceWriteLock(context);
  const persistedNames = [];
  const setItem = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key === API_RESOURCES_KEY) persistedNames.push(...JSON.parse(value).map(row => row.name));
    setItem(key, value);
  };
  editor.type('key', enteredKey);
  const updating = editor.commit('name', 'First name');
  await Promise.race([editor.writeRequested, updating.then(() => assert.fail(editor.feedback.textContent))]);

  const renaming = editor.commit('name', 'Latest name');
  const [waiting] = readAPIResources();
  assert.equal(waiting.config.key, originalKey);
  assert.equal(waiting.name, savedResource().name);
  lock.release();
  await Promise.all([updating, renaming, lock.finished]);

  const saved = assertResourceCommit(editor, 'openai', true, openaiChoices[0]);
  assert.equal(saved.name, 'Latest name');
  assert.ok(persistedNames.every(name => name === 'Latest name'), 'no write should publish the superseded name');
});

function nextTurn() {
  return new Promise(resolve => setImmediate(resolve));
}

function commitFlowEditor(context, provider, choices, existing = false, checking) {
  const rows = existing ? [{...savedResource(), provider, config: {key: originalKey, model: choices[0], models: choices}}] : [];
  const requests = [];
  const editor = resourceEditor(context, {
    rows, useResourceStorage: true,
    async send(url, {headers}) {
      requests.push({url, authorization: headers.Authorization});
      if (headers.Authorization === 'Bearer ' + enteredKey) await checking;
      return Response.json({data: choices.map(id => ({id}))});
    },
  });
  if (existing) editor.edit();
  else editor.add(provider);
  return {...editor, requests};
}

function assertResourceCommit(editor, provider, existing, model) {
  const rows = readAPIResources();
  assert.equal(rows.length, 1);
  const [saved] = rows;
  assert.equal(saved.provider, provider);
  if (existing) assert.equal(saved.id, 'existing');
  assert.equal(saved.config.key, enteredKey);
  assert.equal(saved.config.model, model);
  if (provider === 'openai') {
    assert.deepEqual(editor.requests.filter(request => request.authorization === 'Bearer ' + enteredKey), [
      {url: 'https://api.openai.com/v1/models', authorization: 'Bearer ' + enteredKey},
    ]);
  } else {
    assert.equal(editor.requests.length, 0);
  }
  return saved;
}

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

function savedCustomResource() {
  const row = savedResource();
  return {
    ...row, provider: 'custom', hasSecret: false,
    config: {...row.config, format: 'openai', url: 'https://gateway.example/v1/images/generations'},
  };
}

async function holdResourceWriteLock(context) {
  const acquired = Promise.withResolvers();
  const held = Promise.withResolvers();
  const finished = withWriteLock(API_RESOURCES_KEY, () => {
    acquired.resolve();
    return held.promise;
  });
  context.after(held.resolve);
  await acquired.promise;
  return {release: held.resolve, finished};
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
    if (selector === 'dialog' && this.tagName === 'DIALOG') return this;
    if (selector === '[hidden], [inert]' && this.hidden) return this;
    return this.parentElement?.closest(selector);
  }
  contains(element) {
    return Boolean(element && (element === this || this.contains(element.parentElement)));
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
  form.tagName = 'FORM';
  dialog.tagName = 'DIALOG';
  dialog.append(form);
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
    field.form = form;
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
  form.append(fieldset);
  for (const field of Object.values(fields)) fieldset.append(field.parentElement);
  for (const [group, names] of Object.entries(roots)) {
    const parent = new MockElement(document, 'fieldset');
    form.selectors.set('[data-provider-fields="' + group + '"]', parent);
    fieldset.append(parent);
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
  const writeRequested = Promise.withResolvers();
  if (options.useResourceStorage) localStorage.setItem(API_RESOURCES_KEY, JSON.stringify(rows));
  const settings = initializeImageSettings({
    async verify(provider, values, id, signal) {
      verifications.push({provider, values, id, signal});
      if (options.wait) await (typeof options.wait === 'function' ? options.wait(verifications.length) : options.wait);
      if (options.verifyError) throw options.verifyError;
      if (options.useResourceStorage) {
        return verifyAPIResource(provider, values, {
          id, signal,
          send: options.send ?? (async (_url, request) => values.key && !request.headers?.Authorization
            ? new Response(null, {status: 401})
            : Response.json({data: ['model-a', 'model-b']})),
        });
      }
      return {models: options.models ?? ['model-a', 'model-b']};
    },
    async save(write) {
      writeRequested.resolve();
      if (options.useResourceStorage) {
        const row = await saveAPIResource(write);
        if (row) settings.update(readAPIResources());
        return row;
      }
      if (options.firstWrite && !writes.length) await options.firstWrite;
      if (!write.shouldWrite()) return;
      const index = rows.findIndex(item => item.id === write.id);
      const previous = rows[index];
      if (write.retainModel && write.verification && !write.verification.models.includes(previous.config.model)) return;
      const values = write.retainModel ? {...write.values, model: previous.config.model} : write.values;
      writes.push({...write, values});
      if (options.failFirstWrite && writes.length === 1) throw new Error('Temporary storage error');
      const row = {
        id: previous?.id ?? 'created', provider: write.provider,
        name: write.name || previous?.name || 'OpenAI',
        concurrency: write.concurrency ?? previous?.concurrency ?? 1, ready: true,
        hasSecret: Boolean(write.values?.key || previous?.hasSecret),
        config: {...previous?.config, ...values, models: write.verification?.models ?? previous?.config.models},
      };
      if (previous) rows[index] = row;
      else rows.push(row);
      settings.update(rows);
      return row;
    },
  });
  settings.update(rows);
  const list = byId('apiResourceList');
  context.after(() => { if (dialog.open) dialog.close(); });
  return {
    fields, verify, writes, verifications, dialog, list, writeRequested: writeRequested.promise,
    feedback: byId('apiResourceEditorFeedback'),
    add(provider) { settings.openAdd(byId('addApiResource'), {provider}); },
    addDesign(provider) {
      byId('addDesignResource').onclick();
      fields.provider.value = provider;
      return fields.provider.onchange();
    },
    edit() { list.children[0].querySelector('[data-edit-resource]').onclick(); },
    done() { return byId('doneApiResource').onclick(); },
    dismiss(method) {
      if (method === 'Done') return this.done();
      if (method === 'close button') return byId('closeApiResource').onclick();
      dialog.dispatchEvent(new Event('cancel', {cancelable: true}));
    },
    type(name, value) {
      fields[name].focus();
      fields[name].value = value;
    },
    tabFrom(name) {
      fields.model.focus();
      return fields[name].onblur();
    },
    enter(name) {
      const event = new Event('keydown', {cancelable: true});
      Object.defineProperty(event, 'key', {value: 'Enter'});
      const committing = fields[name].onkeydown(event);
      assert.equal(event.defaultPrevented, true);
      return committing;
    },
    async commit(name, value) {
      const field = fields[name];
      field.value = value;
      return field.tagName === 'SELECT' ? field.onchange() : field.onblur();
    },
    saved: name => fields[name].classList.contains('setting-saved'),
  };
}
