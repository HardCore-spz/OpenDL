import path from 'node:path';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { DownloadTask } from './downloader';
import { HlsTask } from './hls';
import {
  YtdlpTask,
  getToolStatus,
  hasPlaylistContextUrl,
  isAudioFormatId,
  isMediaSiteUrl,
  isPurePlaylistOrChannelUrl,
  probePlaylistYtdlp,
  probeYtdlp,
  targetExtForFormat,
  type YtdlpProbeInfo,
} from './ytdlp';
import { RateLimiter } from './speed';
import { probeDownload } from './probe';
import {
  assertInside,
  categoryDir,
  detectCategory,
  ensureUniquePath,
  fileNameFromUrl,
  normalizeDownloadUrl,
  sanitizeFileName,
} from './paths';
import { readJson, writeJsonAtomic } from './store';
import type {
  AddUrlsPayload,
  Category,
  DownloadJob,
  InspectResult,
  JobPatch,
  Settings,
} from '../../src/shared/types';

export interface EngineEvents {
  patch: (patch: JobPatch) => void;
  changed: () => void;
  completed: (job: DownloadJob) => void;
  queueDrained?: () => void;
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

export class Engine {
  readonly jobs = new Map<string, DownloadJob>();
  settings: Settings;
  private tasks = new Map<string, { start(): Promise<void>; pause(): Promise<void> }>();
  private limiter = new RateLimiter();
  private saveTimer?: NodeJS.Timeout;
  private readonly jobsFile: string;
  private readonly settingsFile: string;

  constructor(
    readonly dataDir: string,
    private readonly defaults: Settings,
    private readonly events: EngineEvents,
  ) {
    this.settings = { ...defaults, categoryFolders: { ...defaults.categoryFolders } };
    this.jobsFile = path.join(dataDir, 'jobs.json');
    this.settingsFile = path.join(dataDir, 'settings.json');
  }

  init(): void {
    const loadedSettings = readJson<Partial<Settings>>(this.settingsFile, {});
    this.settings = {
      ...this.defaults,
      ...loadedSettings,
      categoryFolders: { ...this.defaults.categoryFolders, ...(loadedSettings.categoryFolders ?? {}) },
    };
    this.limiter.setRate(this.settings.speedLimitKBps);

    const loadedJobs = readJson<DownloadJob[]>(this.jobsFile, []);
    if (Array.isArray(loadedJobs)) {
      for (const job of loadedJobs) {
        if (!job || typeof job.id !== 'string' || typeof job.url !== 'string') continue;
        job.speed = 0;
        job.segments = Array.isArray(job.segments) ? job.segments : [];
        job.category = job.category ?? 'general';
        job.kind = job.kind === 'hls' || job.kind === 'ytdlp' || job.kind === 'relay' ? job.kind : 'http';
        job.status = job.status ?? 'paused';
        if (job.status === 'downloading' || job.status === 'connecting') job.status = 'paused';
        // Tự phục hồi sau khi tắt app: việc chưa xong và không phải "tải sau" thì vào hàng đợi.
        if (job.status !== 'complete' && !job.startLater) job.status = 'queued';
        this.jobs.set(job.id, job);
      }
    }
  }

  start(): void {
    this.pump();
  }

  list(): DownloadJob[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): DownloadJob | undefined {
    return this.jobs.get(id);
  }

  async addUrls(payload: AddUrlsPayload): Promise<{ added: number; errors: string[] }> {
    const errors: string[] = [];
    const created: DownloadJob[] = [];
    const rawUrls = Array.isArray(payload.urls) ? payload.urls : [];
    const expandedUrls: Array<{ url: string; presetTitle?: string }> = [];
    const tools = getToolStatus();

    for (const raw of rawUrls) {
      const url = normalizeDownloadUrl(String(raw ?? '').trim());
      if (!url) continue;
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        errors.push(`URL không hợp lệ: ${url}`);
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push(`Chỉ hỗ trợ http/https: ${url}`);
        continue;
      }

      // Nếu là link thuần Playlist YouTube / Kênh / Trang cá nhân TikTok -> tự động bung thành các video con.
      if (isPurePlaylistOrChannelUrl(url) && tools.ytdlp) {
        try {
          const pl = await probePlaylistYtdlp(url, payload.headers);
          for (const entry of pl.entries) {
            expandedUrls.push({ url: entry.url, presetTitle: entry.title });
          }
          continue;
        } catch (err) {
          errors.push(`Không quét được danh sách (${url}): ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
      }

      expandedUrls.push({ url });
    }

    const baseTime = Date.now();
    for (let i = 0; i < expandedUrls.length; i += 1) {
      const { url, presetTitle } = expandedUrls[i];
      const job: DownloadJob = {
        id: crypto.randomUUID(),
        url,
        fileName: presetTitle ? sanitizeFileName(`${presetTitle}.mp4`) : fileNameFromUrl(url),
        savePath: '',
        category: (payload.category as Category) ?? 'general',
        description: url,
        totalBytes: 0,
        bytesDone: 0,
        resumeSupported: false,
        segments: [],
        status: 'queued',
        speed: 0,
        createdAt: baseTime + i,
        headers: payload.headers,
        startLater: Boolean(payload.startLater),
        formatId: payload.formatId,
        kind: 'http',
      };
      this.jobs.set(job.id, job);
      created.push(job);
    }

    if (created.length > 0) this.events.changed();

    // Giới hạn tối đa 4 tác vụ prepareJob song song để tải playlist 50-200 video không ngốn CPU.
    const batchPayload: AddUrlsPayload =
      created.length > 1 ? { ...payload, fileName: undefined } : payload;
    let cursor = 0;
    const workers = Math.min(4, created.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const idx = cursor;
          cursor += 1;
          if (idx >= created.length) return;
          await this.prepareJob(created[idx], batchPayload);
        }
      }),
    );

    this.scheduleSave();
    this.pump();

    return { added: created.filter((job) => job.status !== 'error').length, errors };
  }

  /** Phân tích trước một URL (giống hộp thoại thông tin file của IDM) để biết file/video/playlist/chất lượng. */
  async inspectUrl(
    rawUrl: string,
    headers?: Record<string, string>,
    options?: { expandPlaylist?: boolean },
  ): Promise<InspectResult> {
    const url = normalizeDownloadUrl(String(rawUrl ?? '').trim());
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('URL không hợp lệ');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Chỉ hỗ trợ đường dẫn http/https');
    }

    const tools = getToolStatus();
    const hlsByExtension = /\.m3u8(\?|$)/i.test(url);

    if (hlsByExtension) {
      const base = fileNameFromUrl(url).replace(/\.[^.]*$/, '') || 'video';
      return {
        url,
        kind: 'hls',
        fileName: sanitizeFileName(`${base}.mp4`),
        category: 'video',
        totalBytes: 0,
        resumeSupported: false,
        contentType: 'application/vnd.apple.mpegurl',
        ytdlpAvailable: tools.ytdlp,
      };
    }

    const wantPlaylist = isPurePlaylistOrChannelUrl(url) || (Boolean(options?.expandPlaylist) && hasPlaylistContextUrl(url));
    if (wantPlaylist) {
      if (!tools.ytdlp) {
        return {
          url,
          kind: 'ytdlp',
          fileName: 'playlist.mp4',
          category: 'video',
          totalBytes: 0,
          resumeSupported: true,
          isPlaylist: true,
          warning: 'Nhận diện đây là Playlist / Kênh video nhưng chưa tìm thấy yt-dlp trên máy.',
          ytdlpAvailable: false,
        };
      }
      const pl = await probePlaylistYtdlp(url, headers);
      return {
        url,
        kind: 'ytdlp',
        fileName: sanitizeFileName(`${pl.title}.${pl.isAudioOnly ? 'mp3' : 'mp4'}`),
        category: pl.isAudioOnly ? 'music' : 'video',
        totalBytes: 0,
        resumeSupported: true,
        title: pl.title,
        uploader: pl.uploader,
        extractor: pl.extractor,
        formats: pl.formats,
        isPlaylist: true,
        playlistTitle: pl.title,
        playlistCount: pl.entries.length,
        entries: pl.entries,
        ytdlpAvailable: true,
      };
    }

    if (isMediaSiteUrl(url)) {
      if (!tools.ytdlp) {
        return {
          url,
          kind: 'ytdlp',
          fileName: sanitizeFileName(`${fileNameFromUrl(url)}.mp4`),
          category: 'video',
          totalBytes: 0,
          resumeSupported: true,
          warning: 'Nhận diện đây là trang video/media nhưng chưa tìm thấy yt-dlp trên máy.',
          ytdlpAvailable: false,
        };
      }
      const info = await probeYtdlp(url, headers);
      const res = this.inspectFromYtdlp(url, info, true);
      if (hasPlaylistContextUrl(url)) res.hasPlaylistContext = true;
      return res;
    }

    const probe = await probeDownload(url, headers);
    const isHls = (probe.contentType ?? '').toLowerCase().includes('mpegurl');
    if (isHls) {
      const base = (probe.fileName || fileNameFromUrl(url)).replace(/\.[^.]*$/, '') || 'video';
      return {
        url,
        kind: 'hls',
        fileName: sanitizeFileName(`${base}.mp4`),
        category: 'video',
        totalBytes: 0,
        resumeSupported: false,
        contentType: probe.contentType,
        ytdlpAvailable: tools.ytdlp,
      };
    }

    // Nếu server trả trang HTML (vd trang xem phim/video không nằm trong danh sách domain quen thuộc),
    // tự động thử trích xuất media qua yt-dlp.
    if (probe.isHtmlPage && tools.ytdlp) {
      try {
        const info = await probeYtdlp(probe.finalUrl || url, headers);
        return this.inspectFromYtdlp(url, info, true);
      } catch {
        /* không có video nhúng -> rơi xuống trả kết quả HTTP kèm cảnh báo */
      }
    }

    const fileName = sanitizeFileName(probe.fileName || fileNameFromUrl(url));
    const category = detectCategory(probe.finalUrl || url, probe.contentType, fileName);
    return {
      url,
      kind: 'http',
      fileName,
      category,
      totalBytes: probe.totalBytes,
      resumeSupported: probe.resumeSupported,
      contentType: probe.contentType,
      warning: probe.isHtmlPage
        ? 'Link này trả về trang HTML (không phải file tải trực tiếp và không phát hiện video nhúng).'
        : undefined,
      ytdlpAvailable: tools.ytdlp,
    };
  }

  private inspectFromYtdlp(url: string, info: YtdlpProbeInfo, ytdlpAvailable: boolean): InspectResult {
    const category: Category = info.isAudioOnly ? 'music' : 'video';
    const fileName = sanitizeFileName(`${info.title}.${info.defaultExt}`);
    return {
      url,
      kind: 'ytdlp',
      fileName,
      category,
      totalBytes: info.estimatedBytes,
      resumeSupported: true,
      title: info.title,
      uploader: info.uploader,
      extractor: info.extractor,
      durationSec: info.durationSec,
      thumbnail: info.thumbnail,
      formats: info.formats,
      ytdlpAvailable,
    };
  }

  private applyYtdlpInfo(job: DownloadJob, info: YtdlpProbeInfo, payload: AddUrlsPayload): void {
    const chosenFormat = payload.formatId || (info.isAudioOnly ? 'audio-mp3' : 'best');
    const ext = targetExtForFormat(chosenFormat, info.defaultExt);
    const audio = isAudioFormatId(chosenFormat) || info.isAudioOnly;
    const customName = (payload.fileName ?? '').trim();

    let fileName: string;
    if (customName) {
      const hasExt = /\.[a-z0-9]{2,5}$/i.test(customName);
      fileName = sanitizeFileName(hasExt ? customName : `${customName}.${ext}`);
    } else {
      fileName = sanitizeFileName(`${info.title}.${ext}`);
    }

    const matchedFormat = info.formats.find((f) => f.id === chosenFormat);
    job.kind = 'ytdlp';
    job.formatId = chosenFormat;
    job.mediaExtractor = info.extractor;
    job.resumeSupported = true;
    job.totalBytes = matchedFormat?.sizeBytes ?? info.estimatedBytes ?? 0;
    job.fileName = fileName;
    job.category = payload.category ?? (audio ? 'music' : 'video');
    job.description = info.uploader ? `${info.extractor} · ${info.uploader}` : `${info.extractor} · ${job.url}`;
    job.note = `Tự nhận diện ${info.extractor}${matchedFormat ? ` · ${matchedFormat.label}` : ''}`;
  }

  private async prepareJob(job: DownloadJob, payload: AddUrlsPayload): Promise<void> {
    const hlsByExtension = Boolean(payload.forceHls) || /\.m3u8(\?|$)/i.test(job.url);
    const mediaSite = !hlsByExtension && isMediaSiteUrl(job.url);
    const tools = getToolStatus();

    try {
      if (mediaSite) {
        const info = await probeYtdlp(job.url, job.headers);
        this.applyYtdlpInfo(job, info, payload);
      } else {
        let probe: Awaited<ReturnType<typeof probeDownload>> | null = null;
        try {
          probe = await probeDownload(job.url, job.headers);
        } catch (err) {
          if (!hlsByExtension) throw err;
        }

        const isHls = hlsByExtension || (probe?.contentType ?? '').toLowerCase().includes('mpegurl');
        let resolvedAsYtdlp = false;

        if (!isHls && probe?.isHtmlPage && tools.ytdlp) {
          try {
            const info = await probeYtdlp(probe.finalUrl || job.url, job.headers);
            this.applyYtdlpInfo(job, info, payload);
            resolvedAsYtdlp = true;
          } catch {
            /* không tìm thấy media nhúng -> tải thường như HTTP */
          }
        }

        if (!resolvedAsYtdlp) {
          const rawName =
            (payload.fileName ?? '').trim() || probe?.fileName || fileNameFromUrl(job.url);

          if (isHls) {
            job.kind = 'hls';
            job.resumeSupported = false;
            job.totalBytes = 0;
            job.fileName = sanitizeFileName(rawName.replace(/\.[^.]*$/, '') + '.mp4');
            job.category = payload.category ?? 'video';
          } else {
            job.kind = 'http';
            job.resumeSupported = Boolean(probe?.resumeSupported);
            job.totalBytes = probe?.totalBytes ?? 0;
            job.etag = probe?.etag;
            job.lastModified = probe?.lastModified;
            job.fileName = sanitizeFileName(rawName);
            job.category = payload.category ?? detectCategory(probe?.finalUrl || job.url, probe?.contentType, job.fileName);
          }
        }
      }

      const dir = categoryDir(this.settings, job.category);
      await fsp.mkdir(dir, { recursive: true });
      job.savePath = assertInside(this.settings.downloadRoot, ensureUniquePath(dir, job.fileName));
      job.status = job.startLater ? 'paused' : 'queued';
      job.error = undefined;
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
    }

    this.events.patch({
      id: job.id,
      status: job.status,
      totalBytes: job.totalBytes,
      segments: job.segments,
      resumeSupported: job.resumeSupported,
      etag: job.etag,
      lastModified: job.lastModified,
      error: job.error ?? null,
      savePath: job.savePath,
      fileName: job.fileName,
      category: job.category,
      kind: job.kind,
      description: job.description,
      note: job.note,
    });
    this.events.changed();
    this.scheduleSave();
  }

  async pause(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;
    const task = this.tasks.get(id);
    this.tasks.delete(id);
    if (task) await task.pause();
    if (job.status !== 'complete' && job.status !== 'error') {
      job.status = 'paused';
      job.speed = 0;
    }
    this.events.patch({ id, status: job.status, speed: 0 });
    this.events.changed();
    this.scheduleSave();
    this.pump();
  }

  async resume(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.status === 'complete' || job.status === 'downloading') return;
    if (!job.savePath) return;
    job.status = 'queued';
    job.error = undefined;
    job.startLater = false;
    this.events.patch({ id, status: 'queued', error: null });
    this.events.changed();
    this.pump();
  }

  /** Làm mới địa chỉ tải (Refresh URL kiểu IDM): đổi URL mới nhưng vẫn giữ file .part để tải tiếp. */
  async refreshUrl(id: string, rawNewUrl: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.status === 'complete') return;
    const normalized = normalizeDownloadUrl(String(rawNewUrl ?? '').trim());
    let parsed: URL;
    try {
      parsed = new URL(normalized);
    } catch {
      throw new Error('URL mới không hợp lệ');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Chỉ hỗ trợ đường dẫn http/https');
    }
    if (this.tasks.has(id)) {
      await this.pause(id);
    }
    job.url = normalized;
    job.error = undefined;
    job.startLater = false;
    job.note = 'Đã cập nhật link tải mới';
    if (!job.savePath) {
      await this.prepareJob(job, { urls: [normalized] });
    } else {
      job.status = 'queued';
      this.events.patch({ id, status: 'queued', error: null, note: job.note });
      this.events.changed();
      this.scheduleSave();
    }
    this.pump();
  }

  /** Cho phép main process cập nhật ghi chú kỹ thuật (vd kết quả quét virus). */
  setNote(id: string, note: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.note = note;
    this.events.patch({ id, note });
    this.scheduleSave();
  }

  registerExternalJob(job: DownloadJob): void {
    this.jobs.set(job.id, job);
    this.events.changed();
    this.scheduleSave();
  }

  patchExternalJob(patch: JobPatch): void {
    this.applyPatch(patch);
  }

  finishExternalJob(job: DownloadJob, error?: string): void {
    this.handleFinished(job, error);
  }

  async pauseAll(): Promise<void> {
    await Promise.all([...this.jobs.keys()].map((id) => this.pause(id)));
  }

  async resumeAll(): Promise<void> {
    await Promise.all([...this.jobs.keys()].map((id) => this.resume(id)));
  }

  async remove(id: string): Promise<void> {
    const task = this.tasks.get(id);
    this.tasks.delete(id);
    if (task) await task.pause();
    const job = this.jobs.get(id);
    if (job && job.savePath) {
      try {
        await fsp.rm(`${job.savePath}.part`, { force: true });
        await fsp.rm(`${job.savePath}.${job.id.slice(0, 8)}.hls`, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    this.jobs.delete(id);
    this.events.changed();
    this.scheduleSave();
    this.pump();
  }

  updateSettings(partial: Partial<Settings>): Settings {
    const merged: Settings = {
      ...this.settings,
      ...partial,
      categoryFolders: { ...this.settings.categoryFolders, ...(partial.categoryFolders ?? {}) },
    };

    merged.maxConcurrentDownloads = clampInt(merged.maxConcurrentDownloads, 1, 8, 2);
    merged.maxConnectionsPerFile = clampInt(merged.maxConnectionsPerFile, 1, 8, 8);
    merged.speedLimitKBps = clampInt(merged.speedLimitKBps, 0, 1_000_000, 0);
    merged.clipboardWatch = Boolean(merged.clipboardWatch);
    merged.closeToTray = Boolean(merged.closeToTray);
    merged.autoLaunch = Boolean(merged.autoLaunch);
    merged.theme = merged.theme === 'dark' ? 'dark' : 'light';
    merged.antivirusScan = Boolean(merged.antivirusScan);
    merged.afterComplete =
      merged.afterComplete === 'quit' || merged.afterComplete === 'sleep' || merged.afterComplete === 'shutdown'
        ? merged.afterComplete
        : 'none';
    const sched = String(merged.scheduleStartTime ?? '').trim();
    merged.scheduleStartTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(sched) ? sched : '';

    if (typeof merged.downloadRoot === 'string' && merged.downloadRoot.trim()) {
      merged.downloadRoot = path.resolve(merged.downloadRoot.trim());
    } else {
      merged.downloadRoot = this.defaults.downloadRoot;
    }

    for (const category of Object.keys(merged.categoryFolders) as Category[]) {
      const raw = String(merged.categoryFolders[category] ?? '');
      const clean = raw.replace(/[\\/:<>"|?*]+/g, '').replace(/^\.+/, '').trim();
      merged.categoryFolders[category] = clean || this.defaults.categoryFolders[category];
    }

    this.settings = merged;
    this.limiter.setRate(merged.speedLimitKBps);
    this.saveSettings();
    this.events.changed();
    this.pump();
    return this.settings;
  }

  async shutdown(): Promise<void> {
    const tasks = [...this.tasks.values()];
    this.tasks.clear();
    await Promise.all(tasks.map((task) => task.pause()));
    this.saveNow();
    this.saveSettings();
  }

  private pump(): void {
    const limit = Math.max(1, this.settings.maxConcurrentDownloads);
    let guard = 0;
    while (this.tasks.size < limit && guard < 100) {
      guard += 1;
      const next = [...this.jobs.values()].find(
        (job) => job.status === 'queued' && job.savePath && !this.tasks.has(job.id),
      );
      if (!next) break;
      this.startJob(next);
    }
  }

  private startJob(job: DownloadJob): void {
    job.status = 'connecting';
    job.error = undefined;
    const deps = {
      limiter: this.limiter,
      maxConnections: this.settings.maxConnectionsPerFile,
      onPatch: (patch: JobPatch) => this.applyPatch(patch),
      onCheckpoint: () => this.scheduleSave(),
      onFinished: (finished: DownloadJob, error?: string) => this.handleFinished(finished, error),
      onPaused: (paused: DownloadJob) => this.handlePaused(paused),
    };
    const task =
      job.kind === 'hls'
        ? new HlsTask(job, deps)
        : job.kind === 'ytdlp'
          ? new YtdlpTask(job, {
              maxConnections: this.settings.maxConnectionsPerFile,
              speedLimitKBps: this.settings.speedLimitKBps,
              onPatch: deps.onPatch,
              onCheckpoint: deps.onCheckpoint,
              onFinished: deps.onFinished,
              onPaused: deps.onPaused,
            })
          : new DownloadTask(job, deps);
    this.tasks.set(job.id, task);
    this.events.patch({ id: job.id, status: 'connecting', error: null });
    void task.start();
  }

  private applyPatch(patch: JobPatch): void {
    const job = this.jobs.get(patch.id);
    if (!job) return;
    if (patch.status !== undefined) job.status = patch.status;
    if (patch.bytesDone !== undefined) job.bytesDone = patch.bytesDone;
    if (patch.totalBytes !== undefined) job.totalBytes = patch.totalBytes;
    if (patch.speed !== undefined) job.speed = patch.speed;
    // Không gán lại job.segments từ patch: DownloadTask đang sở hữu mảng segment
    // và ghi trực tiếp vào các object đó. Gán bản clone sẽ làm mất tiến độ thật.
    if (patch.error !== undefined) job.error = patch.error ?? undefined;
    if (patch.finishedAt !== undefined) job.finishedAt = patch.finishedAt;
    if (patch.lastTry !== undefined) job.lastTry = patch.lastTry;
    if (patch.savePath !== undefined) job.savePath = patch.savePath;
    if (patch.fileName !== undefined) job.fileName = patch.fileName;
    if (patch.resumeSupported !== undefined) job.resumeSupported = patch.resumeSupported;
    if (patch.etag !== undefined) job.etag = patch.etag;
    if (patch.lastModified !== undefined) job.lastModified = patch.lastModified;
    if (patch.note !== undefined) job.note = patch.note;
    if (patch.category !== undefined) job.category = patch.category;
    if (patch.kind !== undefined) job.kind = patch.kind;
    if (patch.description !== undefined) job.description = patch.description;
    this.events.patch(patch);
  }

  private handleFinished(job: DownloadJob, error?: string): void {
    this.tasks.delete(job.id);
    if (error) {
      job.status = 'error';
      job.error = error;
    }
    this.events.changed();
    this.scheduleSave();
    if (!error) this.events.completed(job);
    this.pump();
    const stillActive = [...this.jobs.values()].some(
      (j) => j.status === 'downloading' || j.status === 'connecting' || j.status === 'queued',
    );
    if (!stillActive && !error) {
      this.events.queueDrained?.();
    }
  }

  private handlePaused(job: DownloadJob): void {
    this.tasks.delete(job.id);
    this.events.changed();
    this.scheduleSave();
    this.pump();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.saveNow();
    }, 500);
  }

  private saveNow(): void {
    try {
      writeJsonAtomic(this.jobsFile, this.list().map((job) => ({ ...job, speed: 0 })));
    } catch (err) {
      console.error('Không lưu được jobs.json', err);
    }
  }

  private saveSettings(): void {
    try {
      writeJsonAtomic(this.settingsFile, this.settings);
    } catch (err) {
      console.error('Không lưu được settings.json', err);
    }
  }
}
