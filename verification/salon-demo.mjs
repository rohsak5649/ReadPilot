import { ReadPilot } from 'readpilot'
import { validateReportPayload } from '../src/analytics/report.js'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const data = Array.from({ length: 100 }, (_, n) => ({ id: n + 1 }))
for (const mode of ['analyze', 'optimize']) {
  const pilot = new ReadPilot({
    project: 'Salon demo • ' + mode, mode,
    queryBudgets: { activeServices: 120 },
    queries: {
      activeServices: {
        cache: true, dedupe: true, policy: 'public', ttlMs: 30000, shareListener: true,
        read: async () => ({ size: data.length, items: structuredClone(data) }),
        listen: next => { next({ size: data.length }); return () => {} }
      }
    }
  })
  const screens = ['Services', 'Offers', 'Billing', 'Membership', 'Spin']
  const stops = screens.slice(0, 3).map(() => pilot.watch('activeServices', () => {}))
  const get = feature => pilot.get('activeServices', { feature })
  const results = await Promise.all(screens.slice(0, 2).map(get))
  for (const screen of screens.slice(2)) results.push(await get(screen))
  for (const result of results) assert.deepEqual(result.items, data)
  const json = pilot.exportReport()
  const r = JSON.parse(json)
  assert.ok(validateReportPayload(r))
  console.log(mode, r.totals.documentsReturned, r.totals.sharedPending, r.totals.l1Hits, r.listeners, r.cache.entries, r.budgets.passed, r.recommendations.length)
  await writeFile(new URL('./salon-' + mode + '.json', import.meta.url), json)
  stops.forEach(stop => stop())
  pilot.close()
}
