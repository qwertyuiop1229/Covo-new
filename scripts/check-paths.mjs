// Resolve the checks without running them. Some checks contact live services.
import { build } from 'esbuild';
import { access, readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const firebase = JSON.parse(await readFile(join(root, 'firebase.json'), 'utf8'));
assert.equal(firebase.hosting.site, 'covo-talk');
assert.equal(firebase.hosting.public, 'site');
assert.equal(firebase.firestore.rules, 'admission/firestore.rules');
assert.equal(firebase.firestore.indexes, 'admission/firestore.indexes.json');
assert.equal(firebase.database.rules, 'database.rules.json');
for (const path of [firebase.firestore.rules, firebase.firestore.indexes, firebase.database.rules]) {
  await access(join(root, path));
}
const entryPoints = [];
for (const area of ['chat-lab', 'full-app']) {
  const dir = join(root, area, 'checks');
  const files = (await readdir(dir)).filter(name => name.endsWith('-check.mjs'));
  assert.ok(files.length, `No checks in ${dir}`);
  for (const name of files) {
    const entry = join(dir, name);
    entryPoints.push(entry);
    const source = await readFile(entry, 'utf8');
    for (const [, ref] of source.matchAll(/new URL\(['"]([^'"]+)['"],\s*import\.meta\.url\)/g)) {
      const target = new URL(ref, pathToFileURL(entry));
      if (target.protocol === 'file:') await access(target);
    }
  }
}

await build({
  absWorkingDir: root, entryPoints, bundle: true, platform: 'node', format: 'esm',
  packages: 'external', write: false, outdir: 'dist/check-paths',
  loader: { '.wasm': 'binary', '.css': 'text' },
});
console.log(`Resolved local imports and static file URLs for ${entryPoints.length} checks.`);
