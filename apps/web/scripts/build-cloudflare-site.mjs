// Stages the web build for Cloudflare Workers Static Assets.
//
// The app is built with vite base '/app', and AWS publishes it under the
// `app/` prefix. Cloudflare must serve the same layout, so this copies
// dist/ into <site>/app/ and puts public/_headers at the site root (headers
// files are only read from the root of the assets directory).
//
// Output: apps/web/.wrangler/site (ignored by git via **/.wrangler).
// Run `bun run build` first.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(webDir, 'dist');
const site = join(webDir, '.wrangler', 'site');
const headersSource = join(webDir, 'public', '_headers');

if (!existsSync(join(dist, 'index.html'))) {
  throw new Error('dist/index.html is missing: run `bun run build` first');
}
if (!existsSync(headersSource)) {
  throw new Error('public/_headers is missing');
}

rmSync(site, { recursive: true, force: true });
mkdirSync(join(site, 'app'), { recursive: true });

// Copy everything except dist/_headers, which belongs at the site root.
cpSync(dist, join(site, 'app'), {
  recursive: true,
  filter: (source) => source !== join(dist, '_headers'),
});
cpSync(headersSource, join(site, '_headers'));

console.log(`staged ${site}`);
