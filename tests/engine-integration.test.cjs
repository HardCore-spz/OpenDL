const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { Engine } = require('../dist/main/electron/engine/scheduler.js');

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'opendl-engine-'));

function waitFor(predicate, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeout) return reject(new Error('waitFor timeout'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

function startServer(data) {
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, { 'content-length': String(data.length), etag: '"e1"', 'content-type': 'application/octet-stream' });
      res.end(data);
      return;
    }
    const match = /bytes=(\d+)-(\d*)/.exec(String(range));
    const start = Number(match[1]);
    const end = Math.min(match[2] ? Number(match[2]) : data.length - 1, data.length - 1);
    const chunk = data.subarray(start, end + 1);
    res.writeHead(206, {
      'content-range': `bytes ${start}-${end}/${data.length}`,
      'content-length': String(chunk.length),
      etag: '"e1"',
      'content-type': 'application/octet-stream',
    });
    res.end(chunk);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

function defaults(root) {
  return {
    maxConcurrentDownloads: 2,
    maxConnectionsPerFile: 8,
    speedLimitKBps: 0,
    downloadRoot: root,
    categoryFolders: {
      video: 'Video',
      music: 'Music',
      documents: 'Documents',
      programs: 'Programs',
      compressed: 'Compressed',
      general: 'General',
    },
    clipboardWatch: false,
    closeToTray: true,
    autoLaunch: false,
  };
}

test('(g) Engine: thêm URL, tải xong, lưu jobs.json và phục hồi sau khởi động lại', async () => {
  const data = crypto.randomBytes(1_500_000);
  const { server, base } = await startServer(data);
  const dir = tmpDir();
  const root = path.join(dir, 'downloads');
  const dataDir = path.join(dir, 'state');

  const completed = [];
  const engine = new Engine(dataDir, defaults(root), {
    patch: () => {},
    changed: () => {},
    completed: (job) => completed.push(job),
  });
  engine.init();
  engine.start();

  try {
    const result = await engine.addUrls({ urls: [`${base}/file.bin`] });
    assert.equal(result.added, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(engine.list().length, 1);
    const created = engine.list()[0];
    assert.equal(created.resumeSupported, true);
    assert.equal(created.category, 'general');
    assert.match(created.savePath, /General/);

    await waitFor(() => completed.length === 1);
    const job = completed[0];
    assert.equal(job.status, 'complete');
    assert.equal(job.totalBytes, data.length);
    assert.ok(fs.existsSync(job.savePath));
    assert.equal(sha(fs.readFileSync(job.savePath)), sha(data));

    // Giới hạn cấu hình được kẹp đúng khoảng.
    assert.equal(engine.updateSettings({ maxConnectionsPerFile: 99 }).maxConnectionsPerFile, 8);
    assert.equal(engine.updateSettings({ maxConcurrentDownloads: 0 }).maxConcurrentDownloads, 1);

    // shutdown() ghi đồng bộ jobs.json + settings.json xuống đĩa.
    await engine.shutdown();

    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].status, 'complete');
    const savedSettings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.equal(savedSettings.maxConnectionsPerFile, 8);

    const engine2 = new Engine(dataDir, defaults(root), {
      patch: () => {},
      changed: () => {},
      completed: () => {},
    });
    engine2.init();
    const restored = engine2.list();
    assert.equal(restored.length, 1);
    assert.equal(restored[0].status, 'complete');
    assert.equal(restored[0].savePath, job.savePath);
  } finally {
    server.close();
  }
});
