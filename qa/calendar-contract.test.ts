import { describe, expect, it } from 'vitest';
import { readContributionUser, readError, readGarden } from '../src/lib/calendar-contract.ts';
import { contributions, type Sample } from './fixtures.ts';

function response(sample: Sample = 'active') {
  const { data: { user } } = contributions('demo', sample);
  const result = readContributionUser(user, 'Demo', '2025-01-03', '2026-01-02');
  if (!result) throw new Error('Missing fixture');
  return result;
}

describe('calendar responses', () => {
  it.each(['empty', 'dry', 'peak', 'active'] as const)('round trips a %s calendar', variant => {
    const body = response(variant);
    expect(readGarden(body, 'DEMO')).toEqual(body);
    expect(body.range.days).toBe(variant === 'empty' ? 0 : 365);
    expect(body.stats.dryDays).toBe(variant === 'dry' ? 365 : variant === 'peak' ? 364 : variant === 'active' ? 63 : 0);
  });

  it('rejects invalid dates, days, identities, aggregates and partial message shapes', () => {
    const body = response();
    const { calendar, range, stats, user } = body;
    const days = calendar.days;
    for (const input of [
      null, {}, { ...body, error: {} }, { ...body, range: null }, { ...body, range: { ...range, days: -1 } },
      { ...body, range: { ...range, from: '2025-02-29' } },
      { ...body, user: { ...user, login: 'another' } }, { ...body, user: { ...user, url: 'https://example.invalid/demo' } },
      { ...body, user: { ...user, avatarUrl: 'invalid' } },
      { ...body, calendar: { ...calendar, days: [null, ...days.slice(1)] } },
      { ...body, calendar: { ...calendar, days: [days[1], ...days.slice(1)] } },
      { ...body, calendar: { ...calendar, days: [...days].reverse() } },
      { ...body, calendar: { ...calendar, totalContributions: 0 } },
      { ...body, stats: { ...stats, averagePerDay: 0 } }, { ...body, stats: { ...stats, dryDays: -1 } },
      { ...body, stats: { ...stats, mostContributionDay: null } },
      { ...body, stats: { ...stats, mostActiveWeekday: { ...stats.mostActiveWeekday, weekday: 8 } } },
    ]) expect(readGarden(input, 'demo')).toBeUndefined();
  });

  it('only recognizes errors with a message, a known code and explicit retry policy', () => {
    const error = { code: 'RATE_LIMITED', message: 'Try later', retryable: true };
    expect(readError({ error }, 429)).toEqual(error);
    for (const fault of [null, 0, [], {}, { ...error, code: 'OTHER' }, { ...error, code: 'constructor' },
      { ...error, retryable: 'false' }, { ...error, message: '' }]) {
      expect(readError({ error: fault }, 429)).toBeUndefined();
    }
  });

  it.each([
    ['INVALID_USERNAME', 400, false], ['NOT_FOUND', 404, false], ['API_NOT_FOUND', 404, false],
    ['METHOD_NOT_ALLOWED', 405, false], ['TOKEN_MISSING', 503, false], ['TOKEN_INVALID', 503, false],
    ['RATE_LIMITED', 429, true], ['NETWORK_ERROR', 502, true],
    ['UPSTREAM_ERROR', 500, true], ['UPSTREAM_ERROR', 502, true], ['UPSTREAM_ERROR', 503, true],
  ] as const)('validates %s at HTTP %i with retry set to %s', (code, status, retryable) => {
    const error = { code, message: 'Fixture', retryable };
    expect(readError({ error }, status)).toEqual(error);
    expect(readError({ error: { ...error, retryable: !retryable } }, status)).toBeUndefined();
    expect(readError({ error }, 200)).toBeUndefined();
    expect(readError({ error }, status === 404 ? 503 : 404)).toBeUndefined();
  });
});
