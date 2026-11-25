import http from 'node:http';
import type { RelayManager, RelayStartOptions } from './relay';

export const INGEST_PORT = 47823;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;

export interface IngestPayload {
  url: string;
  urls?: string[];
  referer?: string;
  origin?: string;
  cookie?: string;
  title?: string;
  fileName?: string;
  hls?: boolean;
  fromDownload?: boolean;
}

export interface IngestOptions {
  port?: number;
  onAdd: (payload: IngestPayload) => Promise<{ added: number; errors: string[] }>;
  relay?: RelayManager;
  onRelayStarted?: () => void;
  log?: (message: string) => void;
}

const EXTENSION_ORIGIN = /^(chrome|moz|safari-web|ms-browser)-extension:\/\//i;

function isExtensionOrigin(origin: string | undefined): boolean {
  return Boolean(origin) && EXTENSION_ORIGIN.test(String(origin));
}

/**
 * Chrome không gắn Origin cho fetch phát ra từ service worker của extension
 * (đã có host permission), nên request "không có Origin" vẫn phải nhận.
 * Trình duyệt luôn gửi Origin cho request từ trang web, và ta vẫn chặn Origin lạ/`null`.
 */
function originAllowed(origin: string | undefined, allowMissing: boolean): boolean {
  if (!origin) return allowMissing;
  return isExtensionOrigin(origin);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...(isExtensionOrigin(origin)
      ? {
          'access-control-allow-origin': origin as string,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
          vary: 'origin',
        }
      : {}),
  });
  res.end(payload);
}

/**
 * Cổng 127.0.0.1 cho extension gửi link.
 * Chỉ chấp nhận request có Origin là extension; trang web không tự đặt được Origin
 * và POST JSON sẽ bị preflight chặn, nên không lộ cho site lạ.
 */
export function startIngestServer(options: IngestOptions): Promise<http.Server> {
  const port = options.port ?? INGEST_PORT;
  const log = options.log ?? (() => undefined);

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const allowed = originAllowed(origin, true);

    if (req.method === 'OPTIONS') {
      if (!allowed) {
        sendJson(res, 403, { ok: false, error: 'origin bị chặn' }, origin);
        return;
      }
      res.writeHead(204, {
        'access-control-allow-origin': origin as string,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-private-network': 'true',
        'access-control-max-age': '600',
        vary: 'origin',
      });
      res.end();
      return;
    }

    const url = req.url ?? '/';
    if (req.method === 'GET' && (url === '/ping' || url === '/')) {
      if (!allowed) {
        sendJson(res, 403, { ok: false, error: 'origin bị chặn' }, origin);
        return;
      }
      sendJson(res, 200, { ok: true, app: 'OpenDL', port }, origin);
      return;
    }

    if (req.method === 'POST' && url === '/add') {
      if (!allowed) {
        sendJson(res, 403, { ok: false, error: 'origin bị chặn' }, origin);
        return;
      }
      if (!String(req.headers['content-type'] ?? '').includes('application/json')) {
        sendJson(res, 415, { ok: false, error: 'cần application/json' }, origin);
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (total > MAX_BODY_BYTES) {
          sendJson(res, 413, { ok: false, error: 'body quá lớn' }, origin);
          return;
        }
        let parsed: IngestPayload;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as IngestPayload;
        } catch {
          sendJson(res, 400, { ok: false, error: 'JSON không hợp lệ' }, origin);
          return;
        }

        const rawList = Array.isArray(parsed.urls) && parsed.urls.length > 0 ? parsed.urls : [parsed.url];
        const validUrls: string[] = [];
        for (const item of rawList.slice(0, 200)) {
          try {
            const u = new URL(String(item ?? ''));
            if (u.protocol === 'http:' || u.protocol === 'https:') {
              validUrls.push(u.toString());
            }
          } catch {
            /* bỏ qua URL lỗi trong batch */
          }
        }
        if (validUrls.length === 0) {
          sendJson(res, 400, { ok: false, error: 'URL không hợp lệ (chỉ hỗ trợ http/https)' }, origin);
          return;
        }

        options
          .onAdd({
            url: validUrls[0],
            urls: validUrls,
            referer: typeof parsed.referer === 'string' ? parsed.referer.slice(0, 2048) : undefined,
            origin: typeof parsed.origin === 'string' ? parsed.origin.slice(0, 512) : undefined,
            cookie: typeof parsed.cookie === 'string' ? parsed.cookie.slice(0, 8192) : undefined,
            title: typeof parsed.title === 'string' ? parsed.title.slice(0, 200) : undefined,
            fileName: typeof parsed.fileName === 'string' ? parsed.fileName.slice(0, 200) : undefined,
            hls: Boolean(parsed.hls),
            fromDownload: Boolean(parsed.fromDownload),
          })
          .then((result) => sendJson(res, 200, { ok: true, ...result }, origin))
          .catch((err: unknown) =>
            sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }, origin),
          );
      });
      return;
    }

    // ---------- Browser Relay endpoints (tải HLS trong trình duyệt & ghi hình live) ----------
    if (req.method === 'POST' && url.startsWith('/relay/')) {
      if (!allowed) {
        sendJson(res, 403, { ok: false, error: 'origin bị chặn' }, origin);
        return;
      }
      if (!options.relay) {
        sendJson(res, 501, { ok: false, error: 'Relay chưa được bật' }, origin);
        return;
      }

      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (pathname === '/relay/chunk') {
        const id = parsedUrl.searchParams.get('id') ?? '';
        const seq = Math.max(0, Number(parsedUrl.searchParams.get('seq') ?? 0) || 0);
        const isFmp4 = parsedUrl.searchParams.get('fmp4') === '1';
        if (!id) {
          sendJson(res, 400, { ok: false, error: 'thiếu id phiên relay' }, origin);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_CHUNK_BYTES) {
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', () => {
          if (total > MAX_CHUNK_BYTES) {
            sendJson(res, 413, { ok: false, error: 'chunk quá lớn' }, origin);
            return;
          }
          options.relay!
            .writeChunk(id, seq, Buffer.concat(chunks), isFmp4)
            .then((result) => sendJson(res, 200, { ok: true, ...result }, origin))
            .catch((err: unknown) =>
              sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }, origin),
            );
        });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (total > MAX_BODY_BYTES) {
          sendJson(res, 413, { ok: false, error: 'body quá lớn' }, origin);
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        } catch {
          sendJson(res, 400, { ok: false, error: 'JSON không hợp lệ' }, origin);
          return;
        }

        if (pathname === '/relay/start') {
          const startOpts: RelayStartOptions = {
            url: typeof body.url === 'string' ? body.url.slice(0, 4096) : 'browser://relay',
            title: typeof body.title === 'string' ? body.title.slice(0, 200) : undefined,
            fileName: typeof body.fileName === 'string' ? body.fileName.slice(0, 200) : undefined,
            totalSegments: Number(body.totalSegments ?? 0) || 0,
            mode: body.mode === 'record' ? 'record' : 'hls',
            mimeType: typeof body.mimeType === 'string' ? body.mimeType.slice(0, 120) : undefined,
          };
          options.relay!
            .start(startOpts)
            .then((result) => {
              options.onRelayStarted?.();
              sendJson(res, 200, { ok: true, ...result }, origin);
            })
            .catch((err: unknown) =>
              sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }, origin),
            );
          return;
        }

        if (pathname === '/relay/finish') {
          const id = String(body.id ?? '');
          if (!id) {
            sendJson(res, 400, { ok: false, error: 'thiếu id' }, origin);
            return;
          }
          options.relay!
            .finish(id, { isFmp4: Boolean(body.isFmp4) })
            .then((result) => sendJson(res, 200, { ok: true, ...result }, origin))
            .catch((err: unknown) =>
              sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }, origin),
            );
          return;
        }

        if (pathname === '/relay/abort') {
          const id = String(body.id ?? '');
          const reason = typeof body.error === 'string' ? body.error.slice(0, 300) : undefined;
          options.relay!
            .abort(id, reason)
            .then(() => sendJson(res, 200, { ok: true }, origin))
            .catch((err: unknown) =>
              sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) }, origin),
            );
          return;
        }

        sendJson(res, 404, { ok: false, error: 'không tìm thấy' }, origin);
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'không tìm thấy' }, origin);
  });

  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      log(`Không mở được cổng nhận link ${port}: ${err.message}`);
      reject(err);
    });
    server.listen(port, '127.0.0.1', () => {
      log(`Cổng nhận link extension: http://127.0.0.1:${port}`);
      resolve(server);
    });
  });
}
