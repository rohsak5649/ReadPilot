import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const env = {
  PATH: process.env.PATH,
  HOME: resolve('.local'),
  FIREBASE_EMULATORS_PATH: resolve('.local/emulators'),
  CI: 'true',
  FIREBASE_CLI_DISABLE_UPDATE_CHECK: 'true',
};
const result = spawnSync(
  'firebase',
  [
    'emulators:exec',
    '--only',
    'firestore',
    '--project',
    'demo-readpilot',
    'node --test test/emulator.mjs',
  ],
  { stdio: 'inherit', env },
);
process.exitCode = result.status ?? 1;
