import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { assertInside, categoryDir, ensureUniquePath, sanitizeFileName } from './paths';
import { stripFakeTsPrefix } from './hls';
import { getToolStatus } from './ytdlp';
import type { DownloadJob, JobPatch, SegmentState, Settings } from '../../src/shared/types';

export type RelayMode = 'hls' | 'record';

export interface RelayStartOptions {
  url: string;
  title?: string;
  fileName?: string;
  totalSegments?: number;
  mode: RelayMode;
  /** MIME gốc từ MediaRecorder (vd: video/webm;codecs=h264,opus hoặc vp9,opus). */
  mimeType?: string;
}

interface ActiveRelay {
  job: DownloadJob;
  mode: RelayMode;
  mimeType?: string;
  tmpDir: string;
  recordFile?: string;
  receivedSeqs: Set<number>;
  startedAt: number;
  lastTickAt: number;
  lastTickBytes: number;
}

export interface RelayHost {
  settings: Settings;
  registerExternalJob: (job: DownloadJob) => void;
  patchExternalJob: (patch: JobPatch) => void;
  finishExternalJob: (job: DownloadJob, error?: string) => void;
}

function runFfmpeg(args: string[]): Promise<void> {
  const ffmpegBin = getToolStatus().ffmpegPath ?? 'ffmpeg';
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin, ['-hide_banner', '-loglevel', 'error', ...args], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    child.on('error', (err) => reject(new Error(`Không chạy được ffmpeg: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg lỗi (mã ${code}): ${stderr.trim().split('\n').slice(-2).join(' ')}`));
    });
  });
}

async function appendFile(target: string, source: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const reader = fs.createReadStream(source);
    const writer = fs.createWriteStream(target, { flags: 'a' });
    reader.on('error', reject);
    writer.on('error', reject);
    writer.on('close', () => resolve());
    reader.pipe(writer);
  });
}

/** Quản lý các phiên nhận dữ liệu trực tiếp từ trình duyệt (Browser HLS Relay & Live Video Recorder). */
export class RelayManager {
  private readonly sessions = new Map<string, ActiveRelay>();

  constructor(private readonly host: RelayHost) {}

  async start(opts: RelayStartOptions): Promise<{ id: string; fileName: string }> {
    const mode: RelayMode = opts.mode === 'record' ? 'record' : 'hls';
    const hasFfmpeg = getToolStatus().ffmpeg;
    const isInputMp4 = /video\/mp4/i.test(opts.mimeType ?? '');
    const ext = mode === 'record' ? (hasFfmpeg || isInputMp4 ? '.mp4' : '.webm') : '.mp4';
    const rawTitle = (opts.fileName || opts.title || (mode === 'record' ? 'Ghi hinh video' : 'Video trinh duyet'))
      .replace(/\.[^.]{1,5}$/, '')
      .trim();
    const fileName = sanitizeFileName((rawTitle || 'video') + ext);

    const dir = categoryDir(this.host.settings, 'video');
    await fsp.mkdir(dir, { recursive: true });
    const savePath = assertInside(this.host.settings.downloadRoot, ensureUniquePath(dir, fileName));
    const id = crypto.randomUUID();
    const tmpDir = `${savePath}.${id.slice(0, 8)}.relay`;
    await fsp.mkdir(tmpDir, { recursive: true });

    const totalSegments = Math.max(0, Math.min(20_000, Math.round(Number(opts.totalSegments ?? 0)) || 0));
    const segments: SegmentState[] =
      mode === 'hls' && totalSegments > 0
        ? Array.from({ length: totalSegments }, (_, index) => ({
            index,
            start: index,
            end: index + 1,
            done: 0,
          }))
        : [];

    const now = Date.now();
    const job: DownloadJob = {
      id,
      url: opts.url || 'browser://relay',
      fileName: sanitizeFileName(path.basename(savePath)),
      savePath,
      category: 'video',
      description: mode === 'record' ? 'Ghi hình trực tiếp từ trình duyệt' : `Tải HLS qua trình duyệt · ${opts.url}`,
      totalBytes: 0,
      bytesDone: 0,
      resumeSupported: false,
      segments,
      status: 'downloading',
      kind: 'relay',
      note: mode === 'record' ? 'Đang ghi hình video từ trình duyệt...' : 'Đang nhận segment HLS từ trình duyệt...',
      speed: 0,
      createdAt: now,
      lastTry: now,
    };

    const session: ActiveRelay = {
      job,
      mode,
      mimeType: opts.mimeType,
      tmpDir,
      recordFile: mode === 'record' ? path.join(tmpDir, isInputMp4 ? 'record.mp4' : 'record.webm') : undefined,
      receivedSeqs: new Set<number>(),
      startedAt: now,
      lastTickAt: now,
      lastTickBytes: 0,
    };
    this.sessions.set(id, session);
    this.host.registerExternalJob(job);

    return { id, fileName: job.fileName };
  }

  async writeChunk(id: string, seq: number, raw: Buffer, isFmp4 = false): Promise<{ bytesDone: number }> {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Phiên tải không tồn tại hoặc đã kết thúc');

    if (session.mode === 'record') {
      await fsp.appendFile(session.recordFile!, raw);
    } else {
      const data = isFmp4 ? raw : stripFakeTsPrefix(raw);
      const segFile = path.join(session.tmpDir, `seg-${String(seq).padStart(6, '0')}.part`);
      await fsp.writeFile(segFile, data);
      session.receivedSeqs.add(seq);
      const slot = session.job.segments[seq];
      if (slot) slot.done = 1;
    }

    session.job.bytesDone += raw.length;
    const now = Date.now();
    const elapsed = (now - session.lastTickAt) / 1000;
    if (elapsed >= 0.4) {
      session.job.speed = Math.round((session.job.bytesDone - session.lastTickBytes) / elapsed);
      session.lastTickAt = now;
      session.lastTickBytes = session.job.bytesDone;
    }

    const doneCount = session.receivedSeqs.size;
    const totalCount = session.job.segments.length;
    const note =
      session.mode === 'record'
        ? 'Đang ghi hình trực tiếp từ trình duyệt...'
        : totalCount > 0
          ? `Tải qua trình duyệt: ${doneCount}/${totalCount} đoạn`
          : `Tải qua trình duyệt: ${doneCount} đoạn`;

    session.job.note = note;
    this.host.patchExternalJob({
      id: session.job.id,
      status: 'downloading',
      bytesDone: session.job.bytesDone,
      speed: session.job.speed,
      segments: session.job.segments,
      note,
    });

    return { bytesDone: session.job.bytesDone };
  }

  async finish(id: string, opts?: { isFmp4?: boolean }): Promise<{ savePath: string; fileName: string; totalBytes: number }> {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Phiên tải không tồn tại');
    this.sessions.delete(id);

    const job = session.job;
    try {
      if (session.mode === 'record') {
        if (!session.recordFile || !fs.existsSync(session.recordFile)) {
          throw new Error('Không có dữ liệu video nào được ghi');
        }
        const tools = getToolStatus();
        const isAlreadyH264 = /(avc1|h264)/i.test(session.mimeType ?? '');

        if (tools.ffmpeg) {
          job.note = isAlreadyH264
            ? 'Đang đóng gói MP4 H.264 (ffmpeg)...'
            : 'Đang chuyển sang MP4 H.264 8-bit (ffmpeg)...';
          this.host.patchExternalJob({ id: job.id, speed: 0, note: job.note });

          let converted = false;
          if (isAlreadyH264) {
            try {
              await runFfmpeg([
                '-y',
                '-i',
                session.recordFile,
                '-c:v',
                'copy',
                '-c:a',
                'aac',
                '-b:a',
                '192k',
                '-movflags',
                '+faststart',
                job.savePath,
              ]);
              converted = true;
              job.note = 'Đã ghi hình xong · MP4 H.264 8-bit';
            } catch {
              /* rơi xuống chuyển mã H.264 chuẩn */
            }
          }

          if (!converted) {
            try {
              await runFfmpeg([
                '-y',
                '-i',
                session.recordFile,
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-crf',
                '20',
                '-pix_fmt',
                'yuv420p',
                '-c:a',
                'aac',
                '-b:a',
                '192k',
                '-movflags',
                '+faststart',
                job.savePath,
              ]);
              converted = true;
              job.note = 'Đã ghi hình & chuyển sang MP4 H.264 8-bit';
            } catch {
              /* giữ lại file gốc để không mất bản ghi */
            }
          }

          if (!converted) {
            const fallbackExt = path.extname(session.recordFile) || '.webm';
            const fallbackPath = job.savePath.replace(/\.[^.]+$/, fallbackExt);
            await fsp.rename(session.recordFile, fallbackPath);
            job.savePath = fallbackPath;
            job.fileName = sanitizeFileName(path.basename(fallbackPath));
            job.note = 'Đã lưu bản ghi gốc (không chuyển mã được qua ffmpeg)';
          }
        } else {
          await fsp.rename(session.recordFile, job.savePath);
          job.note = 'Đã ghi hình xong từ trình duyệt';
        }
      } else {
        const isFmp4 = Boolean(opts?.isFmp4);
        const entries = (await fsp.readdir(session.tmpDir))
          .filter((name) => name.startsWith('seg-') && name.endsWith('.part'))
          .sort();
        if (entries.length === 0) {
          throw new Error('Không nhận được đoạn video nào từ trình duyệt');
        }

        job.note = `Đang ghép ${entries.length} đoạn video...`;
        this.host.patchExternalJob({ id: job.id, speed: 0, note: job.note });

        const mergedFile = path.join(session.tmpDir, isFmp4 ? 'video.mp4' : 'video.ts');
        await fsp.writeFile(mergedFile, Buffer.alloc(0));
        for (const name of entries) {
          const segPath = path.join(session.tmpDir, name);
          await appendFile(mergedFile, segPath);
          await fsp.rm(segPath, { force: true });
        }

        const tools = getToolStatus();
        if (!isFmp4 && tools.ffmpeg) {
          job.note = 'Đang đóng gói MP4 (ffmpeg)...';
          this.host.patchExternalJob({ id: job.id, speed: 0, note: job.note });
          try {
            await runFfmpeg(['-y', '-i', mergedFile, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', job.savePath]);
            job.note = `Đã tải qua trình duyệt & đóng gói MP4 (${entries.length} đoạn)`;
          } catch {
            // Fallback nếu stream không cần aac_adtstoasc
            await runFfmpeg(['-y', '-i', mergedFile, '-c', 'copy', '-movflags', '+faststart', job.savePath]);
            job.note = `Đã tải qua trình duyệt & đóng gói MP4 (${entries.length} đoạn)`;
          }
        } else if (isFmp4) {
          await fsp.rename(mergedFile, job.savePath);
          job.note = `Đã tải qua trình duyệt (${entries.length} đoạn fMP4)`;
        } else {
          const tsPath = job.savePath.replace(/\.mp4$/i, '.ts');
          await fsp.rename(mergedFile, tsPath);
          job.savePath = tsPath;
          job.fileName = sanitizeFileName(path.basename(tsPath));
          job.note = `Đã tải qua trình duyệt (${entries.length} đoạn TS, không có ffmpeg)`;
        }
      }

      const stat = await fsp.stat(job.savePath);
      job.totalBytes = stat.size;
      job.bytesDone = stat.size;
      job.status = 'complete';
      job.speed = 0;
      job.finishedAt = Date.now();
      job.error = undefined;

      this.host.patchExternalJob({
        id: job.id,
        status: 'complete',
        savePath: job.savePath,
        fileName: job.fileName,
        totalBytes: job.totalBytes,
        bytesDone: job.bytesDone,
        speed: 0,
        finishedAt: job.finishedAt,
        note: job.note,
        error: null,
      });
      this.host.finishExternalJob(job);
      return { savePath: job.savePath, fileName: job.fileName, totalBytes: job.totalBytes };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      job.status = 'error';
      job.speed = 0;
      job.error = message;
      this.host.patchExternalJob({ id: job.id, status: 'error', speed: 0, error: message });
      this.host.finishExternalJob(job, message);
      throw err;
    } finally {
      await fsp.rm(session.tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async abort(id: string, reason?: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await fsp.rm(session.tmpDir, { recursive: true, force: true }).catch(() => undefined);

    const job = session.job;
    job.speed = 0;
    if (reason) {
      job.status = 'error';
      job.error = reason;
      this.host.patchExternalJob({ id: job.id, status: 'error', speed: 0, error: reason });
      this.host.finishExternalJob(job, reason);
    } else {
      job.status = 'paused';
      this.host.patchExternalJob({ id: job.id, status: 'paused', speed: 0, note: 'Đã dừng bởi người dùng' });
      this.host.finishExternalJob(job, 'Đã dừng');
    }
  }
}
