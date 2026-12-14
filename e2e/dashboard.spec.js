import { test, expect } from '@playwright/test';
import { ReadPilot, TelemetryClient } from 'readpilot';
for (const [width, height] of [
  [1440, 960],
  [1200, 800],
  [768, 1024],
  [390, 844],
])
  test('all views ' + width, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const click = (id) => page.locator('#' + id).click({ timeout: 2500 });
    const nav = async (name) => {
      if (width <= 860) await click('menu-toggle');
      await page.locator('[data-section="' + name + '"]').click({ timeout: 2500 });
      await expect(page.locator('#view-' + name)).toBeVisible();
    };
    await page.screenshot({ path: '.local/home-' + width + '.png' });
    await click('explore');
    await expect(page.locator('#overview-source-label')).toContainText('Simulated');
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') {
        await nav('settings');
        await click('settings-theme-btn');
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const sections = await page
        .locator('.nav-item')
        .evaluateAll((items) => items.map((el) => el.dataset.section));
      expect(sections).toHaveLength(14);
      for (const name of sections) {
        await nav(name);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
          name,
        ).toBeLessThanOrEqual(width + 1);
        if (name === 'overview') await page.screenshot({ path: '.local/' + theme + width + '.png' });
      }
    }
    await nav('inspector');
    await page.fill('#query-search', 'checkout');
    await expect(page.locator('#inspector-table tr')).toHaveCount(1);
    await nav('comparison');
    await page.selectOption('#demo-count', '5');
    await click('demo-run');
    await expect(page.locator('#demo-comparison')).toContainText('80.0%');
    await page.selectOption('#demo-filter', 'Cache hit');
    await expect(page.locator('#demo-events tr')).toHaveCount(3);
    await nav('cost');
    await page.selectOption('#cost-currency', 'INR');
    await page.fill('#cost-reduction-pct', '50');
    await expect(page.locator('#cost-results')).toContainText('₹');
    await nav('reports');
    await page.fill('#paste-json', '{}');
    await click('btn-import-paste');
    await expect(page.locator('#banner-error')).toBeVisible();
    const pilot = new ReadPilot({ project: 'Test', queries: { q: { read: () => ({ size: 20 }) } } });
    await pilot.get('q');
    await page.fill('#paste-json', pilot.exportReport());
    await click('btn-import-paste');
    await expect(page.locator('#overview-source-label')).toContainText('Imported');
    const chooser = page.waitForEvent('filechooser');
    await click('quick-import');
    await (
      await chooser
    ).setFiles({
      name: 'report.json',
      mimeType: 'application/json',
      buffer: Buffer.from(pilot.exportReport()),
    });
    await expect(page.locator('#report-selector option')).toHaveCount(3);
    await page.selectOption('#report-selector', '0');
    await nav('reports');
    const download = page.waitForEvent('download');
    await click('btn-export-report');
    expect((await download).suggestedFilename()).toContain('readpilot');
    if (width === 1440) {
      await nav('benchmarks');
      await click('btn-run-benchmarks');
      await expect(page.locator('#benchmarks-table tr')).toHaveCount(15);
      await nav('settings');
      await page.fill('#token', 'local-e2e-only');
      await click('connect');
      await expect(page.locator('#sse-status')).toContainText('Stream connected');
      const client = new TelemetryClient({
        enabled: true,
        token: 'local-e2e-only',
        endpoint: 'http://127.0.0.1:14273/api/telemetry',
      });
      client.enqueue(pilot.report());
      await client.flush();
      client.stop();
      await expect(page.locator('#report-selector option')).toHaveCount(4);
      page.once('dialog', (d) => d.accept());
      await click('btn-clear-server');
      await expect(page.locator('#report-selector option')).toHaveCount(3);
      await click('connect');
    }
    pilot.close();
    await nav('projects');
    page.once('dialog', (d) => d.accept());
    await click('btn-clear-reports');
    await expect(page.locator('#report-selector')).toBeHidden();
    expect(errors).toEqual([]);
  });
test('keyboard navigation, clipboard, controls, invalid imports and cancellation', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.click('#theme-toggle');
  await page.click('#welcome [data-jump]');
  await page.click('#btn-copy-snippet');
  await expect(page.locator('#btn-copy-snippet')).toHaveText('Copied!');
  await page.click('[data-section="projects"]');
  await page.click('#btn-load-sample-report');
  await page.click('#view-overview [data-jump="recommendations"]');
  await expect(page.locator('#view-recommendations')).toBeVisible();
  await page.click('[data-section="projects"]');
  page.once('dialog', (d) => d.dismiss());
  await page.click('#btn-clear-reports');
  await page.click('[data-select-report]');
  await expect(page.locator('#mix')).toBeVisible();
  await page.click('[data-section="reports"]');
  const picker = page.waitForEvent('filechooser');
  await page.click('#btn-import-file');
  await (
    await picker
  ).setFiles({ name: 'oversized.json', mimeType: 'application/json', buffer: Buffer.alloc(262145) });
  await expect(page.locator('#banner-error')).toContainText('256');
  await page.click('[data-section="cost"]');
  for (const id of [
    'read-price',
    'write-price',
    'storage-price',
    'extra-writes',
    'storage-gb',
    'baseline-reads',
  ])
    await page.fill('#cost-' + id, '1');
  await expect(page.locator('#cost-results')).toContainText('$-1.00');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#menu-toggle');
  await page.keyboard.press('Escape');
  await expect(page.locator('#sidebar')).not.toHaveClass(/open/);
});
