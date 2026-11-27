import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {addModulePreloads, assets} from './site-assets.mjs';

const root = new URL('./', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const pages = assets.filter(path => path.endsWith('.html'));
const stylesheets = assets.filter(path => path.endsWith('.css'));
const modules = assets.filter(path => path.endsWith('.mjs') || path.endsWith('.js'));
const external = /^(?:[a-z]+:|\/\/|#)/i;
const stylesheetTags = html => (html.match(/<link\b[^>]*>/g) ?? []).filter(tag => /\brel="stylesheet"/.test(tag));
const stylesheetText = path => read(path).replace(/\/\*[\s\S]*?\*\//g, '');

// Resolve a reference made from one shipped file to a path relative to the site root.
function resolve(from, reference) {
  const url = new URL(reference.split(/[?#]/)[0], new URL(from, root));
  return decodeURIComponent(url.pathname.slice(root.pathname.length));
}

function pageReferences(page) {
  const html = read(page);
  return [...html.matchAll(/<(?:script|link|img|source)\b[^>]*?\s(?:src|href)="([^"]+)"/g)].map(match => match[1]);
}

test('every shipped asset exists and is listed once', () => {
  assert.equal(new Set(assets).size, assets.length);
  for (const path of assets) assert.ok(existsSync(new URL(path, root)), `${path} is listed but missing`);
});

test('pages load only listed local files', () => {
  for (const page of pages) {
    for (const reference of pageReferences(page)) {
      if (external.test(reference)) continue;
      assert.ok(assets.includes(resolve(page, reference)), `${page} loads ${reference}, which the build does not ship`);
    }
  }
});

test('English Studio can load the language-label font without preloading the CJK reading face', () => {
  const index = read('index.html');
  const css = stylesheets.map(stylesheetText).join('\n');
  for (const tag of index.match(/<link\b[^>]*>/g) ?? []) {
    if (/\brel="preload"/.test(tag)) assert.doesNotMatch(tag, /noto-serif-sc-text\.woff2/i);
  }
  const faces = [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(([, face]) => face);
  const labels = faces.find(face => face.includes('noto-serif-sc-labels.woff2'));
  const reading = faces.find(face => face.includes('noto-serif-sc-text.woff2'));
  assert.ok(labels && reading);
  const points = face => [...face.matchAll(/U\+([\dA-F]+)(?:-([\dA-F]+))?/gi)]
    .map(([, start, end = start]) => [parseInt(start, 16), parseInt(end, 16)]);
  const labelRanges = points(labels);
  const readingRanges = points(reading);
  const labelCharacters = [...'中文日本語'].map(character => character.codePointAt(0));
  assert.deepEqual(labelRanges.toSorted(([a], [b]) => a - b), labelCharacters.map(point => [point, point]));
  assert.ok(readingRanges.length > 0);
  for (const point of labelCharacters) {
    assert.ok(!readingRanges.some(([start, end]) => start <= point && point <= end));
  }
  assert.match(css, /--f-serif-latin\s*:\s*[^;]*"MT Language Labels"[^;]*;/);
  assert.doesNotMatch(css, /--f-serif-latin\s*:\s*[^;]*"MT Text"[^;]*;/);
});

test('page markup uses local scripts and stylesheets without inline scripts or handlers', () => {
  for (const page of pages) {
    const html = read(page);
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) {
      const src = tag.match(/\ssrc="([^"]+)"/)?.[1];
      assert.ok(src, `${page} has an inline script`);
      assert.ok(!external.test(src), `${page} loads a remote script ${src}`);
    }
    assert.doesNotMatch(html, /<[a-z][^>]*\s+on[a-z]+\s*=/i, `${page} has an inline event handler`);
    for (const tag of stylesheetTags(html)) {
      assert.ok(!external.test(tag.match(/\shref="([^"]+)"/)[1]), `${page} loads a remote stylesheet`);
    }
  }
});

test('the legal pages carry no inline styles, which their CSP forbids', () => {
  for (const page of ['privacy.html', 'terms.html']) {
    const html = read(page);
    assert.doesNotMatch(html, /\sstyle="/, `${page} has a style attribute`);
    assert.doesNotMatch(html, /<style\b/, `${page} has a style element`);
  }
});

test('only the app page permits the exact Google Identity Services script URL', () => {
  const scriptSources = page => read(page).match(/\bscript-src ([^;\"]+)/)?.[1].trim().split(/\s+/);
  assert.deepEqual(scriptSources('index.html'), ["'self'", 'https://accounts.google.com/gsi/client']);
  for (const page of ['privacy.html', 'terms.html']) assert.deepEqual(scriptSources(page), ["'self'"]);
});

test('every page establishes the required precedence before applying layered styles', () => {
  const precedence = ['tokens', 'base', 'legacy', 'components', 'pages'];
  for (const page of pages) {
    const declared = new Set();
    function readLayers(sheet, parents = []) {
      assert.ok(stylesheets.includes(sheet), `${page} loads ${sheet}, which the build does not ship`);
      if (parents.includes(sheet)) return;
      const text = stylesheetText(sheet);
      const rules = text.matchAll(/@import\s+(?:url\(\s*)?["']?([^\s"');]+)["']?\s*\)?[^;]*;|@layer\s+([\w.,\s-]+)\s*[;{]/g);
      for (const [, reference, names] of rules) {
        if (reference) readLayers(resolve(sheet, reference), [...parents, sheet]);
        else for (const name of names.split(',')) declared.add(name.trim());
      }
    }
    for (const tag of stylesheetTags(read(page))) readLayers(resolve(page, tag.match(/\shref="([^"]+)"/)[1]));
    assert.deepEqual([...declared].filter(name => precedence.includes(name)), precedence, page);
  }
});

test('every page uses the base hidden rule to override component display', () => {
  assert.match(stylesheetText('base.css'), /@layer\s+base\s*\{[\s\S]*?\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/);
  for (const page of pages) {
    assert.ok(stylesheetTags(read(page)).some(tag => /\bhref="base\.css"/.test(tag)), page);
  }
});

test('the roll pin, recent casts, and legend stay outside the cropped artwork', () => {
  const html = read('index.html');
  const ancestors = [];
  const parents = {};
  for (const [tag] of html.matchAll(/<\/?div\b[^>]*>/gi)) {
    if (tag.startsWith('</')) {
      ancestors.pop();
    } else {
      const name = tag.match(/\b(?:class|id)="(dial-viewport|rollPin|recentCasts|legend-row)"/)?.[1];
      if (name) parents[name] = ancestors.at(-1)?.match(/\bclass="([^"]+)"/)?.[1];
      ancestors.push(tag);
    }
  }
  assert.deepEqual(parents, {
    'dial-viewport': 'dial-wrap',
    rollPin: 'dial-wrap',
    recentCasts: 'dial-wrap',
    'legend-row': 'instrument',
  });
  assert.match(html, /<div\b[^>]*\bid="rollPin"[^>]*>\s*<button\b[^>]*\bid="generate"/);
  assert.equal([...html.matchAll(/\bid="generate"/g)].length, 1);
});

test('stylesheets refer only to listed files', () => {
  for (const sheet of stylesheets) {
    for (const [, url, imported] of stylesheetText(sheet).matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/g)) {
      const reference = url ?? imported;
      if (external.test(reference)) continue;
      assert.ok(assets.includes(resolve(sheet, reference)), `${sheet} refers to ${reference}, which the build does not ship`);
    }
  }
});

test('every shipped module is reachable from a page, and everything it imports is shipped', async () => {
  const reached = new Set();
  for (const page of pages) {
    for (const reference of pageReferences(page)) {
      if (!external.test(reference) && /\.m?js$/.test(reference)) reached.add(resolve(page, reference));
    }
    const {modules} = await addModulePreloads(page, read(page), path => read(path));
    for (const path of modules) reached.add(path);
  }
  for (const path of modules) assert.ok(reached.has(path), `${path} is shipped but no page loads it`);
});

test('the build preloads each page module graph exactly once', async () => {
  for (const page of pages) {
    const {html, modules: graph} = await addModulePreloads(page, read(page), path => read(path));
    const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map(([, path]) => path);
    assert.deepEqual(preloads, graph, page);
    assert.equal(new Set(preloads).size, preloads.length, page);
  }

  for (const page of ['privacy.html', 'terms.html']) {
    const {modules} = await addModulePreloads(page, read(page), path => read(path));
    assert.deepEqual(new Set(modules), new Set(['prefs.mjs', 'theme-transition.mjs', 'masthead.mjs', 'moving-indicator.mjs', 'i18n.mjs', 'i18n-dict.mjs']), page);
    assert.ok(!modules.includes('app.mjs'), `${page} must not preload the Studio app`);
  }
});
