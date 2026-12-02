import { describe, expect, it } from 'vitest';
import { reserveGitHubRequest } from './github-budget.ts';

describe('GitHub request budget', () => {
  it('starts another burst only after the rolling boundary', () => {
    const first = 42_000;
    const reservations = Array<number>(8).fill(first);
    expect(reserveGitHubRequest(reservations, first + 9_999)).toEqual({ retryAfter: 1 });
    expect(reserveGitHubRequest(reservations, first + 10_000).reservations).toHaveLength(9);
  });

  it('admits another request as soon as the oldest hourly reservation expires', () => {
    const start = 123_000;
    const reservations = Array.from({ length: 120 }, (_, i) => start + Math.floor(i / 8) * 11_000);
    expect(reserveGitHubRequest(reservations, start + 3_599_999)).toEqual({ retryAfter: 1 });
    const result = reserveGitHubRequest(reservations, start + 3_600_000);
    expect(result.reservations).toHaveLength(113);
    expect(reservations).toHaveLength(120);
  });

  it('does not lose outstanding reservations when the clock moves backward', () => {
    const time = 22_000;
    const reservations = Array<number>(8).fill(time);
    expect(reserveGitHubRequest(reservations, time - 2_000)).toEqual({ retryAfter: 12 });
  });
});
