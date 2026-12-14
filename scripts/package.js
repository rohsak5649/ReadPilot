import { mkdtempSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
mkdirSync('.local', { recursive: true });
const cwd = mkdtempSync(resolve('.local/consumer-'));
const cache = resolve('.local/npm');
const [tar] = JSON.parse(
  execFileSync('npm', ['pack', '--json', '--cache', cache, '--pack-destination', cwd]),
);
for (const { path } of tar.files)
  assert.ok(
    /^(src|types|server|public|benchmarks|docs|examples)\/|^(package.json|README.md|CHANGELOG.md|demo.js|server.js)$/.test(
      path,
    ) && !/(?:^|\/)\.|\.env|\.pem|\.key|\.log|serviceAccount/.test(path),
    path,
  );
writeFileSync(cwd + '/package.json', JSON.stringify({ private: true, type: 'module' }));
execFileSync(
  'npm',
  [
    'install',
    '--cache',
    cache,
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    './' + tar.filename,
  ],
  { cwd },
);
copyFileSync('test/consumer.ts', cwd + '/consumer.ts');
copyFileSync('tsconfig.json', cwd + '/tsconfig.json');
execFileSync(
  resolve('node_modules/.bin/tsc'),
  ['--strict', '--module', 'NodeNext', '--target', 'ES2022', '--noEmit', 'consumer.ts'],
  { cwd, stdio: 'inherit' },
);
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    `
 import {ReadPilot} from 'readpilot'
 import {createAnalyzer} from 'readpilot/analyzer'
 import {runDemo} from 'readpilot/scenario'
 assert.equal(createAnalyzer().report().length,0)
 assert.equal((await runDemo()).after.calls,1)
 import assert from 'node:assert/strict'
 assert.ok(import.meta.resolve('readpilot').includes('/node_modules/readpilot/'))
 const p=new ReadPilot({mode:'optimize',queries:{q:{cache:true,read:()=>({size:5})}}})
 await p.get('q');await p.get('q')
 assert.equal(p.report().totals.loaderExecutions,1)
 p.close()
`,
  ],
  { cwd },
);
console.log({
  bytes: tar.size,
  unpacked: tar.unpackedSize,
  files: tar.files.length,
  consumer: 'passed',
});
