const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { DownloadTask } = require('../dist/main/electron/engine/downloader.js');
const { RateLimiter } = require('../dist/main/electron/engine/speed.js');
const { probeDownload } = require('../dist/main/electron/engine/probe.js');

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'opendl-test-'));

function waitFor(predicate, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeout) return reject(new Error('waitFor timeout'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

function slowSend(res, buffer, delay) {
  let offset = 0;
  const step = () => {
    if (res.destroyed || res.writableEnded) return;
    if (offset >= buffer.length) {
      res.end();
      return;
    }
    res.write(buffer.subarray(offset, offset + 32 * 1024));
    offset += 32 * 1024;
    setTimeout(step, delay);
  };
  step();
}

function makeServer(data, options = {}) {
  const state = {
    etag: options.etag ?? '"v1"',
    fail429: 0,
    requests: 0,
    ignoreRange: Boolean(options.ignoreRange),
    chunkDelay: options.chunkDelay ?? 0,
    retryAfterSec: options.retryAfterSec ?? 1,
  };

  const handler = (req, res) => {
    state.requests += 1;
    if (state.fail429 > 0) {
      state.fail429 -= 1;
      res.writeHead(429, { 'retry-after': String(state.retryAfterSec) });
      res.end('too many requests');
      return;
    }
    const headers = { etag: state.etag, 'content-type': 'application/octet-stream' };
    const range = req.headers.range;

    if (!range || state.ignoreRange) {
      res.writeHead(200, { ...headers, 'content-length': String(data.length) });
      if (state.chunkDelay) return slowSend(res, data, state.chunkDelay);
      res.end(data);
      return;
    }

    const match = /bytes=(\d+)-(\d*)/.exec(String(range));
    if (!match) {
      res.writeHead(416);
      res.end();
      return;
    }
    const start = Number(match[1]);
    const end = Math.min(match[2] ? Number(match[2]) : data.length - 1, data.length - 1);
    if (start > end || start >= data.length) {
      res.writeHead(416, { 'content-range': `bytes */${data.length}` });
      res.end();
      return;
    }

    const ifRange = req.headers['if-range'];
    if (ifRange && ifRange !== state.etag) {
      // Nguồn đã đổi: server trả toàn bộ file, engine phải tải lại từ đầu.
      res.writeHead(200, { ...headers, 'content-length': String(data.length) });
      res.end(data);
      return;
    }

    const chunk = data.subarray(start, end + 1);
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${data.length}`,
      'content-length': String(chunk.length),
    });
    if (state.chunkDelay) return slowSend(res, chunk, state.chunkDelay);
    res.end(chunk);
  };

  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({ server, base, state });
    });
  });
}

function makeJob(url, dir) {
  return {
    id: crypto.randomUUID(),
    url,
    fileName: 'file.bin',
    savePath: path.join(dir, 'file.bin'),
    category: 'general',
    description: url,
    totalBytes: 0,
    bytesDone: 0,
    resumeSupported: false,
    segments: [],
    status: 'connecting',
    speed: 0,
    createdAt: Date.now(),
  };
}

async function applyProbe(job) {
  const probe = await probeDownload(job.url, undefined);
  job.resumeSupported = probe.resumeSupported;
  job.totalBytes = probe.totalBytes;
  job.etag = probe.etag;
  job.lastModified = probe.lastModified;
  return probe;
}

function startTask(job, maxConnections = 4) {
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const task = new DownloadTask(job, {
    limiter: new RateLimiter(),
    maxConnections,
    onPatch: () => {},
    onCheckpoint: () => {},
    onFinished: (finished, error) => resolveDone({ job: finished, error, paused: false }),
    onPaused: (paused) => resolveDone({ job: paused, error: undefined, paused: true }),
  });
  task.start();
  return { task, done };
}

test('(a) tải nhiều đoạn Range: file khớp SHA-256 với nguồn', async () => {
  const data = crypto.randomBytes(2 * 1024 * 1024 + 12345);
  const dir = tmpDir();
  const { server, base } = await makeServer(data);
  try {
    const job = makeJob(`${base}/file.bin`, dir);
    const probe = await applyProbe(job);
    assert.equal(probe.resumeSupported, true);
    assert.equal(probe.totalBytes, data.length);

    const result = await startTask(job, 4).done;
    assert.equal(result.error, undefined);
    assert.equal(result.job.status, 'complete');
    assert.equal(result.job.segments.length, 4);
    assert.ok(result.job.segments.every((segment) => segment.done === segment.end - segment.start + 1));
    assert.equal(fs.existsSync(job.savePath), true);
    assert.equal(fs.existsSync(`${job.savePath}.part`), false);
    assert.equal(sha(fs.readFileSync(job.savePath)), sha(data));
  } finally {
    server.close();
  }
});

test('(b) server bỏ qua Range (200): rơi về một luồng và vẫn đúng dữ liệu', async () => {
  const data = crypto.randomBytes(700 * 1024);
  const dir = tmpDir();
  const { server, base } = await makeServer(data, { ignoreRange: true });
  try {
    const job = makeJob(`${base}/file.bin`, dir);
    const probe = await applyProbe(job);
    assert.equal(probe.resumeSupported, false);
    assert.equal(probe.totalBytes, data.length);

    const result = await startTask(job, 8).done;
    assert.equal(result.error, undefined);
    assert.equal(result.job.segments.length, 1);
    assert.equal(sha(fs.readFileSync(job.savePath)), sha(data));
  } finally {
    server.close();
  }
});

test('(c) pause giữa chừng rồi resume: checksum vẫn khớp', async () => {
  const data = crypto.randomBytes(6 * 1024 * 1024);
  const dir = tmpDir();
  const { server, base } = await makeServer(data, { chunkDelay: 10 });
  try {
    const job = makeJob(`${base}/file.bin`, dir);
    await applyProbe(job);

    const first = startTask(job, 4);
    await waitFor(() => job.bytesDone > 0 && job.status === 'downloading');
    await first.task.pause();
    const paused = await first.done;
    assert.equal(paused.paused, true);
    assert.equal(job.status, 'paused');
    assert.ok(job.bytesDone > 0);
    assert.ok(job.bytesDone < data.length);

    const resumed = await startTask(job, 4).done;
    assert.equal(resumed.error, undefined);
    assert.equal(resumed.job.status, 'complete');
    assert.equal(sha(fs.readFileSync(job.savePath)), sha(data));
  } finally {
    server.close();
  }
});

test('(d) nguồn đổi ETag khi resume: tải lại từ đầu, không ghép mù', async () => {
  const data = crypto.randomBytes(4 * 1024 * 1024);
  const dir = tmpDir();
  const { server, base, state } = await makeServer(data, { chunkDelay: 8 });
  try {
    const job = makeJob(`${base}/file.bin`, dir);
    await applyProbe(job);

    const first = startTask(job, 4);
    await waitFor(() => job.bytesDone > 0);
    await first.task.pause();
    await first.done;

    state.etag = '"v2"';
    const result = await startTask(job, 4).done;
    assert.equal(result.error, undefined);
    assert.equal(result.job.status, 'complete');
    assert.equal(result.job.bytesDone, data.length);
    assert.equal(sha(fs.readFileSync(job.savePath)), sha(data));
  } finally {
    server.close();
  }
});

test('(e) 429 có Retry-After: chờ rồi thử lại thành công', async () => {
  const data = crypto.randomBytes(300 * 1024);
  const dir = tmpDir();
  const { server, base, state } = await makeServer(data, { retryAfterSec: 1 });
  try {
    const job = makeJob(`${base}/file.bin`, dir);
    await applyProbe(job);
    state.fail429 = 1;
    const started = Date.now();
    const result = await startTask(job, 1).done;
    const elapsed = Date.now() - started;
    assert.equal(result.error, undefined);
    assert.ok(elapsed >= 900, `phải chờ Retry-After, thực tế ${elapsed}ms`);
    assert.equal(sha(fs.readFileSync(job.savePath)), sha(data));
  } finally {
    server.close();
  }
});

test('(f) pause huỷ cả retry đang hẹn giờ', async () => {
  const data = crypto.randomBytes(2 * 1024 * 1024);
  const dir = tmpDir();
  const { server, base, state } = await makeServer(data, { retryAfterSec: 30 });
  try {
    const job = makeJob(`${base}/file.bin`, dir);
    await applyProbe(job);
    state.fail429 = 1000;

    const running = startTask(job, 2);
    await waitFor(() => state.requests >= 3);
    const before = state.requests;
    const started = Date.now();
    await running.task.pause();
    const paused = await running.done;
    const elapsed = Date.now() - started;

    assert.equal(paused.paused, true);
    assert.ok(elapsed < 2000, `pause phải trả về nhanh, thực tế ${elapsed}ms`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(state.requests, before, 'không được có thêm request sau khi pause');
  } finally {
    server.close();
  }
});
