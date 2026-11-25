// OpenDL video & file catcher — service worker (MV3)
const INGEST_BASES = ['http://127.0.0.1:47823', 'http://localhost:47823'];
const MAX_ITEMS = 25;
const MEDIA_EXT = /\.(m3u8|mp4|webm|mkv|mov|flv|m4v|ogv|mp3|m4a|flac)(\?|#|$)/i;
const FILE_EXT = /\.(exe|msi|msix|zip|rar|7z|gz|tgz|tar|bz2|xz|iso|pdf|docx?|xlsx?|pptx?|apk|dmg|deb|rpm)(\?|#|$)/i;
const HLS_URL_HINT = /(\.m3u8(\?|#|$)|[?&](format|type)=m3u8|\/(master|index|playlist|chunklist)\.(m3u8|txt)(\?|#|$))/i;
const SEGMENT_EXT = /\.(ts|m4s|aac|vtt|key|srt|jpg|jpeg|png|webp|gif|css|js|woff2?)(\?|#|$)/i;
const IGNORE_RAW_STREAM_HOST = /(^|\.)(googlevideo\.com|ytimg\.com)$/i;
const MEDIA_MIME = /^(video\/|audio\/|application\/(vnd\.apple\.mpegurl|x-mpegurl))/i;
const FILE_MIME =
  /^application\/(octet-stream|zip|x-zip-compressed|x-7z-compressed|x-rar-compressed|vnd\.rar|gzip|x-gzip|x-tar|x-iso9660-image|pdf|x-msdownload|vnd\.microsoft\.portable-executable|x-msi|vnd\.android\.package-archive|x-apple-diskimage)/i;

/** cache tầng 1; chrome.storage.session là nguồn bền qua lần SW ngủ. */
const perTab = new Map();
/** Theo dõi xem tab có subframe <video> đang hiển thị thanh IDM hay không. */
const videoSubframeAt = new Map();
/** Lưu Referer/Origin thật mà Chrome gửi cho request media/HLS của từng URL. */
const requestHeadersByUrl = new Map();
/** Các URL tạm thời bỏ qua (tránh vòng lặp khi nhả lại cho trình duyệt tải). */
const bypassUrls = new Map();

async function isInterceptEnabled() {
  try {
    const data = await chrome.storage.local.get({ interceptDownloads: true });
    return data.interceptDownloads !== false;
  } catch {
    return true;
  }
}

async function setInterceptEnabled(enabled) {
  try {
    await chrome.storage.local.set({ interceptDownloads: Boolean(enabled) });
  } catch {
    /* ignore */
  }
}

async function getCookieHeader(url) {
  try {
    if (!chrome.cookies?.getAll) return undefined;
    const cookies = await chrome.cookies.getAll({ url });
    if (!Array.isArray(cookies) || cookies.length === 0) return undefined;
    const str = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    return str.slice(0, 8192) || undefined;
  } catch {
    return undefined;
  }
}

async function getList(tabId) {
  if (perTab.has(tabId)) return perTab.get(tabId);
  try {
    const key = `tab:${tabId}`;
    const data = await chrome.storage.session.get(key);
    const list = Array.isArray(data[key]) ? data[key] : [];
    perTab.set(tabId, list);
    return list;
  } catch {
    perTab.set(tabId, []);
    return [];
  }
}

async function saveList(tabId, list) {
  perTab.set(tabId, list);
  try {
    await chrome.storage.session.set({ [`tab:${tabId}`]: list });
  } catch {
    /* storage.session có thể bị tắt ở bản Chromium cũ */
  }
}

async function clearTab(tabId) {
  perTab.delete(tabId);
  videoSubframeAt.delete(tabId);
  try {
    await chrome.storage.session.remove(`tab:${tabId}`);
  } catch {
    /* ignore */
  }
  updateBadge(tabId, 0);
}

function updateBadge(tabId, count) {
  try {
    chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' });
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#0f8f65' });
  } catch {
    /* tab đã đóng */
  }
}

function safeOrigin(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return undefined;
  }
}

async function remember(details, contentType, isAttachment = false) {
  const tabId = details.tabId;
  const url = details.url;
  if (!Number.isInteger(tabId) || tabId < 0) return;

  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  const isHlsMime = mime === 'application/vnd.apple.mpegurl' || mime === 'application/x-mpegurl';
  const isHls = isHlsMime || HLS_URL_HINT.test(url);
  if (!isHls && SEGMENT_EXT.test(url)) return;

  try {
    const parsed = new URL(url);
    if (IGNORE_RAW_STREAM_HOST.test(parsed.hostname)) return;
  } catch {
    return;
  }

  const isMediaByMime = Boolean(mime) && MEDIA_MIME.test(mime) && !/video\/mp2t/i.test(mime);
  const isMedia = isHls || MEDIA_EXT.test(url) || isMediaByMime;
  const isFile = isAttachment || FILE_EXT.test(url) || (Boolean(mime) && FILE_MIME.test(mime));
  if (!isMedia && !isFile) return;

  const kind = isHls ? 'hls' : isMedia ? 'media' : 'file';
  const seenHdrs = requestHeadersByUrl.get(url);
  const referer = seenHdrs?.referer || details.documentUrl || details.initiator || undefined;
  const origin =
    seenHdrs?.origin ||
    (details.initiator ? safeOrigin(details.initiator) : referer ? safeOrigin(referer) : undefined);

  const list = await getList(tabId);
  const existingIdx = list.findIndex((item) => item.url === url);
  if (existingIdx >= 0) {
    const prev = list[existingIdx];
    if ((!prev.referer && referer) || (!prev.hls && isHls) || (!prev.mime && mime)) {
      list[existingIdx] = {
        ...prev,
        hls: prev.hls || isHls,
        kind: prev.hls || isHls ? 'hls' : prev.kind || kind,
        mime: prev.mime || mime || undefined,
        referer: prev.referer || referer,
        origin: prev.origin || origin,
      };
      await saveList(tabId, list);
    }
    return;
  }

  const item = {
    url,
    hls: isHls,
    kind,
    mime: mime || undefined,
    referer,
    origin,
    frameId: details.frameId,
    at: Date.now(),
  };
  const next = [item, ...list].slice(0, MAX_ITEMS);
  await saveList(tabId, next);
  updateBadge(tabId, next.length);
}

async function removeUrl(tabId, url) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const list = await getList(tabId);
  const filtered = list.filter((item) => item.url !== url);
  if (filtered.length !== list.length) {
    await saveList(tabId, filtered);
    updateBadge(tabId, filtered.length);
  }
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.type === 'main_frame') {
      void clearTab(details.tabId);
      return;
    }
    if (!/^https?:/i.test(details.url)) return;
    void remember(details);
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object', 'main_frame', 'sub_frame'] },
);

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (details.tabId < 0 || !/^https?:/i.test(details.url)) return;
    const hdrs = details.requestHeaders || [];
    const referer = hdrs.find((h) => h.name.toLowerCase() === 'referer')?.value;
    const origin = hdrs.find((h) => h.name.toLowerCase() === 'origin')?.value;
    if (!referer && !origin) return;
    requestHeadersByUrl.set(details.url, { referer, origin });
    if (requestHeadersByUrl.size > 300) {
      const firstKey = requestHeadersByUrl.keys().next().value;
      if (firstKey) requestHeadersByUrl.delete(firstKey);
    }
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
  ['requestHeaders', 'extraHeaders'],
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || !/^https?:/i.test(details.url)) return;
    if (details.statusCode >= 400) {
      void removeUrl(details.tabId, details.url);
      return;
    }
    const headers = details.responseHeaders || [];
    const ct = headers.find((h) => h.name.toLowerCase() === 'content-type')?.value;
    const cd = headers.find((h) => h.name.toLowerCase() === 'content-disposition')?.value ?? '';
    const isAttachment = /\battachment\b/i.test(cd);
    if (!ct && !isAttachment) return;
    const cl = Number(headers.find((h) => h.name.toLowerCase() === 'content-length')?.value ?? 0);
    if (cl > 0 && cl < 64 * 1024 && !/mpegurl/i.test(ct ?? '') && !isAttachment) return;
    void remember(details, ct, isAttachment);
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'main_frame', 'sub_frame'] },
  ['responseHeaders'],
);

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearTab(tabId);
});

/** Thử lần lượt 127.0.0.1 rồi localhost cho tới khi một địa chỉ phản hồi. */
async function callApp(path, init, timeoutMs = 4000) {
  let lastError = null;
  for (const base of INGEST_BASES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}${path}`, { cache: 'no-store', signal: controller.signal, ...init });
      clearTimeout(timer);
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
    }
  }
  throw lastError ?? new Error('không kết nối được');
}

async function pingApp(timeoutMs = 1500) {
  try {
    const res = await callApp('/ping', {}, timeoutMs);
    if (!res.ok) return { ok: false, error: `app trả HTTP ${res.status}` };
    return await res.json();
  } catch {
    return { ok: false, error: 'không kết nối được tới OpenDL (hãy mở app OpenDL)' };
  }
}

async function sendToApp(payload) {
  try {
    const res = await callApp('/add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error ? `${data.error} (HTTP ${res.status})` : `HTTP ${res.status}` };
    return { ok: true, added: data.added ?? 1, errors: data.errors ?? [] };
  } catch {
    return { ok: false, error: 'Không kết nối được OpenDL — hãy mở app OpenDL trước' };
  }
}

// ---------- Menu chuột phải kiểu IDM ("Tải xuống bằng OpenDL" & "Download All") ----------
function setupContextMenus() {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'opendl-download-link',
        title: 'Tải xuống bằng OpenDL',
        contexts: ['link', 'video', 'audio', 'image'],
      });
      chrome.contextMenus.create({
        id: 'opendl-download-all',
        title: 'Tải tất cả file/video trên trang bằng OpenDL',
        contexts: ['page'],
      });
    });
  } catch {
    /* ignore */
  }
}

chrome.runtime.onInstalled.addListener(setupContextMenus);
chrome.runtime.onStartup.addListener(setupContextMenus);
setupContextMenus();

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'opendl-download-link') {
    const targetUrl = info.linkUrl || info.srcUrl;
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return;
    void (async () => {
      const cookie = await getCookieHeader(targetUrl);
      const referer = info.pageUrl || tab?.url || undefined;
      await sendToApp({
        url: targetUrl,
        referer,
        origin: referer ? safeOrigin(referer) : undefined,
        cookie,
        title: tab?.title,
        fromDownload: true,
      });
    })();
    return;
  }

  if (info.menuItemId === 'opendl-download-all' && tab?.id != null) {
    void (async () => {
      const links = await new Promise((resolve) => {
        try {
          chrome.tabs.sendMessage(tab.id, { type: 'collect-all-links' }, (res) => {
            if (chrome.runtime.lastError) resolve([]);
            else resolve(Array.isArray(res?.urls) ? res.urls : []);
          });
        } catch {
          resolve([]);
        }
      });
      if (links.length === 0) return;
      const referer = tab.url || undefined;
      const cookie = referer ? await getCookieHeader(referer) : undefined;
      await sendToApp({
        url: links[0],
        urls: links,
        referer,
        origin: referer ? safeOrigin(referer) : undefined,
        cookie,
        fromDownload: true,
      });
    })();
  }
});

// ---------- Tự động bắt mọi lượt tải xuống của trình duyệt (onDeterminingFilename kiểu IDM) ----------
function isBypassed(url) {
  const exp = bypassUrls.get(url);
  if (!exp) return false;
  if (Date.now() > exp) {
    bypassUrls.delete(url);
    return false;
  }
  return true;
}

function markBypass(url) {
  bypassUrls.set(url, Date.now() + 15_000);
}

chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  void handleBrowserDownload(downloadItem, suggest);
  return true;
});

async function handleBrowserDownload(item, suggest) {
  const passThrough = () => {
    try {
      suggest();
    } catch {
      /* ignore */
    }
  };

  if (!item || !Number.isInteger(item.id)) {
    passThrough();
    return;
  }
  if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) {
    passThrough();
    return;
  }

  const targetUrl = String(item.finalUrl || item.url || '').trim();
  // Chỉ bắt http/https; bỏ qua blob:, data:, filesystem: (file tạo cục bộ trên trình duyệt).
  if (!/^https?:\/\//i.test(targetUrl) || isBypassed(targetUrl) || (item.url && isBypassed(item.url))) {
    passThrough();
    return;
  }

  const enabled = await isInterceptEnabled();
  if (!enabled) {
    passThrough();
    return;
  }

  // Kiểm tra nhanh xem app OpenDL có đang mở không; nếu chưa mở thì để trình duyệt tự tải bình thường.
  const alive = await pingApp(600);
  if (!alive?.ok) {
    passThrough();
    return;
  }

  // Huỷ lượt tải trên trình duyệt sau khi Chrome đã resolve xong finalUrl + filename thật.
  try {
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
  } catch {
    /* ignore */
  }
  passThrough();

  const rawFile = String(item.filename || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || undefined;
  const cookie = (await getCookieHeader(targetUrl)) || (item.url && item.url !== targetUrl ? await getCookieHeader(item.url) : undefined);
  const referer = item.referrer || undefined;
  const origin = referer ? safeOrigin(referer) : undefined;

  const res = await sendToApp({
    url: targetUrl,
    referer,
    origin,
    cookie,
    fileName: rawFile,
    fromDownload: true,
  });

  // Nếu OpenDL không nhận được -> nhả lại cho trình duyệt tự tải để người dùng không mất file.
  if (!res?.ok) {
    markBypass(targetUrl);
    if (item.url) markBypass(item.url);
    try {
      await chrome.downloads.download({ url: targetUrl });
    } catch {
      /* ignore */
    }
  }
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === 'relay-start') {
    callApp('/relay/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message.payload ?? {}),
    }, 8000)
      .then((res) => res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` })))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'Không kết nối được OpenDL — hãy mở app OpenDL trước' }));
    return true;
  }

  if (message.type === 'relay-chunk') {
    const { id, seq, fmp4, base64 } = message;
    if (!id || typeof base64 !== 'string') {
      sendResponse({ ok: false, error: 'thiếu dữ liệu chunk' });
      return true;
    }
    const bytes = base64ToBytes(base64);
    const qs = `id=${encodeURIComponent(id)}&seq=${encodeURIComponent(String(seq ?? 0))}&fmp4=${fmp4 ? '1' : '0'}`;
    callApp(`/relay/chunk?${qs}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes,
    }, 20000)
      .then((res) => res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` })))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'Mất kết nối tới OpenDL khi gửi dữ liệu' }));
    return true;
  }

  if (message.type === 'relay-finish') {
    callApp('/relay/finish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message.payload ?? {}),
    }, 60000)
      .then((res) => res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` })))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'Không hoàn tất được phiên ghép video trên OpenDL' }));
    return true;
  }

  if (message.type === 'relay-abort') {
    callApp('/relay/abort', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message.payload ?? {}),
    }, 5000)
      .then((res) => res.json().catch(() => ({ ok: true })))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'get-settings') {
    isInterceptEnabled().then((interceptDownloads) => sendResponse({ interceptDownloads }));
    return true;
  }

  if (message.type === 'set-settings') {
    setInterceptEnabled(Boolean(message.interceptDownloads)).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'video-frame-active') {
    const tabId = sender.tab?.id;
    if (Number.isInteger(tabId) && sender.frameId && sender.frameId > 0) {
      videoSubframeAt.set(tabId, Date.now());
    }
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'get-media') {
    const tabId = Number.isInteger(message.tabId) ? message.tabId : sender.tab?.id;
    if (tabId == null) {
      sendResponse({ items: [], hasVideoSubframe: false, tabTitle: '' });
      return true;
    }
    const lastSub = videoSubframeAt.get(tabId) ?? 0;
    const hasVideoSubframe = Date.now() - lastSub < 6500;
    const tabTitle = sender.tab?.title || '';
    getList(tabId).then((items) => sendResponse({ items, hasVideoSubframe, tabTitle }));
    return true;
  }

  if (message.type === 'ping') {
    pingApp().then(sendResponse);
    return true;
  }

  if (message.type === 'send') {
    const payload = { ...(message.payload ?? {}) };
    if (typeof payload.url !== 'string') {
      sendResponse({ ok: false, error: 'thiếu URL' });
      return true;
    }
    if (!payload.title && sender.tab?.title) {
      payload.title = sender.tab.title.slice(0, 160);
    }
    if (!payload.referer && sender.tab?.url) {
      payload.referer = sender.tab.url;
    }
    Promise.resolve()
      .then(async () => {
        if (!payload.cookie) {
          payload.cookie = await getCookieHeader(payload.url);
        }
        return sendToApp(payload);
      })
      .then(sendResponse);
    return true;
  }

  return false;
});
