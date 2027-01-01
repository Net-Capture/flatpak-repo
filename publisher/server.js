// Receives a Flatpak bundle in chunks from the browser release workflow, signs
// the commit with the repository key, and updates the OSTree repository.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { spawn, spawnSync } = require('child_process');

const PORT = Number(process.env.PORT || 8793);
const REPO_DIR = process.env.REPO_DIR || '/srv/repo';
const KEY_DIR = process.env.KEY_DIR || '/keys';
const TOKEN = String(process.env.PUBLISH_TOKEN || '');
const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_CHUNKS = 64;
const ALLOWED_BRANCHES = new Set(['stable', 'beta']);
const ALLOWED_ARCHES = new Set(['x86_64', 'aarch64']);
const APP_ID = 'xyz.napture.Napture';

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'napture-publisher-'));
const GNUPGHOME = path.join(TMP_ROOT, 'gnupg');
const RUNTIME_DIR = path.join(TMP_ROOT, 'runtime');
let keyId = '';

function fail(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode || 500;
  return error;
}

function prepareSigner() {
  if (!TOKEN) throw new Error('PUBLISH_TOKEN is not set');
  if (!fs.existsSync(path.join(REPO_DIR, 'config'))) {
    throw new Error(`Flatpak repository not found at ${REPO_DIR}`);
  }

  const fingerprintFile = path.join(KEY_DIR, 'fingerprint');
  const sourceHome = path.join(KEY_DIR, 'gnupg');
  if (!fs.existsSync(fingerprintFile) || !fs.existsSync(sourceHome)) {
    throw new Error(`Flatpak signing key not found in ${KEY_DIR}`);
  }
  keyId = fs.readFileSync(fingerprintFile, 'utf8').trim();
  if (!keyId) throw new Error('Flatpak key fingerprint is empty');

  fs.mkdirSync(GNUPGHOME, { recursive: true, mode: 0o700 });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
  for (const name of ['pubring.kbx', 'trustdb.gpg', 'random_seed', 'private-keys-v1.d', 'openpgp-revocs.d']) {
    const source = path.join(sourceHome, name);
    if (fs.existsSync(source)) {
      fs.cpSync(source, path.join(GNUPGHOME, name), { recursive: true });
    }
  }

  const check = spawnSync('gpg', [
    '--batch', '--homedir', GNUPGHOME, '--list-secret-keys', keyId
  ], { encoding: 'utf8' });
  if (check.status !== 0) {
    throw new Error(`Flatpak signing key ${keyId} is not usable: ${(check.stderr || '').trim()}`);
  }
}

function childEnv() {
  return {
    ...process.env,
    HOME: TMP_ROOT,
    GNUPGHOME,
    XDG_RUNTIME_DIR: RUNTIME_DIR,
    XDG_CACHE_HOME: path.join(TMP_ROOT, 'cache'),
    XDG_CONFIG_HOME: path.join(TMP_ROOT, 'config'),
    XDG_DATA_HOME: path.join(TMP_ROOT, 'data')
  };
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${command} exited with ${code}: ${(stderr || stdout).trim().slice(-2000)}`));
      }
    });
  });
}

async function importBundle(bundlePath, branch, arch) {
  const signArgs = [`--gpg-sign=${keyId}`, `--gpg-homedir=${GNUPGHOME}`];
  await run('flatpak', [
    'build-import-bundle',
    ...signArgs,
    '--update-appstream',
    REPO_DIR,
    bundlePath
  ]);
  await run('flatpak', [
    'build-update-repo',
    '--prune',
    ...signArgs,
    '--title=Napture',
    '--comment=Official Flatpak builds of Napture',
    '--description=Official Flatpak builds of the Napture web browser.',
    '--homepage=https://napture.xyz/',
    '--icon=https://napture.xyz/assets/logo.png',
    '--default-branch=stable',
    REPO_DIR
  ]);

  const refFile = path.join(REPO_DIR, 'refs', 'heads', 'app', APP_ID, arch, branch);
  if (!fs.existsSync(refFile)) {
    throw new Error(`Imported ref not found: app/${APP_ID}/${arch}/${branch}`);
  }
  return fs.readFileSync(refFile, 'utf8').trim();
}

function authorized(req) {
  const header = req.headers.authorization;
  const supplied = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
  const expected = Buffer.from(TOKEN);
  const actual = Buffer.from(supplied);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function partPath(uploadId, index) {
  return path.join(TMP_ROOT, `part-${uploadId}-${String(index).padStart(3, '0')}`);
}

function metaPath(uploadId) {
  return path.join(TMP_ROOT, `meta-${uploadId}.json`);
}

function removeUpload(uploadId, total) {
  if (total) {
    for (let index = 0; index < total; index++) {
      fs.rmSync(partPath(uploadId, index), { force: true });
    }
  } else {
    for (const name of fs.readdirSync(TMP_ROOT)) {
      if (name.startsWith(`part-${uploadId}-`)) {
        fs.rmSync(path.join(TMP_ROOT, name), { force: true });
      }
    }
  }
  fs.rmSync(metaPath(uploadId), { force: true });
}

async function receiveChunk(req, targetPath) {
  const tempPath = `${targetPath}.incoming-${crypto.randomUUID()}`;
  let size = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      if (size > MAX_CHUNK_BYTES) {
        callback(fail('Chunk is too large', 413));
        return;
      }
      callback(null, chunk);
    }
  });

  try {
    await pipeline(req, limiter, fs.createWriteStream(tempPath, { mode: 0o600 }));
    if (size === 0) throw fail('Chunk is empty', 400);
    fs.renameSync(tempPath, targetPath);
    return size;
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

function allChunksPresent(uploadId, total) {
  for (let index = 0; index < total; index++) {
    if (!fs.existsSync(partPath(uploadId, index))) return false;
  }
  return true;
}

async function assembleAndImport(uploadId, branch, arch, total) {
  let totalBytes = 0;
  for (let index = 0; index < total; index++) {
    totalBytes += fs.statSync(partPath(uploadId, index)).size;
  }
  if (totalBytes > MAX_UPLOAD_BYTES) throw fail('Bundle is too large', 413);

  const bundlePath = path.join(TMP_ROOT, `bundle-${uploadId}.flatpak`);
  try {
    const fd = fs.openSync(bundlePath, 'w', 0o600);
    try {
      for (let index = 0; index < total; index++) {
        fs.writeSync(fd, fs.readFileSync(partPath(uploadId, index)));
      }
    } finally {
      fs.closeSync(fd);
    }
    const commit = await importBundle(bundlePath, branch, arch);
    return { commit, size: totalBytes };
  } finally {
    fs.rmSync(bundlePath, { force: true });
    removeUpload(uploadId, total);
  }
}

function send(res, statusCode, body) {
  if (res.headersSent) return;
  const payload = `${JSON.stringify(body)}\n`;
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

prepareSigner();

let queue = Promise.resolve();
const publishing = new Set();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://publisher');
    if (req.method === 'GET' && url.pathname === '/healthz') {
      send(res, 200, { ok: true });
      return;
    }
    if (url.pathname !== '/publish') {
      send(res, 404, { error: 'not_found' });
      return;
    }
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method_not_allowed' });
      return;
    }
    if (!authorized(req)) {
      req.resume();
      send(res, 401, { error: 'unauthorized' });
      return;
    }

    const branch = String(url.searchParams.get('branch') || '');
    const arch = String(url.searchParams.get('arch') || '');
    const uploadId = String(req.headers['x-upload-id'] || '');
    const index = Number(req.headers['x-chunk-index']);
    const total = Number(req.headers['x-chunk-total']);
    if (!ALLOWED_BRANCHES.has(branch)) throw fail('invalid_branch', 400);
    if (!ALLOWED_ARCHES.has(arch)) throw fail('invalid_arch', 400);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(uploadId)) throw fail('invalid_upload_id', 400);
    if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 ||
        total > MAX_CHUNKS || index < 0 || index >= total) {
      throw fail('invalid_chunk', 400);
    }

    const metaFile = metaPath(uploadId);
    if (fs.existsSync(metaFile)) {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      if (meta.branch !== branch || meta.arch !== arch || meta.total !== total) {
        throw fail('upload_mismatch', 400);
      }
    } else {
      fs.writeFileSync(metaFile, JSON.stringify({ branch, arch, total }), { mode: 0o600 });
    }

    const size = await receiveChunk(req, partPath(uploadId, index));
    if (!allChunksPresent(uploadId, total) || publishing.has(uploadId)) {
      send(res, 202, { ok: true, upload: uploadId, chunk: index, complete: false });
      return;
    }

    publishing.add(uploadId);
    let result;
    try {
      const job = queue.then(async () => {
        result = await assembleAndImport(uploadId, branch, arch, total);
      });
      queue = job.catch(() => {});
      await job;
    } finally {
      publishing.delete(uploadId);
      if (!result) removeUpload(uploadId, total);
    }

    console.log(`[publisher] imported app/${APP_ID}/${arch}/${branch} ${result.commit} (${result.size} bytes, ${total} chunks, last ${size})`);
    send(res, 200, {
      ok: true,
      branch,
      arch,
      commit: result.commit,
      complete: true
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    if (statusCode >= 500) console.error('[publisher] publish failed:', error.message);
    send(res, statusCode, { error: statusCode >= 500 ? 'publish_failed' : error.message });
  }
});

server.requestTimeout = 10 * 60 * 1000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[publisher] listening on ${PORT}, repo ${REPO_DIR}`);
});

const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(TMP_ROOT)) {
    if (!name.startsWith('part-') && !name.startsWith('meta-')) continue;
    const target = path.join(TMP_ROOT, name);
    try {
      if (fs.statSync(target).mtimeMs < cutoff) fs.rmSync(target, { force: true });
    } catch (error) {
      // Ignore files removed by a concurrent publish.
    }
  }
}, 30 * 60 * 1000);
cleanupTimer.unref();

function shutdown() {
  server.close(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
