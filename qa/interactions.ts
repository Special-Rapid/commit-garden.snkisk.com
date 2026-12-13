import assert from 'node:assert/strict';
import audit from 'axe-core';
import type { Browser, Page } from 'playwright';
import { capture, layouts, openGarden, origin, ready, type Reply } from './browser.ts';
import { contributions, longLogin } from './fixtures.ts';

declare global {
  interface Window { axe: typeof audit }
}

async function inspect(page: Page) {
  await page.addScriptTag({ content: audit.source });
  return page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return result.violations.map(v => ({ id: v.id, impact: v.impact, targets: v.nodes.map(n => n.target) }));
  });
}

async function pick(page: Page, touch: boolean) {
  const slider = page.getByRole('slider');
  const box = await slider.boundingBox();
  assert.ok(box);
  const values = contributions('demo').data.user.contributionsCollection.contributionCalendar.weeks.flatMap(w => w.contributionDays);
  const picked = [];
  for (const index of [0, 178, 364]) {
    const day = values[index];
    assert.ok(day);
    const inset = Math.max(12, box.width / 106 + 2);
    const x = inset + Math.floor((index + 5) / 7) * (box.width - 2 * inset) / 52;
    const y = (.86 - day.weekday * .05) * box.height;
    if (touch) await slider.tap({ position: { x, y } });
    else await slider.click({ position: { x, y } });
    const label = day.date + ', ' + day.contributionCount;
    await page.locator('[aria-valuenow="' + index + '"]').waitFor();
    assert.equal(await slider.getAttribute('aria-valuetext'), label);
    assert.ok((await page.locator('.tooltip span').innerText()).startsWith(String(day.contributionCount)));
    picked.push(label);
  }
  return picked;
}

export async function recover(browser: Browser, out: string, read: Reply) {
  const events = [];
  for (const layout of [layouts[0], layouts[3]]) {
    const ja = layout.locale.startsWith('ja');
    const id = 'actions-' + layout.width;
    let resume = () => {};
    const gate = new Promise<void>(resolve => { resume = resolve; });
    let attempts = 0;
    const { page, calls, close } = await openGarden(browser, 'dist', layout, async login => {
      attempts++;
      if (attempts === 1) {
        await gate;
        return Response.json({ stats: {}, user: { login } });
      }
      if (attempts === 2) return Response.json(null, { status: 503 });
      if (attempts === 3 || attempts === 4) {
        const code = attempts === 3 ? 'UPSTREAM_ERROR' : 'NOT_FOUND';
        return Response.json({ error: { code, message: 'Fixture', retryable: false } }, { status: 503 });
      }
      return read(login);
    });
    try {
      // Clipboard behavior is entirely local and leaves the host clipboard alone.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: {
          writeText: async (text: string) => {
            if (text !== location.href || location.search === '?refuse') throw new Error('Cannot copy');
            sessionStorage.setItem('copied', text);
          },
        } });
      });
      await page.goto(origin);
      await capture(page, out, id + '-landing');
      const input = page.getByLabel('GitHub username');
      await input.fill('bad name');
      await input.press('Enter');
      await page.locator('.field-help[role="alert"]').waitFor();
      assert.equal(await input.inputValue(), 'bad name');
      assert.equal(calls.length, 0);
      await capture(page, out, id + '-invalid');
      await input.fill('demo');
      await input.press('Enter');
      await page.waitForURL(origin + '/u/demo');
      await page.locator('.loading-state').waitFor();
      await capture(page, out, id + '-loading');
      resume();
      const retry = page.locator('[role="alert"] button');
      for (const kind of ['broken-success', 'broken-error', 'wrong-retry', 'wrong-status']) {
        await retry.waitFor();
        assert.equal(await page.locator('.dashboard').count(), 0);
        await retry.focus();
        await capture(page, out, id + '-' + kind);
        await retry.press('Enter');
      }
      await ready(page);
      const picked = await pick(page, layout.width < 500);
      assert.deepEqual(calls, ['demo', 'demo', 'demo', 'demo', 'demo']);
      const share = page.locator('.share-row button');
      await share.press('Enter');
      await page.getByText(ja ? '庭のリンクをコピーしました。' : 'Garden link copied.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => sessionStorage.getItem('copied')), origin + '/u/demo');
      await page.evaluate(() => history.replaceState({}, '', '?refuse'));
      await share.click();
      await page.getByText(ja ? 'ブラウザのアドレス欄からURLをコピーしてください。' : 'Copy this URL from your browser address bar.', { exact: true }).waitFor();
      await capture(page, out, id + '-copy-fallback');
      const opposite = layout.colorScheme === 'light' ? 'dark' : 'light';
      const other = ja ? 'en' : 'ja';
      const scheme = layout.colorScheme;
      await page.emulateMedia({ colorScheme: opposite });
      await page.locator('html[data-theme="' + opposite + '"]').waitFor();
      await page.locator('.theme-options button').nth(scheme === 'light' ? 1 : 2).click();
      const language = page.getByRole('button', { name: ja ? 'EN, switch to English' : '日本語に切り替え', exact: true });
      await page.locator('.theme-options button').last().press('Tab');
      assert.ok(await language.evaluate(button => {
        const rect = button.getBoundingClientRect();
        return button === document.activeElement && getComputedStyle(button).outlineStyle === 'solid'
          && rect.width >= 44 && rect.height >= 44;
      }));
      await capture(page, out, id + '-focus');
      await language.press('Enter');
      const selector = 'html[lang="' + other + '"][data-theme="' + scheme + '"]';
      await page.locator(selector).waitFor();
      await page.reload();
      await ready(page);
      await page.locator(selector).waitFor();
      assert.equal(await page.locator('.theme-options [aria-pressed="true"]').count(), 1);
      await page.locator('.theme-options button').first().click();
      await page.locator('html[data-theme="' + opposite + '"]').waitFor();
      assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), '2026-01-02, 15');
      const accessibility = await inspect(page);
      await page.addStyleTag({ content: 'html{font-size:200%!important}' });
      await capture(page, out, id + '-large');
      events.push({ id, calls: [...calls], picked, accessibility });
    } finally { resume(); await close(); }
  }
  return events;
}

export async function states(browser: Browser, out: string, read: Reply) {
  const results = [];
  for (const login of ['dry', 'empty', longLogin, 'missing', 'token', 'rate', 'network', 'fault']) {
    const layout = login === 'dry' ? layouts[2] : layouts[0];
    const { page, calls, close } = await openGarden(browser, 'dist', layout, read);
    try {
      await page.goto(origin + '/u/' + login);
      if (login === 'dry' || login === 'empty' || login === longLogin) {
        await ready(page);
        const empty = login !== longLogin;
        assert.equal(await page.locator('.empty-callout').count(), empty ? 1 : 0);
        const slider = page.getByRole('slider');
        if (login === 'empty') {
          assert.equal(await slider.count(), 0);
          assert.equal(await page.locator('.grid-instruction, .tooltip, .garden-canvas[tabindex]').count(), 0);
        } else {
          const label = await slider.getAttribute('aria-valuetext');
          assert.equal(label, '2026-01-02, ' + (empty ? '0' : '2147483647'));
          await slider.press('Home');
          assert.equal(await slider.getAttribute('aria-valuetext'), '2025-01-03, 0');
          await slider.press('End');
          assert.equal(await slider.getAttribute('aria-valuetext'), label);
        }
        if (login === longLogin) await page.addStyleTag({ content: 'html{font-size:200%!important}' });
      } else {
        await page.locator('.error-state').waitFor();
        const retryable = !['missing', 'token'].includes(login);
        assert.equal(await page.locator('.error-state button').count(), retryable ? 1 : 0);
        assert.equal(await page.locator('.error-state a[href="/"]').count(), retryable ? 0 : 1);
        assert.equal(await page.locator('canvas').count(), 0);
      }
      const name = login === longLogin ? 'peak' : login;
      assert.deepEqual(calls, [login]);
      await capture(page, out, 'state-' + name);
      results.push({ name, accessibility: await inspect(page) });
    } finally { await close(); }
  }
  return results;
}

export async function navigateWhileLoading(browser: Browser, out: string, read: Reply) {
  let resolve = () => {};
  const pending = new Promise<void>(done => { resolve = done; });
  let started = () => {};
  const received = new Promise<void>(done => { started = done; });
  let released = () => {};
  const handled = new Promise<void>(done => { released = done; });
  const { page, calls, close } = await openGarden(browser, 'dist', layouts[1], async login => {
    if (login !== 'waiting') return read(login);
    started();
    await pending;
    released();
    return Response.json(null, { status: 503 });
  });
  try {
    await page.goto(origin + '/u/waiting');
    await page.locator('.loading-state').waitFor();
    await received;
    await page.locator('header .brand').click();
    const input = page.getByLabel('GitHub username');
    await input.fill('demo');
    await input.press('Enter');
    await ready(page);
    resolve();
    await handled;
    await capture(page, out, 'switch-user');
    assert.equal(await page.locator('.user-github-link').getAttribute('href'), 'https://github.com/demo');
    assert.equal(await page.locator('.error-state').count(), 0);
    assert.deepEqual(calls, ['waiting', 'demo']);
    await page.goBack();
    await input.waitFor();
    await page.goForward();
    await ready(page);
    assert.deepEqual(calls, ['waiting', 'demo', 'demo']);
    return calls;
  } finally { resolve(); await close(); }
}

export async function largeText(browser: Browser, out: string, read: Reply) {
  const checks = [];
  for (const locale of ['ja-JP', 'en-US'] as const) {
    const {page, close} = await openGarden(browser, 'dist', { ...layouts[0], locale }, read);
    try {
      for (const view of ['landing', 'empty', 'rate', 'peak']) {
        const login = view === 'peak' ? longLogin : view;
        await page.goto(view === 'landing' ? origin : origin + '/u/' + login);
        if (view === 'landing') await page.locator('.landing').waitFor();
        else if (view === 'rate') await page.locator('.error-state').waitFor();
        else await ready(page);
        await page.addStyleTag({ content: 'html{font-size:200%!important}' });
        if (locale === 'en-US' && view === 'peak')
          assert.equal(await page.locator('.stat-card strong').nth(1).innerText(), '1 day');
        const name = 'zoom-' + locale + '-' + view;
        await capture(page, out, name);
        const overflows = await page.evaluate(() => [...document.querySelectorAll(
          '.stat-card, .stat-card > *, .share-row button, .appearance-controls button, .empty-callout, .state-card, .preview-stat'
        )].filter(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
          .map(el => [el.nodeName, el.className]));
        assert.deepEqual(overflows, [], name + ' component overflow ' + JSON.stringify(overflows));
        checks.push({name, accessibility: await inspect(page)});
      }
    } finally { await close(); }
  }
  return checks;
}
