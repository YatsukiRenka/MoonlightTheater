import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {checkLibraryRelease, createLibraryReleaseLoader} from '../src/engine/library-session.mjs';
import {addModulePreloads, assets} from './site-assets.mjs';

const root = new URL('../', import.meta.url);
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

test('the site ships every archived release for upgrading stored libraries', () => {
  const directory = 'library/releases/';
  const releases = readdirSync(new URL(directory, root), {withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => `${directory}${entry.name}`);
  const shipped = assets.filter(path => path.startsWith(directory));
  assert.deepEqual(shipped.sort(), releases.sort());
});

test('stored 0.2.0 and 0.2.1 libraries get an upgrade offer from shipped assets', async () => {
  const official = JSON.parse(read('library/official.json'));
  const loadRelease = createLibraryReleaseLoader(async url => {
    const path = url.slice(2);
    return assets.includes(path) ? new Response(read(path)) : new Response(null, {status: 404});
  });

  for (const version of ['0.2.0', '0.2.1']) {
    const stored = JSON.parse(read(`library/releases/${version}.json`));
    const model = {library: 'stored', profiles: {stored}};
    const offer = await checkLibraryRelease(model, official, loadRelease);
    assert.equal(offer?.version, official.profileVersion, version);
  }
});

test('pages load only listed local files', () => {
  for (const page of pages) {
    for (const reference of pageReferences(page)) {
      if (external.test(reference)) continue;
      assert.ok(assets.includes(resolve(page, reference)), `${page} loads ${reference}, which the build does not ship`);
    }
  }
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

test('the build preloads each page module graph exactly once, with worker dependencies deferred', async () => {
  for (const page of pages) {
    const {html, preloads: graph} = await addModulePreloads(page, read(page), path => read(path));
    const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map(([, path]) => path);
    assert.deepEqual(preloads, graph, page);
    assert.equal(new Set(preloads).size, preloads.length, page);
  }

  for (const page of ['privacy.html', 'terms.html']) {
    const {modules} = await addModulePreloads(page, read(page), path => read(path));
    assert.deepEqual(new Set(modules), new Set(['src/ui/prefs.mjs', 'src/ui/theme-transition.mjs', 'src/ui/masthead.mjs', 'src/ui/moving-indicator.mjs', 'src/ui/i18n.mjs', 'src/ui/i18n-dict.mjs']), page);
    assert.ok(!modules.includes('src/app.mjs'), `${page} must not preload the Studio app`);
  }
});

test('the denoise network assets ship and its worker graph loads only on demand', async () => {
  const {modules, preloads} = await addModulePreloads('index.html', read('index.html'), path => read(path));
  for (const path of ['src/tools/denoise/worker.mjs', 'vendor/onnxruntime-web/ort.webgpu.bundle.min.mjs']) {
    assert.ok(modules.includes(path), path);
    assert.ok(!preloads.includes(path), path);
  }
  for (const path of ['vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm', 'vendor/real-esrgan/esrgan.onnx']) {
    assert.ok(assets.includes(path), path);
  }
});
