import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {validGoogleClientId} from '../src/cloud/google-oauth.mjs';
import {addModulePreloads, assets, headersPath} from './site-assets.mjs';

const driveClientId = process.env.MOONLIGHT_DRIVE_CLIENT_ID;
if (driveClientId && (driveClientId !== driveClientId.trim() || !validGoogleClientId(driveClientId))) {
  throw new Error('MOONLIGHT_DRIVE_CLIENT_ID 必须填写有效的 Google OAuth Web 客户端 ID。');
}

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
await rm(output, {recursive: true, force: true});
await mkdir(new URL('assets/fonts/', output), {recursive: true});
await Promise.all(assets.map(path => cp(new URL(path, root), new URL(path, output))));
const pages = assets.filter(path => path.endsWith('.html'));
for (const path of pages) {
  const page = new URL(path, output);
  const html = await readFile(page, 'utf8');
  const preloaded = await addModulePreloads(path, html, module => readFile(new URL(module, output), 'utf8'));
  const outputHtml = path === 'index.html' && driveClientId
    ? preloaded.html.replace('</head>', `<meta name="moonlight-drive-client-id" content="${driveClientId}"></head>`)
    : preloaded.html;
  await writeFile(page, outputHtml);
}
// Hosts such as Cloudflare Pages or Netlify apply _headers, while GitHub Pages ignores it.
await writeFile(new URL(headersPath, output), [
  '/*',
  '  Cross-Origin-Opener-Policy: same-origin-allow-popups',
  '  Referrer-Policy: no-referrer',
  "  Content-Security-Policy: frame-ancestors 'none'",
  '  X-Frame-Options: DENY',
  '  X-Content-Type-Options: nosniff',
  '',
].join('\n'));
