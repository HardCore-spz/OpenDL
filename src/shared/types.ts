export type Category = 'video' | 'music' | 'documents' | 'programs' | 'compressed' | 'general';

export const CATEGORIES: Category[] = [
  'video',
  'music',
  'documents',
  'programs',
  'compressed',
  'general',
];

export const CATEGORY_LABELS: Record<Category, string> = {
  video: 'Video',
  music: 'Nhạc',
  documents: 'Tài liệu',
  programs: 'Chương trình',
  compressed: 'File nén',
  general: 'Khác',
};

export const CATEGORY_DEFAULT_SUBFOLDER: Record<Category, string> = {
  video: 'Video',
  music: 'Music',
  documents: 'Documents',
  programs: 'Programs',
  compressed: 'Compressed',
  general: 'General',
};

export type JobStatus = 'queued' | 'connecting' | 'downloading' | 'paused' | 'error' | 'complete';

/** http = tải file trực tiếp, hls = tải playlist + segment rồi ghép, ytdlp = trích xuất media từ trang web, relay = tải/ghi qua trình duyệt gửi sang ghép. */
export type JobKind = 'http' | 'hls' | 'ytdlp' | 'relay';

export interface MediaFormatOption {
  /** Mã lựa chọn định dạng: 'best', '2160', '1440', '1080', '720', '480', '360', 'audio-mp3', 'audio-m4a' hoặc format_id. */
  id: string;
  label: string;
  ext: string;
  kind: 'video' | 'audio';
  sizeBytes?: number;
}

export interface PlaylistEntry {
  url: string;
  title: string;
  durationSec?: number;
  uploader?: string;
}

export interface InspectResult {
  url: string;
  kind: JobKind;
  fileName: string;
  category: Category;
  totalBytes: number;
  resumeSupported: boolean;
  contentType?: string;
  title?: string;
  uploader?: string;
  extractor?: string;
  durationSec?: number;
  thumbnail?: string;
  formats?: MediaFormatOption[];
  /** True nếu URL là danh sách phát / kênh / trang cá nhân nhiều video. */
  isPlaylist?: boolean;
  playlistTitle?: string;
  playlistCount?: number;
  entries?: PlaylistEntry[];
  /** True nếu link video lẻ (vd youtube watch?v=...&list=...) có kèm tham số playlist để mở rộng. */
  hasPlaylistContext?: boolean;
  warning?: string;
  ytdlpAvailable?: boolean;
}

export interface ToolStatus {
  ytdlp: boolean;
  ytdlpPath?: string;
  ffmpeg: boolean;
  ffmpegPath?: string;
}

export interface SegmentState {
  index: number;
  /** Byte đầu tiên của segment trong file đích. */
  start: number;
  /** Byte cuối (bao gồm). -1 = không biết tổng kích thước (tải một luồng). */
  end: number;
  /** Số byte đã ghi xong cho segment này. */
  done: number;
}

export interface DownloadJob {
  id: string;
  url: string;
  fileName: string;
  savePath: string;
  category: Category;
  description: string;
  totalBytes: number;
  bytesDone: number;
  resumeSupported: boolean;
  etag?: string;
  lastModified?: string;
  segments: SegmentState[];
  status: JobStatus;
  kind?: JobKind;
  /** Ghi chú kỹ thuật, ví dụ cách ghép video HLS. */
  note?: string;
  error?: string;
  speed: number;
  createdAt: number;
  finishedAt?: number;
  lastTry?: number;
  /** Header do người dùng nhập (cookie/authorization), chỉ gửi tới origin ban đầu. */
  headers?: Record<string, string>;
  /** Tải sau: không tự chạy khi thêm vào danh sách. */
  startLater?: boolean;
  /** Tuỳ chọn chất lượng/định dạng cho job yt-dlp (vd: 'best', '1080', '720', 'audio-mp3'). */
  formatId?: string;
  /** Nguồn media đã nhận diện (vd: YouTube, TikTok, Facebook). */
  mediaExtractor?: string;
}

export type ThemeMode = 'light' | 'dark';
export type AfterCompleteAction = 'none' | 'quit' | 'sleep' | 'shutdown';

export interface Settings {
  /** Số file tải song song. */
  maxConcurrentDownloads: number;
  /** Số connection (segment) cho mỗi file, tối đa 8. */
  maxConnectionsPerFile: number;
  /** Giới hạn tốc độ toàn cục, KB/s. 0 = không giới hạn. */
  speedLimitKBps: number;
  downloadRoot: string;
  categoryFolders: Record<Category, string>;
  clipboardWatch: boolean;
  closeToTray: boolean;
  autoLaunch: boolean;
  /** Giao diện sáng hoặc tối (kiểu IDM Dark Theme). */
  theme: ThemeMode;
  /** Tự động quét virus bằng Windows Defender sau khi tải xong file. */
  antivirusScan: boolean;
  /** Hành động sau khi tải xong toàn bộ hàng đợi. */
  afterComplete: AfterCompleteAction;
  /** Hẹn giờ tự động bắt đầu tải hàng đợi (HH:mm, rỗng = tắt). */
  scheduleStartTime: string;
}

/** Cập nhật tiến độ gửi lên UI (gộp ~5 lần/giây). */
export interface JobPatch {
  id: string;
  status?: JobStatus;
  bytesDone?: number;
  totalBytes?: number;
  speed?: number;
  segments?: SegmentState[];
  error?: string | null;
  finishedAt?: number;
  lastTry?: number;
  savePath?: string;
  fileName?: string;
  resumeSupported?: boolean;
  etag?: string;
  lastModified?: string;
  note?: string;
  category?: Category;
  kind?: JobKind;
  description?: string;
}

export interface IngestState {
  listening: boolean;
  port: number;
  error?: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  downloadUrl?: string;
  assetName?: string;
  assetSize?: number;
  releaseUrl: string;
  publishedAt?: string;
}

export interface AppState {
  jobs: DownloadJob[];
  settings: Settings;
  dataDir: string;
  portable: boolean;
  appVersion?: string;
  ingestPort?: number;
  ingest?: IngestState;
  tools?: ToolStatus;
}

export interface AddUrlsPayload {
  urls: string[];
  category?: Category;
  fileName?: string;
  startLater?: boolean;
  /** Tuỳ chọn định dạng cho link video/audio (yt-dlp). */
  formatId?: string;
  /** Gợi ý từ extension rằng URL này là playlist HLS. */
  forceHls?: boolean;
  /** Header bổ sung (cookie, authorization, referer, origin) — dùng cho link cần đăng nhập / CDN HLS. */
  headers?: Record<string, string>;
}

export interface BrowserInfo {
  id: 'chrome' | 'edge' | 'coccoc';
  name: string;
  path: string;
}

export interface ExtensionInfo {
  /** Thư mục chứa extension đã đóng gói sẵn trong app. */
  dir: string;
  port: number;
  browsers: BrowserInfo[];
  packaged: boolean;
}

export type MenuCommand =
  | 'add-url'
  | 'options'
  | 'install-extension'
  | 'start'
  | 'stop'
  | 'remove'
  | 'delete'
  | 'pause-all'
  | 'resume-all'
  | 'check-update';
