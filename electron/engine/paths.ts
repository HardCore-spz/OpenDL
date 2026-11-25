import fs from 'node:fs';
import path from 'node:path';
import type { Category, Settings } from '../../src/shared/types';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Bỏ thành phần đường dẫn, ký tự cấm và tên thiết bị dành riêng của Windows. */
export function sanitizeFileName(input: string): string {
  let name = (input || '').replace(/\\/g, '/');
  name = name.split('/').filter(Boolean).pop() ?? '';
  name = name.replace(/[\u0000-\u001f<>:"|?*\u007f]/g, '_').replace(/[. ]+$/, '');
  if (!name || name === '.' || name === '..') name = 'download';
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  if (WINDOWS_RESERVED.test(base)) name = `_${name}`;
  if (name.length > 180) {
    name = base.slice(0, 180 - ext.length) + ext;
  }
  return name;
}

/** Chuyển đổi các link xem trước phổ biến (Google Drive, Dropbox, GitHub blob) thành link tải file trực tiếp. */
export function normalizeDownloadUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? '').trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return trimmed;
  }

  const host = u.hostname.toLowerCase();

  // Google Drive: /file/d/<ID>/view hoặc /open?id=<ID> -> link tải trực tiếp có confirm=t (vượt cảnh báo file lớn)
  if (host === 'drive.google.com') {
    const fileMatch = /\/file\/d\/([a-zA-Z0-9_-]{10,})/.exec(u.pathname);
    const id = fileMatch?.[1] || (u.pathname === '/open' || u.pathname === '/uc' ? u.searchParams.get('id') : null);
    if (id && /^[a-zA-Z0-9_-]{10,}$/.test(id)) {
      return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
    }
  }

  // Dropbox: đổi dl=0 (hoặc chưa có dl) sang dl=1
  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    if (u.pathname.startsWith('/s/') || u.pathname.startsWith('/scl/fi/')) {
      u.searchParams.set('dl', '1');
      return u.toString();
    }
  }

  // GitHub blob -> raw.githubusercontent.com
  if (host === 'github.com') {
    const blobMatch = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(u.pathname);
    if (blobMatch) {
      return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
    }
  }

  return trimmed;
}

export function fileNameFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    return sanitizeFileName(last || u.hostname || 'download');
  } catch {
    return 'download';
  }
}

export function fileNameFromContentDisposition(value?: string): string | undefined {
  if (!value) return undefined;
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(value);
  if (star) {
    try {
      return sanitizeFileName(decodeURIComponent(star[2].trim().replace(/^"|"$/g, '')));
    } catch {
      /* rơi xuống nhánh filename thường */
    }
  }
  const plain = /filename\s*=\s*("([^"]+)"|([^;]+))/i.exec(value);
  if (plain) {
    const raw = (plain[2] ?? plain[3] ?? '').trim();
    try {
      return sanitizeFileName(decodeURIComponent(raw));
    } catch {
      return sanitizeFileName(raw);
    }
  }
  return undefined;
}

/** Trả về đường dẫn chưa tồn tại: file.zip -> file (1).zip ... */
export function ensureUniquePath(dir: string, fileName: string): string {
  const safe = sanitizeFileName(fileName);
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  let candidate = path.join(dir, safe);
  let i = 1;
  while (fs.existsSync(candidate) || fs.existsSync(candidate + '.part')) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return candidate;
}

/** Mọi đường dẫn ghi file phải nằm trong thư mục tải đã cấu hình. */
export function assertInside(root: string, target: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  const rel = path.relative(resolvedRoot, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Đường dẫn nằm ngoài thư mục tải');
  }
  return resolved;
}

export function categoryDir(settings: Settings, category: Category): string {
  const sub = settings.categoryFolders[category] ?? category;
  return path.join(settings.downloadRoot, sub);
}

const MIME_EXTENSIONS: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'video/quicktime': '.mov',
  'video/x-msvideo': '.avi',
  'video/x-flv': '.flv',
  'video/x-m4v': '.m4v',
  'video/mpeg': '.mpeg',
  'video/ogg': '.ogv',
  'video/mp2t': '.ts',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/webm': '.weba',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/x-7z-compressed': '.7z',
  'application/x-rar-compressed': '.rar',
  'application/vnd.rar': '.rar',
  'application/gzip': '.gz',
  'application/x-gzip': '.gz',
  'application/x-tar': '.tar',
  'application/x-bzip2': '.bz2',
  'application/x-xz': '.xz',
  'application/x-iso9660-image': '.iso',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/epub+zip': '.epub',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/x-msdownload': '.exe',
  'application/vnd.microsoft.portable-executable': '.exe',
  'application/x-msi': '.msi',
  'application/vnd.android.package-archive': '.apk',
  'application/x-apple-diskimage': '.dmg',
  'application/vnd.debian.binary-package': '.deb',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
};

const DYNAMIC_EXTS = new Set(['.php', '.asp', '.aspx', '.jsp', '.cgi', '.do', '.action', '.com', '.net', '.org', '.io', '.vn']);

export function extensionFromContentType(contentType?: string): string | undefined {
  if (!contentType) return undefined;
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_EXTENSIONS[mime];
}

/** Nếu tên file chưa có đuôi hợp lệ (hoặc là đuôi script động như .php), tự gắn đuôi theo Content-Type. */
export function ensureExtension(fileName: string, contentType?: string): string {
  const safe = sanitizeFileName(fileName);
  const guessed = extensionFromContentType(contentType);
  if (!guessed) return safe;

  const ext = path.extname(safe).toLowerCase();
  if (!ext || ext.length > 6 || !/^\.[a-z0-9]+$/.test(ext)) {
    return sanitizeFileName(safe + guessed);
  }
  if (DYNAMIC_EXTS.has(ext)) {
    const base = safe.slice(0, safe.length - ext.length) || 'download';
    return sanitizeFileName(base + guessed);
  }
  return safe;
}

export function detectCategory(url: string, contentType?: string, fileName?: string): Category {
  const byExt = (ext: string): Category | null => {
    if (['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.m4v', '.mpg', '.mpeg', '.ogv', '.ts', '.m3u8'].includes(ext)) return 'video';
    if (['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.weba'].includes(ext)) return 'music';
    if (['.zip', '.rar', '.7z', '.gz', '.tgz', '.bz2', '.xz', '.tar', '.iso', '.cab'].includes(ext)) return 'compressed';
    if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.epub', '.rtf', '.md'].includes(ext)) return 'documents';
    if (['.exe', '.msi', '.msix', '.apk', '.dmg', '.deb', '.rpm', '.appx'].includes(ext)) return 'programs';
    return null;
  };

  if (fileName) {
    const hit = byExt(path.extname(fileName).toLowerCase());
    if (hit) return hit;
  }

  try {
    const hit = byExt(path.extname(new URL(url, 'http://x').pathname).toLowerCase());
    if (hit) return hit;
  } catch {
    /* ignore */
  }

  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (type.startsWith('video/') || type.includes('mpegurl')) return 'video';
  if (type.startsWith('audio/')) return 'music';
  if (
    type.includes('zip') ||
    type.includes('x-7z') ||
    type.includes('rar') ||
    type.includes('gzip') ||
    type.includes('x-tar') ||
    type.includes('x-bzip') ||
    type.includes('x-xz') ||
    type.includes('iso9660')
  ) {
    return 'compressed';
  }
  if (
    type === 'application/pdf' ||
    type.includes('msword') ||
    type.includes('officedocument') ||
    type === 'application/epub+zip' ||
    type === 'text/plain' ||
    type === 'text/csv'
  ) {
    return 'documents';
  }
  if (
    type === 'application/x-msdownload' ||
    type === 'application/vnd.microsoft.portable-executable' ||
    type === 'application/x-msi' ||
    type === 'application/vnd.android.package-archive' ||
    type === 'application/x-apple-diskimage'
  ) {
    return 'programs';
  }
  return 'general';
}

export function humanSize(bytes: number): string {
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
