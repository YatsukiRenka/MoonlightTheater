import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {rowsFor, validate} from '../engine/engine.mjs';
import {archivedManualMaterialKey} from '../engine/manual-materials.mjs';
import {t} from '../ui/i18n.mjs';
import {buildImageSharePayload, createImageShareDialog, imageShareCapabilities} from './image-share-dialog.mjs';
import {decodeImageShareFragment} from './image-share-link.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));

function fakeDocument({canShare = false, clipboardSupportsImage = false,
  clipboardWriteText = () => Promise.resolve()} = {}) {
  const ids = [
    'imageShareDialog', 'imageShareTitle', 'closeImageShare', 'imageSharePreview', 'imageShareNote',
    'imageSharePreviewNote', 'imageShareLinkSection', 'imageShareLink', 'copyImageShareLink',
    'shareImageSystem', 'copyImageBinary', 'imageShareStatus',
  ];
  const elements = new Map(ids.map(id => [id, fakeElement(id)]));
  let objectUrlIndex = 0;

  class FakeFile {
    constructor(parts, name, options) {
      this.parts = parts;
      this.name = name;
      this.type = options.type;
    }
  }

  class FakeClipboardItem {
    static supports(type) {
      return clipboardSupportsImage && type === 'image/png';
    }
  }

  const document = {
    getElementById(id) { return elements.get(id) ?? null; },
    createElement(tagName) { return fakeElement(tagName); },
    defaultView: {
      File: FakeFile,
      ClipboardItem: FakeClipboardItem,
      URL: {
        createObjectURL() { return 'blob:image-share-' + ++objectUrlIndex; },
        revokeObjectURL() {},
      },
      location: {origin: 'https://moonlight.example', pathname: '/studio', search: '?discard=this'},
      navigator: {
        canShare() { return canShare; },
        clipboard: {writeText() { return clipboardWriteText(); }, write() { return Promise.resolve(); }},
        share() { return Promise.resolve(); },
      },
    },
  };
  return {document, elements};
}

function fakeElement(name) {
  const listeners = new Map();
  const attributes = new Map();
  return {
    name,
    [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.name + '>'; },
    listeners,
    attributes,
    hidden: true,
    disabled: false,
    open: false,
    value: '',
    textContent: '',
    src: '',
    alt: '',
    naturalWidth: 0,
    naturalHeight: 0,
    addEventListener(type, listener) {
      const handlers = listeners.get(type) ?? [];
      handlers.push(listener);
      listeners.set(type, handlers);
    },
    dispatch(type, event = {}) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    setAttribute(key, value) { attributes.set(key, String(value)); },
    getAttribute(key) { return attributes.get(key) ?? null; },
    removeAttribute(key) {
      attributes.delete(key);
      if (key === 'src') this.src = '';
    },
    focus() { this.focused = true; },
    select() { this.selected = true; },
    showModal() { this.open = true; },
    close() {
      this.open = false;
      for (const listener of listeners.get('close') ?? []) listener({target: this});
    },
  };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Timed out while waiting for image-share state.');
}

test('share payload includes only cast fields and selected scoped manual material', () => {
  const row = rowsFor(profile)[0].id;
  const id = 'manual-share-entry';
  const entry = {id, zh: '手作发型', en: 'Handmade hair', ja: '手作りの髪型', manual: true,
    apiKey: 'must-not-leak', url: 'https://must-not-leak.example'};
  const record = {
    id: 'private-image-record',
    castId: 'cast-source',
    language: 'ja',
    prompt: '夜空に浮かぶ青い灯り',
    seed: 'ignored-image-seed',
    model: 'model-fixture',
    size: 48123,
    castSnapshot: {id: 'cast-source', seed: 'A1B2C3D4', selection: {[row]: id, legacyRow: 'preserved-value'}},
    provider: 'private-resource-name',
    apiKey: 'private-api-key',
    sources: ['https://private-reference.example/image.png'],
  };
  const context = {
    profile,
    languages: ['zh', 'en', 'ja'],
    history: [],
    manualMaterials: {},
    archivedManualMaterials: {
      [archivedManualMaterialKey(row, id)]: {...entry, zh: 'Scoped material'},
      [id]: {...entry, zh: 'Legacy material'},
    },
  };

  const payload = buildImageSharePayload(record, context);
  assert.deepEqual(payload, {
    v: 1,
    cast: {
      seed: 'A1B2C3D4',
      selection: {[row]: id, legacyRow: 'preserved-value'},
      language: 'ja',
      prompt: '夜空に浮かぶ青い灯り',
      profileVersion: profile.profileVersion,
      algorithmVersion: 1,
    },
    materials: {[row]: [{id, zh: 'Scoped material', en: 'Handmade hair', ja: '手作りの髪型', manual: true}]},
  });
  assert.equal(JSON.stringify(payload).includes('private-api-key'), false);
  assert.equal(JSON.stringify(payload).includes('private-resource-name'), false);
  assert.equal(JSON.stringify(payload).includes('private-reference.example'), false);
});

test('share payload uses prompt-history versions and omits image metadata without a size string', () => {
  const row = rowsFor(profile)[0].id;
  const record = {
    castId: 'known-cast',
    language: 'en',
    prompt: 'Exact prompt',
    model: 'model-fixture',
    size: 48_123,
    options: {size: 48_123},
    castSnapshot: {seed: 'DEADBEEF', selection: {[row]: 'entry-id'}},
  };
  const payload = buildImageSharePayload(record, {
    profile,
    languages: ['zh', 'en', 'ja'],
    history: [{id: 'known-cast', profileVersion: 'history-version', algorithmVersion: 7}],
  });

  assert.equal(payload.cast.profileVersion, 'history-version');
  assert.equal(payload.cast.algorithmVersion, 7);
  assert.equal(Object.hasOwn(payload, 'image'), false);
  assert.equal(buildImageSharePayload({prompt: 'image only'}, {profile}), null);
});

test('controller creates a share link from history record and exposes supported share actions', async () => {
  const {document, elements} = fakeDocument({canShare: true, clipboardSupportsImage: true,
    clipboardWriteText: () => Promise.reject(new Error('clipboard unavailable'))});
  const row = rowsFor(profile)[0].id;
  const id = 'manual-controller-entry';
  const manual = {id, zh: '夜雾发型', en: 'Mist hair', ja: '霧の髪型', manual: true,
    extra: 'must-not-be-shared'};
  const prompt = '雨の中で灯りを持つ人物';
  const record = {
    id: 'image-history-record',
    castId: 'cast-controller',
    language: 'ja',
    prompt,
    model: 'model-controller',
    size: 753_120,
    castSnapshot: {id: 'cast-controller', seed: 'F3B9B0BC', selection: {[row]: id}},
  };
  const controller = createImageShareDialog({
    document,
    getContext: () => ({
      history: [{id: 'cast-controller', profileVersion: 'cast-profile', algorithmVersion: 2}],
      manualMaterials: {[row]: [manual]},
      archivedManualMaterials: {},
      profile,
      languages: ['zh', 'en', 'ja'],
    }),
    getLocation: () => document.defaultView.location,
  });
  const owner = Symbol('history-viewer');
  const blob = new Blob(['preview bytes'], {type: 'image/png'});

  assert.equal(controller.open({
    owner,
    record,
    frameIndex: 5,
    imageSize: '1024x1536',
    getImage: async () => ({blob, isPreview: true, width: 120, height: 180,
      slot: 0, name: 'moonlight-F3B9B0BC-1.png'}),
  }), true);
  assert.equal(elements.get('shareImageSystem').disabled, true);
  await waitFor(() => !elements.get('imageShareLinkSection').hidden && !elements.get('imageSharePreview').hidden);

  assert.equal(elements.get('copyImageShareLink').hidden, false);
  assert.equal(elements.get('shareImageSystem').hidden, false);
  assert.equal(elements.get('copyImageBinary').hidden, false);
  assert.equal(elements.get('shareImageSystem').disabled, false);
  assert.equal(elements.get('imageSharePreviewNote').textContent,
    t('将分享预览图（{w} × {h}）。', {w: 120, h: 180}));
  const link = elements.get('imageShareLink').value;
  assert.equal(link, 'https://moonlight.example/studio' + new URL(link).hash);
  const decoded = await decodeImageShareFragment(new URL(link).hash, {
    rowKeys: new Set([row]), languages: ['zh', 'en', 'ja'],
  });
  assert.equal(decoded.cast.prompt, prompt);
  assert.equal(decoded.cast.selection[row], id);
  assert.equal(decoded.cast.profileVersion, 'cast-profile');
  assert.equal(decoded.cast.algorithmVersion, 2);
  assert.equal(decoded.materials[row][0].zh, '夜雾发型');
  assert.equal(decoded.materials[row][0].en, 'Mist hair');
  assert.equal(decoded.image.model, 'model-controller');
  assert.equal(decoded.image.size, '1024x1536');
  assert.equal(Object.hasOwn(decoded.materials[row][0], 'extra'), false);
  elements.get('copyImageShareLink').dispatch('click');
  await waitFor(() => elements.get('imageShareLink').selected === true);
  assert.equal(elements.get('imageShareLink').focused, true);
  assert.equal(elements.get('imageShareStatus').textContent, t('请手动复制链接。'));
  assert.equal(controller.close(Symbol('different-viewer')), false);
  assert.equal(elements.get('imageShareDialog').open, true);
  assert.equal(controller.close(owner), true);
});

test('image-only share shows locked preview note and hides unsupported actions', async () => {
  const {document, elements} = fakeDocument({canShare: false, clipboardSupportsImage: false});
  const controller = createImageShareDialog({document});
  assert.equal(controller.open({
    owner: 'image-only-viewer',
    record: {id: 'image-only-record', size: 2000},
    frameIndex: 0,
    getImage: async () => ({blob: new Blob(['local preview'], {type: 'image/jpeg'}),
      isPreview: true, width: 80, height: 120, name: 'moonlight-preview.jpg'}),
  }), true);
  await waitFor(() => !elements.get('imageSharePreview').hidden);

  assert.equal(elements.get('imageShareLinkSection').hidden, true);
  assert.equal(elements.get('copyImageShareLink').hidden, true);
  assert.equal(elements.get('shareImageSystem').hidden, true);
  assert.equal(elements.get('copyImageBinary').hidden, true);
  assert.equal(elements.get('imageShareNote').textContent,
    t('这张图没有角色设定，只能分享图片。'));
  assert.equal(elements.get('imageSharePreviewNote').textContent,
    t('将分享预览图（{w} × {h}）。', {w: 80, h: 120}));
  controller.close('image-only-viewer');
});

test('capability checks require both supported PNG clipboard and file sharing', () => {
  class SupportedClipboardItem {
    static supports(type) { return type === 'image/png'; }
  }
  const file = {name: 'image.png'};
  const available = imageShareCapabilities({canShare: ({files}) => files[0] === file,
    clipboard: {write() {}}}, SupportedClipboardItem, file);
  assert.deepEqual(available, {systemShare: true, imageClipboard: true});

  class UnsupportedClipboardItem {
    static supports() { return false; }
  }
  const unavailable = imageShareCapabilities({canShare: () => false,
    clipboard: {write() {}}}, UnsupportedClipboardItem, file);
  assert.deepEqual(unavailable, {systemShare: false, imageClipboard: false});
});
