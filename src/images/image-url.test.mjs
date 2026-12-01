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

test('returned image URLs require HTTPS and public destinations except configured provider origin', () => {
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

test('a private provider may return images only from its exact configured HTTPS origin', () => {
  const origin = 'https://moonlight.example';
  const providerOrigin = 'https://192.168.4.8:9443';
  assert.equal(safeReturnedImageURL(`${providerOrigin}/result.png`, {origin, providerOrigin}).href,
    `${providerOrigin}/result.png`);
  for (const value of [
    'https://192.168.4.9:9443/result.png',
    'https://localhost/result.png',
    'https://[::1]/result.png',
    'https://[::ffff:192.168.4.8]/result.png',
    'http://192.168.4.8:9443/result.png',
  ]) {
    assert.equal(safeReturnedImageURL(value, {origin, providerOrigin}), null, value);
  }
  assert.equal(safeReturnedImageURL('https://images.example/result.png', {origin, providerOrigin}).href,
    'https://images.example/result.png');
});

test('HTTP image URLs are allowed only from the exact configured IPv4 or localhost loopback origin', () => {
  const origin = 'https://moonlight.example';
  for (const providerOrigin of ['http://127.0.0.1:8765', 'http://localhost:8765']) {
    assert.equal(safeReturnedImageURL(`${providerOrigin}/result.png`, {origin, providerOrigin}).href,
      `${providerOrigin}/result.png`);
  }

  for (const [value, providerOrigin] of [
    ['http://127.0.0.1:8766/result.png', 'http://127.0.0.1:8765'],
    ['http://localhost:8765/result.png', 'http://127.0.0.1:8765'],
    ['http://192.168.4.8:8765/result.png', 'http://192.168.4.8:8765'],
    ['http://[::1]:8765/result.png', 'http://[::1]:8765'],
    ['http://127.0.0.1:8765/result.png', 'https://127.0.0.1:8765'],
  ]) {
    assert.equal(safeReturnedImageURL(value, {origin, providerOrigin}), null, value);
  }
});

test('configured provider exceptions cannot target the application origin or use credentials', () => {
  const origin = 'https://app.example';
  assert.equal(safeReturnedImageURL('https://app.example/image.png', {
    origin, providerOrigin: 'https://app.example',
  }), null);
  assert.equal(safeReturnedImageURL('https://user:secret@127.0.0.1/image.png', {
    origin, providerOrigin: 'https://127.0.0.1',
  }), null);
});
