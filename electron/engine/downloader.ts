import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import { openResponse, HttpError, RestartError, RetryableError, isAbortError, isRetryable, parseRetryAfter, backoffMs } from './net';
import type { RateLimiter } from './speed';
import type { DownloadJob, JobPatch, SegmentState } from '../../src/shared/types';
import { ensureUniquePath } from './paths';

const MAX_ATTEMPTS = 6;
const MIN_SEGMENT_BYTES = 256 * 1024;
const EMIT_INTERVAL_MS = 200;

export interface TaskDeps {
  limiter: RateLimiter;
  maxConnections: number;
  onPatch: (patch: JobPatch) => void;
  /** fsync xong file .part rồi mới được lưu bytesDone. */
  onCheckpoint: (job: DownloadJob) => void;
  onFinished: (job: DownloadJob, error?: string) => void;
  onPaused: (job: DownloadJob) => void;
}

const segLength = (seg: SegmentState): number => (seg.end >= 0 ? seg.end - seg.start + 1 : -1);

function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class DownloadTask {
  readonly partPath: string;
  private handle?: FileHandle;
  private aborter?: AbortController;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private restarted = false;
  private restartRequested: Error | null = null;
  private failure: Error | null = null;
  private lastEmit = 0;
  private samples: Array<{ t: number; bytes: number }> = [];
  private settle?: () => void;
  private readonly settled: Promise<void>;

  constructor(
    public job: DownloadJob,
    private deps: TaskDeps,
  ) {
    this.partPath = `${job.savePath}.part`;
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

  /** Dừng: huỷ request đang chạy và cả retry đã hẹn giờ, chờ dọn dẹp xong. */
  async pause(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.aborter?.abort();
    await this.settled;
  }

  private async run(): Promise<void> {
    try {
      await this.prepare();
      this.aborter = new AbortController();
      this.job.status = 'downloading';
      this.job.lastTry = Date.now();
      this.emitPatch(true);
      this.timer = setInterval(() => void this.checkpoint(), 1000);
      await this.runSegments(this.aborter.signal);
      await this.finalize();
      this.deps.onFinished(this.job);
    } catch (err) {
      if (isAbortError(err) || this.stopped) {
        await this.cleanup();
        this.job.status = 'paused';
        this.job.speed = 0;
        this.deps.onPaused(this.job);
        return;
      }
      if (err instanceof RestartError && !this.restarted) {
        this.restarted = true;
        await this.resetFiles();
        this.job.resumeSupported = false;
        this.job.segments = [];
        this.job.bytesDone = 0;
        this.job.totalBytes = 0;
        this.deps.onPatch({ id: this.job.id, error: null, resumeSupported: false, segments: [], bytesDone: 0 });
        await this.run();
        return;
      }
      await this.cleanup();
      const message = err instanceof Error ? err.message : String(err);
      this.job.status = 'error';
      this.job.error = message;
      this.job.speed = 0;
      this.deps.onPatch({ id: this.job.id, status: 'error', error: message, speed: 0 });
      this.deps.onFinished(this.job, message);
    }
  }

  private hasValidator(): boolean {
    return Boolean(this.job.etag || this.job.lastModified);
  }

  private validator(): string | undefined {
    return this.job.etag ?? this.job.lastModified;
  }

  private async prepare(): Promise<void> {
    const job = this.job;
    await fsp.mkdir(path.dirname(job.savePath), { recursive: true });

    // Không hỗ trợ resume, hoặc đã có dữ liệu nhưng thiếu ETag/Last-Modified để xác nhận
    // cùng một phiên bản nguồn → tải lại từ đầu, không ghép mù.
    if (job.bytesDone > 0 && (!job.resumeSupported || !this.hasValidator())) {
      await this.resetFiles();
      job.bytesDone = 0;
      job.segments = [];
    }

    const exists = fs.existsSync(this.partPath);
    this.handle = await fsp.open(this.partPath, exists ? 'r+' : 'w+');
    if (!exists && job.totalBytes > 0) await this.handle.truncate(job.totalBytes);

    if (job.segments.length === 0) job.segments = this.buildSegments();
    this.recalc();
    this.deps.onPatch({
      id: job.id,
      segments: this.cloneSegments(),
      totalBytes: job.totalBytes,
      bytesDone: job.bytesDone,
    });
  }

  private buildSegments(): SegmentState[] {
    const job = this.job;
    const total = job.totalBytes;
    if (!job.resumeSupported || total <= 0) {
      return [{ index: 0, start: 0, end: total > 0 ? total - 1 : -1, done: 0 }];
    }
    const bySize = Math.max(1, Math.floor(total / MIN_SEGMENT_BYTES));
    const count = Math.max(1, Math.min(this.deps.maxConnections, bySize));
    const base = Math.floor(total / count);
    const segments: SegmentState[] = [];
    for (let i = 0; i < count; i += 1) {
      const start = i * base;
      const end = i === count - 1 ? total - 1 : start + base - 1;
      segments.push({ index: i, start, end, done: 0 });
    }
    return segments;
  }

  private async runSegments(signal: AbortSignal): Promise<void> {
    const pending = this.job.segments.filter((seg) => {
      const len = segLength(seg);
      return len < 0 || seg.done < len;
    });

    this.restartRequested = null;
    this.failure = null;

    const tasks = pending.map((seg) =>
      this.downloadSegment(seg, signal).catch((err: unknown) => {
        if (err instanceof RestartError) this.restartRequested ??= err;
        else if (!isAbortError(err)) this.failure ??= err instanceof Error ? err : new Error(String(err));
        // Dùng chung một nguồn: khi một đoạn hỏng phải dừng các đoạn còn lại
        // trước khi reset hoặc báo lỗi, tránh ghi chen vào file .part.
        if (!this.stopped) this.aborter?.abort();
        throw err;
      }),
    );

    await Promise.allSettled(tasks);

    if (this.stopped) throw abortError();
    if (this.restartRequested) {
      const err = this.restartRequested;
      this.restartRequested = null;
      throw err;
    }
    if (this.failure) {
      const err = this.failure;
      this.failure = null;
      throw err;
    }
  }

  private async downloadSegment(seg: SegmentState, signal: AbortSignal): Promise<void> {
    let attempt = 0;
    for (;;) {
      if (signal.aborted) throw abortError();
      try {
        await this.streamOnce(seg, signal);
        return;
      } catch (err) {
        if (signal.aborted || isAbortError(err)) throw abortError();
        if (err instanceof RestartError) throw err;
        if (!isRetryable(err) || attempt >= MAX_ATTEMPTS - 1) throw err;
        const delay = (err instanceof HttpError && err.retryAfterMs) || backoffMs(attempt);
        attempt += 1;
        await sleepAbortable(delay, signal);
      }
    }
  }

  private async streamOnce(seg: SegmentState, signal: AbortSignal): Promise<void> {
    const job = this.job;
    const from = seg.start + seg.done;
    const segmented = job.resumeSupported && job.totalBytes > 0 && seg.end >= 0;

    const headers: Record<string, string> = {};
    if (segmented) headers.range = `bytes=${from}-${seg.end}`;
    if (segmented && from > seg.start) {
      const validator = this.validator();
      if (validator) headers['if-range'] = validator;
    }

    const { res } = await openResponse({
      url: job.url,
      headers: { ...(job.headers ?? {}), ...headers },
      signal,
      timeoutMs: 30_000,
    });

    const status = res.statusCode ?? 0;

    if (status === 429 || (status >= 500 && status <= 599)) {
      const retryAfter = parseRetryAfter(res.headers['retry-after']);
      res.destroy();
      throw new HttpError(`Máy chủ báo HTTP ${status}`, status, retryAfter);
    }
    if (status >= 400) {
      res.destroy();
      throw new HttpError(`Máy chủ báo HTTP ${status}`, status);
    }
    if (status === 200 && segmented) {
      res.destroy();
      throw new RestartError('Nguồn đã thay đổi hoặc server bỏ qua Range');
    }
    if (status === 206) {
      const range = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(res.headers['content-range'] ?? '');
      if (!range) {
        res.destroy();
        throw new RestartError('Content-Range không hợp lệ');
      }
      if (segmented && Number(range[1]) !== from) {
        res.destroy();
        throw new RestartError('Server trả về offset khác yêu cầu');
      }
      if (job.totalBytes === 0 && range[3] !== '*') job.totalBytes = Number(range[3]);
    } else if (status === 200) {
      if (seg.done > 0) {
        res.destroy();
        throw new RestartError('Nguồn không hỗ trợ tải tiếp');
      }
      const len = Number(res.headers['content-length'] ?? 0);
      if (len > 0) job.totalBytes = len;
    }

    let written = seg.done;
    let idleTimer: NodeJS.Timeout | null = null;
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        res.destroy(new RetryableError('Kết nối bị đứng quá 25s, đang thử lại'));
      }, 25_000);
    };
    resetIdle();
    try {
      for await (const chunk of res) {
        resetIdle();
        if (signal.aborted) throw abortError();
        const buf = chunk as Buffer;
        const absolute = seg.start + written;
        let allowed = buf.length;
        if (job.totalBytes > 0 && absolute + allowed > job.totalBytes) {
          allowed = Math.max(0, job.totalBytes - absolute);
        }
        if (allowed > 0) {
          await this.handle!.write(buf, 0, allowed, absolute);
          written += allowed;
          seg.done = written;
        }
        await this.deps.limiter.take(buf.length, signal);
        this.emitPatch();
        if (allowed < buf.length) break;
      }
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
    }

    const expected = segLength(seg);
    if (expected >= 0 && seg.done !== expected) {
      throw new RetryableError(`Nhận thiếu dữ liệu (${seg.done}/${expected} byte)`);
    }
    if (seg.end < 0) {
      job.totalBytes = seg.done;
      seg.end = seg.done > 0 ? seg.done - 1 : -1;
    }
    this.recalc();
    this.emitPatch(true);
  }

  private recalc(): void {
    this.job.bytesDone = this.job.segments.reduce((sum, seg) => sum + seg.done, 0);
  }

  private cloneSegments(): SegmentState[] {
    return this.job.segments.map((seg) => ({ ...seg }));
  }

  private currentSpeed(): number {
    const now = Date.now();
    const bytes = this.job.bytesDone;
    this.samples.push({ t: now, bytes });
    while (this.samples.length > 2 && now - this.samples[0].t > 3000) this.samples.shift();
    const first = this.samples[0];
    const elapsed = now - first.t;
    if (elapsed < 300 || bytes <= first.bytes) return 0;
    return ((bytes - first.bytes) / elapsed) * 1000;
  }

  private emitPatch(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastEmit < EMIT_INTERVAL_MS) return;
    this.lastEmit = now;
    this.recalc();
    const speed = this.currentSpeed();
    this.job.speed = speed;
    this.deps.onPatch({
      id: this.job.id,
      status: this.job.status,
      bytesDone: this.job.bytesDone,
      totalBytes: this.job.totalBytes,
      speed,
      segments: this.cloneSegments(),
      lastTry: this.job.lastTry,
    });
  }

  private async checkpoint(): Promise<void> {
    if (!this.handle) return;
    try {
      await this.handle.sync();
    } catch {
      return;
    }
    this.deps.onCheckpoint(this.job);
  }

  private async finalize(): Promise<void> {
    const job = this.job;
    const got = job.segments.reduce((sum, seg) => sum + seg.done, 0);
    for (const seg of job.segments) {
      const len = segLength(seg);
      if (len >= 0 && seg.done !== len) {
        throw new Error(`Segment ${seg.index} chưa đủ dữ liệu (${seg.done}/${len} byte)`);
      }
      if (seg.start + seg.done !== seg.end + 1 && len >= 0) {
        throw new Error(`Offset segment ${seg.index} không khớp`);
      }
    }
    if (job.totalBytes > 0 && got !== job.totalBytes) {
      throw new Error(`Tổng dung lượng không khớp (${got}/${job.totalBytes} byte)`);
    }

    if (this.timer) clearInterval(this.timer);
    if (this.handle) {
      await this.handle.sync();
      await this.handle.close();
      this.handle = undefined;
    }

    const dir = path.dirname(job.savePath);
    const finalPath = ensureUniquePath(dir, path.basename(job.savePath));
    await fsp.rename(this.partPath, finalPath);

    job.savePath = finalPath;
    job.fileName = path.basename(finalPath);
    job.bytesDone = got;
    job.totalBytes = job.totalBytes > 0 ? job.totalBytes : got;
    job.status = 'complete';
    job.finishedAt = Date.now();
    job.speed = 0;
    job.error = undefined;
    this.deps.onPatch({
      id: job.id,
      status: 'complete',
      bytesDone: job.bytesDone,
      totalBytes: job.totalBytes,
      speed: 0,
      finishedAt: job.finishedAt,
      segments: this.cloneSegments(),
      savePath: job.savePath,
      fileName: job.fileName,
      error: null,
    });
  }

  private async resetFiles(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.handle) {
      try {
        await this.handle.close();
      } catch {
        /* ignore */
      }
      this.handle = undefined;
    }
    try {
      await fsp.rm(this.partPath, { force: true });
    } catch {
      /* ignore */
    }
  }

  private async cleanup(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.handle) {
      try {
        await this.handle.sync();
      } catch {
        /* ignore */
      }
      try {
        await this.handle.close();
      } catch {
        /* ignore */
      }
      this.handle = undefined;
    }
    this.deps.onCheckpoint(this.job);
  }
}
