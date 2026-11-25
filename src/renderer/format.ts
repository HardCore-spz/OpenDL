import type { Category, DownloadJob } from '../shared/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond < 1) return '';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatEta(job: DownloadJob): string {
  if (job.status === 'complete') return '';
  if (!job.totalBytes || !job.speed || job.speed < 1) return '';
  const remaining = Math.max(0, job.totalBytes - job.bytesDone);
  const seconds = Math.round(remaining / job.speed);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${seconds} giây`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes} phút ${rest} giây`;
  const hours = Math.floor(minutes / 60);
  return `${hours} giờ ${minutes % 60} phút`;
}

export function percent(job: DownloadJob): number {
  if (job.status === 'complete') return 100;
  if (!job.totalBytes) return 0;
  return Math.min(100, Math.max(0, (job.bytesDone / job.totalBytes) * 100));
}

export function statusText(job: DownloadJob): string {
  switch (job.status) {
    case 'queued':
      return 'Trong hàng đợi';
    case 'connecting':
      return 'Đang kết nối...';
    case 'downloading':
      if (job.totalBytes) return `Đang tải ${Math.floor(percent(job))}%`;
      if (job.kind === 'hls') {
        const done = job.segments.filter((segment) => segment.done > 0).length;
        return done > 0 ? `HLS ${done}/${job.segments.length} seg` : 'HLS: đang đọc playlist';
      }
      return 'Đang tải';
    case 'paused':
      return 'Tạm dừng';
    case 'error':
      return 'Lỗi';
    case 'complete':
      return 'Hoàn tất';
    default:
      return '';
  }
}

export function categoryFromName(name: string): Category {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  if (['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.m4v', '.mpg', '.mpeg'].includes(ext)) return 'video';
  if (['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.wma'].includes(ext)) return 'music';
  if (['.zip', '.rar', '.7z', '.gz', '.tgz', '.bz2', '.xz', '.tar', '.iso', '.cab'].includes(ext)) return 'compressed';
  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.epub', '.rtf', '.md'].includes(ext))
    return 'documents';
  if (['.exe', '.msi', '.msix', '.apk', '.dmg', '.deb', '.rpm', '.appx'].includes(ext)) return 'programs';
  return 'general';
}
