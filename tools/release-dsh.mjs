#!/usr/bin/env node
/**
 * Publish the DSH plugin package to GitHub Releases for plugin-market sync.
 *
 * Usage:
 *   npm run release:dsh                # build, pack, create/verify v<version> release, upload tarball
 *   node tools/release-dsh.mjs --dry-run
 *
 * The release version comes from dsh-termlens/package.json and must match the
 * root package and extension manifest versions. The asset is named
 * termlens-dsh-<version>.tgz and is what awesome-dsh-plugin's `tarball:` field
 * should point at.
 *
 * Token: GITHUB_TOKEN if set, otherwise the git credential manager's GitHub
 * credential (git credential fill). The token is kept in memory only.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targetArg = args.find((arg) => arg.startsWith('--target='));
const outArg = args.find((arg) => arg.startsWith('--out='));
const REPO = 'DGAbbb/termlens';
const API = 'https://api.github.com';
const UPLOAD_API = 'https://uploads.github.com';

function fail(message) {
  throw new Error(message);
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), 'utf8').replace(/^\uFEFF/, ''));
}

function run(cmd, cmdArgs, options = {}) {
  return execFileSync(cmd, cmdArgs, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    ...options
  });
}

function git(...gitArgs) {
  return run('git', gitArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function findNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

let tokenCache = '';
function getToken() {
  if (tokenCache) return tokenCache;
  if (process.env.GITHUB_TOKEN) {
    tokenCache = process.env.GITHUB_TOKEN;
    return tokenCache;
  }
  const out = execFileSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8'
  });
  const password = out.split(/\r?\n/).find((line) => line.startsWith('password='))?.slice('password='.length) || '';
  if (!password) fail('No GitHub credential. Set GITHUB_TOKEN or sign in through the git credential manager.');
  tokenCache = password;
  return tokenCache;
}

async function api(url, init = {}) {
  const headers = {
    authorization: `Bearer ${getToken()}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'termlens-release',
    ...(init.headers || {})
  };
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function apiError(step, response) {
  const detail = response.data && typeof response.data === 'object'
    ? response.data.message || JSON.stringify(response.data)
    : String(response.data);
  fail(`${step} failed with HTTP ${response.status}: ${detail}`);
}

async function tagCommit(tag) {
  const ref = await api(`${API}/repos/${REPO}/git/ref/tags/${encodeURIComponent(tag)}`);
  if (ref.status === 404) return null;
  if (ref.status !== 200) apiError(`read tag ${tag}`, ref);
  if (ref.data.object.type === 'tag') {
    const tagObject = await api(`${API}/repos/${REPO}/git/tags/${ref.data.object.sha}`);
    if (tagObject.status !== 200) apiError(`dereference tag ${tag}`, tagObject);
    return tagObject.data.object.sha;
  }
  return ref.data.object.sha;
}

async function ensureRelease(tag, target, version) {
  let release = await api(`${API}/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
  if (release.status === 404) {
    const body = process.env.RELEASE_BODY
      || `TermLens DSH ${tag}\n\nGitHub Release for the DSH plugin package, used by the plugin market for version detection and installation.`;
    const created = await api(`${API}/repos/${REPO}/releases`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tag_name: tag,
        target_commitish: target,
        name: `TermLens DSH ${tag}`,
        body,
        draft: false,
        prerelease: false
      })
    });
    if (created.status !== 201) apiError('create release', created);
    return created.data;
  }
  if (release.status !== 200) apiError(`read release ${tag}`, release);
  const existingTagCommit = await tagCommit(tag);
  if (existingTagCommit !== target) {
    fail(`Existing tag ${tag} points to ${existingTagCommit || '(unknown)'}, but HEAD/target is ${target}. Bump the version before releasing more changes.`);
  }
  return release.data;
}

async function ensureAsset(release, assetPath, assetName) {
  const assets = await api(`${API}/repos/${REPO}/releases/${release.id}/assets`);
  if (assets.status !== 200) apiError('list release assets', assets);
  const existing = Array.isArray(assets.data) ? assets.data.find((asset) => asset.name === assetName) : null;
  if (existing) {
    if (existing.size !== readFileSync(assetPath).length) {
      fail(`Release asset ${assetName} already exists with a different size. Bump the version or delete that asset first.`);
    }
    return existing;
  }
  const bytes = readFileSync(assetPath);
  const uploaded = await api(`${UPLOAD_API}/repos/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/gzip',
      'content-length': String(bytes.length)
    },
    body: bytes
  });
  if (uploaded.status !== 201) apiError('upload release asset', uploaded);
  return uploaded.data;
}

async function main() {
  const rootPkg = readJson('package.json');
  const dshPkg = readJson(path.join('dsh-termlens', 'package.json'));
  const manifest = readJson(path.join('extension', 'manifest.json'));
  const version = dshPkg.version;
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) fail(`Unsupported plugin version "${version}". Expected x.y.z.`);
  if (rootPkg.version !== version || manifest.version !== version) {
    fail(`Version mismatch: root=${rootPkg.version}, dsh-termlens=${version}, extension=${manifest.version}. Keep all three equal.`);
  }
  if (!dshPkg.dsh || !dshPkg.dsh.bundle) fail('dsh-termlens/package.json must declare dsh.bundle before releasing.');

  const dirtyBefore = git('status', '--porcelain').trim();
  if (dirtyBefore) fail('Working tree is not clean. Commit or stash all changes first.\n' + dirtyBefore);

  const head = git('rev-parse', 'HEAD').trim();
  const target = targetArg ? targetArg.slice('--target='.length) : head;
  if (!/^[0-9a-f]{40}$/.test(target)) fail(`Invalid target commit: ${target}`);

  if (!dryRun) {
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    if (branch !== 'main') fail(`Release from main (currently on "${branch}").`);
    const remoteMain = git('ls-remote', 'origin', 'refs/heads/main').trim().split(/\s+/)[0] || '';
    if (remoteMain !== target) fail(`HEAD (${target}) is not pushed to origin/main (${remoteMain || 'missing'}). Push main first.`);
  }

  // Rebuild so generated files match sources; require a clean tree afterwards.
  run(process.execPath, [path.join(root, 'tools', 'build.mjs')], { cwd: root, stdio: 'inherit' });
  const dirtyAfter = git('status', '--porcelain').trim();
  if (dirtyAfter) fail('Build changed files. Commit them before releasing.\n' + dirtyAfter);

  const npmCli = findNpmCli();
  if (!npmCli) fail('Cannot locate the npm CLI. Run this through `npm run release:dsh` or ensure npm is next to node.');
  const outDir = outArg
    ? path.resolve(root, outArg.slice('--out='.length))
    : mkdtempSync(path.join(tmpdir(), 'termlens-release-'));
  mkdirSync(outDir, { recursive: true });

  const dshDir = path.join(root, 'dsh-termlens');
  const packed = execFileSync(process.execPath, [npmCli, 'pack', '--pack-destination', outDir], {
    cwd: dshDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const packedName = packed.trim().split(/\r?\n/).filter(Boolean).pop();
  if (!packedName) fail('npm pack did not report a tarball name.');
  const assetName = `termlens-dsh-${version}.tgz`;
  const assetPath = path.join(outDir, assetName);
  const packedPath = path.join(outDir, packedName);
  if (!existsSync(packedPath)) fail(`npm pack tarball missing: ${packedPath}`);
  if (packedPath !== assetPath) {
    if (existsSync(assetPath)) rmSync(assetPath, { force: true });
    // Copy instead of rename to avoid platform quirks with locked files.
    copyFileSync(packedPath, assetPath);
    rmSync(packedPath, { force: true });
  }
  if (!existsSync(assetPath)) fail(`Release asset was not created: ${assetPath}`);

  const tag = `v${version}`;
  if (dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      version,
      tag,
      target,
      assetName,
      assetPath
    }, null, 2));
    return;
  }

  const release = await ensureRelease(tag, target, version);
  const asset = await ensureAsset(release, assetPath, assetName);
  console.log(JSON.stringify({
    version,
    tag,
    target,
    releaseUrl: release.html_url,
    assetName: asset.name,
    assetUrl: asset.browser_download_url,
    assetPath,
    marketTarballLine: `tarball: ${asset.browser_download_url}`
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
