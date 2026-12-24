// Every page that runs core/app.js preloads exactly the modules app.js imports, directly
// or through others, so the browser fetches them together instead of finding them one
// level at a time while the page waits blank (blocking="render"). Adding or removing a
// static import fails here until the pages' lists match: core/layer-loader.js's layers are
// dynamic imports and stay out of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { SITE_DIR, listFiles } from '../scripts/lib.mjs';

const APP = 'assets/js/core/app.js';
const read = (rel) => readFileSync(join(SITE_DIR, rel), 'utf8');

function staticImports(entry) {
  const found = new Set();
  const queue = [entry];
  while (queue.length) {
    const rel = queue.pop();
    if (found.has(rel)) continue;
    found.add(rel);
    for (const [, from] of read(rel).matchAll(/^\s*(?:import|export)\b[^'"()]*?'(\.[^']+)'/gm)) queue.push(posix.join(posix.dirname(rel), from));
  }
  return found;
}

test('pages preload exactly the modules app.js imports', () => {
  const wanted = [...staticImports(APP)].filter((rel) => rel !== APP).sort();
  assert.ok(wanted.length > 10);
  for (const page of listFiles(SITE_DIR).filter((rel) => rel.endsWith('.html'))) {
    const html = read(page);
    const app = html.search(/<script type="module" src="[^"]*core\/app\.js"/);
    if (app < 0) continue;
    const links = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)];
    assert.ok(links.every((link) => link.index < app), `${page}: preloads come before app.js`);
    assert.deepEqual(links.map(([, href]) => posix.join(posix.dirname(page), href)).sort(), wanted, page);
  }
});
