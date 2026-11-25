import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { sanitizeFileName } from './paths';
import type {
  DownloadJob,
  JobPatch,
  MediaFormatOption,
  PlaylistEntry,
  ToolStatus,
} from '../../src/shared/types';

export interface YtdlpPlaylistInfo {
  title: string;
  uploader?: string;
  extractor: string;
  entries: PlaylistEntry[];
  formats: MediaFormatOption[];
  isAudioOnly: boolean;
}

export interface YtdlpDeps {
  maxConnections: number;
  speedLimitKBps: number;
  onPatch: (patch: JobPatch) => void;
  onCheckpoint: (job: DownloadJob) => void;
  onFinished: (job: DownloadJob, error?: string) => void;
  onPaused: (job: DownloadJob) => void;
}

export interface YtdlpProbeInfo {
  title: string;
  uploader?: string;
  extractor: string;
  durationSec?: number;
  thumbnail?: string;
  isAudioOnly: boolean;
  defaultExt: string;
  estimatedBytes: number;
  formats: MediaFormatOption[];
}

export interface YtdlpProgress {
  downloadedBytes: number;
  totalBytes: number;
  speed: number;
  status: string;
}

const DIRECT_FILE_EXT =
  /\.(mp4|mkv|avi|mov|webm|flv|wmv|m4v|mp3|flac|wav|m4a|aac|ogg|opus|zip|rar|7z|gz|tgz|tar|iso|pdf|docx?|xlsx?|pptx?|exe|msi|apk|dmg|deb|rpm|m3u8|ts|jpg|jpeg|png|webp|gif)(\?|#|$)/i;

const MEDIA_SITE_PATTERNS: RegExp[] = [
  // YouTube (video, shorts, live, playlist, channel, YouTube Music)
  /^https?:\/\/([a-z0-9-]+\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i,
  // TikTok (video, photo, profile @user, short links)
  /^https?:\/\/([a-z0-9-]+\.)?tiktok\.com\//i,
  // Facebook & Instagram & Threads
  /^https?:\/\/(fb\.watch|([a-z0-9-]+\.)?facebook\.com\/(watch|reel|reels|videos|share\/[vr]|posts\/|story\.php|.*\/videos\/))/i,
  /^https?:\/\/([a-z0-9-]+\.)?instagram\.com\/(reel|reels|p|tv|stories)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?threads\.(net|com)\//i,
  // X / Twitter / Bluesky
  /^https?:\/\/([a-z0-9-]+\.)?(x\.com|twitter\.com)\/[^/]+\/status\/\d+/i,
  /^https?:\/\/([a-z0-9-]+\.)?bsky\.app\/profile\/[^/]+\/post\//i,
  // Douyin, Bilibili, Xiaohongshu, Weibo, Niconico
  /^https?:\/\/([a-z0-9-]+\.)?douyin\.com\//i,
  /^https?:\/\/([a-z0-9-]+\.)?(bilibili\.com|b23\.tv)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?(xiaohongshu\.com|xhslink\.com)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?weibo\.(com|cn)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?nicovideo\.jp\/watch\//i,
  // Video platforms: Vimeo, Dailymotion, Twitch, Kick, Rumble, Reddit, Pinterest, VK, OK.ru, Rutube
  /^https?:\/\/([a-z0-9-]+\.)?vimeo\.com\//i,
  /^https?:\/\/([a-z0-9-]+\.)?dailymotion\.com\/(video|playlist)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?twitch\.tv\/(videos\/\d+|[^/]+\/clip\/|collections\/)/i,
  /^https?:\/\/([a-z0-9-]+\.)?kick\.com\//i,
  /^https?:\/\/([a-z0-9-]+\.)?rumble\.com\//i,
  /^https?:\/\/(v\.redd\.it\/|([a-z0-9-]+\.)?reddit\.com\/r\/[^/]+\/comments\/)/i,
  /^https?:\/\/([a-z0-9-]+\.)?(pinterest\.com\/pin\/|pin\.it\/)/i,
  /^https?:\/\/([a-z0-9-]+\.)?(streamable\.com|loom\.com\/share|ok\.ru\/video|vk\.com\/(video|clip)|vkvideo\.ru|rutube\.ru\/video)/i,
  // Nhạc & Podcast: SoundCloud, Bandcamp, Mixcloud, Audiomack, TED, ZingMP3, NhacCuaTui
  /^https?:\/\/([a-z0-9-]+\.)?soundcloud\.com\//i,
  /^https?:\/\/([a-z0-9-]+\.)?bandcamp\.com\/(track|album)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?mixcloud\.com\//i,
  /^https?:\/\/([a-z0-9-]+\.)?audiomack\.com\//i,
  /^https?:\/\/([a-z0-9-]+\.)?ted\.com\/talks\//i,
  /^https?:\/\/([a-z0-9-]+\.)?(zingmp3\.vn|nhaccuatui\.com)\//i,
];

const PURE_PLAYLIST_PATTERNS: RegExp[] = [
  // YouTube playlist hoặc kênh (@handle, /channel/, /c/, /user/)
  /^https?:\/\/([a-z0-9-]+\.)?youtube\.com\/playlist\?.*list=/i,
  /^https?:\/\/([a-z0-9-]+\.)?youtube\.com\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)(\/(videos|shorts|streams|playlists))?\/?(\?.*)?$/i,
  // Trang cá nhân TikTok (@username) — tải toàn bộ video của kênh
  /^https?:\/\/([a-z0-9-]+\.)?tiktok\.com\/@[^/?#]+\/?(\?.*)?$/i,
  // SoundCloud playlist/sets
  /^https?:\/\/([a-z0-9-]+\.)?soundcloud\.com\/[^/?#]+\/sets\/[^/?#]+/i,
  // Bandcamp album
  /^https?:\/\/([a-z0-9-]+\.)?bandcamp\.com\/album\/[^/?#]+/i,
  // Bilibili space / medialist
  /^https?:\/\/space\.bilibili\.com\/\d+/i,
  /^https?:\/\/([a-z0-9-]+\.)?bilibili\.com\/(medialist|list)\//i,
  // Vimeo album / showcase & Dailymotion playlist
  /^https?:\/\/([a-z0-9-]+\.)?vimeo\.com\/(album|showcase|channels)\//i,
  /^https?:\/\/([a-z0-9-]+\.)?dailymotion\.com\/playlist\//i,
];

/** Nhận diện nhanh các link trang video/audio phổ biến (YouTube, TikTok, Facebook, X, Douyin, Bilibili, SoundCloud...). */
export function isMediaSiteUrl(rawUrl: string): boolean {
  const url = String(rawUrl ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return false;
  if (DIRECT_FILE_EXT.test(url)) return false;
  return MEDIA_SITE_PATTERNS.some((re) => re.test(url));
}

/** True nếu URL là trang danh sách phát / kênh / trang cá nhân nhiều video (tự động quét danh sách). */
export function isPurePlaylistOrChannelUrl(rawUrl: string): boolean {
  const url = String(rawUrl ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return false;
  if (DIRECT_FILE_EXT.test(url)) return false;
  return PURE_PLAYLIST_PATTERNS.some((re) => re.test(url));
}

/** True nếu là link video đơn nhưng có kèm ngữ cảnh playlist (vd youtube.com/watch?v=...&list=...). */
export function hasPlaylistContextUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (!/(^|\.)youtube\.com$/i.test(u.hostname)) return false;
    return u.pathname === '/watch' && u.searchParams.has('list') && u.searchParams.has('v');
  } catch {
    return false;
  }
}

export const DEFAULT_PLAYLIST_FORMATS: MediaFormatOption[] = [
  { id: 'best', label: 'Tốt nhất (MP4)', ext: 'mp4', kind: 'video' },
  { id: '1080', label: '1080p · Full HD (MP4)', ext: 'mp4', kind: 'video' },
  { id: '720', label: '720p · HD (MP4)', ext: 'mp4', kind: 'video' },
  { id: '480', label: '480p (MP4)', ext: 'mp4', kind: 'video' },
  { id: '360', label: '360p (MP4)', ext: 'mp4', kind: 'video' },
  { id: 'audio-mp3', label: 'Chỉ âm thanh (MP3)', ext: 'mp3', kind: 'audio' },
  { id: 'audio-m4a', label: 'Chỉ âm thanh (M4A)', ext: 'm4a', kind: 'audio' },
];

let cachedTools: ToolStatus | null = null;

function findOnPath(exeName: string): string | undefined {
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const res = spawnSync(cmd, [exeName], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && fs.existsSync(line));
      if (first) return first;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

function findInCandidates(candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function getToolStatus(forceRefresh = false): ToolStatus {
  if (cachedTools && !forceRefresh) return cachedTools;

  const resourcesBin = process.resourcesPath ? path.join(process.resourcesPath, 'bin') : '';
  const exeDir = path.dirname(process.execPath);
  const localApp = process.env.LOCALAPPDATA ?? '';
  const userProfile = process.env.USERPROFILE ?? '';

  const ytdlpCandidates = [
    path.join(resourcesBin, 'yt-dlp.exe'),
    path.join(exeDir, 'yt-dlp.exe'),
    path.join(userProfile, 'scoop', 'shims', 'yt-dlp.exe'),
    path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe'),
  ];

  const ffmpegCandidates = [
    path.join(resourcesBin, 'ffmpeg.exe'),
    path.join(exeDir, 'ffmpeg.exe'),
    'C:\\ffmpeg\\bin\\ffmpeg.exe',
    path.join(userProfile, 'scoop', 'shims', 'ffmpeg.exe'),
    path.join(localApp, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
  ];

  const ytdlpPath = findInCandidates(ytdlpCandidates) ?? findOnPath('yt-dlp');
  const ffmpegPath = findInCandidates(ffmpegCandidates) ?? findOnPath('ffmpeg');

  cachedTools = {
    ytdlp: Boolean(ytdlpPath),
    ytdlpPath,
    ffmpeg: Boolean(ffmpegPath),
    ffmpegPath,
  };
  return cachedTools;
}

export function isAudioFormatId(formatId?: string): boolean {
  return formatId === 'audio-mp3' || formatId === 'audio-m4a';
}

export function targetExtForFormat(formatId?: string, defaultExt = 'mp4'): string {
  if (formatId === 'audio-mp3') return 'mp3';
  if (formatId === 'audio-m4a') return 'm4a';
  if (defaultExt && /^[a-z0-9]{2,5}$/i.test(defaultExt)) return defaultExt.toLowerCase();
  return 'mp4';
}

interface RawYtdlpFormat {
  format_id?: string;
  ext?: string;
  vcodec?: string;
  acodec?: string;
  height?: number;
  width?: number;
  fps?: number;
  tbr?: number;
  abr?: number;
  filesize?: number;
  filesize_approx?: number;
}

interface RawYtdlpJson {
  id?: string;
  url?: string;
  webpage_url?: string;
  ie_key?: string;
  title?: string;
  fulltitle?: string;
  uploader?: string;
  channel?: string;
  extractor_key?: string;
  extractor?: string;
  duration?: number;
  thumbnail?: string;
  ext?: string;
  filesize?: number;
  filesize_approx?: number;
  formats?: RawYtdlpFormat[];
  entries?: RawYtdlpJson[];
}

/** Chuẩn hoá danh sách entries từ output `--flat-playlist --dump-single-json` (hỗ trợ cả kênh lồng tab). */
export function normalizePlaylistEntries(raw: RawYtdlpJson, sourceUrl: string): PlaylistEntry[] {
  const results: PlaylistEntry[] = [];
  const seen = new Set<string>();
  const isYoutube = /(youtube\.com|youtu\.be)/i.test(sourceUrl);

  const collect = (node: RawYtdlpJson) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.entries) && node.entries.length > 0) {
      for (const child of node.entries) collect(child);
      return;
    }

    let itemUrl = (node.webpage_url || node.url || '').trim();
    if (!itemUrl && node.id && isYoutube) {
      itemUrl = `https://www.youtube.com/watch?v=${node.id}`;
    } else if (itemUrl && !/^https?:\/\//i.test(itemUrl)) {
      if (isYoutube || /youtube/i.test(node.ie_key ?? '')) {
        itemUrl = `https://www.youtube.com/watch?v=${itemUrl}`;
      } else {
        try {
          itemUrl = new URL(itemUrl, sourceUrl).toString();
        } catch {
          return;
        }
      }
    }

    if (!/^https?:\/\//i.test(itemUrl) || seen.has(itemUrl)) return;
    seen.add(itemUrl);

    const title = (node.title || node.fulltitle || node.id || itemUrl).trim();
    // Bỏ qua video đã bị ẩn/xoá trên YouTube
    if (/^\[(Deleted|Private) video\]$/i.test(title)) return;

    results.push({
      url: itemUrl,
      title,
      durationSec: typeof node.duration === 'number' && node.duration > 0 ? Math.round(node.duration) : undefined,
      uploader: node.uploader || node.channel || undefined,
    });
  };

  collect(raw);
  return results;
}

function estimateFormatSize(fmt: RawYtdlpFormat, durationSec?: number): number {
  if (typeof fmt.filesize === 'number' && fmt.filesize > 0) return fmt.filesize;
  if (typeof fmt.filesize_approx === 'number' && fmt.filesize_approx > 0) return fmt.filesize_approx;
  if (durationSec && durationSec > 0 && typeof fmt.tbr === 'number' && fmt.tbr > 0) {
    return Math.round((fmt.tbr * 1000 * durationSec) / 8);
  }
  return 0;
}

export function buildFormatOptions(raw: RawYtdlpJson): {
  formats: MediaFormatOption[];
  isAudioOnly: boolean;
  estimatedBytes: number;
} {
  const duration = typeof raw.duration === 'number' && raw.duration > 0 ? raw.duration : undefined;
  const list = Array.isArray(raw.formats) ? raw.formats : [];

  const videoFormats = list.filter((f) => f.vcodec && f.vcodec !== 'none' && typeof f.height === 'number' && f.height > 0);
  const audioFormats = list.filter((f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'));

  const bestAudioBytes = audioFormats.reduce((max, f) => Math.max(max, estimateFormatSize(f, duration)), 0);
  const byHeight = new Map<number, number>();
  for (const f of videoFormats) {
    const h = Number(f.height);
    if (!Number.isFinite(h) || h < 144) continue;
    // Chuẩn hoá nhẹ về các mốc quen thuộc nếu sát nhau.
    const bucket = h >= 2100 ? 2160 : h >= 1400 ? 1440 : h >= 1000 ? 1080 : h >= 700 ? 720 : h >= 460 ? 480 : h >= 340 ? 360 : 240;
    const size = estimateFormatSize(f, duration) + (f.acodec && f.acodec !== 'none' ? 0 : bestAudioBytes);
    const prev = byHeight.get(bucket) ?? 0;
    if (size >= prev) byHeight.set(bucket, size);
  }

  const heights = [...byHeight.keys()].sort((a, b) => b - a);
  const isAudioOnly = heights.length === 0 && (audioFormats.length > 0 || (raw.ext ?? '').match(/^(mp3|m4a|ogg|opus|wav|flac)$/i) !== null);
  const options: MediaFormatOption[] = [];

  if (!isAudioOnly) {
    const topHeight = heights[0];
    const topSize = topHeight ? byHeight.get(topHeight) ?? 0 : Number(raw.filesize ?? raw.filesize_approx ?? 0) || 0;
    options.push({
      id: 'best',
      label: topHeight ? `Tốt nhất (${topHeight}p MP4)` : 'Tốt nhất (MP4)',
      ext: 'mp4',
      kind: 'video',
      sizeBytes: topSize || undefined,
    });

    const qualityLabel = (h: number): string => {
      if (h >= 2160) return '2160p · 4K (MP4)';
      if (h >= 1440) return '1440p · 2K (MP4)';
      if (h >= 1080) return '1080p · Full HD (MP4)';
      if (h >= 720) return '720p · HD (MP4)';
      return `${h}p (MP4)`;
    };

    for (const h of heights) {
      options.push({
        id: String(h),
        label: qualityLabel(h),
        ext: 'mp4',
        kind: 'video',
        sizeBytes: byHeight.get(h) || undefined,
      });
    }
  }

  options.push({
    id: 'audio-mp3',
    label: 'Chỉ âm thanh (MP3)',
    ext: 'mp3',
    kind: 'audio',
    sizeBytes: bestAudioBytes || undefined,
  });
  options.push({
    id: 'audio-m4a',
    label: 'Chỉ âm thanh (M4A)',
    ext: 'm4a',
    kind: 'audio',
    sizeBytes: bestAudioBytes || undefined,
  });

  const estimatedBytes = options[0]?.sizeBytes ?? (Number(raw.filesize ?? raw.filesize_approx ?? 0) || 0);
  return { formats: options, isAudioOnly, estimatedBytes };
}

/** Gọi yt-dlp để lấy thông tin video/audio mà không tải xuống. */
export async function probeYtdlp(
  url: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<YtdlpProbeInfo> {
  const tools = getToolStatus();
  if (!tools.ytdlp || !tools.ytdlpPath) {
    throw new Error('Chưa tìm thấy yt-dlp trên máy — hãy cài yt-dlp để tải video từ YouTube/TikTok/Facebook');
  }

  const args = [
    '--no-playlist',
    '--dump-single-json',
    '--no-warnings',
    '--skip-download',
    '--socket-timeout',
    '15',
  ];
  if (headers?.referer) args.push('--referer', headers.referer);
  if (headers?.cookie) args.push('--add-header', `Cookie:${headers.cookie}`);
  if (headers?.authorization) args.push('--add-header', `Authorization:${headers.authorization}`);
  args.push('--', url);

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(tools.ytdlpPath!, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = () => {
      killProcessTree(child);
      finish(() => reject(new Error('Đã huỷ phân tích link')));
    };

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(() => reject(new Error('Phân tích link media quá thời gian (25s)')));
    }, 25_000);

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk));
    child.on('error', (err) => finish(() => reject(err)));
    child.on('close', (code) => {
      const out = Buffer.concat(outChunks).toString('utf8').trim();
      const err = Buffer.concat(errChunks).toString('utf8').trim();
      if (code === 0 && out) {
        finish(() => resolve(out));
      } else {
        const cleanErr = err.split(/\r?\n/).filter((l) => l.trim()).pop() || `yt-dlp thoát với mã ${code}`;
        finish(() => reject(new Error(cleanErr.replace(/^ERROR:\s*/i, ''))));
      }
    });
  });

  let parsed = JSON.parse(stdout) as RawYtdlpJson;
  if (Array.isArray(parsed.entries) && parsed.entries.length > 0 && !parsed.formats) {
    parsed = parsed.entries[0] ?? parsed;
  }

  const title = (parsed.title || parsed.fulltitle || 'video').trim();
  const extractor = (parsed.extractor_key || parsed.extractor || 'Media').trim();
  const { formats, isAudioOnly, estimatedBytes } = buildFormatOptions(parsed);

  return {
    title,
    uploader: parsed.uploader || parsed.channel || undefined,
    extractor,
    durationSec: typeof parsed.duration === 'number' && parsed.duration > 0 ? Math.round(parsed.duration) : undefined,
    thumbnail: typeof parsed.thumbnail === 'string' ? parsed.thumbnail : undefined,
    isAudioOnly,
    defaultExt: isAudioOnly ? 'mp3' : 'mp4',
    estimatedBytes,
    formats,
  };
}

/** Quét nhanh danh sách video của Playlist / Kênh YouTube / Trang cá nhân TikTok bằng `--flat-playlist`. */
export async function probePlaylistYtdlp(
  url: string,
  headers?: Record<string, string>,
  maxEntries = 200,
  signal?: AbortSignal,
): Promise<YtdlpPlaylistInfo> {
  const tools = getToolStatus();
  if (!tools.ytdlp || !tools.ytdlpPath) {
    throw new Error('Chưa tìm thấy yt-dlp trên máy — hãy cài yt-dlp để tải playlist / kênh');
  }

  const args = [
    '--flat-playlist',
    '--dump-single-json',
    '--no-warnings',
    '--skip-download',
    '--ignore-errors',
    '--playlist-end',
    String(Math.min(Math.max(1, maxEntries), 300)),
    '--socket-timeout',
    '15',
  ];
  if (headers?.referer) args.push('--referer', headers.referer);
  if (headers?.cookie) args.push('--add-header', `Cookie:${headers.cookie}`);
  if (headers?.authorization) args.push('--add-header', `Authorization:${headers.authorization}`);
  args.push('--', url);

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(tools.ytdlpPath!, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = () => {
      killProcessTree(child);
      finish(() => reject(new Error('Đã huỷ quét danh sách')));
    };

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(() => reject(new Error('Quét danh sách quá thời gian (45s)')));
    }, 45_000);

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk));
    child.on('error', (err) => finish(() => reject(err)));
    child.on('close', (code) => {
      const out = Buffer.concat(outChunks).toString('utf8').trim();
      const err = Buffer.concat(errChunks).toString('utf8').trim();
      if (out) {
        finish(() => resolve(out));
      } else {
        const cleanErr = err.split(/\r?\n/).filter((l) => l.trim()).pop() || `yt-dlp thoát với mã ${code}`;
        finish(() => reject(new Error(cleanErr.replace(/^ERROR:\s*/i, ''))));
      }
    });
  });

  const parsed = JSON.parse(stdout) as RawYtdlpJson;
  const entries = normalizePlaylistEntries(parsed, url);
  if (entries.length === 0) {
    throw new Error('Không tìm thấy video nào trong danh sách phát / kênh này');
  }

  const extractor = (parsed.extractor_key || parsed.extractor || 'Playlist').replace(/:tab$/i, '').trim();
  const title = (parsed.title || parsed.uploader || parsed.channel || 'Danh sách phát').trim();
  const isAudioOnly = /(soundcloud|bandcamp|mixcloud|audiomack|zingmp3|nhaccuatui)/i.test(url);
  const formats = isAudioOnly
    ? DEFAULT_PLAYLIST_FORMATS.filter((f) => f.kind === 'audio')
    : DEFAULT_PLAYLIST_FORMATS;

  return {
    title,
    uploader: parsed.uploader || parsed.channel || undefined,
    extractor,
    entries,
    formats,
    isAudioOnly,
  };
}

export function buildYtdlpArgs(options: {
  url: string;
  outputTemplate: string;
  formatId?: string;
  maxConnections: number;
  speedLimitKBps: number;
  ffmpegPath?: string;
  headers?: Record<string, string>;
}): string[] {
  const { url, outputTemplate, formatId, maxConnections, speedLimitKBps, ffmpegPath, headers } = options;
  const hasFfmpeg = Boolean(ffmpegPath);
  const args: string[] = [
    '--no-playlist',
    '--continue',
    '--newline',
    '--progress',
    '--no-warnings',
    '--progress-template',
    'download:OPENDL_PROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.status)s',
    '--print',
    'after_move:OPENDL_FILE|%(filepath)s',
    '--concurrent-fragments',
    String(Math.min(Math.max(1, Math.round(maxConnections || 4)), 8)),
  ];

  if (ffmpegPath) {
    args.push('--ffmpeg-location', path.dirname(ffmpegPath));
  }
  if (speedLimitKBps > 0) {
    args.push('--limit-rate', `${Math.round(speedLimitKBps)}K`);
  }

  if (formatId === 'audio-mp3') {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else if (formatId === 'audio-m4a') {
    args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best', '-x', '--audio-format', 'm4a', '--audio-quality', '0');
  } else if (formatId && /^\d{3,4}$/.test(formatId)) {
    const h = Number(formatId);
    if (hasFfmpeg) {
      args.push(
        '-f',
        `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`,
        '--merge-output-format',
        'mp4',
      );
    } else {
      args.push('-f', `best[height<=${h}][ext=mp4]/best[height<=${h}]/best`);
    }
  } else if (formatId && formatId !== 'best') {
    args.push('-f', formatId);
    if (hasFfmpeg) args.push('--merge-output-format', 'mp4');
  } else {
    if (hasFfmpeg) {
      args.push('-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best', '--merge-output-format', 'mp4');
    } else {
      args.push('-f', 'best[ext=mp4]/best');
    }
  }

  if (headers?.referer) args.push('--referer', headers.referer);
  if (headers?.cookie) args.push('--add-header', `Cookie:${headers.cookie}`);
  if (headers?.authorization) args.push('--add-header', `Authorization:${headers.authorization}`);

  args.push('-o', outputTemplate, '--', url);
  return args;
}

export function parseYtdlpProgressLine(line: string): YtdlpProgress | null {
  if (!line.startsWith('OPENDL_PROG|')) return null;
  const parts = line.split('|');
  if (parts.length < 7) return null;
  const num = (v: string): number => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const downloadedBytes = Math.round(num(parts[1]));
  const exactTotal = Math.round(num(parts[2]));
  const estTotal = Math.round(num(parts[3]));
  const totalBytes = exactTotal > 0 ? exactTotal : estTotal;
  const speed = Math.round(num(parts[4]));
  const status = (parts[6] || '').trim();
  return { downloadedBytes, totalBytes, speed, status };
}

function killProcessTree(child: ChildProcess | null): void {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 4000 });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}

export class YtdlpTask {
  private child: ChildProcess | null = null;
  private paused = false;
  private finished = false;
  private lastEmit = 0;

  constructor(
    private readonly job: DownloadJob,
    private readonly deps: YtdlpDeps,
  ) {}

  async start(): Promise<void> {
    const tools = getToolStatus();
    if (!tools.ytdlp || !tools.ytdlpPath) {
      this.fail('Chưa tìm thấy yt-dlp trên máy — hãy cài yt-dlp (winget install yt-dlp.yt-dlp)');
      return;
    }

    const dir = path.dirname(this.job.savePath);
    await fsp.mkdir(dir, { recursive: true });
    const parsedPath = path.parse(this.job.savePath);
    const outputTemplate = path.join(parsedPath.dir, `${parsedPath.name}.%(ext)s`);

    const args = buildYtdlpArgs({
      url: this.job.url,
      outputTemplate,
      formatId: this.job.formatId,
      maxConnections: this.deps.maxConnections,
      speedLimitKBps: this.deps.speedLimitKBps,
      ffmpegPath: tools.ffmpegPath,
      headers: this.job.headers,
    });

    this.job.status = 'downloading';
    this.job.lastTry = Date.now();
    this.job.note = this.job.mediaExtractor
      ? `Đang tải qua yt-dlp (${this.job.mediaExtractor})`
      : 'Đang tải media qua yt-dlp';
    this.deps.onPatch({
      id: this.job.id,
      status: 'downloading',
      lastTry: this.job.lastTry,
      note: this.job.note,
      error: null,
    });

    let stdoutBuf = '';
    let stderrLines: string[] = [];
    let finalFilePath = '';

    const handleLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;

      if (line.startsWith('OPENDL_FILE|')) {
        const candidate = line.slice('OPENDL_FILE|'.length).trim();
        if (candidate) finalFilePath = candidate;
        return;
      }

      const prog = parseYtdlpProgressLine(line);
      if (prog) {
        const now = Date.now();
        this.job.bytesDone = Math.max(this.job.bytesDone, prog.downloadedBytes);
        if (prog.totalBytes > 0) {
          this.job.totalBytes = Math.max(this.job.totalBytes, prog.totalBytes);
        }
        this.job.speed = prog.status === 'finished' ? 0 : prog.speed;
        if (now - this.lastEmit >= 180 || prog.status === 'finished') {
          this.lastEmit = now;
          this.deps.onPatch({
            id: this.job.id,
            status: 'downloading',
            bytesDone: this.job.bytesDone,
            totalBytes: this.job.totalBytes,
            speed: this.job.speed,
          });
        }
        return;
      }

      if (line.startsWith('[Merger]') || line.startsWith('[Fixup')) {
        this.job.note = 'Đang ghép video và âm thanh (ffmpeg)...';
        this.deps.onPatch({ id: this.job.id, speed: 0, note: this.job.note });
      } else if (line.startsWith('[ExtractAudio]')) {
        this.job.note = 'Đang chuyển đổi âm thanh (ffmpeg)...';
        this.deps.onPatch({ id: this.job.id, speed: 0, note: this.job.note });
      }
    };

    const child = spawn(tools.ytdlpPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) {
          stderrLines.push(trimmed);
          if (stderrLines.length > 20) stderrLines = stderrLines.slice(-20);
        }
      }
    });

    child.on('error', (err) => {
      if (this.paused || this.finished) return;
      this.fail(`Không chạy được yt-dlp: ${err.message}`);
    });

    child.on('close', (code) => {
      this.child = null;
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      if (this.paused || this.finished) return;

      if (code === 0) {
        void this.complete(finalFilePath);
      } else {
        const reason =
          stderrLines.reverse().find((l) => /ERROR:/i.test(l))?.replace(/^ERROR:\s*/i, '') ||
          stderrLines[0] ||
          `yt-dlp kết thúc với mã lỗi ${code}`;
        this.fail(reason);
      }
    });
  }

  async pause(): Promise<void> {
    this.paused = true;
    if (this.child) {
      killProcessTree(this.child);
      this.child = null;
    }
    this.job.speed = 0;
    if (this.job.status !== 'complete' && this.job.status !== 'error') {
      this.job.status = 'paused';
    }
    this.deps.onPatch({ id: this.job.id, status: this.job.status, speed: 0 });
    this.deps.onPaused(this.job);
  }

  private async complete(reportedPath: string): Promise<void> {
    if (this.finished) return;
    this.finished = true;

    let actualPath = reportedPath && fs.existsSync(reportedPath) ? reportedPath : this.job.savePath;
    if (!fs.existsSync(actualPath)) {
      // Tìm file cùng prefix nếu yt-dlp đổi đuôi (vd .webm/.mkv/.m4a)
      const parsed = path.parse(this.job.savePath);
      try {
        const entries = await fsp.readdir(parsed.dir);
        const hit = entries.find((name) => name.startsWith(parsed.name + '.') && !name.endsWith('.part') && !name.endsWith('.ytdl'));
        if (hit) actualPath = path.join(parsed.dir, hit);
      } catch {
        /* ignore */
      }
    }

    try {
      const stat = await fsp.stat(actualPath);
      this.job.savePath = actualPath;
      this.job.fileName = sanitizeFileName(path.basename(actualPath));
      this.job.totalBytes = stat.size;
      this.job.bytesDone = stat.size;
    } catch {
      /* giữ giá trị hiện tại */
    }

    this.job.status = 'complete';
    this.job.speed = 0;
    this.job.finishedAt = Date.now();
    this.job.error = undefined;
    this.job.note = this.job.mediaExtractor
      ? `Đã tải xong từ ${this.job.mediaExtractor}`
      : 'Đã tải xong qua yt-dlp';

    this.deps.onPatch({
      id: this.job.id,
      status: 'complete',
      savePath: this.job.savePath,
      fileName: this.job.fileName,
      totalBytes: this.job.totalBytes,
      bytesDone: this.job.bytesDone,
      speed: 0,
      finishedAt: this.job.finishedAt,
      note: this.job.note,
      error: null,
    });
    this.deps.onFinished(this.job);
  }

  private fail(message: string): void {
    if (this.finished) return;
    this.finished = true;
    this.job.status = 'error';
    this.job.speed = 0;
    this.job.error = message;
    this.deps.onPatch({ id: this.job.id, status: 'error', speed: 0, error: message });
    this.deps.onFinished(this.job, message);
  }
}
