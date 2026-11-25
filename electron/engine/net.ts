import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';

const MAX_REDIRECTS = 10;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class HttpError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Lỗi có thể thử lại (mất kết nối giữa chừng, nhận thiếu byte...). */
export class RetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableError';
  }
}

/** Nguồn đã thay đổi / server không tôn trọng Range: phải tải lại từ đầu. */
export class RestartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestartError';
  }
}

export function originOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

export function parseRetryAfter(value?: string | string[]): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.min(Math.max(seconds, 0), 60) * 1000;
  const at = Date.parse(raw);
  if (!Number.isNaN(at)) return Math.min(Math.max(at - Date.now(), 0), 60_000);
  return undefined;
}

export function isAbortError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    ((err as { name?: string }).name === 'AbortError' ||
      (err as { code?: string }).code === 'ABORT_ERR')
  );
}

const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNABORTED',
]);

export function isRetryable(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (err instanceof RetryableError) return true;
  if (err instanceof HttpError) {
    if (err.statusCode === undefined) return true;
    if (err.statusCode === 429) return true;
    return err.statusCode >= 500 && err.statusCode <= 599;
  }
  const code = (err as { code?: string } | null)?.code;
  if (code && NETWORK_CODES.has(code)) return true;
  const message = err instanceof Error ? err.message : '';
  return /socket hang up|timed? ?out|network|aborted/i.test(message);
}

export function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 15_000) + Math.floor(Math.random() * 250);
}

export interface OpenOptions {
  url: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface OpenResult {
  res: IncomingMessage;
  finalUrl: string;
}

function requestOnce(url: string, opts: OpenOptions): Promise<OpenResult> {
  const parsed = new URL(url);
  const mod = parsed.protocol === 'https:' ? https : http;

  return new Promise<OpenResult>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy(new HttpError('Hết thời gian kết nối tới máy chủ'));
    }, opts.timeoutMs ?? 30_000);

    const req = mod.request(
      parsed,
      {
        method: 'GET',
        // Mỗi request một kết nối riêng: tránh socket keep-alive bẩn dùng chung giữa các segment.
        agent: false,
        signal: opts.signal,
        headers: {
          'user-agent': USER_AGENT,
          accept: '*/*',
          'accept-encoding': 'identity',
          ...(opts.headers ?? {}),
        },
      },
      (res) => {
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ res, finalUrl: url });
      },
    );

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(isAbortError(err) ? err : err);
    });

    req.end();
  });
}

/**
 * Mở một GET, tự theo redirect tối đa 5 lần.
 * Header do người dùng cung cấp (cookie/authorization) bị bỏ khi chuyển sang origin khác.
 */
export async function openResponse(opts: OpenOptions, redirects = 0): Promise<OpenResult> {
  const parsed = new URL(opts.url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(`Giao thức không hỗ trợ: ${parsed.protocol}`);
  }

  const { res } = await requestOnce(opts.url, opts);
  const status = res.statusCode ?? 0;
  const location = res.headers.location;

  if (status >= 300 && status < 400 && location) {
    res.destroy();
    if (redirects >= MAX_REDIRECTS) throw new HttpError('Quá nhiều lần chuyển hướng');
    const next = new URL(location, parsed);
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new HttpError(`Chuyển hướng bị chặn: ${next.protocol}`);
    }
    const nextUrl = next.toString();
    const sameOrigin = originOf(nextUrl) === originOf(opts.url);
    let headers: Record<string, string> | undefined = opts.headers;
    if (!sameOrigin && opts.headers) {
      // Bỏ cookie/authorization khi đổi origin để bảo mật, nhưng giữ referer/origin cho CDN HLS.
      const kept: Record<string, string> = {};
      for (const [k, v] of Object.entries(opts.headers)) {
        const lower = k.toLowerCase();
        if (lower === 'cookie' || lower === 'authorization') continue;
        kept[k] = v;
      }
      headers = Object.keys(kept).length ? kept : undefined;
    }
    return openResponse({ ...opts, url: nextUrl, headers }, redirects + 1);
  }

  return { res, finalUrl: opts.url };
}
