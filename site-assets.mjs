// Every file the static site ships. build-site.mjs copies exactly these, and site-assets.test.mjs
// checks that each page, stylesheet and module only references files on this list.
export const assets = [
  'index.html', 'privacy.html', 'terms.html', 'favicon.svg', 'profile.json', 'boot.js', 'boot-curtain.js', 'boot-controller.mjs', 'boot-state.mjs',
  'library/official.json', 'library/releases/0.1.0.json',
  'tokens.css', 'base.css', 'style.css', 'components.css', 'pages.css', 'studio.css', 'cast-editor.css',
  'library.css', 'history.css', 'settings.css', 'backup.css', 'sky.css', 'image-drawer.css',
  'image-feed.css', 'image-job-card.css', 'image-viewer.css',
  'app.mjs', 'app-errors.mjs', 'library-update-dialog.mjs', 'browser-compat.mjs', 'live-region.mjs', 'image-url.mjs', 'instrument.mjs', 'ephemeris.mjs', 'engine.mjs', 'icons.mjs', 'images.mjs',
  'pointer-reading.mjs', 'local-recovery.mjs',
  'cast-editor.mjs', 'cast-session.mjs', 'studio-layout.mjs', 'model-persistence.mjs', 'storage-locks.mjs',
  'ai-fill-dialog.mjs', 'ai-fill-client.mjs', 'ai-fill-cast.mjs',
  'image-settings.mjs', 'image-client.mjs', 'api-resources.mjs', 'image-history.mjs', 'image-storage.mjs', 'image-usage.mjs', 'manual-materials.mjs',
  'image-options.mjs', 'image-controls.mjs', 'mask-painter.mjs', 'mask-redraw-content.mjs', 'image-stream.mjs', 'image-deck.mjs', 'image-rating-sync.mjs', 'design-library.mjs',
  'image-preferences.mjs', 'image-reference-prompt.mjs', 'image-jobs.mjs', 'image-job-view.mjs', 'image-drawer.mjs', 'sky.mjs', 'sky-poses.mjs',
  'image-feed.mjs', 'image-viewer.mjs',
  'history-limits.mjs', 'history-archive.mjs', 'history-backup.mjs', 'prompt-drafts.mjs', 'prompt-history.mjs', 'google-oauth.mjs', 'drive-history.mjs', 'image-file.mjs',
  'library-page.mjs', 'history-page.mjs', 'history-deletion.mjs', 'drawer.mjs', 'moving-indicator.mjs', 'toasts.mjs',
  'library-session.mjs', 'library-upgrade.mjs', 'selection-migration.mjs',
  'cloud-history.mjs', 'cloud-image-store.mjs', 'image-renditions.mjs', 'vendor/noble-sha256.mjs',
  'prefs.mjs', 'theme-transition.mjs', 'masthead.mjs', 'i18n.mjs', 'i18n-dict.mjs', 'fancy-select.mjs', 'moon-gl.mjs', 'moon-surface.mjs', 'gl-kit.mjs',
  'assets/grain.svg', 'assets/banner.webp',
  'assets/fonts/noto-serif-sc-labels.woff2', 'assets/fonts/noto-serif-sc-text.woff2',
  'assets/fonts/cormorant.woff2', 'assets/fonts/cormorant-italic.woff2',
  'assets/fonts/OFL-NotoSerifSC.txt', 'assets/fonts/OFL-CormorantGaramond.txt', 'assets/fonts/README.md',
];

const modulePath = /\.m?js$/i;
const externalReference = /^(?:[a-z]+:|\/\/|#)/i;

function resolveAssetReference(from, reference) {
  const url = new URL(reference.split(/[?#]/)[0], new URL(from, 'https://moonlight.invalid/'));
  return decodeURIComponent(url.pathname.slice(1));
}

function pageModuleEntries(page, html) {
  return [...html.matchAll(/<script\b[^>]*>/gi)]
    .filter(([tag]) => /\btype=["']module["']/i.test(tag))
    .map(([tag]) => tag.match(/\bsrc=["']([^"']+)["']/i)?.[1])
    .filter(reference => reference && !externalReference.test(reference) && modulePath.test(reference))
    .map(reference => resolveAssetReference(page, reference));
}

function moduleImports(path, code) {
  const specifiers = [
    ...code.matchAll(/\bimport\s+(?:[^'"]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/g),
    ...code.matchAll(/\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g),
    ...code.matchAll(/\bnew URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url/g),
  ];
  return specifiers.map(([, reference]) => resolveAssetReference(path, reference)).filter(reference => modulePath.test(reference));
}

export async function addModulePreloads(page, html, readModule) {
  if (!html.includes('</head>')) throw new Error(`${page} has no closing head tag.`);
  const queue = pageModuleEntries(page, html);
  const reached = new Set();
  while (queue.length) {
    const path = queue.shift();
    if (reached.has(path)) continue;
    if (!assets.includes(path)) throw new Error(`${page} reaches ${path}, which is missing from the build asset list.`);
    reached.add(path);
    for (const dependency of moduleImports(path, await readModule(path))) queue.push(dependency);
  }

  const modules = [...reached];
  const tags = modules.map(path => `  <link rel="modulepreload" href="${path}">`).join('\n');
  return {modules, html: html.replace('</head>', `${tags}\n</head>`)};
}
