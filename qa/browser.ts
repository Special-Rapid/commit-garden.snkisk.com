import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { setTimeout as pause } from 'node:timers/promises';
import { day, media } from './fixtures.ts';

const finished = new WeakMap<Page, Set<string>>();
export const origin = 'https://garden.test';
export type Reply = (login: string) => Promise<Response>;
export const layouts = [
  { width: 320, height: 740, locale: 'ja-JP', colorScheme: 'light' },
  { width: 390, height: 844, locale: 'en-US', colorScheme: 'dark' },
  { width: 768, height: 920, locale: 'ja-JP', colorScheme: 'dark' },
  { width: 1440, height: 900, locale: 'en-US', colorScheme: 'light' },
] as const;
export type Layout = {
  width: number;
  height: number;
  locale: 'ja-JP' | 'en-US';
  colorScheme: 'light' | 'dark';
};

export async function openGarden(browser: Browser, directory: string, layout: Layout, respond: Reply) {
  const root = await realpath(directory);
  async function file(name: string) {
    const path = join(root, name);
    assert.equal(await realpath(path), path);
    return readFile(path);
  }
  const { width, height, locale, colorScheme } = layout;
  const context = await browser.newContext({
    viewport: { width, height }, locale, colorScheme, serviceWorkers: 'block', timezoneId: 'UTC',
    reducedMotion: 'reduce', hasTouch: width < 500, deviceScaleFactor: 1,
  });
  context.setDefaultTimeout(7500);
  const errors: string[] = [];
  const textures = new Set<string>();
  const calls: string[] = [];
  const page = await context.newPage();
  finished.set(page, textures);
  page.on('request', request => {
    if (request.resourceType() === 'document') textures.clear();
  });
  page.on('requestfinished', request => {
    if (media.has(request.url())) textures.add(request.url());
  });
  await page.clock.setFixedTime(day);
  page.on('pageerror', err => errors.push(err.message));
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === 'GET') {
      if (url.origin === origin) {
        if (path === '/' || /^\/u\/[^/]+$/.test(path))
          return route.fulfill({ contentType: 'text/html', body: await file('index.html') });
        if (/^\/assets\/index-[\w-]+\.(css|js)$/.test(path))
          return route.fulfill({ contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css', body: await file(path.slice(1)) });
        const match = /^\/api\/github\/([^/]+)$/.exec(path);
        if (match?.[1] && url.search === '?range=365') {
          const login = decodeURIComponent(match[1]);
          calls.push(login);
          const response = await respond(login);
          return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
        }
      }
      const tile = media.get(url.href);
      if (tile) {
        return route.fulfill({ contentType: 'image/png', body: tile });
      }
      if (url.origin === 'https://images.snkisk.com' && path.endsWith('.svg'))
        return route.fulfill({ status: 204 });
    }
    errors.push('Unexpected request for ' + url.origin);
    return route.abort();
  });
  return {
    page, calls, textures,
    async close() {
      await context.close();
      assert.deepEqual(errors, []);
    },
  };
}

export async function ready(page: Page) {
  await page.locator('canvas.garden-scene').waitFor();
  const loaded = finished.get(page);
  assert.ok(loaded);
  const until = Date.now() + 5000;
  while (loaded.size < media.size && Date.now() < until) await pause(25);
  assert.equal(loaded.size, 4, 'Every garden texture must finish loading');
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
  });
}

export async function capture(page: Page, out: string, name: string) {
  const size = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
  await writeFile(join(out, name + '.png'), await page.screenshot({ fullPage: true, animations: 'disabled' }));
  if (size[0] !== size[1]) {
    const clipped = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e =>
      e.getBoundingClientRect().right > innerWidth || e.getBoundingClientRect().left < 0
    ).slice(0, 12).map(e => [e.tagName, e.className, Math.ceil(e.getBoundingClientRect().right)]));
    assert.fail(name + ' overflows ' + size.join('/') + ' ' + JSON.stringify(clipped));
  }
}
