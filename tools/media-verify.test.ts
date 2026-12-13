import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyMedia, type Manifest } from './media-verify.ts';

const png = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');
const sha = createHash('sha256').update(png).digest('hex');
const url = `https://images.snkisk.com/commit-garden.snkisk.com/images/${sha}.png`;
type FixtureManifest = Omit<Manifest, 'assets'> & { assets: [Manifest['assets'][number]] };
async function fixture(run: (root: string, manifest: FixtureManifest) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'garden-media-'));
  try {
    await mkdir(join(root, 'src'));
    await mkdir(join(root, 'originals'));
    await mkdir(join(root, 'dist'));
    await writeFile(join(root, 'originals/p.png'), png);
    await writeFile(join(root, 'index.html'), '<html></html>');
    await writeFile(join(root, 'src/image.ts'), `export const image = '${url}';`);
    await writeFile(join(root, 'dist/index.html'), `<img src="${url}">`);
    execFileSync('git', ['init', '-q'], { cwd: root });
    const manifest: FixtureManifest = { version: 1, exceptions: [], assets: [{
      source: 'originals/p.png', sha256: sha, url, consumers: ['src/image.ts'],
      dryRun: { at: '2026-10-10T00:00:00Z', url, mechanism: 'api.snkisk.com/assets:publish', approved: true },
      remote: { at: '2026-10-10T01:00:00Z', url, status: 200, contentType: 'image/png', cacheControl: 'public, max-age=31536000, immutable' },
      switchedAt: '2026-10-10T02:00:00Z',
    }] };
    await run(root, manifest);
  } finally { await rm(root, { recursive: true, force: true }); }
}
test('証跡とconsumerと原本が一致した入力・出力を照合する', async () => fixture(async (root, manifest) => {
  assert.deepEqual(await verifyMedia(root, manifest), []);
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
}));
test('served directoryのplaceholderと拡張子を変えた素材を拒否する', async () => fixture(async (root, manifest) => {
  await mkdir(join(root, 'public'));
  await writeFile(join(root, 'public/placeholder.bin'), png);
  const failures = await verifyMedia(root, manifest);
  assert.ok(failures.includes('INPUT_LOCAL_MEDIA'));
  assert.ok(failures.includes('INPUT_ORIGINAL_COPY'));
}));
test('原本のbase64とhexの埋込みをclean outputで拒否する', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'dist/bundle.js'), `const a='${png.toString('base64')}'; const b='${png.toString('hex')}';`);
  assert.ok((await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z')).includes('OUTPUT_ORIGINAL_COPY'));
}));
test('未分類URL・相対参照・data URI・inline SVGを拒否する', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'src/bad.ts'), `const a='/assets/a.png'; const b='https://example.com/a.png'; const c='data:image/png;base64,AA=='; const d='<svg></svg>';`);
  const failures = await verifyMedia(root, manifest);
  assert.ok(failures.includes('INPUT_REFERENCE_UNCLASSIFIED'));
  assert.ok(failures.includes('INPUT_EMBEDDED_MEDIA'));
}));
test('未登録upload mechanism・未確認remote・順序逆転を拒否する', async () => fixture(async (root, manifest) => {
  manifest.assets[0].dryRun.approved = false;
  manifest.assets[0].remote.status = 403;
  manifest.assets[0].switchedAt = '2026-10-09T00:00:00Z';
  const failures = await verifyMedia(root, manifest);
  assert.ok(failures.includes('UPLOADER_UNCONFIRMED'));
  assert.ok(failures.includes('REMOTE_UNVERIFIED'));
  assert.ok(failures.includes('ORDER_INVALID'));
}));
test('digest・destination・consumer・build時刻の不一致を拒否する', async () => fixture(async (root, manifest) => {
  manifest.assets[0].sha256 = '0'.repeat(64);
  manifest.assets[0].consumers = ['src/other.ts'];
  const failures = await verifyMedia(root, manifest, 'dist', '2026-10-09T00:00:00Z');
  for (const code of ['ORIGINAL_UNVERIFIED', 'DESTINATION_INVALID', 'CONSUMER_UNDECLARED', 'CONSUMER_MISSING', 'BUILD_ORDER_INVALID']) assert.ok(failures.includes(code), code);
}));
test('証跡なしmanifest・原本なし・入力欠落をPASSにしない', async () => fixture(async (root, manifest) => {
  assert.ok((await verifyMedia(root, { version: 1, assets: [], exceptions: [] })).includes('INPUT_REFERENCE_UNCLASSIFIED'));
  await rm(join(root, 'originals/p.png'));
  assert.ok((await verifyMedia(root, manifest)).includes('ORIGINAL_UNVERIFIED'));
  await rm(join(root, 'src'), { recursive: true });
  assert.ok((await verifyMedia(root, manifest)).includes('INPUT_SCAN_FAILED'));
}));
test('例外は明示承認とdigestを必要とし、変更・削除を拒否する', async () => fixture(async (root, manifest) => {
  await mkdir(join(root, 'public'));
  const icon = Buffer.concat([png, Buffer.from('fixture icon')]);
  await writeFile(join(root, 'public/icon.png'), icon);
  manifest.exceptions = [{ path: 'public/icon.png', sha256: createHash('sha256').update(icon).digest('hex'), approval: 'fixture approval' }];
  await writeFile(join(root, 'index.html'), '<link rel="icon" href="/icon.png">');
  assert.deepEqual(await verifyMedia(root, manifest), []);
  await writeFile(join(root, 'dist/icon.png'), icon);
  await writeFile(join(root, 'dist/index.html'), '<img src="/icon.png"><img src="./icon.png">');
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
  await writeFile(join(root, 'dist/icon.png'), Buffer.concat([icon, Buffer.from('drift')]));
  assert.ok((await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z')).includes('OUTPUT_LOCAL_MEDIA'));
  await writeFile(join(root, 'public/icon.png'), 'changed');
  assert.ok((await verifyMedia(root, manifest)).includes('EXCEPTION_DRIFT'));
  await rm(join(root, 'public/icon.png'));
  assert.ok((await verifyMedia(root, manifest)).includes('EXCEPTION_MISSING'));
}));
test('例外参照は存在する承認済みbytesだけに限定する', async () => fixture(async (root, manifest) => {
  const icon = Buffer.concat([png, Buffer.from('icon')]);
  await mkdir(join(root, 'public'));
  await writeFile(join(root, 'public/icon.png'), icon);
  manifest.exceptions = [{ path: 'public/icon.png', sha256: createHash('sha256').update(icon).digest('hex'), approval: 'fixture approval' }];
  for (const ref of ['/missing.png', '/../../originals/p.png', '//evil.example/icon.png', 'https://evil.example/icon.png']) {
    await writeFile(join(root, 'index.html'), `<img src="${ref}">`);
    assert.ok((await verifyMedia(root, manifest)).includes('INPUT_REFERENCE_UNCLASSIFIED'), ref);
  }
}));
test('文字列falseをdry-run承認として扱わない', async () => fixture(async (root, manifest) => {
  const asset = manifest.assets[0];
  const input = { ...manifest, assets: [{ ...asset, dryRun: { ...asset.dryRun, approved: 'false' } }] };
  assert.ok((await verifyMedia(root, input)).includes('UPLOADER_UNCONFIRMED'));
}));
test('未対応MIMEのURLとcontentType欠落をPASSにしない', async () => fixture(async (root, manifest) => {
  const avif = url.replace(/\.png$/, '.avif');
  manifest.assets[0].url = avif;
  manifest.assets[0].dryRun.url = avif;
  manifest.assets[0].remote.url = avif;
  const asset = manifest.assets[0];
  const input = { ...manifest, assets: [{ ...asset, remote: { ...asset.remote, contentType: undefined } }] };
  await writeFile(join(root, 'src/image.ts'), `export const image = '${avif}';`);
  assert.ok((await verifyMedia(root, input)).includes('REMOTE_UNVERIFIED'));
}));
test('mediaタグの全属性とsrcset候補を確認する', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'dist/index.html'), `<video poster="/unclassified" src="${url}"></video>`);
  assert.ok((await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z')).includes('OUTPUT_REFERENCE_UNCLASSIFIED'));
  await writeFile(join(root, 'dist/index.html'), `<img srcset="${url} 1x, /unclassified 2x">`);
  assert.ok((await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z')).includes('OUTPUT_REFERENCE_UNCLASSIFIED'));
}));
test('checks unquoted HTML and multiline srcset references', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'index.html'), '<img src=/unclassified>');
  assert.ok((await verifyMedia(root, manifest)).includes('INPUT_REFERENCE_UNCLASSIFIED'));

  await writeFile(join(root, 'index.html'), '<html></html>');
  await writeFile(join(root, 'dist/index.html'), '<img srcset="' + url + ' 1x,\n /unclassified 2x">');
  assert.ok((await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z')).includes('OUTPUT_REFERENCE_UNCLASSIFIED'));
}));
test('matches exact attribute names and preserves static JSX handling', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'src/example.tsx'), '<img src={image} />');
  await writeFile(join(root, 'dist/index.html'), '<img data-src="/metadata" alt="a > b" src=' + url + '>');
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
}));
test('checks JSX string literals used as media sources', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'src/example.tsx'), '<img src={ "/unclassified" } />');
  assert.ok((await verifyMedia(root, manifest)).includes('INPUT_REFERENCE_UNCLASSIFIED'));
}));
test('requires exact cache directives and accepts valid quoted age', async () => fixture(async (root, manifest) => {
  const remote = manifest.assets[0].remote;
  remote.cacheControl = 'not-public, s-max-age=31536000, not-immutable';
  assert.ok((await verifyMedia(root, manifest)).includes('REMOTE_UNVERIFIED'));
  remote.cacheControl = 'extras="x, public, max-age=31536000, immutable, y"';
  assert.ok((await verifyMedia(root, manifest)).includes('REMOTE_UNVERIFIED'));
  remote.cacheControl = 'public=, max-age=31536000, immutable=';
  assert.ok((await verifyMedia(root, manifest)).includes('REMOTE_UNVERIFIED'));
  remote.cacheControl = 'public, max-age=31536000, immutable, no-store';
  assert.ok((await verifyMedia(root, manifest)).includes('REMOTE_UNVERIFIED'));
  remote.cacheControl = 'public, max-age=31536000, immutable, s-maxage=0';
  assert.ok((await verifyMedia(root, manifest)).includes('REMOTE_UNVERIFIED'));
  remote.cacheControl = 'PUBLIC, max-age="31536000", immutable, extras="x,y"';
  assert.deepEqual(await verifyMedia(root, manifest), []);
}));
test('rejects an index path with a symlinked working tree parent', async () => fixture(async (root, manifest) => {
  const trackedDir = join(root, 'tracked');
  await mkdir(trackedDir);
  await writeFile(join(trackedDir, 'sample.txt'), 'ordinary tracked file');
  execFileSync('git', ['add', 'tracked/sample.txt'], { cwd: root });
  await rm(trackedDir, { recursive: true });
  await writeFile(join(root, 'originals/sample.txt'), 'another ordinary file');
  await symlink(join(root, 'originals'), trackedDir);
  assert.ok((await verifyMedia(root, manifest)).includes('INDEX_SCAN_FAILED'));
}));
test('checks staged encodings even when working tree content differs', async () => fixture(async (root, manifest) => {
  const path = join(root, 'src/staged.ts');
  for (const encoding of ['base64', 'hex'] as const) {
    await writeFile(path, "export const original = '" + png.toString(encoding) + "';");
    execFileSync('git', ['add', 'src/staged.ts'], { cwd: root });
    await writeFile(path, 'export const original = null;');
    const failures = await verifyMedia(root, manifest);
    assert.ok(failures.includes('ORIGINAL_STAGED'), encoding);
    assert.ok(!failures.includes('ORIGINAL_TRACKED'), encoding);
  }
}));
test('blocks when an index blob is missing from the local repository', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'tracked.txt'), 'ordinary tracked file');
  const missing = execFileSync('git', ['hash-object', '--stdin'], {
    cwd: root, input: 'a file that was not stored', encoding: 'utf8',
  }).trim();
  execFileSync('git', ['update-index', '--add', '--cacheinfo', '100644,' + missing + ',tracked.txt'], { cwd: root });
  assert.ok((await verifyMedia(root, manifest)).includes('INDEX_SCAN_FAILED'));
}));
test('checks image links by role without depending on a URL extension', async () => fixture(async (root, manifest) => {
  const links = '<link href="/appearance" rel="shortcut ICON"><link rel="canonical" href="/garden">';
  await writeFile(join(root, 'index.html'), links);
  await writeFile(join(root, 'dist/index.html'), links);
  assert.deepEqual(await verifyMedia(root, manifest), ['INPUT_REFERENCE_UNCLASSIFIED']);
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), [
    'INPUT_REFERENCE_UNCLASSIFIED', 'OUTPUT_REFERENCE_UNCLASSIFIED',
  ]);
  const preload = '<link rel="preload" as="image" imagesrcset="/appearance 1x">';
  await writeFile(join(root, 'index.html'), preload);
  assert.deepEqual(await verifyMedia(root, manifest), ['INPUT_REFERENCE_UNCLASSIFIED']);
}));
test('checks image submit controls and skips non-image input sources', async () => fixture(async (root, manifest) => {
  const button = '<input src="/submit-artwork" type="IMAGE">';
  const field = '<input type="text" src="/unused">';
  for (const path of ['index.html', 'dist/index.html']) {
    await writeFile(join(root, path), field);
  }
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
  for (const path of ['index.html', 'dist/index.html']) {
    await writeFile(join(root, path), button);
  }
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), [
    'INPUT_REFERENCE_UNCLASSIFIED', 'OUTPUT_REFERENCE_UNCLASSIFIED',
  ]);
}));
test('checks an image link written directly in JSX', async () => fixture(async (root, manifest) => {
  await writeFile(join(root, 'src/icon.tsx'), 'export const icon = <link rel={"icon"} href="/appearance" />;');
  assert.deepEqual(await verifyMedia(root, manifest), ['INPUT_REFERENCE_UNCLASSIFIED']);
}));
test('does not approve a markup URL whose path needs HTML decoding', async () => fixture(async (root, manifest) => {
  const encoded = url.replace('.png', '.sample&amp;detail.png');
  const asset = manifest.assets[0];
  asset.url = asset.dryRun.url = asset.remote.url = encoded;
  asset.consumers = ['index.html'];
  await writeFile(join(root, 'src/image.ts'), '');
  for (const path of ['index.html', 'dist/index.html']) {
    await writeFile(join(root, path), '<img src="' + encoded + '">');
  }
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), [
    'CONSUMER_MISSING', 'INPUT_REFERENCE_UNCLASSIFIED', 'OUTPUT_REFERENCE_UNCLASSIFIED',
  ]);
}));
test('preserves verified literal JSX expression paths', async () => fixture(async (root, manifest) => {
  const literal = url.replace('.png', '.sample&amp;detail.png');
  const asset = manifest.assets[0];
  asset.url = asset.dryRun.url = asset.remote.url = literal;
  asset.consumers = ['src/icon.tsx'];
  await writeFile(join(root, 'src/image.ts'), '');
  await writeFile(join(root, 'src/icon.tsx'), 'export const icon = <link rel={"icon"} href={"' + literal + '"} />;');
  await writeFile(join(root, 'dist/index.html'), '<html></html>');
  await writeFile(join(root, 'dist/icon.js'), 'export const image = "' + literal + '";');
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
}));
test('blocks local exceptions in HTML with a base URL', async () => fixture(async (root, manifest) => {
  const icon = Buffer.concat([png, Buffer.from('fixture icon')]);
  await mkdir(join(root, 'public'));
  await writeFile(join(root, 'public/icon.png'), icon);
  await writeFile(join(root, 'dist/icon.png'), icon);
  manifest.exceptions = [{ path: 'public/icon.png', sha256: createHash('sha256').update(icon).digest('hex'), approval: 'fixture approval' }];
  const iconLink = '<link rel="icon" href="/icon.png?v=1&amp;theme=dark">';
  for (const path of ['index.html', 'dist/index.html']) {
    await writeFile(join(root, path), '<base target="_self">' + iconLink);
  }
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
  for (const path of ['index.html', 'dist/index.html']) {
    await writeFile(join(root, path), iconLink + '<BASE HREF="/garden/">');
  }
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), [
    'INPUT_REFERENCE_UNCLASSIFIED', 'OUTPUT_REFERENCE_UNCLASSIFIED',
  ]);
}));
test('preserves verified absolute media and ignores navigation links in HTML with a base URL', async () => fixture(async (root, manifest) => {
  const page = '<base href="/garden/"><link rel="canonical" href="/welcome">'
    + '<link href="/help" rel="alternate"><link href="' + url + '" rel="icon">';
  manifest.assets[0].consumers.push('index.html');
  await writeFile(join(root, 'index.html'), page);
  await writeFile(join(root, 'dist/index.html'), page);
  assert.deepEqual(await verifyMedia(root, manifest, 'dist', '2026-10-10T03:00:00Z'), []);
}));
test('同じbytesを例外とruntime原本に二重分類できない', async () => fixture(async (root, manifest) => {
  await mkdir(join(root, 'public'));
  await writeFile(join(root, 'public/icon.png'), png);
  manifest.exceptions = [{ path: 'public/icon.png', sha256: sha, approval: 'fixture approval' }];
  assert.ok((await verifyMedia(root, manifest)).includes('EXCEPTION_CONFLICT'));
}));
test('symlinkで入力走査を回避できない', async () => fixture(async (root, manifest) => {
  await symlink(join(root, 'originals'), join(root, 'public'));
  assert.ok((await verifyMedia(root, manifest)).includes('INPUT_SCAN_FAILED'));
}));
test('tracked原本とworking treeを書き換えたstaged原本を拒否する', async () => fixture(async (root, manifest) => {
  execFileSync('git', ['add', 'originals/p.png'], { cwd: root });
  let failures = await verifyMedia(root, manifest);
  assert.ok(failures.includes('ORIGINAL_TRACKED'));
  assert.ok(failures.includes('ORIGINAL_STAGED'));
  await writeFile(join(root, 'originals/p.png'), 'changed');
  await writeFile(join(root, 'originals/copy.png'), png);
  manifest.assets[0].source = 'originals/copy.png';
  failures = await verifyMedia(root, manifest);
  assert.ok(!failures.includes('ORIGINAL_TRACKED'));
  assert.ok(failures.includes('ORIGINAL_STAGED'));
}));
test('reject malformed evidence fields before accessing local files', async () => fixture(async (root, manifest) => {
  const asset = manifest.assets[0];
  const invalid = [
    [{ ...manifest, assets: [{ ...asset, source: 7 }] }, 'ASSET_INVALID'],
    [{ ...manifest, assets: [{ ...asset, keyApproval: 1 }] }, 'ASSET_INVALID'],
    [{ ...manifest, assets: [{ ...asset, dryRun: null }] }, 'UPLOADER_UNCONFIRMED'],
    [{ ...manifest, assets: [{ ...asset, remote: { ...asset.remote, at: [] } }] }, 'REMOTE_UNVERIFIED'],
    [{ ...manifest, exceptions: [{ path: 'public/icon.png', sha256: '1'.repeat(64), approval: {} }] }, 'EXCEPTION_INVALID'],
    [null, 'MANIFEST_INVALID'],
  ] as const;
  for (const [input, expected] of invalid) {
    assert.ok((await verifyMedia(root, input)).includes(expected));
  }
}));
