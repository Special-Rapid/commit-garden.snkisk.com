import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, extname, join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export interface MediaEvidence {
  source: string;
  sha256: string;
  url: string;
  consumers: string[];
  dryRun: { at: string; url: string; mechanism: string; approved: boolean };
  remote: { at: string; url: string; status: number; contentType: string; cacheControl: string };
  switchedAt: string;
  keyApproval?: string;
}
export interface Manifest {
  version: 1;
  assets: MediaEvidence[];
  exceptions: { path: string; sha256: string; approval: string }[];
}
const inputs = ['src', 'public', 'static', 'index.html', 'suspended'];
const mediaExtension = /\.(?:png|jpe?g|gif|webp|svg|avif|ico|mp4|mov|webm|mp3|wav|ogg|flac)(?:[?#].*)?$/i;
const textExtension = /\.(?:tsx?|jsx?|mjs|cjs|css|html|json|txt|xml)$/i;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const validTime = (time: string) => typeof time === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(time) && Number.isFinite(Date.parse(time));
const normalized = (path: string) => typeof path === 'string' && path !== '' && !path.includes('\\') && !path.startsWith('/') && !path.split('/').some(part => part === '..' || part === '.' || part === '');
function signature(bytes: Buffer): boolean {
  const hex = bytes.subarray(0, 12).toString('hex');
  const start = bytes.subarray(0, 512).toString('utf8').trimStart();
  return hex.startsWith('89504e470d0a1a0a') || hex.startsWith('ffd8ff') || /^GIF8[79]a/.test(start)
    || (bytes.subarray(0, 4).toString() === 'RIFF' && /WEBP|WAVE/.test(bytes.subarray(8, 12).toString()))
    || bytes.subarray(4, 8).toString() === 'ftyp' || hex.startsWith('1a45dfa3')
    || /^(?:<\?xml[^>]*>\s*)?<svg\b/i.test(start) || /^(?:ID3|OggS|fLaC)/.test(start)
    || hex.startsWith('00000100') || hex.startsWith('00000200');
}
async function assertLocalParents(root: string, path: string) {
  const parents = relative(root, dirname(path));
  if (!parents) return;
  let parent = root;
  for (const segment of parents.split(sep)) {
    parent = join(parent, segment);
    if ((await lstat(parent)).isSymbolicLink()) throw new Error('SYMLINK_REJECTED');
  }
}
async function filesUnder(root: string, entry: string, required: boolean): Promise<string[]> {
  const path = join(root, entry);
  await assertLocalParents(root, path);
  let info;
  try { info = await lstat(path); } catch (error) {
    if (!required && isRecord(error) && error['code'] === 'ENOENT') return [];
    throw new Error('INPUT_MISSING');
  }
  if (info.isSymbolicLink()) throw new Error('SYMLINK_REJECTED');
  if (info.size > 100_000_000) throw new Error('INPUT_SCAN_LIMIT');
  if (info.isFile()) return [entry];
  if (!info.isDirectory()) throw new Error('INPUT_NOT_REGULAR');
  const paths: string[] = [];
  for (const child of (await readdir(path)).sort()) paths.push(...await filesUnder(root, join(entry, child), true));
  return paths;
}
const imageLinkRoles = new Set(['icon', 'apple-touch-icon', 'apple-touch-icon-precomposed', 'apple-touch-startup-image', 'mask-icon', 'image_src']);
function requiredGroup(match: RegExpMatchArray, index: number) {
  const value = match[index];
  if (value === undefined) throw new Error('Missing media reference group');
  return value;
}

function mediaReferences(text: string, isHtml: boolean) {
  const refs = new Set<string>();
  const decodedRefs = new Set<string>();
  let hasBase = false;
  let hasAmbiguousRole = false;
  function addMarkupRef(ref: string, decodesEntities: boolean) {
    refs.add(ref);
    if (decodesEntities) decodedRefs.add(ref);
  }
  function addSrcset(value: string, decodesEntities: boolean) {
    for (const candidate of value.split(',')) {
      const ref = candidate.trim().split(/\s+/)[0];
      if (ref) addMarkupRef(ref, decodesEntities);
    }
  }
  for (const match of text.matchAll(/https?:\/\/[^\s'"`<>)}]+/g)) {
    if (mediaExtension.test(match[0])) refs.add(match[0]);
  }
  for (const match of text.matchAll(/(?:['"`])([^'"`\s]+\.(?:png|jpe?g|gif|webp|svg|avif|ico|mp4|mov|webm|mp3|wav|ogg|flac)(?:[?#][^'"`\s]*)?)(?:['"`])/gi)) refs.add(requiredGroup(match, 1));
  for (const match of text.matchAll(/url\(\s*['"]?([^)'"\s]+)['"]?\s*\)/gi)) {
    const value = requiredGroup(match, 1);
    if (!value.startsWith('#')) refs.add(value);
  }
  for (const element of text.matchAll(/<(img|video|audio|source|link|base|input)(?=[\t\n\f\r />])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const tag = requiredGroup(element, 1).toLowerCase();
    if (!isHtml && tag === 'base') continue;
    const attributes = new Map<string, { value: string; decodesEntities: boolean }>();
    for (const attribute of requiredGroup(element, 2).matchAll(/\s+([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)')\s*\}|([^\s"'=<>\x60]+)))?/g)) {
      const name = requiredGroup(attribute, 1).toLowerCase();
      const expression = !isHtml ? attribute[4] ?? attribute[5] : undefined;
      const value = attribute[2] ?? attribute[3] ?? (isHtml ? attribute[6] : expression);
      if (!attributes.has(name)) attributes.set(name, {
        value: value?.trim() ?? '',
        decodesEntities: expression === undefined,
      });
    }
    if (tag === 'base') {
      hasBase ||= attributes.has('href');
      continue;
    }
    if (tag === 'link') {
      const href = attributes.get('href');
      const srcset = attributes.get('imagesrcset');
      const rel = attributes.get('rel');
      const as = attributes.get('as');
      const roles = (rel?.value ?? '').toLowerCase().split(/[\t\n\f\r ]+/);
      const isPreload = roles.includes('preload');
      const imagePreload = isPreload && as?.value.toLowerCase() === 'image';
      // Reject a role that the static scanner cannot classify after HTML decoding.
      const ambiguousRole = rel?.decodesEntities && rel.value.includes('&');
      const ambiguousPreload = isPreload && as?.decodesEntities && as.value.includes('&');
      if ((href?.value || srcset?.value) && (ambiguousRole || ambiguousPreload)) hasAmbiguousRole = true;
      if (href?.value && (imagePreload || roles.some(role => imageLinkRoles.has(role)))) addMarkupRef(href.value, href.decodesEntities);
      if (srcset?.value && imagePreload) addSrcset(srcset.value, srcset.decodesEntities);
      continue;
    }
    const src = attributes.get('src');
    if (tag === 'input') {
      const type = attributes.get('type');
      if (src?.value && type?.decodesEntities && type.value.includes('&')) hasAmbiguousRole = true;
      if (src?.value && type?.value.toLowerCase() === 'image') addMarkupRef(src.value, src.decodesEntities);
      continue;
    }
    const poster = attributes.get('poster');
    const srcset = attributes.get('srcset');
    if (src?.value) addMarkupRef(src.value, src.decodesEntities);
    if (poster?.value) addMarkupRef(poster.value, poster.decodesEntities);
    if (srcset?.value) addSrcset(srcset.value, srcset.decodesEntities);
  }
  return { refs, decodedRefs, hasBase, hasAmbiguousRole };
}

function hasRequiredCacheDirectives(header: unknown): boolean {
  if (typeof header !== 'string') return false;
  const parts = header.match(/(?:[^",]|"(?:[^"\\]|\\.)*")*(?:,|$)/g) ?? [];
  if (parts.join('') !== header) return false;
  const directives = new Map<string, string | null>();
  for (const part of parts) {
    const directive = part.replace(/,$/, '').trim();
    if (!directive) continue;
    const [name = '', ...value] = directive.split('=');
    const key = name.trim().toLowerCase();
    if (directives.has(key)) return false;
    directives.set(key, value.length ? value.join('=').trim() : null);
  }
  const oneYear = ['31536000', '"31536000"'];
  const age = directives.get('max-age');
  const sharedAge = directives.get('s-maxage');
  return directives.get('public') === null && directives.get('immutable') === null
    && typeof age === 'string' && oneYear.includes(age)
    && (sharedAge === undefined || (typeof sharedAge === 'string' && oneYear.includes(sharedAge)))
    && !['private', 'no-cache', 'no-store'].some(directive => directives.has(directive));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The CLI and tests share this boundary. Do not follow file references until
// the nested evidence fields have the types expected by the checks below.
function isManifest(input: unknown, failures: Set<string>): input is Manifest {
  if (!isRecord(input) || input['version'] !== 1 || !Array.isArray(input['assets']) || !Array.isArray(input['exceptions'])) {
    failures.add('MANIFEST_INVALID');
    return false;
  }
  for (const exception of input['exceptions']) {
    if (!isRecord(exception) || typeof exception['path'] !== 'string' ||
        typeof exception['sha256'] !== 'string' || typeof exception['approval'] !== 'string') failures.add('EXCEPTION_INVALID');
  }
  for (const item of input['assets']) {
    if (!isRecord(item) || typeof item['source'] !== 'string' || typeof item['url'] !== 'string' ||
        typeof item['switchedAt'] !== 'string' || typeof item['sha256'] !== 'string' ||
        ('keyApproval' in item && typeof item['keyApproval'] !== 'string') ||
        !Array.isArray(item['consumers']) || !item['consumers'].every((value: unknown) => typeof value === 'string')) {
      failures.add('ASSET_INVALID');
      continue;
    }
    const { dryRun, remote } = item;
    if (!isRecord(dryRun) || typeof dryRun['at'] !== 'string' || typeof dryRun['url'] !== 'string' ||
        typeof dryRun['approved'] !== 'boolean' || typeof dryRun['mechanism'] !== 'string') failures.add('UPLOADER_UNCONFIRMED');
    if (!isRecord(remote) || typeof remote['at'] !== 'string' || typeof remote['url'] !== 'string' ||
        typeof remote['status'] !== 'number' || typeof remote['contentType'] !== 'string' ||
        typeof remote['cacheControl'] !== 'string') failures.add('REMOTE_UNVERIFIED');
  }
  return failures.size === 0;
}

/** 非送信の照合。manifestは保存証跡であり、remoteへ再検証を行うものではない。 */
export async function verifyMedia(rootPath: string, manifest: unknown, output?: string, builtAt?: string): Promise<string[]> {
  const failures = new Set<string>();
  if (!isManifest(manifest, failures)) return [...failures].sort();
  const root = await realpath(rootPath);
  const fail = (code: string) => failures.add(code);
  const mappings = new Map<string, MediaEvidence>();
  const originals: Buffer[] = [];
  const exceptions = new Map<string, string>();
  for (const exception of manifest.exceptions) {
    if (!exception || !normalized(exception.path) || !/^[a-f0-9]{64}$/.test(exception.sha256) || !exception.approval?.trim() || exceptions.has(exception.path)) { fail('EXCEPTION_INVALID'); continue; }
    exceptions.set(exception.path, exception.sha256);
    if (manifest.assets.some(asset => asset?.sha256 === exception.sha256)) fail('EXCEPTION_CONFLICT');
  }
  for (const asset of manifest.assets) {
    if (!asset || typeof asset.url !== 'string' || !Array.isArray(asset.consumers) || !asset.consumers.length || asset.consumers.some(path => !normalized(path)) || !/^[a-f0-9]{64}$/.test(asset.sha256)) { fail('ASSET_INVALID'); continue; }
    let url: URL;
    try { url = new URL(asset.url); } catch { fail('DESTINATION_INVALID'); continue; }
    const key = url.pathname.split('/').pop() ?? '';
    if (url.origin !== 'https://images.snkisk.com' || url.username || url.password || url.search || url.hash || !/^\/commit-garden\.snkisk\.com\/images\/[^/]+$/.test(url.pathname)
      || !(key.startsWith(`${asset.sha256}.`) || asset.keyApproval?.trim()) || !mediaExtension.test(key)) fail('DESTINATION_INVALID');
    if (mappings.has(asset.url)) fail('DUPLICATE_MAPPING');
    mappings.set(asset.url, asset);
    if (asset.dryRun?.approved !== true || asset.dryRun.mechanism !== 'api.snkisk.com/assets:publish' || asset.dryRun.url !== asset.url) fail('UPLOADER_UNCONFIRMED');
    const expectedMime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
    if (!expectedMime[extname(key).toLowerCase()] || asset.remote?.url !== asset.url || asset.remote.status !== 200 || asset.remote.contentType !== expectedMime[extname(key).toLowerCase()]
      || !hasRequiredCacheDirectives(asset.remote.cacheControl)) fail('REMOTE_UNVERIFIED');
    const times = [asset.dryRun.at, asset.remote.at, asset.switchedAt] as const;
    if (times.some(time => !validTime(time)) || Date.parse(times[0]) > Date.parse(times[1]) || Date.parse(times[1]) > Date.parse(times[2])) fail('ORDER_INVALID');
    if (output && (!builtAt || !validTime(builtAt) || Date.parse(asset.switchedAt) > Date.parse(builtAt))) fail('BUILD_ORDER_INVALID');
    try {
      // 原本はserved inputから外す。各祖先のsymlinkも拒否する。
      if (typeof asset.source !== 'string' || !asset.source) throw new Error();
      const source = resolve(root, asset.source);
      const sourceRelative = relative(root, source);
      if (inputs.some(input => sourceRelative === input || sourceRelative.startsWith(`${input}/`)) || sourceRelative.startsWith('dist/')) throw new Error();
      let ancestor = source;
      while (true) {
        if ((await lstat(ancestor)).isSymbolicLink()) throw new Error();
        const parent = resolve(ancestor, '..');
        if (parent === ancestor) break;
        ancestor = parent;
      }
      const sourceInfo = await lstat(source);
      if (!sourceInfo.isFile() || !sourceInfo.size || sourceInfo.size > 99_000_000) throw new Error();
      const bytes = await readFile(source);
      if (!bytes.length || bytes.length > 99_000_000 || digest(bytes) !== asset.sha256 || !signature(bytes)) throw new Error();
      originals.push(bytes);
    } catch { fail('ORIGINAL_UNVERIFIED'); }
  }
  let inputFiles: string[];
  try { inputFiles = (await Promise.all(inputs.map(entry => filesUnder(root, entry, entry === 'src' || entry === 'index.html')))).flat(); } catch { return [...failures, 'INPUT_SCAN_FAILED']; }
  const seenExceptions = new Set<string>();
  const seenConsumers = new Set<string>();
  let outputFiles: string[] = [];
  async function exceptionReference(ref: string, consumer: string, isOutput: boolean): Promise<boolean> {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) return false;
    let decoded: string;
    try { decoded = decodeURIComponent(ref.split(/[?#]/)[0] ?? ''); } catch { return false; }
    if (!decoded || decoded.includes('\\') || decoded.includes('\0')) return false;
    const candidates = decoded.startsWith('/')
      ? (isOutput ? (output ? [join(root, output, decoded.slice(1))] : []) : ['public', 'static', 'suspended'].map(entry => join(root, entry, decoded.slice(1))))
      : [resolve(root, dirname(consumer), decoded)];
    for (const candidate of candidates) {
      const path = relative(root, candidate);
      if (!normalized(path) || !(isOutput ? outputFiles : inputFiles).includes(path) || !mediaExtension.test(path)) continue;
      const hash = digest(await readFile(candidate));
      if (isOutput ? [...seenExceptions].some(source => exceptions.get(source) === hash) : exceptions.get(path) === hash) return true;
    }
    return false;
  }
  function hasOriginalCopy(bytes: Buffer, text = bytes.toString('utf8')): boolean {
    return originals.some(original => bytes.includes(original)
      || text.includes(original.toString('base64')) || text.includes(original.toString('hex')));
  }
  async function scan(path: string, isOutput: boolean) {
    const bytes = await readFile(join(root, path));
    const text = bytes.toString('utf8');
    if (isOutput && mediaExtension.test(path) && [...seenExceptions].some(source => exceptions.get(source) === digest(bytes))) return;
    if (!isOutput && exceptions.has(path)) {
      if (exceptions.get(path) !== digest(bytes)) fail('EXCEPTION_DRIFT');
      seenExceptions.add(path);
      return;
    }
    if (mediaExtension.test(path) || signature(bytes)) fail(isOutput ? 'OUTPUT_LOCAL_MEDIA' : 'INPUT_LOCAL_MEDIA');
    if (hasOriginalCopy(bytes, text)) fail(isOutput ? 'OUTPUT_ORIGINAL_COPY' : 'INPUT_ORIGINAL_COPY');
    if (textExtension.test(extname(path))) {
      if (/data:(?:image|audio|video)\//i.test(text) || /<svg\b/i.test(text)) fail(isOutput ? 'OUTPUT_EMBEDDED_MEDIA' : 'INPUT_EMBEDDED_MEDIA');
      const isHtml = extname(path).toLowerCase() === '.html';
      const { refs, decodedRefs, hasBase, hasAmbiguousRole } = mediaReferences(text, isHtml);
      const unclassified = isOutput ? 'OUTPUT_REFERENCE_UNCLASSIFIED' : 'INPUT_REFERENCE_UNCLASSIFIED';
      if (hasAmbiguousRole) fail(unclassified);
      for (const ref of refs) {
        if ((isHtml || decodedRefs.has(ref)) && ref.split(/[?#]/, 1)[0]?.includes('&')) {
          // Compare only paths whose bytes do not depend on attribute decoding.
          fail(unclassified);
          continue;
        }
        const mapped = mappings.get(ref);
        if (!mapped) {
          // A base URL changes which asset a relative or root-relative reference loads.
          if (hasBase || !await exceptionReference(ref, path, isOutput)) fail(unclassified);
        } else if (!isOutput) {
          if (!mapped.consumers.includes(path)) fail('CONSUMER_UNDECLARED');
          seenConsumers.add(`${ref}\n${path}`);
        }
      }
    }
  }
  for (const path of inputFiles) await scan(path, false);
  try {
    const git = {
      cwd: root,
      stdio: 'pipe' as const,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1' },
    };
    const tracked = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z'], { ...git, encoding: 'utf8', maxBuffer: 8_000_000 }).split('\0').filter(Boolean);
    for (const path of tracked) {
      if (!normalized(path)) throw new Error('INDEX_PATH_INVALID');
      const fullPath = join(root, path);
      await assertLocalParents(root, fullPath);
      const info = await lstat(fullPath);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      if (info.size > 100_000_000) { fail('INDEX_SCAN_LIMIT'); continue; }
      if (hasOriginalCopy(await readFile(fullPath))) fail('ORIGINAL_TRACKED');
    }
    // The index can contain different bytes from the working tree.
    for (const line of execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--stage', '-z'], { ...git, encoding: 'utf8', maxBuffer: 8_000_000 }).split('\0').filter(Boolean)) {
      const oid = line.split(' ')[1];
      if (!oid || !/^[a-f0-9]{40,64}$/.test(oid)) { fail('INDEX_SCAN_FAILED'); continue; }
      const bytes = execFileSync('git', ['cat-file', 'blob', oid], { ...git, maxBuffer: 100_000_000 });
      if (hasOriginalCopy(bytes)) fail('ORIGINAL_STAGED');
    }
  } catch { fail('INDEX_SCAN_FAILED'); }
  for (const path of exceptions.keys()) if (!seenExceptions.has(path)) fail('EXCEPTION_MISSING');
  for (const asset of mappings.values()) for (const consumer of asset.consumers) if (!seenConsumers.has(`${asset.url}\n${consumer}`)) fail('CONSUMER_MISSING');
  if (output) {
    if (!builtAt || !validTime(builtAt)) fail('BUILD_ORDER_INVALID');
    if (!normalized(output) || inputs.some(input => output === input || output.startsWith(`${input}/`))) fail('OUTPUT_INVALID');
    else try {
      outputFiles = await filesUnder(root, output, true);
      if (!outputFiles.length) fail('OUTPUT_EMPTY');
      for (const path of outputFiles) await scan(path, true);
    } catch { fail('OUTPUT_SCAN_FAILED'); }
  }
  return [...failures].sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (![1, 3].includes(args.length) || !args[0]) throw new Error();
    const manifest: unknown = JSON.parse(await readFile(args[0], 'utf8'));
    const failures = await verifyMedia(process.cwd(), manifest, args[1], args[2]);
    console.log(JSON.stringify({ phase: args[1] ? 'delivery' : 'inputs', status: failures.length ? 'BLOCKED' : 'PASS', failures, remoteReverified: false }));
    process.exitCode = failures.length ? 1 : 0;
  } catch {
    console.error('MEDIA_VERIFICATION_FAILED: manifestと入力を確認してください。');
    process.exitCode = 1;
  }
}
