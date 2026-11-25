const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { HlsTask, parseMasterPlaylist, parseMediaPlaylist, findFfmpeg } = require('../dist/main/electron/engine/hls.js');
const { RateLimiter } = require('../dist/main/electron/engine/speed.js');
const { startIngestServer } = require('../dist/main/electron/engine/ingest.js');

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'opendl-hls-'));

function waitFor(predicate, timeout = 15000) {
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

function startServer(routes, contentType = 'application/octet-stream') {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = routes[url.pathname];
    if (!route) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const type = typeof route === 'string' ? contentType : Buffer.isBuffer(route) ? contentType : route.type;
    const body = Buffer.isBuffer(route) ? route : typeof route === 'string' ? Buffer.from(route) : route.body;
    res.writeHead(200, { 'content-type': type, 'content-length': String(body.length) });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` }),
    );
  });
}

function makeJob(url, savePath) {
  return {
    id: crypto.randomUUID(),
    url,
    fileName: 'video.mp4',
    savePath,
    category: 'video',
    description: url,
    totalBytes: 0,
    bytesDone: 0,
    resumeSupported: false,
    segments: [],
    status: 'queued',
    speed: 0,
    createdAt: Date.now(),
    kind: 'hls',
  };
}

function runTask(job, maxConnections = 4) {
  return new Promise((resolve) => {
    const task = new HlsTask(job, {
      limiter: new RateLimiter(),
      maxConnections,
      onPatch: () => {},
      onCheckpoint: () => {},
      onFinished: (finished, error) => resolve({ job: finished, error }),
      onPaused: (paused) => resolve({ job: paused, error: undefined, paused: true }),
    });
    task.start();
  });
}

test('parse master + media playlist: URL tương đối, audio group, fMP4', () => {
  const master = parseMasterPlaylist(
    [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="vi",URI="audio/vi.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
      'low/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,AUDIO="aud"',
      'high/index.m3u8',
    ].join('\n'),
    'https://cdn.example.com/v/master.m3u8',
  );
  assert.equal(master.variants.length, 2);
  assert.equal(master.variants[1].url, 'https://cdn.example.com/v/high/index.m3u8');
  assert.equal(master.variants[1].audioGroup, 'aud');
  assert.equal(master.renditions[0].url, 'https://cdn.example.com/v/audio/vi.m3u8');

  const media = parseMediaPlaylist(
    [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:4',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:4,',
      'seg-0.m4s',
      '#EXTINF:4,',
      'seg-1.m4s',
    ].join('\n'),
    'https://cdn.example.com/v/high/index.m3u8',
  );
  assert.equal(media.isFmp4, true);
  assert.equal(media.initUrl, 'https://cdn.example.com/v/high/init.mp4');
  assert.equal(media.segments[1].url, 'https://cdn.example.com/v/high/seg-1.m4s');
  assert.equal(media.segments[1].sequence, 1);
});

test('HLS fMP4: tải song song các segment rồi ghép đúng thứ tự', async () => {
  const init = crypto.randomBytes(512);
  const segs = [0, 1, 2, 3, 4].map(() => crypto.randomBytes(4000));
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MAP:URI="init.mp4"',
    ...segs.map((_, i) => `#EXTINF:2,\nseg${i}.m4s`),
  ].join('\n');

  const routes = { '/index.m3u8': { type: 'application/vnd.apple.mpegurl', body: Buffer.from(playlist) }, '/init.mp4': init };
  segs.forEach((data, i) => {
    routes[`/seg${i}.m4s`] = data;
  });

  const { server, base } = await startServer(routes);
  const dir = tmpDir();
  try {
    const job = makeJob(`${base}/index.m3u8`, path.join(dir, 'movie.mp4'));
    const result = await runTask(job, 3);
    assert.equal(result.error, undefined);
    assert.equal(result.job.status, 'complete');
    assert.match(result.job.savePath, /movie\.mp4$/);
    const expected = Buffer.concat([init, ...segs]);
    assert.equal(sha(fs.readFileSync(result.job.savePath)), sha(expected));
    assert.equal(result.job.note, 'HLS fMP4: ghép các segment gốc');
    assert.ok(fs.existsSync(path.join(dir, 'movie.mp4')));
  } finally {
    server.close();
  }
});

test('HLS: segment lớn hơn 8 MB trả HTTP 200 vẫn tải được', async () => {
  const init = crypto.randomBytes(300);
  // 9 MB mỗi segment, máy chủ trả 200 (không hỗ trợ Range) — từng bị báo sai "Playlist quá lớn".
  const segs = [0, 1].map(() => crypto.randomBytes(9 * 1024 * 1024));
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:10',
    '#EXT-X-MAP:URI="init.mp4"',
    ...segs.map((_, i) => `#EXTINF:10,\nseg${i}.m4s`),
  ].join('\n');

  const routes = { '/index.m3u8': { type: 'application/vnd.apple.mpegurl', body: Buffer.from(playlist) }, '/init.mp4': init };
  segs.forEach((data, i) => {
    routes[`/seg${i}.m4s`] = data;
  });

  const { server, base } = await startServer(routes);
  const dir = tmpDir();
  try {
    const job = makeJob(`${base}/index.m3u8`, path.join(dir, 'big.mp4'));
    const result = await runTask(job, 2);
    assert.equal(result.error, undefined);
    assert.equal(result.job.status, 'complete');
    const expected = Buffer.concat([init, ...segs]);
    assert.equal(sha(fs.readFileSync(result.job.savePath)), sha(expected));
  } finally {
    server.close();
  }
});

test('HLS AES-128: giải mã segment trước khi ghép', async () => {
  const key = crypto.randomBytes(16);
  const init = crypto.randomBytes(64);
  const plainSegs = [0, 1, 2].map(() => crypto.randomBytes(2048));
  const encrypted = plainSegs.map((data, index) => {
    const iv = Buffer.from((index + 7).toString(16).padStart(32, '0'), 'hex');
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([cipher.update(data), cipher.final()]);
  });

  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-MEDIA-SEQUENCE:7',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
    ...plainSegs.map((_, i) => `#EXTINF:2,\nseg${i}.m4s`),
  ].join('\n');

  const routes = {
    '/master.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: Buffer.from(
        ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360', 'index.m3u8'].join('\n'),
      ),
    },
    '/index.m3u8': { type: 'application/vnd.apple.mpegurl', body: Buffer.from(playlist) },
    '/init.mp4': init,
    '/key.bin': key,
  };
  encrypted.forEach((data, i) => {
    routes[`/seg${i}.m4s`] = data;
  });

  const { server, base } = await startServer(routes);
  const dir = tmpDir();
  try {
    const job = makeJob(`${base}/master.m3u8`, path.join(dir, 'locked.mp4'));
    const result = await runTask(job, 2);
    assert.equal(result.error, undefined, result.error);
    assert.equal(result.job.status, 'complete');
    const expected = Buffer.concat([init, ...plainSegs]);
    assert.equal(sha(fs.readFileSync(result.job.savePath)), sha(expected));
  } finally {
    server.close();
  }
});

test('HLS TS thật (ffmpeg): tải segment, remux thành MP4 phát được', async (t) => {
  if (!findFfmpeg()) {
    t.skip('Không có ffmpeg trong PATH');
    return;
  }
  const source = tmpDir();
  const outDir = path.join(source, 'hls');
  fs.mkdirSync(outDir);
  const gen = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x120:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      path.join(outDir, 'seg%03d.ts'),
      path.join(outDir, 'index.m3u8'),
    ],
    { windowsHide: true },
  );
  assert.equal(gen.status, 0, String(gen.stderr));

  const routes = {};
  for (const file of fs.readdirSync(outDir)) {
    const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
    routes[`/${file}`] = { type, body: fs.readFileSync(path.join(outDir, file)) };
  }
  const { server, base } = await startServer(routes);
  const dir = tmpDir();
  try {
    const job = makeJob(`${base}/index.m3u8`, path.join(dir, 'clip.mp4'));
    const result = await runTask(job, 3);
    assert.equal(result.error, undefined, result.error);
    assert.equal(result.job.status, 'complete');
    assert.ok(fs.existsSync(result.job.savePath));

    const probe = spawnSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      result.job.savePath,
    ]);
    const duration = Number(String(probe.stdout).trim());
    assert.ok(duration > 1.5, `thời lượng phát được: ${duration}`);
    assert.match(result.job.note ?? '', /ffmpeg/);
  } finally {
    server.close();
  }
});

test('cổng nhận link: chỉ cho origin của extension', async () => {
  const received = [];
  const server = await startIngestServer({
    port: 0,
    onAdd: async (payload) => {
      received.push(payload);
      return { added: 1, errors: [] };
    },
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const ok = await fetch(`${base}/ping`, { headers: { origin: 'chrome-extension://abcdefghijklmnop' } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ok, true);

    // Chrome không gắn Origin cho fetch từ service worker của extension.
    const noOrigin = await fetch(`${base}/ping`);
    assert.equal(noOrigin.status, 200);
    assert.equal((await noOrigin.json()).ok, true);

    const blocked = await fetch(`${base}/ping`, { headers: { origin: 'https://evil.example' } });
    assert.equal(blocked.status, 403);

    const nullOrigin = await fetch(`${base}/ping`, { headers: { origin: 'null' } });
    assert.equal(nullOrigin.status, 403);

    const preflight = await fetch(`${base}/add`, {
      method: 'OPTIONS',
      headers: { origin: 'chrome-extension://abcdefghijklmnop', 'access-control-request-method': 'POST' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

    const added = await fetch(`${base}/add`, {
      method: 'POST',
      headers: { origin: 'chrome-extension://abcdefghijklmnop', 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://cdn.example.com/v/index.m3u8', referer: 'https://site.example/watch' }),
    });
    assert.equal(added.status, 200);
    assert.equal((await added.json()).ok, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].referer, 'https://site.example/watch');

    const badOrigin = await fetch(`${base}/add`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://cdn.example.com/v/index.m3u8' }),
    });
    assert.equal(badOrigin.status, 403);

    const badUrl = await fetch(`${base}/add`, {
      method: 'POST',
      headers: { origin: 'chrome-extension://abcdefghijklmnop', 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'file:///etc/passwd' }),
    });
    assert.equal(badUrl.status, 400);
  } finally {
    server.close();
  }
});
