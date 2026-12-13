import { PNG } from 'pngjs';
import { gardenAssetUrls } from '../src/lib/garden-renderer.ts';

export const day = new Date('2026-01-02T12:00:00Z');
export type Sample = 'active' | 'empty' | 'dry' | 'peak';
export const longLogin = 'garden-' + 'd'.repeat(32);

export function contributions(login: string, variant: Sample = 'active') {
  const days = Array.from({ length: variant === 'empty' ? 0 : 365 }, (_, i) => {
    const stamp = new Date(Date.UTC(2025, 0, 3 + i));
    const count = variant === 'dry' ? 0 : variant === 'peak' ? (i === 364 ? 2147483647 : 0)
      : [0, 1, 4, 8, 15, 26][Math.floor(i / 7) % 6] ?? 0;
    return {
      date: stamp.toISOString().slice(0, 10), weekday: stamp.getUTCDay(), contributionCount: count,
      contributionLevel: count === 0 ? 'NONE' : count < 3 ? 'FIRST_QUARTILE' : count < 6 ? 'SECOND_QUARTILE'
        : count < 11 ? 'THIRD_QUARTILE' : 'FOURTH_QUARTILE', color: count === 0 ? '#ebedf0' : '#30a14e',
    };
  });
  const weeks = Array.from({length: days.length ? 53 : 0}, (_, i) => ({
    contributionDays: days.slice(Math.max(0, i * 7 - 5), (i + 1) * 7 - 5),
  }));
  const totalContributions = days.reduce((sum, value) => sum + value.contributionCount, 0);
  return { data: { rateLimit: { remaining: 40 }, user: {
    login, name: null, avatarUrl: '', url: 'https://github.com/' + login,
    contributionsCollection: { contributionCalendar: { totalContributions, weeks } },
  } } };
}

function texture(index: number) {
  const size = 128;
  const image = new PNG({width: size, height: size});
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    const grain = (x * 41 + y * 53 + x * y) % 33;
    const alpha = index > 1 && Math.hypot(x-64, y-64) > 58 ? 0 : 255;
    image.data.set([index === 0 ? 162 + grain : 28 + 12 * index, 104 + grain + index * 15, 52 + grain, alpha],
      (size * y + x) * 4);
  }
  return PNG.sync.write(image);
}
export const media = new Map<string, Buffer>(Object.values(gardenAssetUrls).map((url, index) => [url, texture(index)]));
