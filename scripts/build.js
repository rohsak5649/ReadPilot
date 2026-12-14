import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const ROOT = new URL('../', import.meta.url).pathname;

async function collectFiles(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) await collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

// 1. Verify package.json exports and private flag
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
assert.equal(pkg.type, 'module', 'Package must be ESM');
assert.equal(pkg.private, true, 'Package must remain private until explicit release approval');

// 2. Verify all public exports load cleanly
const sdk = await import('../src/sdk.js');
const requiredExports = [
  'firestoreRevisionStore',
  'InvalidationEngine',
  'tryPatchQuerySnapshot',
  'MetricsCollector',
  'PLATFORM_ADAPTERS',
  'createCustomAdapter',
  'redactString',
  'redactObject',
  'ReadPilot',
  'firestoreQuery',
  'firestoreDoc',
  'firestoreAggregate',
  'createDeltaList',
  'createAnalyzer',
  'createSmartCache',
  'DATA_POLICIES',
  'buildQueryIdentity',
  'SessionScope',
  'MemoryCache',
  'PersistentCache',
  'ServerSharedCache',
  'buildCdnHeaders',
  'SingleFlight',
  'ListenerManager',
  'MaterializedCatalogAdapter',
  'SummaryEngine',
  'DistributedCounter',
  'TelemetryClient',
  'BudgetManager',
  'generateRecommendations',
  'calculateNetReduction',
];
for (const name of requiredExports) {
  assert.ok(name in sdk, `Missing public export: ${name}`);
}

assert.deepEqual(Object.keys(sdk).sort(), requiredExports.sort());
await import('readpilot/analyzer');
await import('readpilot/scenario');
// Strict consumer compilation runs before the build. Check public names too.
const dts = await stat(join(ROOT, 'types/index.d.ts'));
const declarations = await readFile(join(ROOT, 'types/index.d.ts'), 'utf8');
for (const name of requiredExports)
  assert.ok(declarations.includes(name), 'Missing declaration ' + name);

// 4. Verify no accidental secrets in packaged source files
const srcFiles = await collectFiles(join(ROOT, 'src'));
const SECRET_PATTERNS = [/AIza[0-9A-Za-z-_]{35}/, /-----BEGIN PRIVATE KEY-----/, /sk_live_[0-9A-Za-z]+/];
let totalBytes = 0;
for (const file of srcFiles) {
  const content = await readFile(file, 'utf8');
  totalBytes += Buffer.byteLength(content, 'utf8');
  for (const pat of SECRET_PATTERNS) {
    assert.equal(pat.test(content), false, `Potential secret detected in ${file}`);
  }
}

console.log(`- Public exports verified: ${requiredExports.length}`);
console.log(`- Source modules: ${srcFiles.length} (${(totalBytes / 1024).toFixed(1)} KB uncompressed)`);
console.log(`- Type declarations: types/index.d.ts (${(dts.size / 1024).toFixed(1)} KB)`);

const { build } = await import('esbuild');
async function bundle(contents) {
  const result = await build({
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    stdin: { contents, resolveDir: ROOT },
  });
  return result.outputFiles[0].contents.length;
}
const full = await bundle("export * from 'readpilot'");
const analyzer = await bundle("export {createAnalyzer} from 'readpilot'");
assert.ok(analyzer < full);
assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
console.log({
  browserMinified: full,
  analyzerMinified: analyzer,
  publicSymbols: Object.keys(sdk).length,
});
