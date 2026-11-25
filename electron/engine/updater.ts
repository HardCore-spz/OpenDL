import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openResponse } from './net';
import { sanitizeFileName } from './paths';
import type { UpdateCheckResult } from '../../src/shared/types';

export const GITHUB_REPO = 'HardCore-spz/OpenDL';
const RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;

/** So sánh 2 chuỗi semver (vd "1.0.1" vs "v1.0.0"). Trả > 0 nếu a > b, < 0 nếu a < b, 0 nếu bằng nhau. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    String(v ?? '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => Number(part) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

interface GithubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GithubRelease {
  tag_name?: string;
  html_url?: string;
  published_at?: string;
  assets?: GithubAsset[];
}

export async function checkLatestRelease(currentVersion: string, portable: boolean): Promise<UpdateCheckResult> {
  const { res } = await openResponse({
    url: RELEASES_API,
    headers: {
      accept: 'application/vnd.github+json',
    },
    timeoutMs: 12_000,
  });

  const status = res.statusCode ?? 0;
  const chunks: Buffer[] = [];
  for await (const chunk of res as AsyncIterable<Buffer>) {
    chunks.push(chunk);
  }
  if (status < 200 || status >= 300) {
    throw new Error(`Không kiểm tra được cập nhật từ GitHub (HTTP ${status})`);
  }

  const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as GithubRelease;
  const latestVersion = String(data.tag_name ?? '').replace(/^v/i, '').trim() || currentVersion;
  const assets = Array.isArray(data.assets) ? data.assets : [];

  const preferred = portable
    ? assets.find((a) => /portable.*\.exe$/i.test(a.name ?? '')) ?? assets.find((a) => /setup.*\.exe$/i.test(a.name ?? ''))
    : assets.find((a) => /setup.*\.exe$/i.test(a.name ?? '')) ?? assets.find((a) => /\.exe$/i.test(a.name ?? ''));

  return {
    currentVersion: currentVersion.replace(/^v/i, ''),
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    downloadUrl: preferred?.browser_download_url,
    assetName: preferred?.name,
    assetSize: preferred?.size,
    releaseUrl: data.html_url || RELEASES_PAGE,
    publishedAt: data.published_at,
  };
}

/** Tải bộ cài cập nhật về thư mục tạm để khởi chạy cài đè. */
export async function downloadUpdateInstaller(downloadUrl: string, assetName?: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(downloadUrl);
  } catch {
    throw new Error('Link tải bản cập nhật không hợp lệ');
  }
  if (parsed.protocol !== 'https:' || !/(^|\.)(github\.com|githubusercontent\.com)$/i.test(parsed.hostname)) {
    throw new Error('Chỉ cho phép tải cập nhật từ GitHub chính thức');
  }

  const safeName = sanitizeFileName(assetName || 'OpenDL-Setup-update.exe');
  const dest = path.join(os.tmpdir(), safeName);
  const tmpDest = `${dest}.part`;

  const { res } = await openResponse({ url: downloadUrl, timeoutMs: 30_000 });
  const status = res.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    res.destroy();
    throw new Error(`Không tải được bản cập nhật (HTTP ${status})`);
  }

  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(tmpDest);
    res.on('error', reject);
    out.on('error', reject);
    out.on('finish', () => resolve());
    res.pipe(out);
  });

  const stat = await fsp.stat(tmpDest);
  if (stat.size < 1024 * 1024) {
    await fsp.rm(tmpDest, { force: true }).catch(() => undefined);
    throw new Error('File cập nhật tải về không hợp lệ (quá nhỏ)');
  }

  await fsp.rename(tmpDest, dest);
  return dest;
}
