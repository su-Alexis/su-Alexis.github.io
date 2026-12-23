// Every static import in the published scripts resolves: the file exists and exports each name.
// syntax.test.mjs only parses each file, and in the browser one bad import stops every
// module that depends on it. Reads the files as text and runs none of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SITE_DIR, listFiles } from '../scripts/lib.mjs';

const code = (path) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const names = (list, side) => list.split(',').map((part) => part.trim().split(/\s+as\s+/).at(side)).filter(Boolean);
const exportsOf = (text) => new Set([
  ...[...text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([\w$]+)/gm)].map((m) => m[1]),
  ...[...text.matchAll(/^export\s*\{([^}]*)\}/gm)].flatMap((m) => names(m[1], -1)),
]);

test('every static import finds its file and its names', () => {
  const problems = [];
  let checked = 0;
  for (const rel of listFiles(SITE_DIR).filter((file) => file.endsWith('.js'))) {
    const text = code(join(SITE_DIR, rel));
    for (const [, , list, from] of text.matchAll(/^(import|export)\b(?:\s*\{([^}]*)\}|\s*\*(?:\s+as\s+[\w$]+)?)?\s*(?:from\s*)?'(\.{1,2}\/[^']+)'/gm)) {
      const target = join(SITE_DIR, dirname(rel), from);
      checked += 1;
      if (!existsSync(target)) { problems.push(`${rel}: ${from} does not exist`); continue; }
      const found = exportsOf(code(target));
      for (const name of names(list || '', 0)) if (!found.has(name)) problems.push(`${rel}: ${from} does not export ${name}`);
    }
  }
  assert.ok(checked > 50, `only ${checked} imports found`);
  assert.deepEqual(problems, []);
});
