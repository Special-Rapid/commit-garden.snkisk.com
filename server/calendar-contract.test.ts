import { afterEach, describe, expect, it, vi } from 'vitest';
import { serveCommitGarden } from '../src/worker.ts';

const day = { date: '2026-01-02', contributionCount: 2, weekday: 5, contributionLevel: 'FIRST_QUARTILE', color: '#9be9a8' };
const calendar = { totalContributions: 2, weeks: [{ contributionDays: [day] }] };

function account(login: string) {
  return {
    login, name: null, avatarUrl: '', url: 'https://github.com/' + login,
    contributionsCollection: { contributionCalendar: calendar },
  };
}

function fakeSession(login: string, first: Response) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-02T12:00:00Z'));
  const upstream = vi.fn().mockResolvedValueOnce(first)
    .mockImplementation(() => Response.json({ data: { user: account(login) } }));
  const reserve = vi.fn(async () => null);
  vi.stubGlobal('fetch', upstream);
  const env = { ASSETS: { fetch: vi.fn() }, GITHUB_TOKEN: 'fixture', GITHUB_REQUEST_BUDGET: { getByName: () => ({ reserve }) } };
  const read = () => serveCommitGarden(new Request('https://garden.test/api/github/' + login), env);
  return { read, upstream, reserve };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('validate the calendar before storing a response', () => {
  const invalid: Array<[string, (login: string) => unknown]> = [
    ['null', () => null],
    ['missing', () => ({ data: {} })],
    ['bad-errors', () => ({ errors: [null], data: { user: null } })],
    ['bad-rate', login => ({ data: { user: account(login), rateLimit: { remaining: '4' } } })],
    ['wrong-user', () => ({ data: { user: account('someone-else') } })],
    ['bad-link', login => ({ data: { user: { ...account(login), url: 'https://example.invalid/' } } })],
    ['missing-calendar', login => ({ data: { user: { ...account(login), contributionsCollection: null } } })],
  ];
  const changes: Array<[string, unknown]> = [
    ['no-weeks', { totalContributions: 0 }],
    ['bad-week', { ...calendar, weeks: [null] }],
    ['wrong-total', { ...calendar, totalContributions: 1 }],
    ['duplicate', { totalContributions: 4, weeks: [{ contributionDays: [day, day] }] }],
    ['too-many', { ...calendar, weeks: Array.from({length: 54}, () => ({ contributionDays: [] })) }],
  ];
  const changesByDay = {
    count: { contributionCount: '2' }, fraction: { contributionCount: 2.5 },
    negative: { contributionCount: -1 }, date: { date: '2025-02-30' }, future: { date: '2026-01-09' },
    old: { date: '2024-12-27' }, weekday: { weekday: 0 }, level: { contributionLevel: 'PLATINUM' },
    color: { color: 'none' },
  };
  for (const [name, change] of Object.entries(changesByDay)) {
    changes.push([name, { ...calendar, weeks: [{ contributionDays: [{ ...day, ...change }] }] }]);
  }
  for (const [name, contributionCalendar] of changes) {
    invalid.push([name, login => ({ data: { user: { ...account(login), contributionsCollection: { contributionCalendar } } } })]);
  }

  it.each(invalid)('recovers after %s, then reuses only the successful response', async (name, fault) => {
    const login = 'fixture-' + name;
    const { read, upstream, reserve } = fakeSession(login, Response.json(fault(login)));
    const failed = await read();
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ error: { code: 'UPSTREAM_ERROR', retryable: true } });
    const correct = await read();
    expect(correct.status).toBe(200);
    const body: unknown = await correct.json();
    expect(body).toMatchObject({ user: { login }, calendar: { totalContributions: 2 } });
    expect(await (await read()).json()).toEqual(body);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenCalledTimes(2);
  });
});

it.each([
  [401, null, 'TOKEN_INVALID', 503],
  [403, { message: 'Forbidden' }, 'UPSTREAM_ERROR', 502],
  [200, { data: { user: null } }, 'NOT_FOUND', 404],
  [200, { data: { user: null }, errors: [{ message: 'rate limit exceeded' }] }, 'RATE_LIMITED', 429],
  [200, { data: { user: null, rateLimit: { remaining: 0 } } }, 'RATE_LIMITED', 429],
  [200, { data: { user: null }, errors: [{ message: 'Unavailable' }] }, 'UPSTREAM_ERROR', 502],
] as const)('keeps %s responses distinct: %s', async (status, payload, code, expected) => {
  const { read } = fakeSession('fixture-errors', Response.json(payload, { status }));
  const response = await read();
  expect(response.status).toBe(expected);
  expect(await response.json()).toMatchObject({ error: { code } });
});
