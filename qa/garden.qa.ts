import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { test, vi } from 'vitest';
import service, { serveCommitGarden } from '../src/worker.ts';
import { compare } from './compare.ts';
import { largeText, navigateWhileLoading, recover, states } from './interactions.ts';
import { contributions, day, longLogin } from './fixtures.ts';
import { origin } from './browser.ts';

test('compare the built canvas with a separate build while the public service stays closed', async () => {
  const base = process.env['GARDEN_BASE'];
  assert.ok(base, 'Set GARDEN_BASE to a separate build directory');
  assert.notEqual(await realpath(base), await realpath('dist'));
  await mkdir('output/garden', { recursive: true });
  const out = await mkdtemp('output/garden/run-');
  console.log('Canvas output', out);

  const api = (login: string) => new Request(origin + '/api/github/' + login + '?range=365');
  const reserve = vi.fn(async () => null);
  const assets = vi.fn(async () => new Response(null, { status: 404 }));
  const env = { GITHUB_TOKEN: 'fixture', ASSETS: { fetch: assets }, GITHUB_REQUEST_BUDGET: { getByName: () => ({ reserve }) } };
  let user = 'demo';
  const upstream = vi.fn(async () => {
    if (user === 'missing') return Response.json({ data: { user: null } });
    if (user === 'rate') return Response.json({ data: { rateLimit: { remaining: 0 } } });
    if (user === 'network') throw new Error('Synthetic network failure');
    if (user === 'fault') return Response.json({ data: { user: { login: user } } });
    return Response.json(contributions(user, user === longLogin ? 'peak' : user === 'empty' || user === 'dry' ? user : 'active'));
  });
  vi.stubGlobal('fetch', upstream);
  const suspended = await service.fetch(api('demo'), env);
  assert.equal(suspended.status, 503);
  assert.equal(suspended.headers.get('cache-control'), 'no-store');
  assert.equal(upstream.mock.calls.length, 0);
  assert.equal(reserve.mock.calls.length, 0);
  const browser = await chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const read = async (login: string) => {
      user = login;
      vi.setSystemTime(day);
      try { return await serveCommitGarden(api(login), login === 'token' ? { ...env, GITHUB_TOKEN: '' } : env); }
      finally { vi.useRealTimers(); }
    };
    const changes = await compare(browser, base, read, out);
    assert.equal(reserve.mock.calls.length, 1);
    assert.equal(upstream.mock.calls.length, 1);
    assert.equal(assets.mock.calls.length, 0);
    const actions = await recover(browser, out, read);
    const navigation = await navigateWhileLoading(browser, out, read);
    const views = await states(browser, out, read);
    const zoom = await largeText(browser, out, read);
    const revisions = { base: process.env['GARDEN_BASE_SHA'], head: process.env['GARDEN_HEAD_SHA'] };
    const report = { revisions, changes, actions, navigation, views, zoom, build: browser.version(), day, suspended: suspended.status };
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    for (const check of [...views, ...actions, ...zoom]) assert.deepEqual(check.accessibility, []);
    console.log('Compared', changes.map(({layout, pixels}) => [layout.width, pixels]));
  } finally {
    await browser.close();
    vi.useRealTimers();
  }
});
