import { openResponse, HttpError, isAbortError, type OpenResult } from './net';
import { ensureExtension, fileNameFromContentDisposition, fileNameFromUrl } from './paths';

export interface ProbeResult {
  finalUrl: string;
  totalBytes: number;
  resumeSupported: boolean;
  fileName: string;
  etag?: string;
  lastModified?: string;
  contentType?: string;
  /** True nếu server trả trang HTML (không phải attachment), gợi ý có thể là trang chứa media. */
  isHtmlPage?: boolean;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (!value) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

/** ETag yếu (W/"...") không dùng được cho If-Range. */
export function strongEtag(etag?: string): string | undefined {
  if (!etag) return undefined;
  return etag.startsWith('W/') || etag.startsWith('w/') ? undefined : etag;
}

/**
 * Xác định khả năng tải phân đoạn bằng GET + Range: bytes=0-0.
 * Chỉ chấp nhận khi server trả 206 kèm Content-Range hợp lệ; `Accept-Ranges` chỉ là gợi ý.
 */
export async function probeDownload(
  url: string,
  userHeaders: Record<string, string> | undefined,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  let result: OpenResult;
  try {
    result = await openResponse({
      url,
      headers: { ...(userHeaders ?? {}), range: 'bytes=0-0' },
      signal,
      timeoutMs: 25_000,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new HttpError(`Không kết nối được: ${(err as Error).message}`);
  }

  let { res, finalUrl } = result;
  let status = res.statusCode ?? 0;

  // Một số máy chủ từ chối Range: bytes=0-0 (416/405/501) dù GET thường vẫn tải được.
  if (status === 416 || status === 405 || status === 501) {
    res.destroy();
    try {
      const fallback = await openResponse({
        url,
        headers: userHeaders,
        signal,
        timeoutMs: 25_000,
      });
      res = fallback.res;
      finalUrl = fallback.finalUrl;
      status = res.statusCode ?? 0;
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw new HttpError(`Không kết nối được: ${(err as Error).message}`);
    }
  }

  const headers = res.headers;
  const etag = strongEtag(headerValue(headers.etag) ?? undefined);
  const lastModified = headerValue(headers['last-modified']);
  const contentType = headerValue(headers['content-type']);
  const rawDisposition = headerValue(headers['content-disposition']);
  const dispositionName = fileNameFromContentDisposition(rawDisposition);
  const isAttachment = /\battachment\b/i.test(rawDisposition ?? '');

  let totalBytes = 0;
  let resumeSupported = false;

  if (status === 206) {
    const range = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(headerValue(headers['content-range']) ?? '');
    if (range && range[3] !== '*') {
      const start = Number(range[1]);
      const total = Number(range[3]);
      if (start === 0 && total > 0) {
        totalBytes = total;
        resumeSupported = true;
      }
    }
  } else if (status === 200) {
    const len = Number(headerValue(headers['content-length']) ?? 0);
    totalBytes = Number.isFinite(len) && len > 0 ? len : 0;
    resumeSupported = false;
  }

  // Không cần body của probe.
  res.destroy();

  if (status >= 400) {
    throw new HttpError(
      status === 401 || status === 403
        ? `Máy chủ từ chối truy cập (HTTP ${status}) — link có thể cần đăng nhập hoặc bị chặn`
        : `Máy chủ trả lỗi HTTP ${status}`,
      status,
    );
  }

  const lowerType = (contentType ?? '').toLowerCase();
  const isHtmlPage =
    !dispositionName &&
    !isAttachment &&
    (lowerType.includes('text/html') || lowerType.includes('application/xhtml+xml'));

  const baseName = dispositionName ?? fileNameFromUrl(finalUrl || url);
  const fileName = isHtmlPage ? baseName : ensureExtension(baseName, contentType);

  return {
    finalUrl,
    totalBytes,
    resumeSupported,
    fileName,
    etag,
    lastModified,
    contentType,
    isHtmlPage,
  };
}
