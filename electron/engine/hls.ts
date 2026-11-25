import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { openResponse, originOf, HttpError, RetryableError, isAbortError, isRetryable, backoffMs, parseRetryAfter } from './net';
import { getToolStatus } from './ytdlp';
import type { RateLimiter } from './speed';
import { ensureUniquePath } from './paths';
import type { DownloadJob, JobPatch, SegmentState } from '../../src/shared/types';

const MAX_PLAYLIST_BYTES = 8 * 1024 * 1024;
/** Một segment video có thể vài chục MB (máy chủ trả 200 thay vì 206) — đừng dùng hạn mức playlist. */
const MAX_SEGMENT_BYTES = 512 * 1024 * 1024;
const MAX_RANGE_BYTES = 64 * 1024 * 1024;
const MAX_ATTEMPTS = 6;
const STREAM_IDLE_TIMEOUT_MS = 20_000;

export class HlsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HlsError';
  }
}

export interface HlsVariant {
  url: string;
  bandwidth: number;
  resolution?: string;
  audioGroup?: string;
}

export interface HlsRendition {
  url: string;
  groupId: string;
  type: string;
  name?: string;
}

export interface HlsMaster {
  variants: HlsVariant[];
  renditions: HlsRendition[];
}

export interface HlsKey {
  url: string;
  iv?: Buffer;
}

export interface HlsSegment {
  url: string;
  byteRange?: { length: number; offset: number };
  key?: HlsKey;
  sequence: number;
}

export interface HlsMedia {
  initUrl?: string;
  initKey?: HlsKey;
  segments: HlsSegment[];
  isFmp4: boolean;
  targetDuration: number;
}

export interface HlsDeps {
  limiter: RateLimiter;
  maxConnections: number;
  onPatch: (patch: JobPatch) => void;
  onCheckpoint: (job: DownloadJob) => void;
  onFinished: (job: DownloadJob, error?: string) => void;
  onPaused: (job: DownloadJob) => void;
}

/** Tách thuộc tính kiểu `KEY="value,with,comma",OTHER=1`. */
export function parseAttributes(input: string): Record<string, string> {
  const result: Record<string, string> = {};
  const pattern = /([A-Za-z0-9-]+)=("[^"]*"|[^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    const key = match[1].toUpperCase();
    let value = match[2] ?? '';
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    result[key] = value;
  }
  return result;
}

export function parseMasterPlaylist(text: string, baseUrl: string): HlsMaster {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const variants: HlsVariant[] = [];
  const renditions: HlsRendition[] = [];
  let pending: Record<string, string> | null = null;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs.URI) {
        renditions.push({
          url: new URL(attrs.URI, baseUrl).toString(),
          groupId: attrs['GROUP-ID'] ?? '',
          type: attrs.TYPE ?? '',
          name: attrs.NAME,
        });
      }
      continue;
    }
    if (line.startsWith('#') || line === '') continue;
    if (pending) {
      variants.push({
        url: new URL(line, baseUrl).toString(),
        bandwidth: Number(pending.BANDWIDTH ?? 0) || 0,
        resolution: pending.RESOLUTION,
        audioGroup: pending.AUDIO,
      });
      pending = null;
    }
  }

  return { variants, renditions };
}

export function parseMediaPlaylist(text: string, baseUrl: string): HlsMedia {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const segments: HlsSegment[] = [];
  let initUrl: string | undefined;
  let initKey: HlsKey | undefined;
  let key: HlsKey | undefined;
  let byteRange: { length: number; offset: number } | undefined;
  let expectSegment = false;
  let mediaSequence = 0;
  let targetDuration = 0;
  let isFmp4 = false;

  const resolveKey = (attrs: Record<string, string>): HlsKey | undefined => {
    const method = (attrs.METHOD ?? 'NONE').toUpperCase();
    if (method === 'NONE') return undefined;
    if (method !== 'AES-128') {
      throw new HlsError(`Kiểu mã hoá HLS không hỗ trợ: ${method}`);
    }
    if (!attrs.URI) throw new HlsError('Khoá AES-128 thiếu URI');
    const iv = attrs.IV ? Buffer.from(attrs.IV.replace(/^0x/i, ''), 'hex') : undefined;
    return { url: new URL(attrs.URI, baseUrl).toString(), iv };
  };

  for (const line of lines) {
    if (line === '' ) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = Number(line.split(':')[1]) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = Number(line.split(':')[1]) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      key = resolveKey(parseAttributes(line.slice('#EXT-X-KEY:'.length)));
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) initUrl = new URL(attrs.URI, baseUrl).toString();
      initKey = key;
      isFmp4 = true;
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const [length, offset] = line.slice('#EXT-X-BYTERANGE:'.length).split('@');
      byteRange = { length: Number(length), offset: offset ? Number(offset) : 0 };
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      expectSegment = true;
      continue;
    }
    if (line.startsWith('#')) continue;

    if (expectSegment) {
      const url = new URL(line, baseUrl).toString();
      segments.push({ url, byteRange, key, sequence: mediaSequence + segments.length });
      if (/\.(m4s|mp4)(\?|$)/i.test(url)) isFmp4 = true;
      byteRange = undefined;
      expectSegment = false;
    }
  }

  if (segments.length === 0) throw new HlsError('Playlist HLS không có segment nào');
  return { initUrl, initKey, segments, isFmp4, targetDuration };
}

let ffmpegCache: string | null | undefined;

/** Tìm ffmpeg trong PATH (chỉ dò một lần cho mỗi tiến trình). */
export function findFfmpeg(): string | null {
  if (ffmpegCache !== undefined) return ffmpegCache;
  try {
    const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    ffmpegCache = probe.status === 0 ? 'ffmpeg' : null;
  } catch {
    ffmpegCache = null;
  }
  return ffmpegCache;
}

/** Nhiều web phim chèn header ảnh giả (PNG/GIF/JPG) trước gói MPEG-TS (sync byte 0x47 mỗi 188 byte). */
export function stripFakeTsPrefix(buf: Buffer): Buffer {
  if (buf.length < 377 || buf[0] === 0x47) return buf;
  const maxScan = Math.min(512, buf.length - 377);
  for (let i = 1; i <= maxScan; i += 1) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
      return buf.subarray(i);
    }
  }
  return buf;
}

function runFfmpeg(args: string[], signal: AbortSignal): Promise<void> {
  const ffmpegBin = getToolStatus().ffmpegPath ?? 'ffmpeg';
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin, ['-hide_banner', '-loglevel', 'error', ...args], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(new HlsError(`Không chạy được ffmpeg: ${err.message}`));
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      if (code === 0) resolve();
      else reject(new HlsError(`ffmpeg lỗi (mã ${code}): ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Đọc toàn bộ stream có kiểm soát dung lượng tối đa + idle timeout chống treo kết nối. */
async function readAll(
  stream: NodeJS.ReadableStream,
  limit: number,
  label: string,
  signal: AbortSignal,
  idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const destroyStream = () => {
      const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void };
      try {
        destroyable.destroy?.();
      } catch {
        /* ignore */
      }
    };

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal.removeEventListener('abort', onAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyStream();
      reject(err);
    };

    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        fail(new RetryableError(`${label} bị đứng kết nối quá ${Math.round(idleTimeoutMs / 1000)}s`));
      }, idleTimeoutMs);
    };

    const onAbort = () => {
      fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    resetTimer();

    stream.on('data', (chunk: Buffer) => {
      if (settled) return;
      resetTimer();
      total += chunk.length;
      if (total > limit) {
        fail(new HlsError(`${label} quá lớn (>${Math.round(limit / 1024 / 1024)} MB)`));
        return;
      }
      chunks.push(chunk);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    });

    stream.on('error', (err: Error) => {
      fail(err);
    });

    stream.on('close', () => {
      if (!settled) {
        fail(new RetryableError(`${label} bị đóng kết nối sớm trước khi tải xong`));
      }
    });
  });
}

async function appendFile(target: string, source: string, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const reader = fs.createReadStream(source);
    const writer = fs.createWriteStream(target, { flags: 'a' });
    const onAbort = () => {
      reader.destroy();
      writer.destroy();
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.on('error', reject);
    writer.on('error', reject);
    writer.on('close', () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
    reader.pipe(writer);
  });
}

export class HlsTask {
  private stopped = false;
  private aborter?: AbortController;
  private timer?: NodeJS.Timeout;
  private settle?: () => void;
  private readonly settled: Promise<void>;
  private note?: string;
  private keyCache = new Map<string, Buffer>();
  private recentBytes = 0;
  private lastSpeedAt = Date.now();
  private instantSpeed = 0;

  constructor(
    public job: DownloadJob,
    private readonly deps: HlsDeps,
  ) {
    this.settled = new Promise<void>((resolve) => {
      this.settle = resolve;
    });
  }

  async start(): Promise<void> {
    try {
      await this.run();
    } finally {
      this.settle?.();
    }
  }

  async pause(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.aborter?.abort();
    await this.settled;
  }

  private async run(): Promise<void> {
    const job = this.job;
    // Mỗi job một thư mục tạm: hai job cùng tên file (hoặc chạy lại) không xoá file của nhau.
    const tmpDir = `${job.savePath}.${job.id.slice(0, 8)}.hls`;
    try {
      job.status = 'downloading';
      job.lastTry = Date.now();
      job.error = undefined;
      job.bytesDone = 0;
      job.speed = 0;
      job.resumeSupported = true;
      this.recentBytes = 0;
      this.lastSpeedAt = Date.now();
      this.instantSpeed = 0;
      this.aborter = new AbortController();
      const signal = this.aborter.signal;
      this.emit(true);

      this.timer = setInterval(() => void this.checkpoint(), 1000);

      // Giữ lại thư mục tạm khi tải tiếp (resume) để không phải tải lại các đoạn đã xong.
      await fsp.mkdir(tmpDir, { recursive: true });

      const { master, finalUrl } = await this.loadPlaylist(job.url, signal);
      const plan = this.pickPlan(master, finalUrl);
      const video = await this.loadMedia(plan.videoUrl, signal);
      const audio = plan.audioUrl ? await this.loadMedia(plan.audioUrl, signal) : null;

      const totalSegments = video.segments.length + (audio?.segments.length ?? 0);
      job.segments = Array.from({ length: totalSegments }, (_, index) => ({
        index,
        start: index,
        end: index + 1,
        done: 0,
      })) as SegmentState[];
      job.totalBytes = 0;
      this.emit(true);

      const videoFile = path.join(tmpDir, video.isFmp4 ? 'video.mp4' : 'video.ts');
      await this.downloadMedia(video, videoFile, tmpDir, 'v', signal, 0);
      let audioFile: string | null = null;
      if (audio) {
        audioFile = path.join(tmpDir, audio.isFmp4 ? 'audio.mp4' : 'audio.aac');
        await this.downloadMedia(audio, audioFile, tmpDir, 'a', signal, video.segments.length);
      }

      await this.finalize(videoFile, audioFile, video.isFmp4, tmpDir, signal);

      job.bytesDone = fs.existsSync(job.savePath) ? fs.statSync(job.savePath).size : job.bytesDone;
      job.totalBytes = job.bytesDone;
      job.status = 'complete';
      job.finishedAt = Date.now();
      job.speed = 0;
      if (this.timer) clearInterval(this.timer);
      this.emit(true);
      this.deps.onFinished(job);
    } catch (err) {
      if (this.timer) clearInterval(this.timer);
      if (this.stopped || isAbortError(err)) {
        job.status = 'paused';
        job.speed = 0;
        this.deps.onPaused(job);
        return;
      }
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
      job.speed = 0;
      this.deps.onPatch({ id: job.id, status: 'error', error: job.error, speed: 0 });
      this.deps.onFinished(job, job.error);
    } finally {
      // Chỉ xoá thư mục tạm khi đã ghép xong hoàn tất; giữ lại khi pause/error để bấm Bắt đầu tải tiếp ngay.
      if (job.status === 'complete') {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      }
      this.deps.onCheckpoint(job);
    }
  }

  private pickPlan(master: HlsMaster, url: string): { videoUrl: string; audioUrl?: string } {
    if (master.variants.length === 0) {
      return { videoUrl: url };
    }
    const best = [...master.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
    let audioUrl: string | undefined;
    if (best.audioGroup) {
      const rendition = master.renditions.find((item) => item.type === 'AUDIO' && item.groupId === best.audioGroup);
      audioUrl = rendition?.url;
    }
    return { videoUrl: best.url, audioUrl };
  }

  private async loadPlaylist(url: string, signal: AbortSignal): Promise<{ master: HlsMaster; finalUrl: string }> {
    const { buffer, finalUrl } = await this.fetchBuffer(url, signal, undefined);
    const text = buffer.toString('utf8');
    if (/^#EXT-X-STREAM-INF:/m.test(text)) {
      return { master: parseMasterPlaylist(text, finalUrl), finalUrl };
    }
    return { master: { variants: [], renditions: [] }, finalUrl };
  }

  private async loadMedia(url: string, signal: AbortSignal): Promise<HlsMedia> {
    const { buffer, finalUrl } = await this.fetchBuffer(url, signal, undefined);
    const text = buffer.toString('utf8');
    if (!/^#EXTM3U/.test(text.trim())) throw new HlsError('Nội dung không phải playlist HLS');
    if (/^#EXT-X-STREAM-INF:/m.test(text)) {
      throw new HlsError('Playlist con vẫn là master — nguồn không hợp lệ');
    }
    return parseMediaPlaylist(text, finalUrl);
  }

  private async fetchBuffer(
    url: string,
    signal: AbortSignal,
    byteRange?: { length: number; offset: number },
    limit = MAX_PLAYLIST_BYTES,
    label = 'Playlist',
  ): Promise<{ buffer: Buffer; finalUrl: string }> {
    let attempt = 0;
    for (;;) {
      try {
        const headers: Record<string, string> = { ...(this.job.headers ?? {}) };
        if (headers.referer && !headers.origin) {
          const refOrigin = originOf(headers.referer);
          if (refOrigin) headers.origin = refOrigin;
        }
        if (byteRange) headers.range = `bytes=${byteRange.offset}-${byteRange.offset + byteRange.length - 1}`;
        let { res, finalUrl } = await openResponse({ url, headers, signal, timeoutMs: 45_000 });
        let status = res.statusCode ?? 0;

        // Một số CDN HLS trả 403/404 giả khi nhận Referer/Origin không khớp domain whitelist, nhưng cho tải nếu bỏ Referer/Origin.
        if ((status === 403 || status === 404) && (headers.referer || headers.origin)) {
          res.destroy();
          const stripped: Record<string, string> = {};
          for (const [k, v] of Object.entries(headers)) {
            const lower = k.toLowerCase();
            if (lower === 'referer' || lower === 'origin') continue;
            stripped[k] = v;
          }
          const retry = await openResponse({ url, headers: stripped, signal, timeoutMs: 45_000 });
          res = retry.res;
          finalUrl = retry.finalUrl;
          status = res.statusCode ?? 0;
        }

        if (status === 429 || (status >= 500 && status <= 599)) {
          const retryAfter = parseRetryAfter(res.headers['retry-after']);
          res.destroy();
          throw new HttpError(`Máy chủ báo HTTP ${status}`, status, retryAfter);
        }
        if (status >= 400) {
          res.destroy();
          let shortTarget = '';
          try {
            const u = new URL(url);
            const seg = u.pathname.split('/').filter(Boolean).pop() ?? '';
            shortTarget = ` (${u.hostname}${seg ? '/…/' + seg : ''})`;
          } catch {
            /* ignore */
          }
          throw new HttpError(`Máy chủ báo HTTP ${status}${shortTarget}`, status);
        }
        const enc = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
        const stream: NodeJS.ReadableStream =
          enc === 'gzip'
            ? res.pipe(zlib.createGunzip())
            : enc === 'deflate'
              ? res.pipe(zlib.createInflate())
              : enc === 'br'
                ? res.pipe(zlib.createBrotliDecompress())
                : res;
        const buffer = await readAll(stream, status === 206 ? MAX_RANGE_BYTES : limit, label, signal);
        if (byteRange && buffer.length !== byteRange.length) {
          throw new RetryableError('Byte range không khớp');
        }
        return { buffer, finalUrl };
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw err;
        const retryable = isRetryable(err);
        if (!retryable || attempt >= MAX_ATTEMPTS - 1) throw err;
        const delay = (err instanceof HttpError && err.retryAfterMs) || backoffMs(attempt);
        attempt += 1;
        await sleepAbortable(delay, signal);
      }
    }
  }

  private async keyFor(key: HlsKey, signal: AbortSignal): Promise<Buffer> {
    const cached = this.keyCache.get(key.url);
    if (cached) return cached;
    const { buffer: data } = await this.fetchBuffer(key.url, signal, undefined);
    const value = data.subarray(0, 16);
    if (value.length !== 16) throw new HlsError('Khoá AES-128 không hợp lệ');
    this.keyCache.set(key.url, value);
    return value;
  }

  private async downloadMedia(
    media: HlsMedia,
    outputFile: string,
    tmpDir: string,
    prefix: string,
    signal: AbortSignal,
    segmentOffset: number,
  ): Promise<void> {
    await fsp.mkdir(tmpDir, { recursive: true });
    await fsp.writeFile(outputFile, Buffer.alloc(0));

    if (media.initUrl) {
      const initData = await this.fetchAndDecrypt(media.initUrl, media.initKey, media.segments[0]?.sequence ?? 0, signal);
      await fsp.writeFile(outputFile, initData);
    }

    const files: string[] = media.segments.map((_, index) =>
      path.join(tmpDir, `${prefix}-${String(index).padStart(5, '0')}.part`),
    );

    let cursor = 0;
    let failure: unknown = null;
    const width = Math.max(1, Math.min(this.deps.maxConnections, files.length));

    const runner = async () => {
      for (;;) {
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (failure) return;
        const index = cursor;
        cursor += 1;
        if (index >= files.length) return;
        const segment = media.segments[index];
        try {
          // Bỏ qua segment đã tải xong trước đó (hỗ trợ resume HLS mượt mà).
          try {
            const st = await fsp.stat(files[index]);
            if (st.size > 0) {
              const flag = this.job.segments[segmentOffset + index];
              if (flag) flag.done = 1;
              this.job.bytesDone += st.size;
              this.emit();
              continue;
            }
          } catch {
            /* chưa tải -> tải mới */
          }

          const raw = await this.fetchAndDecrypt(
            segment.url,
            segment.key,
            segment.sequence,
            signal,
            segment.byteRange,
          );
          const data = media.isFmp4 ? raw : stripFakeTsPrefix(raw);
          const tmpPart = `${files[index]}.tmp`;
          await fsp.writeFile(tmpPart, data);
          await fsp.rename(tmpPart, files[index]);
          const flag = this.job.segments[segmentOffset + index];
          if (flag) flag.done = 1;
          this.job.bytesDone += data.length;
          this.recentBytes += data.length;
          await this.deps.limiter.take(data.length, signal);
          this.emit();
        } catch (err) {
          if (signal.aborted || isAbortError(err)) throw err;
          failure = err;
          return;
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: width }, () => runner()));
    } catch (err) {
      if (signal.aborted || isAbortError(err)) throw err;
      failure = err;
    }
    if (failure) throw failure;

    for (const file of files) {
      if (!fs.existsSync(file)) throw new HlsError('Thiếu segment sau khi tải');
      await appendFile(outputFile, file, signal);
      await fsp.rm(file, { force: true });
    }
  }

  private async fetchAndDecrypt(
    url: string,
    key: HlsKey | undefined,
    sequence: number,
    signal: AbortSignal,
    byteRange?: { length: number; offset: number },
  ): Promise<Buffer> {
    const { buffer: data } = await this.fetchBuffer(
      url,
      signal,
      byteRange,
      byteRange ? MAX_RANGE_BYTES : MAX_SEGMENT_BYTES,
      'Segment',
    );
    if (!key) return data;
    const keyBytes = await this.keyFor(key, signal);
    const iv = key.iv ?? Buffer.from(sequence.toString(16).padStart(32, '0'), 'hex');
    try {
      const decipher = crypto.createDecipheriv('aes-128-cbc', keyBytes, iv);
      return Buffer.concat([decipher.update(data), decipher.final()]);
    } catch (err) {
      throw new HlsError(`Không giải mã được segment AES-128: ${(err as Error).message}`);
    }
  }

  private async finalize(
    videoFile: string,
    audioFile: string | null,
    isFmp4: boolean,
    tmpDir: string,
    signal: AbortSignal,
  ): Promise<void> {
    const job = this.job;
    const dir = path.dirname(job.savePath);
    await fsp.mkdir(dir, { recursive: true });
    const baseName = path.basename(job.savePath).replace(/\.[^.]+$/, '');
    const ffmpeg = findFfmpeg();
    const output = path.join(tmpDir, 'merged.mp4');

    if (audioFile && ffmpeg) {
      await runFfmpeg(
        ['-y', '-i', videoFile, '-i', audioFile, '-c', 'copy', '-movflags', '+faststart', output],
        signal,
      );
      this.note = 'HLS: ghép video + audio riêng bằng ffmpeg (-c copy)';
    } else if (audioFile && !ffmpeg) {
      this.note = 'HLS: audio tách rời, cần ffmpeg để ghép vào video';
    } else if (isFmp4) {
      await fsp.copyFile(videoFile, output);
      this.note = 'HLS fMP4: ghép các segment gốc';
    } else if (ffmpeg) {
      await runFfmpeg(['-y', '-i', videoFile, '-c', 'copy', '-movflags', '+faststart', output], signal);
      this.note = 'HLS TS: đóng gói MP4 bằng ffmpeg (-c copy)';
    } else {
      await fsp.copyFile(videoFile, output);
      this.note = 'HLS TS: lưu .ts vì chưa có ffmpeg trong PATH';
    }

    const wantedExt = audioFile && !ffmpeg ? '.ts' : '.mp4';
    const finalPath = ensureUniquePath(dir, `${baseName}${wantedExt}`);
    await fsp.rename(output, finalPath);

    job.savePath = finalPath;
    job.fileName = path.basename(finalPath);
    job.note = this.note;
    this.deps.onPatch({
      id: job.id,
      status: 'downloading',
      savePath: finalPath,
      fileName: job.fileName,
      note: this.note,
    });
  }

  private currentSpeed(): number {
    const now = Date.now();
    const elapsed = now - this.lastSpeedAt;
    if (elapsed >= 1000) {
      this.instantSpeed = Math.round((this.recentBytes / elapsed) * 1000);
      this.recentBytes = 0;
      this.lastSpeedAt = now;
    }
    return this.instantSpeed;
  }

  private emit(force = false): void {
    const now = Date.now();
    if (!force && now - (this.lastEmit ?? 0) < 250) return;
    this.lastEmit = now;
    this.job.speed = this.currentSpeed();
    this.deps.onPatch({
      id: this.job.id,
      status: this.job.status,
      bytesDone: this.job.bytesDone,
      totalBytes: this.job.totalBytes,
      speed: this.job.speed,
      note: this.note,
    });
  }

  private lastEmit = 0;

  private async checkpoint(): Promise<void> {
    this.emit(true);
    this.deps.onCheckpoint(this.job);
  }
}
