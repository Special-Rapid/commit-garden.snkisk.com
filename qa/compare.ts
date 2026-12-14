import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { capture, layouts, openGarden, origin, ready, type Layout, type Reply } from './browser.ts';

async function canvasPair(browser: Browser, folder: string, layout: Layout, reply: Reply, out: string, name: string) {
  const { page, close, textures, calls } = await openGarden(browser, folder, layout, reply);
  try {
    await page.goto(origin + '/u/demo');
    await ready(page);
    assert.equal(textures.size, 4);
    assert.deepEqual(calls, ['demo']);
    const slider = page.getByRole('slider');
    const canvas = page.locator('canvas.garden-scene');
    await slider.focus();
    const last = await slider.getAttribute('aria-valuetext');
    assert.equal(last, '2026-01-02, 15');
    await capture(page, out, name);
    const final = await canvas.screenshot();
    await slider.press('Home');
    await page.locator('[aria-valuenow="0"]').waitFor();
    assert.equal(await slider.getAttribute('aria-valuetext'), '2025-01-03, 0');
    const first = await canvas.screenshot();
    await slider.press('ArrowRight');
    assert.equal(await slider.getAttribute('aria-valuenow'), '1');
    await slider.press('ArrowLeft');
    assert.equal(await slider.getAttribute('aria-valuenow'), '0');
    await slider.press('End');
    await page.locator('[aria-valuenow="364"]').waitFor();
    assert.equal(await slider.getAttribute('aria-valuetext'), last);
    assert.ok((await canvas.screenshot()).equals(final), 'The final mark did not return');
    await writeFile(join(out, name + '-first.png'), first);
    await writeFile(join(out, name + '-last.png'), final);
    return { first, final };
  } finally { await close(); }
}

function marker(first: Buffer, last: Buffer) {
  const a = PNG.sync.read(first), b = PNG.sync.read(last);
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  const { width, height } = a;
  let left = 0, right = 0, outside = 0;
  const extent = Math.max(32, Math.ceil(width / 40) + 6);
  for (let i = 0; i < width * height; i++) {
    const index = i * 4;
    if (a.data.readUInt32BE(index) === b.data.readUInt32BE(index)) continue;
    const x = i % width;
    if (x <= 0 || x >= width - 1) outside++;
    else if (x < extent) left++;
    else if (x >= width - extent) right++;
    else outside++;
  }
  return { width, height, left, right, outside };
}

export async function compare(browser: Browser, base: string, reply: Reply, out: string) {
  const changes = [];
  for (const layout of layouts) {
    const id = 'garden-' + layout.width;
    const before = await canvasPair(browser, base, layout, reply, out, id + '-base');
    const after = await canvasPair(browser, 'dist', layout, reply, out, id + '-head');
    const old = marker(before.first, before.final);
    const selected = marker(after.first, after.final);
    assert.ok(selected.left > 40 && selected.right > 40 && selected.outside === 0, JSON.stringify(selected));
    const a = PNG.sync.read(before.final), b = PNG.sync.read(after.final);
    assert.deepEqual([a.width, a.height], [b.width, b.height]);
    const diff = new PNG({ width: a.width, height: a.height });
    const pixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, {threshold: 0, includeAA: true});
    await writeFile(join(out, id + '-diff.png'), PNG.sync.write(diff));
    changes.push({ layout, old, selected, pixels, fraction: pixels / (a.width * a.height) });
  }
  return changes;
}
