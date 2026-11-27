import assert from 'node:assert/strict';
import {test} from 'node:test';
import {safeExternalLink, safeReturnedImageURL} from './image-url.mjs';

test('external links require a parsed HTTPS URL without credentials or private destinations', () => {
  const invalid = [
    'javascript:alert(document.domain)', 'data:text/html,unsafe', 'vbscript:alert(1)',
    'http://example.com/', 'https://accounts.google.com@evil.example/signin',
    'https://user:pw@phish.example/', 'https://[::1', 'https://127.0.0.1/',
  ];
  for (const value of invalid) assert.equal(safeExternalLink(value), null, value);
  assert.equal(safeExternalLink('https://en.wikipedia.org/wiki/Sunflower').href,
    'https://en.wikipedia.org/wiki/Sunflower');
});

test('returned remote image URLs require public HTTPS destinations', () => {
  for (const value of [
    'http://127.0.0.1/image.png', 'https://localhost/image.png', 'https://[::1]/image.png',
    'https://[::ffff:127.0.0.1]/image.png', 'https://192.168.1.1/image.png',
    'https://10.0.0.1/image.png', 'https://169.254.169.254/latest/meta-data',
  ]) assert.equal(safeReturnedImageURL(value), null, value);
  assert.equal(safeReturnedImageURL('https://images.example/image.png').href,
    'https://images.example/image.png');
  assert.equal(safeReturnedImageURL('https://[2001:4860:4860::8888]/image.png').href,
    'https://[2001:4860:4860::8888]/image.png');
});
