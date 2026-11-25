const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const {
  isMediaSiteUrl,
  isPurePlaylistOrChannelUrl,
  hasPlaylistContextUrl,
  normalizePlaylistEntries,
  buildFormatOptions,
  buildYtdlpArgs,
  parseYtdlpProgressLine,
  getToolStatus,
} = require('../dist/main/electron/engine/ytdlp.js');
const {
  ensureExtension,
  detectCategory,
  extensionFromContentType,
  normalizeDownloadUrl,
} = require('../dist/main/electron/engine/paths.js');
const { probeDownload } = require('../dist/main/electron/engine/probe.js');
const { stripFakeTsPrefix } = require('../dist/main/electron/engine/hls.js');
const { RelayManager } = require('../dist/main/electron/engine/relay.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('isMediaSiteUrl nhận diện đúng trang video/audio và bỏ qua file trực tiếp', () => {
  assert.equal(isMediaSiteUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(isMediaSiteUrl('https://youtu.be/dQw4w9WgXcQ'), true);
  assert.equal(isMediaSiteUrl('https://www.youtube.com/shorts/abc123'), true);
  assert.equal(isMediaSiteUrl('https://www.tiktok.com/@user/video/730000000000'), true);
  assert.equal(isMediaSiteUrl('https://www.facebook.com/reel/123456789'), true);
  assert.equal(isMediaSiteUrl('https://fb.watch/abc123/'), true);
  assert.equal(isMediaSiteUrl('https://x.com/user/status/1234567890'), true);
  assert.equal(isMediaSiteUrl('https://soundcloud.com/artist/track-name'), true);

  // File trực tiếp hoặc HLS không được coi là trang media yt-dlp
  assert.equal(isMediaSiteUrl('https://cdn.example.com/movie.mp4'), false);
  assert.equal(isMediaSiteUrl('https://cdn.example.com/playlist.m3u8'), false);
  assert.equal(isMediaSiteUrl('https://example.com/archive.zip'), false);
  assert.equal(isMediaSiteUrl('https://youtube.com/static/clip.mp4'), false);
});

test('ensureExtension & detectCategory suy luận đuôi và danh mục theo Content-Type', () => {
  assert.equal(extensionFromContentType('video/mp4; charset=binary'), '.mp4');
  assert.equal(ensureExtension('videoplayback', 'video/mp4'), 'videoplayback.mp4');
  assert.equal(ensureExtension('download.php', 'application/zip'), 'download.zip');
  assert.equal(ensureExtension('report.pdf', 'application/pdf'), 'report.pdf');

  assert.equal(detectCategory('https://cdn.example.com/get?id=1', 'video/mp4', 'videoplayback.mp4'), 'video');
  assert.equal(detectCategory('https://cdn.example.com/get?id=2', 'audio/mpeg', 'song.mp3'), 'music');
  assert.equal(detectCategory('https://cdn.example.com/get?id=3', 'application/x-msdownload'), 'programs');
  assert.equal(detectCategory('https://cdn.example.com/get?id=4', 'application/octet-stream', 'setup.msi'), 'programs');
});

test('buildFormatOptions gom chất lượng video và thêm tuỳ chọn MP3/M4A', () => {
  const { formats, isAudioOnly } = buildFormatOptions({
    duration: 120,
    formats: [
      { format_id: '137', vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 30_000_000 },
      { format_id: '136', vcodec: 'avc1', acodec: 'none', height: 720, filesize: 15_000_000 },
      { format_id: '140', vcodec: 'none', acodec: 'mp4a', filesize: 2_000_000 },
    ],
  });

  assert.equal(isAudioOnly, false);
  assert.equal(formats[0].id, 'best');
  assert.match(formats[0].label, /1080p/);
  assert.equal(formats[0].sizeBytes, 32_000_000);
  assert.ok(formats.some((f) => f.id === '720'));
  assert.ok(formats.some((f) => f.id === 'audio-mp3' && f.kind === 'audio'));
  assert.ok(formats.some((f) => f.id === 'audio-m4a' && f.kind === 'audio'));
});

test('buildYtdlpArgs & parseYtdlpProgressLine hoạt động chính xác', () => {
  const mp3Args = buildYtdlpArgs({
    url: 'https://youtu.be/abc',
    outputTemplate: 'C:\\DL\\song.%(ext)s',
    formatId: 'audio-mp3',
    maxConnections: 6,
    speedLimitKBps: 512,
    ffmpegPath: 'C:\\ffmpeg\\bin\\ffmpeg.exe',
  });
  assert.ok(mp3Args.includes('--audio-format'));
  assert.ok(mp3Args.includes('mp3'));
  assert.ok(mp3Args.includes('--limit-rate'));
  assert.ok(mp3Args.includes('512K'));
  assert.ok(mp3Args.includes('--concurrent-fragments'));
  assert.ok(mp3Args.includes('6'));

  const prog = parseYtdlpProgressLine('OPENDL_PROG|1048576|10485760|NA|524288|18|downloading');
  assert.deepEqual(prog, {
    downloadedBytes: 1048576,
    totalBytes: 10485760,
    speed: 524288,
    status: 'downloading',
  });

  // Kiểm tra hàm tìm tool không throw
  const tools = getToolStatus();
  assert.equal(typeof tools.ytdlp, 'boolean');
  assert.equal(typeof tools.ffmpeg, 'boolean');
});

test('probeDownload tự fallback GET khi server trả 416 cho Range và tự gắn đuôi .mp4 theo MIME', async () => {
  const server = http.createServer((req, res) => {
    if (req.headers.range) {
      res.writeHead(416);
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': '1024',
    });
    res.end(Buffer.alloc(1024));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await probeDownload(`http://127.0.0.1:${port}/stream?id=99`, undefined);
    assert.equal(result.fileName, 'stream.mp4');
    assert.equal(result.totalBytes, 1024);
    assert.equal(result.resumeSupported, false);
    assert.equal(result.isHtmlPage, false);
  } finally {
    server.close();
  }
});

test('stripFakeTsPrefix loại bỏ header ảnh giả (PNG/GIF) trước gói MPEG-TS 188 byte', () => {
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const tsPayload = Buffer.alloc(188 * 3, 0x11);
  tsPayload[0] = 0x47;
  tsPayload[188] = 0x47;
  tsPayload[376] = 0x47;

  const disguised = Buffer.concat([fakePng, tsPayload]);
  const stripped = stripFakeTsPrefix(disguised);
  assert.equal(stripped.length, tsPayload.length);
  assert.equal(stripped[0], 0x47);
  assert.equal(stripped[188], 0x47);

  // Dữ liệu TS bình thường giữ nguyên
  assert.equal(stripFakeTsPrefix(tsPayload), tsPayload);
});

test('nhận diện Playlist YouTube, kênh YouTube, tất cả video TikTok và nhiều nền tảng mở rộng', () => {
  // Playlist & kênh
  assert.equal(isPurePlaylistOrChannelUrl('https://www.youtube.com/playlist?list=PL123456'), true);
  assert.equal(isPurePlaylistOrChannelUrl('https://www.youtube.com/@MrBeast/videos'), true);
  assert.equal(isPurePlaylistOrChannelUrl('https://www.tiktok.com/@khaby.lame'), true);
  assert.equal(isPurePlaylistOrChannelUrl('https://soundcloud.com/artist/sets/top-hits'), true);
  assert.equal(isPurePlaylistOrChannelUrl('https://artist.bandcamp.com/album/demo'), true);
  assert.equal(isPurePlaylistOrChannelUrl('https://space.bilibili.com/123456'), true);

  // Video đơn không phải pure playlist
  assert.equal(isPurePlaylistOrChannelUrl('https://www.tiktok.com/@khaby.lame/video/730000000'), false);
  assert.equal(isPurePlaylistOrChannelUrl('https://www.youtube.com/watch?v=abc123&list=PL123'), false);
  assert.equal(hasPlaylistContextUrl('https://www.youtube.com/watch?v=abc123&list=PL123'), true);

  // Nền tảng mở rộng
  assert.equal(isMediaSiteUrl('https://www.douyin.com/video/730000000000'), true);
  assert.equal(isMediaSiteUrl('https://b23.tv/abc123'), true);
  assert.equal(isMediaSiteUrl('https://www.threads.net/@user/post/xyz'), true);
  assert.equal(isMediaSiteUrl('https://www.pinterest.com/pin/123456789/'), true);
  assert.equal(isMediaSiteUrl('https://www.xiaohongshu.com/explore/abc123'), true);
  assert.equal(isMediaSiteUrl('https://bsky.app/profile/alice.bsky.social/post/123'), true);
  assert.equal(isMediaSiteUrl('https://artist.bandcamp.com/track/song-1'), true);
});

test('normalizePlaylistEntries làm phẳng kênh lồng tab, chuẩn hoá URL YouTube và lọc video đã xoá', () => {
  const entries = normalizePlaylistEntries(
    {
      title: 'Kênh Demo',
      entries: [
        {
          title: 'Videos',
          entries: [
            { id: 'vid1', url: 'vid1', title: 'Video 1', duration: 95, ie_key: 'Youtube' },
            { id: 'vid2', url: 'https://www.youtube.com/watch?v=vid2', title: '[Private video]' },
            { id: 'vid3', webpage_url: 'https://www.youtube.com/watch?v=vid3', title: 'Video 3', duration: 210 },
          ],
        },
      ],
    },
    'https://www.youtube.com/@demo',
  );

  assert.equal(entries.length, 2);
  assert.equal(entries[0].url, 'https://www.youtube.com/watch?v=vid1');
  assert.equal(entries[0].title, 'Video 1');
  assert.equal(entries[1].url, 'https://www.youtube.com/watch?v=vid3');
});

test('normalizeDownloadUrl chuyển đổi link Google Drive, Dropbox và GitHub blob sang link tải trực tiếp', () => {
  assert.equal(
    normalizeDownloadUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view?usp=sharing'),
    'https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrSt&export=download&confirm=t',
  );
  assert.equal(
    normalizeDownloadUrl('https://www.dropbox.com/s/xyz123/demo.zip?dl=0'),
    'https://www.dropbox.com/s/xyz123/demo.zip?dl=1',
  );
  assert.equal(
    normalizeDownloadUrl('https://github.com/user/repo/blob/main/dist/app.zip'),
    'https://raw.githubusercontent.com/user/repo/main/dist/app.zip',
  );
  assert.equal(
    normalizeDownloadUrl('https://example.com/file.exe'),
    'https://example.com/file.exe',
  );
});

test('RelayManager hỗ trợ chế độ ghi hình trực tiếp (record) và ghép segment fMP4 (hls)', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opendl-relay-'));
  const jobs = new Map();
  let completedCount = 0;

  const relay = new RelayManager({
    settings: {
      maxConcurrentDownloads: 2,
      maxConnectionsPerFile: 4,
      speedLimitKBps: 0,
      downloadRoot: tmpRoot,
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
      theme: 'light',
      antivirusScan: false,
      afterComplete: 'none',
      scheduleStartTime: '',
    },
    registerExternalJob: (job) => jobs.set(job.id, job),
    patchExternalJob: () => undefined,
    finishExternalJob: (_job, err) => {
      if (!err) completedCount += 1;
    },
  });

  try {
    // 1. Test chế độ record
    const rec = await relay.start({ url: 'https://example.com/watch', title: 'Live Clip', mode: 'record' });
    await relay.writeChunk(rec.id, 0, Buffer.from('WEBM-PART-1-'));
    await relay.writeChunk(rec.id, 1, Buffer.from('WEBM-PART-2'));
    const recDone = await relay.finish(rec.id);
    assert.ok(recDone.fileName.endsWith('.webm'));
    assert.equal(fs.readFileSync(recDone.savePath, 'utf8'), 'WEBM-PART-1-WEBM-PART-2');

    // 2. Test chế độ HLS fMP4 relay (ghép đúng thứ tự dù chunk gửi lệch thứ tự)
    const hls = await relay.start({ url: 'https://example.com/master.m3u8', title: 'Film Ep 2', totalSegments: 2, mode: 'hls' });
    await relay.writeChunk(hls.id, 1, Buffer.from('SEG-TWO'), true);
    await relay.writeChunk(hls.id, 0, Buffer.from('SEG-ONE-'), true);
    const hlsDone = await relay.finish(hls.id, { isFmp4: true });
    assert.ok(hlsDone.fileName.endsWith('.mp4'));
    assert.equal(fs.readFileSync(hlsDone.savePath, 'utf8'), 'SEG-ONE-SEG-TWO');
    assert.equal(completedCount, 2);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
