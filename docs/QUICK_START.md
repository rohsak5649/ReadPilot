# First integration

From the ReadPilot checkout, run `npm ci`, then `npm pack`. In a separate development application use `npm install /absolute/path/to/readpilot-1.0.0.tgz`. This package is private. Keep Firebase in the application. See [the modular Web SDK example](../README.md).

To check installation without Firebase, save this as check.mjs and run `node check.mjs`.

```js
import { ReadPilot } from 'readpilot'
const pilot = new ReadPilot({
  project: 'Local example', mode: 'shadow', budgets: { Home: 30 },
  queries: { catalog: { read: async () => ({ size: 10 }) } }
})
for (let i = 0; i < 3; i++) await pilot.get('catalog', { feature: 'Home' })
console.log(pilot.exportReport())
pilot.assertBudgets()
pilot.close()
```

Expect three loader calls. Shadow models reuse without suppressing reads. Import the JSON in Reports and inspect Recommendations. With a valid session boundary and acceptable staleness, try optimize mode with `cache: true, ttlMs: 5000` on the query. For concurrent sharing alone use `dedupe: true`.

Other fixtures cover [Node](../examples/vanilla-before-after.mjs), [TypeScript](../examples/consumer.ts), [React](../examples/react.ts) and [Next route handlers](../examples/next-route.mjs). Keep user-specific engines within the authenticated session.
