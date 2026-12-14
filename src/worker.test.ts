import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { serveCommitGarden } from './worker';

describe('Worker denial during the temporary publication pause', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    '/', '/u/example', '/api/github/octocat?range=365', '/api/unknown',
    '/assets/index-mOxgpfdl.js', '/robots.txt', '/sitemap.xml', '/llms.txt',
    '/missing.txt', '/u/example/extra', '/api/github/%E0%A4%A',
  ])('stops %s before static assets or the GitHub upstream', async path => {
    const assets = vi.fn(() => { throw new Error('Assets must remain unavailable'); });
    const upstream = vi.fn(() => { throw new Error('GitHub must not be queried'); });
    vi.stubGlobal('fetch', upstream);
    const response = await worker.fetch(new Request(`https://commit-garden.snkisk.com${path}`), {
      ASSETS: { fetch: assets }, GITHUB_TOKEN: 'test-only-unused-token',
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('x-robots-tag')).toContain('noindex');
    expect(await response.text()).toContain('公開を一時停止');
    expect(assets).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'])('also stops %s requests', async method => {
    const assets = vi.fn();
    const response = await worker.fetch(new Request('https://example.workers.dev/api/github/octocat', { method }), {
      ASSETS: { fetch: assets },
    });
    expect(response.status).toBe(503);
    const body = await response.text();
    if (method === 'HEAD') expect(body).toBe('');
    else expect(body).toContain('Temporarily unavailable');
    expect(assets).not.toHaveBeenCalled();
  });
});

describe('GitHub budget when publishing resumes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const request = (login: string) => new Request('https://commit-garden.snkisk.com/api/github/' + login);
  const assets = { fetch: vi.fn() };

  it('keeps a quota refusal distinct from a storage failure without sending either request', async () => {
    const upstream = vi.fn();
    const reserve = vi.fn<() => Promise<number | null>>()
      .mockResolvedValueOnce(17)
      .mockRejectedValueOnce(new Error('unavailable'));
    vi.stubGlobal('fetch', upstream);
    const env = { ASSETS: assets, GITHUB_TOKEN: 'fixture', GITHUB_REQUEST_BUDGET: { getByName: () => ({ reserve }) } };
    const limited = await serveCommitGarden(request('octocat'), env);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('17');
    const unavailable = await serveCommitGarden(request('octocat'), env);
    expect(unavailable.status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('retries after budget storage recovers and caches the recovered calendar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-02T12:00:00Z'));
    const login = 'recovery-fixture';
    let reservationGranted = false;
    const reserve = vi.fn<() => Promise<number | null>>()
      .mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        reservationGranted = true;
        return null;
      });
    const upstream = vi.fn(async () => {
      expect(reservationGranted).toBe(true);
      return Response.json({ data: { user: {
        login, name: null, avatarUrl: '', url: '',
        contributionsCollection: { contributionCalendar: {
          totalContributions: 2,
          weeks: [{ contributionDays: [{ date: '2026-01-02', contributionCount: 2, contributionLevel: 'FIRST_QUARTILE', color: '#9be9a8', weekday: 5 }] }],
        } },
      } } });
    });
    vi.stubGlobal('fetch', upstream);
    const env = { ASSETS: assets, GITHUB_TOKEN: 'fixture', GITHUB_REQUEST_BUDGET: { getByName: () => ({ reserve }) } };

    const unavailable = await serveCommitGarden(request(login), env);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('cache-control')).toBe('no-store');
    expect(await unavailable.json()).toMatchObject({ error: { retryable: true } });
    expect(upstream).not.toHaveBeenCalled();

    const recovered = await serveCommitGarden(request(login), env);
    expect(recovered.status).toBe(200);
    const data: unknown = await recovered.json();
    expect(data).toMatchObject({
      user: { login },
      calendar: { totalContributions: 2, days: [{ date: '2026-01-02', count: 2 }] },
    });

    const cached = await serveCommitGarden(request(login), env);
    expect(cached.status).toBe(200);
    expect(await cached.json()).toEqual(data);
    expect(upstream).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledTimes(2);
  });

  it('validates input and reuses a normalized cache hit without reserving again', async () => {
    const reserve = vi.fn().mockResolvedValue(null);
    const getByName = vi.fn(() => ({ reserve }));
    const upstream = vi.fn(async () => {
      expect(reserve).toHaveBeenCalledOnce();
      return Response.json({ data: { user: {
        login: 'budget-fixture', name: null, avatarUrl: '', url: '',
        contributionsCollection: { contributionCalendar: { totalContributions: 0, weeks: [] } },
      } } });
    });
    vi.stubGlobal('fetch', upstream);
    const env = { ASSETS: assets, GITHUB_TOKEN: 'fixture', GITHUB_REQUEST_BUDGET: { getByName } };
    expect((await serveCommitGarden(request('invalid%20name'), env)).status).toBe(400);
    expect(reserve).not.toHaveBeenCalled();
    expect((await serveCommitGarden(request('budget-fixture'), env)).status).toBe(200);
    expect((await serveCommitGarden(request('Budget-Fixture'), env)).status).toBe(200);
    expect(getByName).toHaveBeenCalledExactlyOnceWith('commit-garden');
    expect(upstream).toHaveBeenCalledOnce();
  });
});
