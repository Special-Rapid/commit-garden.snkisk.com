import { isValidGitHubUsername } from './dates.ts';
import {
  calculateAveragePerDay, calculateCurrentStreak, calculateDryDays, calculateLongestStreak,
  calculateMostActiveWeekday, calculateMostContributionDay,
} from './stats.ts';
import type { ApiError, ApiErrorCode, CommitGardenResponse, ContributionDay } from './types.ts';

type Garden = CommitGardenResponse;
type Row = Record<string, unknown>;

export function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
}

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function profile(raw: unknown, username: string): Garden['user'] | undefined {
  if (!isRow(raw)) return;
  const { login, name, url, avatarUrl } = raw;
  if (typeof login !== 'string' || !isValidGitHubUsername(login) || login.toLowerCase() !== username.trim().toLowerCase()
      || (name !== null && typeof name !== 'string') || typeof url !== 'string' || typeof avatarUrl !== 'string') return;
  const canonical = 'https://github.com/' + login;
  if (url !== '' && url.toLowerCase() !== canonical.toLowerCase()) return;
  if (avatarUrl !== '') {
    try {
      const image = new URL(avatarUrl);
      if (image.protocol !== 'https:' || image.username || image.password) return;
    } catch { return; }
  }
  return { login, name, avatarUrl, url: url || canonical };
}

function isDay(value: unknown): value is ContributionDay {
  if (!isRow(value)) return false;
  const { date, count, level, color, weekday } = value;
  return isDate(date) && isCount(count) && new Date(date + 'T00:00:00Z').getUTCDay() === weekday
    && (level === 'NONE' || level === 'FIRST_QUARTILE' || level === 'SECOND_QUARTILE' ||
        level === 'THIRD_QUARTILE' || level === 'FOURTH_QUARTILE')
    && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
}

// Both sides use the same chronology and totals. A partial first or last week
// is valid. An interior gap would shift every later day in the grid.
function garden(login: string, account: unknown, range: unknown, calendar: unknown): Garden | undefined {
  const user = profile(account, login);
  if (!user || !isRow(range) || !isRow(calendar)) return;
  const { from, to } = range;
  const { totalContributions, days: input } = calendar;
  const dayMs = 86400000;
  if (!isDate(from) || !isDate(to) || from > to || Date.parse(to) - Date.parse(from) >= 365 * dayMs
      || !isCount(totalContributions) || !Array.isArray(input) || input.length > 365 || input.length !== range['days']) return;
  const days: ContributionDay[] = [];
  let total = 0;
  let last: number | undefined;
  for (const item of input) {
    if (!isDay(item) || item.date < from || item.date > to) return;
    const time = Date.parse(item.date);
    if (last !== undefined && time - last !== dayMs) return;
    last = time;
    total += item.count;
    days.push(item);
  }
  if (total !== totalContributions) return;
  return {
    user, range: { from, to, days: days.length }, calendar: { totalContributions, days },
    stats: {
      currentStreak: calculateCurrentStreak(days), longestStreak: calculateLongestStreak(days),
      averagePerDay: calculateAveragePerDay(total, days), mostContributionDay: calculateMostContributionDay(days),
      mostActiveWeekday: calculateMostActiveWeekday(days), dryDays: calculateDryDays(days),
    },
  };
}

export function readContributionUser(raw: unknown, login: string, from: string, to: string): Garden | undefined {
  if (!isRow(raw) || !isRow(raw['contributionsCollection'])) return;
  const input = raw['contributionsCollection']['contributionCalendar'];
  if (!isRow(input) || !Array.isArray(input['weeks']) || input['weeks'].length > 53) return;
  const days: ContributionDay[] = [];
  for (const week of input['weeks']) {
    if (!isRow(week) || !Array.isArray(week['contributionDays']) || week['contributionDays'].length > 7) return;
    for (const source of week['contributionDays']) {
      if (!isRow(source)) return;
      const day = { date: source['date'], count: source['contributionCount'], level: source['contributionLevel'],
        color: source['color'], weekday: source['weekday'] };
      if (!isDay(day)) return;
      days.push(day);
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  return garden(login, raw, { from, to, days: days.length }, { days, totalContributions: input['totalContributions'] });
}

export function readGarden(input: unknown, login: string): Garden | undefined {
  if (!isRow(input) || !isRow(input['stats']) || 'error' in input) return;
  const result = garden(login, input['user'], input['range'], input['calendar']);
  if (!result) return;
  const { stats } = result;
  const { currentStreak, longestStreak, dryDays, averagePerDay, mostContributionDay: day, mostActiveWeekday: week } = input['stats'];
  if (currentStreak !== stats.currentStreak || longestStreak !== stats.longestStreak ||
      dryDays !== stats.dryDays || averagePerDay !== stats.averagePerDay) return;
  if (stats.mostContributionDay
    ? !isRow(day) || day['date'] !== stats.mostContributionDay.date || day['count'] !== stats.mostContributionDay.count
    : day !== null) return;
  if (stats.mostActiveWeekday
    ? !isRow(week) || week['weekday'] !== stats.mostActiveWeekday.weekday ||
      week['label'] !== stats.mostActiveWeekday.label || week['total'] !== stats.mostActiveWeekday.total
    : week !== null) return;
  return result;
}

const codes = {
  INVALID_USERNAME: { status: [400], retryable: false },
  NOT_FOUND: { status: [404], retryable: false },
  TOKEN_MISSING: { status: [503], retryable: false },
  TOKEN_INVALID: { status: [503], retryable: false },
  RATE_LIMITED: { status: [429], retryable: true },
  API_NOT_FOUND: { status: [404], retryable: false },
  METHOD_NOT_ALLOWED: { status: [405], retryable: false },
  NETWORK_ERROR: { status: [502], retryable: true },
  // Generic failure, an upstream fault, or an unavailable request budget.
  UPSTREAM_ERROR: { status: [500, 502, 503], retryable: true },
} satisfies Record<ApiErrorCode, { status: number[]; retryable: boolean }>;

function knownCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && Object.hasOwn(codes, value);
}

export function readError(input: unknown, status: number): ApiError['error'] | undefined {
  if (!isRow(input) || !isRow(input['error'])) return;
  const { code, message, retryable } = input['error'];
  if (!knownCode(code) || typeof message !== 'string' || !message.trim() || typeof retryable !== 'boolean') return;
  const policy = codes[code];
  if (!policy.status.includes(status) || policy.retryable !== retryable) return;
  return { code, message, retryable };
}
