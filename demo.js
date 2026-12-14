import { runDemo } from './src/scenario.js';

const { before, after } = await runDemo();
console.log('ReadPilot | Offline simulation | services.active');
console.table({
  'Database query calls': { Before: before.calls, After: after.calls },
  'Documents fetched': { Before: before.documents, After: after.documents },
  'Documents saved': { Before: 0, After: after.documentsSaved },
  'Read reduction': { Before: '0%', After: after.reduction + '%' }
});
console.log(`${after.joined} shared request · ${after.hits} cache hits · ${after.failures} errors`);
console.log('Sample snapshots only. No Firestore connection or billing measurements.');
