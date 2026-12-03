import assert from 'node:assert/strict';
import test from 'node:test';
import {COMPACT_QUERY} from '../studio/studio-layout.mjs';
import {getPastedImages, isDesktopImagePaste} from './image-paste.mjs';

const png = new File(['png'], 'reference.png', {type: 'image/png'});
const jpeg = new File(['jpeg'], 'reference.jpg', {type: 'image/jpeg'});
const text = new File(['text'], 'reference.txt', {type: 'text/plain'});

test('clipboard file lists return only images and preserve their order and names', () => {
  const files = {0: png, 1: text, 2: jpeg, length: 3};
  const images = getPastedImages({clipboardData: {files}});
  assert.deepEqual(images.map(file => file.name), ['reference.png', 'reference.jpg']);
  assert.ok(images[0] === png);
  assert.ok(images[1] === jpeg);
});

test('clipboard item lists return file images even when they also contain text', () => {
  const items = [
    {kind: 'string', type: 'text/plain'},
    {kind: 'string', type: 'image/png'},
    {kind: 'file', type: 'text/plain', getAsFile: () => text},
    {kind: 'file', type: 'image/png', getAsFile: () => null},
    {kind: 'file', type: 'image/png', getAsFile: () => png},
  ];
  const images = getPastedImages({clipboardData: {files: [], items}});
  assert.equal(images.length, 1);
  assert.ok(images[0] === png);
});

test('an image exposed through both clipboard accessors is returned once', () => {
  const items = [{kind: 'file', type: 'image/png', getAsFile: () => png}];
  assert.equal(getPastedImages({clipboardData: {files: [png], items}}).length, 1);
});

test('text-only, non-image files and absent clipboard data yield no images', () => {
  assert.deepEqual(getPastedImages({clipboardData: {items: [{kind: 'string', type: 'text/plain'}]}}), []);
  assert.deepEqual(getPastedImages({clipboardData: {files: [text]}}), []);
  assert.deepEqual(getPastedImages({clipboardData: null}), []);
});

test('unnamed and generic clipboard files get names with the appropriate image extension', async () => {
  const unnamed = new File(['png'], '', {type: 'image/png', lastModified: 42});
  const generic = new File(['jpeg'], 'blob', {type: 'image/jpeg'});
  const images = getPastedImages({clipboardData: {files: [unnamed, generic]}});
  assert.deepEqual(images.map(file => file.name), ['pasted-image.png', 'pasted-image.jpg']);
  assert.deepEqual(images.map(file => file.type), ['image/png', 'image/jpeg']);
  assert.equal(images[0].lastModified, 42);
  assert.equal(await images[0].text(), 'png');
  assert.equal(await images[1].text(), 'jpeg');
});

test('image paste needs both a non-compact layout and a fine pointer', () => {
  const view = (compact, fine) => ({
    matchMedia: query => ({matches: (query === COMPACT_QUERY && compact) || (query === '(pointer: fine)' && fine)}),
  });
  assert.equal(isDesktopImagePaste(view(false, true)), true);
  assert.equal(isDesktopImagePaste(view(true, true)), false);
  assert.equal(isDesktopImagePaste(view(false, false)), false);
  assert.equal(isDesktopImagePaste(null), false);
});
