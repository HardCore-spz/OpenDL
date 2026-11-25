import type {
  AddUrlsPayload,
  AppState,
  DownloadJob,
  ExtensionInfo,
  InspectResult,
  JobPatch,
  MenuCommand,
  Settings,
  UpdateCheckResult,
} from '../shared/types';

export interface OpendlBridge {
  getState(): Promise<AppState>;
  checkUpdate(): Promise<UpdateCheckResult>;
  installUpdate(downloadUrl: string, assetName?: string): Promise<{ ok: boolean; path?: string }>;
  inspectUrl(url: string, options?: { expandPlaylist?: boolean }): Promise<InspectResult>;
  addUrls(payload: AddUrlsPayload): Promise<{ added: number; errors: string[] }>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  refreshUrl(id: string, newUrl: string): Promise<void>;
  pauseAll(): Promise<void>;
  resumeAll(): Promise<void>;
  remove(id: string): Promise<void>;
  deleteFile(id: string): Promise<void>;
  openFile(id: string): Promise<string>;
  showInFolder(id: string): Promise<void>;
  setSettings(partial: Partial<Settings>): Promise<Settings>;
  chooseFolder(): Promise<string | null>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<boolean>;
  extensionInfo(): Promise<ExtensionInfo>;
  openExtensionFolder(): Promise<{ ok: boolean; error?: string }>;
  openExtensionsPage(browserId: string): Promise<{ ok: boolean; error?: string }>;
  launchBrowserWithExtension(browserId: string): Promise<{ ok: boolean; error?: string }>;
  onJobs(cb: (jobs: DownloadJob[]) => void): () => void;
  onProgress(cb: (patches: JobPatch[]) => void): () => void;
  onMenu(cb: (command: MenuCommand) => void): () => void;
  onClipboard(cb: (url: string) => void): () => void;
}

declare global {
  interface Window {
    opendl?: OpendlBridge;
  }
}

export const isElectron = (): boolean => typeof window !== 'undefined' && Boolean(window.opendl);

let mockBridge: OpendlBridge | null = null;

export function bridge(): OpendlBridge {
  if (window.opendl) return window.opendl;
  if (!mockBridge) mockBridge = createMockBridge();
  return mockBridge;
}

/** Chỉ dùng khi mở giao diện trong trình duyệt (chụp màn hình / xem thử). */
function createMockBridge(): OpendlBridge {
  const now = Date.now();
  const make = (
    id: string,
    fileName: string,
    url: string,
    total: number,
    done: number,
    status: DownloadJob['status'],
    segments = 8,
  ): DownloadJob => {
    const per = total / segments;
    return {
      id,
      url,
      fileName,
      savePath: `C:\\Users\\bạn\\Downloads\\OpenDL\\General\\${fileName}`,
      category: 'general',
      description: url,
      totalBytes: total,
      bytesDone: done,
      resumeSupported: true,
      etag: '"5f2c9a1b"',
      segments: Array.from({ length: segments }, (_, index) => {
        const start = Math.round(index * per);
        const end = index === segments - 1 ? total - 1 : Math.round((index + 1) * per) - 1;
        const len = end - start + 1;
        const share = Math.max(0, Math.min(len, done - start));
        return { index, start, end, done: share };
      }),
      status,
      speed: status === 'downloading' ? 4_200_000 : 0,
      createdAt: now - Number(id.slice(1)) * 60_000,
      lastTry: status === 'downloading' ? now : undefined,
    };
  };

  let jobs: DownloadJob[] = [
    make('j1', 'ubuntu-24.04-desktop-amd64.iso', 'https://releases.ubuntu.com/24.04/ubuntu-24.04-desktop-amd64.iso', 2_700_000_000, 1_120_000_000, 'downloading'),
    make('j2', 'OpenDL-demo-video.mp4', 'https://cdn.example.com/media/OpenDL-demo-video.mp4', 384_000_000, 384_000_000, 'complete'),
    make('j3', 'dataset-2026-11.zip', 'https://data.example.org/archive/dataset-2026-11.zip', 92_000_000, 18_000_000, 'paused'),
    make('j4', 'driver-pack-x64.exe', 'https://download.example.net/drivers/driver-pack-x64.exe', 41_500_000, 0, 'error'),
  ];
  (jobs[3] as DownloadJob).error = 'Máy chủ báo HTTP 403';

  const settings: Settings = {
    maxConcurrentDownloads: 2,
    maxConnectionsPerFile: 8,
    speedLimitKBps: 0,
    downloadRoot: 'C:\\Users\\bạn\\Downloads\\OpenDL',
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
  };

  const jobSubs = new Set<(jobs: DownloadJob[]) => void>();
  const progressSubs = new Set<(patches: JobPatch[]) => void>();
  const menuSubs = new Set<(command: MenuCommand) => void>();
  const clipboardSubs = new Set<(url: string) => void>();

  setInterval(() => {
    const patches: JobPatch[] = [];
    jobs = jobs.map((job) => {
      if (job.status !== 'downloading') return job;
      const delta = 3_500_000 + Math.random() * 2_000_000;
      const done = Math.min(job.totalBytes, job.bytesDone + delta);
      const per = job.totalBytes / job.segments.length;
      const segments = job.segments.map((seg, index) => {
        const start = Math.round(index * per);
        const end = index === job.segments.length - 1 ? job.totalBytes - 1 : Math.round((index + 1) * per) - 1;
        return { ...seg, start, end, done: Math.max(0, Math.min(end - start + 1, done - start)) };
      });
      const next = { ...job, bytesDone: done, segments, speed: delta, status: done >= job.totalBytes ? 'complete' : 'downloading' } as DownloadJob;
      patches.push({ id: job.id, bytesDone: done, segments, speed: delta, status: next.status });
      return next;
    });
    if (patches.length) progressSubs.forEach((cb) => cb(patches));
  }, 700);

  return {
    getState: async () => ({
      jobs,
      settings,
      dataDir: 'C:\\Users\\bạn\\AppData\\Roaming\\OpenDL',
      portable: false,
      ingestPort: 47823,
      ingest: { listening: true, port: 47823 },
      appVersion: '1.0.1',
      tools: { ytdlp: true, ffmpeg: true },
    }),
    checkUpdate: async () => ({
      currentVersion: '1.0.1',
      latestVersion: '1.0.1',
      hasUpdate: false,
      releaseUrl: 'https://github.com/HardCore-spz/OpenDL/releases',
    }),
    installUpdate: async () => ({ ok: true }),
    inspectUrl: async (url) => ({
      url,
      kind: /youtube\.com|youtu\.be|tiktok\.com|facebook\.com/i.test(url) ? 'ytdlp' : 'http',
      fileName: /youtube\.com|youtu\.be/i.test(url) ? 'YouTube Video Demo.mp4' : url.split('/').filter(Boolean).pop() || 'download',
      category: /youtube\.com|youtu\.be/i.test(url) ? 'video' : 'general',
      totalBytes: 42_000_000,
      resumeSupported: true,
      title: /youtube\.com|youtu\.be/i.test(url) ? 'YouTube Video Demo' : undefined,
      extractor: /youtube\.com|youtu\.be/i.test(url) ? 'Youtube' : undefined,
      formats: /youtube\.com|youtu\.be/i.test(url)
        ? [
            { id: 'best', label: 'Tốt nhất (1080p MP4)', ext: 'mp4', kind: 'video', sizeBytes: 42_000_000 },
            { id: '720', label: '720p · HD (MP4)', ext: 'mp4', kind: 'video', sizeBytes: 24_000_000 },
            { id: 'audio-mp3', label: 'Chỉ âm thanh (MP3)', ext: 'mp3', kind: 'audio', sizeBytes: 4_800_000 },
          ]
        : undefined,
      ytdlpAvailable: true,
    }),
    addUrls: async (payload) => {
      for (const url of payload.urls) {
        const name = url.split('/').filter(Boolean).pop() || 'download';
        jobs = [make(`m${Date.now()}`, name, url, 120_000_000, 0, 'downloading'), ...jobs];
      }
      jobSubs.forEach((cb) => cb(jobs));
      return { added: payload.urls.length, errors: [] };
    },
    pause: async (id) => {
      jobs = jobs.map((job) => (job.id === id ? { ...job, status: 'paused', speed: 0 } : job));
      jobSubs.forEach((cb) => cb(jobs));
    },
    resume: async (id) => {
      jobs = jobs.map((job) => (job.id === id ? { ...job, status: 'downloading' } : job));
      jobSubs.forEach((cb) => cb(jobs));
    },
    refreshUrl: async (id, newUrl) => {
      jobs = jobs.map((job) => (job.id === id ? { ...job, url: newUrl, status: 'downloading', error: undefined } : job));
      jobSubs.forEach((cb) => cb(jobs));
    },
    pauseAll: async () => {
      jobs = jobs.map((job) => (job.status === 'downloading' ? { ...job, status: 'paused', speed: 0 } : job));
      jobSubs.forEach((cb) => cb(jobs));
    },
    resumeAll: async () => {
      jobs = jobs.map((job) => (job.status === 'paused' ? { ...job, status: 'downloading' } : job));
      jobSubs.forEach((cb) => cb(jobs));
    },
    remove: async (id) => {
      jobs = jobs.filter((job) => job.id !== id);
      jobSubs.forEach((cb) => cb(jobs));
    },
    deleteFile: async (id) => {
      jobs = jobs.filter((job) => job.id !== id);
      jobSubs.forEach((cb) => cb(jobs));
    },
    openFile: async () => '',
    showInFolder: async () => undefined,
    setSettings: async (partial) => Object.assign(settings, partial),
    chooseFolder: async () => null,
    readClipboard: async () => '',
    writeClipboard: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        /* ignore */
      }
      return true;
    },
    extensionInfo: async () => ({
      dir: 'C:\\Program Files\\OpenDL\\resources\\extension',
      port: 47823,
      packaged: true,
      browsers: [
        { id: 'chrome', name: 'Google Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
        { id: 'edge', name: 'Microsoft Edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
      ],
    }),
    openExtensionFolder: async () => ({ ok: true }),
    openExtensionsPage: async () => ({ ok: true }),
    launchBrowserWithExtension: async () => ({ ok: true }),
    onJobs: (cb) => {
      jobSubs.add(cb);
      return () => jobSubs.delete(cb);
    },
    onProgress: (cb) => {
      progressSubs.add(cb);
      return () => progressSubs.delete(cb);
    },
    onMenu: (cb) => {
      menuSubs.add(cb);
      return () => menuSubs.delete(cb);
    },
    onClipboard: (cb) => {
      clipboardSubs.add(cb);
      return () => clipboardSubs.delete(cb);
    },
  };
}
