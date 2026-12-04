import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createTestHarness } from 'wrangler';

// These cases use local storage and never need Cloudflare request metadata.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
process.env.WRANGLER_SEND_METRICS = 'false';

const harness = createTestHarness({
  workers: [{ configPath: './wrangler.jsonc', secrets: { GITHUB_TOKEN: '' } }],
});

before(async () => { await harness.listen(); });
after(async () => { await harness.close(); });

test('the suspended API returns an uncached notice and does not reserve quota', async () => {
  const response = await harness.fetch('/api/github/audit-fixture');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(await response.text(), /Temporarily unavailable/);

  const head = await harness.fetch('/api/github/audit-fixture', { method: 'HEAD' });
  assert.equal(head.status, 503);
  assert.equal(head.headers.get('cache-control'), 'no-store');
  assert.equal(await head.text(), '');
  assert.deepEqual(await harness.getWorker().listDurableObjectIds('GITHUB_REQUEST_BUDGET'), []);
});

test('the SQLite request budget limits concurrent calls and accepts a retry', { timeout: 25_000 }, async () => {
  const worker = harness.getWorker();
  const { GITHUB_REQUEST_BUDGET: namespace } = await worker.getEnv();
  const name = 'integration-budget';
  const budget = namespace.getByName(name);
  const reservations = await Promise.all(Array.from({ length: 12 }, () => budget.reserve()));
  const throttled = reservations.filter(retryAfter => retryAfter !== null);
  assert.equal(throttled.length, 4);
  for (const retryAfter of throttled) {
    assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 10);
  }

  assert.deepEqual(await worker.listDurableObjectIds('GITHUB_REQUEST_BUDGET'), [namespace.idFromName(name).toString()]);
  const retryAfter = await budget.reserve();
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 10);

  await wait(retryAfter * 1000);
  assert.equal(await budget.reserve(), null);
});
