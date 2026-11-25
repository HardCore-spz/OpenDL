// Thanh nổi kiểu IDM: bám ngay góc trên bên phải của khung <video> / player phát hiện được.
(() => {
  if (window.__opendlPanelMounted) return;
  window.__opendlPanelMounted = true;

  const HOST_ID = 'opendl-video-panel-host';
  const IS_TOP = window === window.top;

  const MEDIA_PAGE_PATTERNS = [
    // YouTube: playlist, kênh, video, shorts
    { re: /^https?:\/\/([a-z0-9-]+\.)?youtube\.com\/playlist\?.*list=/i, tag: 'PLAYLIST', list: true },
    { re: /^https?:\/\/([a-z0-9-]+\.)?youtube\.com\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)(\/(videos|shorts|streams|playlists))?\/?(\?.*)?$/i, tag: 'YT ALL', list: true },
    { re: /^https?:\/\/([a-z0-9-]+\.)?youtube\.com\/(watch\?.*v=|shorts\/)/i, tag: 'YT' },
    // TikTok: video/photo lẻ & trang cá nhân @username (tải tất cả video)
    { re: /^https?:\/\/([a-z0-9-]+\.)?tiktok\.com\/.*\/(video|photo)\//i, tag: 'TIKTOK' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?tiktok\.com\/@[^/?#]+\/?(\?.*)?$/i, tag: 'TIKTOK ALL', list: true },
    // Facebook, Instagram, Threads, X, Bluesky
    { re: /^https?:\/\/([a-z0-9-]+\.)?facebook\.com\/(watch|reel|reels|videos|share\/[vr]|.*\/videos\/)/i, tag: 'FB' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?instagram\.com\/(reel|reels|p|tv|stories)\//i, tag: 'IG' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?threads\.(net|com)\//i, tag: 'THREADS' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?(x\.com|twitter\.com)\/[^/]+\/status\/\d+/i, tag: 'X' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?bsky\.app\/profile\/[^/]+\/post\//i, tag: 'BSKY' },
    // Douyin, Bilibili, Xiaohongshu, Weibo, Niconico
    { re: /^https?:\/\/([a-z0-9-]+\.)?douyin\.com\/(video|note|user)\//i, tag: 'DOUYIN' },
    { re: /^https?:\/\/space\.bilibili\.com\/\d+/i, tag: 'BILI ALL', list: true },
    { re: /^https?:\/\/([a-z0-9-]+\.)?bilibili\.com\/(video|medialist|list)\//i, tag: 'BILI' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?xiaohongshu\.com\/(explore|discovery)\//i, tag: 'XHS' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?nicovideo\.jp\/watch\//i, tag: 'NICO' },
    // Vimeo, Dailymotion, Twitch, Kick, Rumble, Reddit, Pinterest, VK, OK.ru
    { re: /^https?:\/\/([a-z0-9-]+\.)?vimeo\.com\/(\d+|album|showcase|channels)/i, tag: 'VIMEO' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?dailymotion\.com\/(video|playlist)\//i, tag: 'VIDEO' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?twitch\.tv\/(videos\/\d+|[^/]+\/clip\/|collections\/)/i, tag: 'TWITCH' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?(kick\.com|rumble\.com|streamable\.com|loom\.com\/share)\//i, tag: 'VIDEO' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?reddit\.com\/r\/[^/]+\/comments\//i, tag: 'REDDIT' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?pinterest\.com\/pin\//i, tag: 'PIN' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?(vk\.com\/(video|clip)|vkvideo\.ru|ok\.ru\/video)/i, tag: 'VIDEO' },
    // Nhạc: SoundCloud (track + sets), Bandcamp (track + album), Mixcloud, Audiomack, TED
    { re: /^https?:\/\/([a-z0-9-]+\.)?soundcloud\.com\/[^/]+\/sets\//i, tag: 'PLAYLIST', list: true },
    { re: /^https?:\/\/([a-z0-9-]+\.)?soundcloud\.com\/[^/]+\/[^/]+/i, tag: 'AUDIO' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?bandcamp\.com\/album\//i, tag: 'ALBUM', list: true },
    { re: /^https?:\/\/([a-z0-9-]+\.)?bandcamp\.com\/track\//i, tag: 'AUDIO' },
    { re: /^https?:\/\/([a-z0-9-]+\.)?(mixcloud\.com|audiomack\.com|ted\.com\/talks)\//i, tag: 'MEDIA' },
  ];

  let items = [];
  let tabTitle = '';
  let hasVideoSubframe = false;
  let hidden = false;
  let expanded = false;
  let lastPageHref = location.href;
  let host = null;
  let root = null;
  let anchorEl = null;
  let statusText = '';
  let statusErr = false;
  const sentUrls = new Set();
  const sendingUrls = new Set();

  // Trạng thái tải HLS trực tiếp qua trình duyệt (Browser Relay)
  let relayState = null; // { id, cancelled, done, total }
  // Trạng thái ghi hình trực tiếp thẻ <video> (Live Recorder)
  let recState = null; // { id, recorder, stream, startedAt, timer, seq, queue, stopping }

  const css = `
    :host { all: initial; }
    .wrap {
      position: fixed;
      z-index: 2147483646;
      font: 12px/1.35 "Segoe UI", system-ui, sans-serif;
      color: #16202b;
      user-select: none;
    }
    .bar {
      display: inline-flex;
      align-items: center;
      border-radius: 7px;
      background: linear-gradient(180deg, #139f71, #0c7e58);
      color: #fff;
      box-shadow: 0 6px 18px rgba(8, 30, 22, 0.34), 0 0 0 1px rgba(255, 255, 255, 0.18) inset;
      overflow: hidden;
      height: 28px;
    }
    .bar-main {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 0;
      background: transparent;
      color: #fff;
      padding: 0 10px;
      height: 100%;
      font: 600 11.5px "Segoe UI", system-ui, sans-serif;
      cursor: pointer;
      white-space: nowrap;
    }
    .bar-main:hover { background: rgba(255, 255, 255, 0.12); }
    .bar-main[disabled] { opacity: 0.78; cursor: default; }
    .bar-icon {
      width: 12px;
      height: 12px;
      display: inline-block;
      position: relative;
      flex: 0 0 auto;
    }
    .bar-icon::before {
      content: '';
      position: absolute;
      left: 5px;
      top: 1px;
      width: 2px;
      height: 7px;
      background: #fff;
    }
    .bar-icon::after {
      content: '';
      position: absolute;
      left: 2px;
      top: 5px;
      width: 6px;
      height: 6px;
      border-right: 2px solid #fff;
      border-bottom: 2px solid #fff;
      transform: rotate(45deg);
      box-sizing: border-box;
    }
    .count {
      background: rgba(0, 0, 0, 0.22);
      border-radius: 999px;
      padding: 0 5px;
      font-size: 10px;
      line-height: 16px;
    }
    .bar-btn {
      border: 0;
      border-left: 1px solid rgba(255, 255, 255, 0.22);
      background: transparent;
      color: #fff;
      height: 100%;
      padding: 0 7px;
      cursor: pointer;
      font-size: 11px;
      line-height: 1;
    }
    .bar-btn:hover { background: rgba(255, 255, 255, 0.14); }
    .bar-btn.rec-on { background: #c9332b; font-weight: 700; }
    .bar-btn.rec-on:hover { background: #a8251e; }
    .bar-btn.relay-on { background: #1c6ea4; font-weight: 600; }
    .dl-alt {
      border: 1px solid #2266a8;
      background: #2266a8;
      color: #fff;
      border-radius: 5px;
      padding: 4px 6px;
      font-size: 10.5px;
      cursor: pointer;
      white-space: nowrap;
      font-weight: 600;
    }
    .dl-alt:hover { background: #194f85; }
    .dl-alt[disabled] { opacity: 0.6; cursor: default; }
    .dropdown {
      margin-top: 4px;
      width: 290px;
      background: #ffffff;
      border: 1px solid #c9d5e0;
      border-radius: 9px;
      box-shadow: 0 12px 30px rgba(12, 26, 38, 0.28);
      overflow: hidden;
    }
    .list { max-height: 210px; overflow: auto; }
    .row {
      padding: 7px 9px;
      border-top: 1px solid #eef3f7;
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .row:first-child { border-top: 0; }
    .meta { min-width: 0; flex: 1; }
    .tag {
      font-size: 9.5px;
      font-weight: 700;
      color: #0a6f4e;
      background: #e3f5ee;
      border-radius: 4px;
      padding: 1px 4px;
      margin-right: 5px;
    }
    .name {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: #1f2d3b;
      font-size: 11.5px;
    }
    .host {
      display: block;
      color: #778796;
      font-size: 10px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dl {
      border: 1px solid #0f8f65;
      background: #0f8f65;
      color: #fff;
      border-radius: 5px;
      padding: 4px 8px;
      font-size: 11px;
      cursor: pointer;
      white-space: nowrap;
      font-weight: 600;
    }
    .dl:hover { background: #0a6f4e; }
    .dl[disabled] { opacity: 0.65; cursor: default; }
    .toast {
      margin-top: 4px;
      padding: 5px 9px;
      border-radius: 6px;
      background: rgba(18, 30, 42, 0.92);
      color: #e9f5ef;
      font-size: 11px;
      max-width: 290px;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.25);
    }
    .toast.err {
      background: #b92b22;
      color: #fff;
    }
  `;

  function ensureHost() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = css;
    root.appendChild(style);
    document.documentElement.appendChild(host);
  }

  function detectPageMedia() {
    if (!IS_TOP) return null;
    const href = location.href;
    const hit = MEDIA_PAGE_PATTERNS.find((entry) => entry.re.test(href));
    if (!hit) return null;
    return {
      url: href,
      pageMedia: true,
      isList: Boolean(hit.list),
      hls: false,
      tag: hit.tag,
      referer: href,
      origin: location.origin,
      title: (document.title || 'Video trên trang này')
        .replace(/\s*[-|]\s*(YouTube|TikTok|Facebook|Instagram|X|SoundCloud|Bilibili|Douyin)$/i, '')
        .trim(),
    };
  }

  /** Tìm thẻ <video> lớn nhất đang hiển thị trên màn hình (quét cả bên trong Shadow DOM). */
  function collectVideos(rootNode, out) {
    if (!rootNode) return;
    try {
      for (const v of rootNode.querySelectorAll('video')) out.push(v);
      for (const el of rootNode.querySelectorAll('*')) {
        if (el.shadowRoot) collectVideos(el.shadowRoot, out);
      }
    } catch {
      /* ignore */
    }
  }

  function findVisibleVideo() {
    const videos = [];
    collectVideos(document, videos);
    let best = null;
    let bestArea = 0;
    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 180 || rect.height < 110) continue;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
      const style = window.getComputedStyle(v);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  /** Nếu top-frame không có <video>, tìm <iframe> player lớn nhất để bám góc trên. */
  function findVisiblePlayerIframe() {
    if (!IS_TOP) return null;
    const iframes = Array.from(document.querySelectorAll('iframe'));
    let best = null;
    let bestArea = 0;
    for (const f of iframes) {
      const rect = f.getBoundingClientRect();
      if (rect.width < 320 || rect.height < 180) continue;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        best = f;
      }
    }
    return best;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  }

  function labelFor(item) {
    if (item.pageMedia) {
      try {
        return { name: item.title || 'Video trên trang', host: new URL(item.url).hostname };
      } catch {
        return { name: item.title || 'Video trên trang', host: '' };
      }
    }
    try {
      const url = new URL(item.url);
      const name = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || url.hostname);
      const quality = /(\d{3,4})p/.exec(url.href);
      return { name: quality ? `${name} (${quality[1]}p)` : name, host: url.hostname };
    } catch {
      return { name: item.url.slice(0, 60), host: '' };
    }
  }

  function positionWrap() {
    if (!root) return;
    const wrap = root.querySelector('.wrap');
    if (!wrap) return;

    if (anchorEl && document.documentElement.contains(anchorEl)) {
      const rect = anchorEl.getBoundingClientRect();
      if (rect.width >= 180 && rect.height >= 110 && rect.bottom > 10 && rect.top < window.innerHeight - 10) {
        // Bám ngay mép trên bên phải của khung video (giống IDM).
        const rightGap = Math.max(8, window.innerWidth - rect.right + 8);
        const topPos = rect.top >= 34 ? rect.top - 30 : Math.max(8, rect.top + 8);
        wrap.style.top = `${Math.round(topPos)}px`;
        wrap.style.right = `${Math.round(rightGap)}px`;
        wrap.style.bottom = 'auto';
        wrap.style.left = 'auto';
        return;
      }
    }

    // Fallback khi không có khung video rõ ràng (vd trang audio).
    wrap.style.top = '14px';
    wrap.style.right = '18px';
    wrap.style.bottom = 'auto';
    wrap.style.left = 'auto';
  }

  function sendRuntime(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'extension bị lỗi' });
            return;
          }
          resolve(res ?? { ok: false, error: 'không có phản hồi' });
        });
      } catch {
        resolve({ ok: false, error: 'extension bị ngắt kết nối' });
      }
    });
  }

  function bytesToBase64(uint8) {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < uint8.length; i += step) {
      binary += String.fromCharCode.apply(null, uint8.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function parseHlsAttrs(input) {
    const out = {};
    const re = /([A-Za-z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(input)) !== null) {
      let val = m[2] || '';
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      out[m[1].toUpperCase()] = val;
    }
    return out;
  }

  async function downloadHlsViaBrowser(item) {
    if (relayState) {
      relayState.cancelled = true;
      statusText = 'Đang dừng tải qua trình duyệt...';
      statusErr = false;
      render();
      return;
    }

    statusText = 'Đang đọc playlist HLS từ phiên trình duyệt...';
    statusErr = false;
    render();

    const state = { id: '', cancelled: false, done: 0, total: 0 };
    relayState = state;

    try {
      const fetchText = async (u) => {
        const r = await fetch(u, { credentials: 'include' });
        if (!r.ok) throw new Error(`HTTP ${r.status} khi đọc playlist`);
        return { text: await r.text(), finalUrl: r.url || u };
      };

      let { text, finalUrl } = await fetchText(item.url);
      if (!/^#EXTM3U/m.test(text.trim())) {
        throw new Error('Nội dung không phải playlist HLS hợp lệ');
      }

      // Nếu là master playlist -> chọn luồng băng thông cao nhất.
      if (/^#EXT-X-STREAM-INF:/m.test(text)) {
        const lines = text.split(/\r?\n/).map((l) => l.trim());
        let bestUrl = '';
        let bestBw = -1;
        let pendingBw = 0;
        for (const line of lines) {
          if (line.startsWith('#EXT-X-STREAM-INF:')) {
            const attrs = parseHlsAttrs(line.slice('#EXT-X-STREAM-INF:'.length));
            pendingBw = Number(attrs.BANDWIDTH || 0) || 0;
          } else if (line && !line.startsWith('#') && pendingBw >= 0) {
            if (pendingBw >= bestBw) {
              bestBw = pendingBw;
              bestUrl = new URL(line, finalUrl).toString();
            }
            pendingBw = -1;
          }
        }
        if (!bestUrl) throw new Error('Không tìm thấy luồng video trong master playlist');
        const sub = await fetchText(bestUrl);
        text = sub.text;
        finalUrl = sub.finalUrl;
      }

      // Parse media playlist
      const lines = text.split(/\r?\n/).map((l) => l.trim());
      const segments = [];
      let initUrl = '';
      let currentKey = null;
      let mediaSeq = 0;
      let isFmp4 = false;
      let expectSeg = false;

      for (const line of lines) {
        if (!line) continue;
        if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
          mediaSeq = Number(line.split(':')[1]) || 0;
        } else if (line.startsWith('#EXT-X-KEY:')) {
          const attrs = parseHlsAttrs(line.slice('#EXT-X-KEY:'.length));
          const method = (attrs.METHOD || 'NONE').toUpperCase();
          if (method === 'NONE') currentKey = null;
          else if (method === 'AES-128' && attrs.URI) {
            currentKey = {
              url: new URL(attrs.URI, finalUrl).toString(),
              ivHex: attrs.IV ? attrs.IV.replace(/^0x/i, '') : '',
            };
          }
        } else if (line.startsWith('#EXT-X-MAP:')) {
          const attrs = parseHlsAttrs(line.slice('#EXT-X-MAP:'.length));
          if (attrs.URI) {
            initUrl = new URL(attrs.URI, finalUrl).toString();
            isFmp4 = true;
          }
        } else if (line.startsWith('#EXTINF:')) {
          expectSeg = true;
        } else if (!line.startsWith('#') && expectSeg) {
          const segUrl = new URL(line, finalUrl).toString();
          if (/\.(m4s|mp4)(\?|$)/i.test(segUrl)) isFmp4 = true;
          segments.push({ url: segUrl, key: currentKey, sequence: mediaSeq + segments.length });
          expectSeg = false;
        }
      }

      if (segments.length === 0) throw new Error('Playlist không có segment nào');
      state.total = segments.length + (initUrl ? 1 : 0);

      const started = await sendRuntime({
        type: 'relay-start',
        payload: {
          url: item.url,
          title: (item.title || tabTitle || document.title || 'Video').slice(0, 160),
          totalSegments: state.total,
          mode: 'hls',
        },
      });
      if (!started?.ok || !started.id) {
        throw new Error(started?.error || 'Không mở được phiên tải trên OpenDL');
      }
      state.id = started.id;

      const keyCache = new Map();
      const getCryptoKey = async (keyUrl) => {
        if (keyCache.has(keyUrl)) return keyCache.get(keyUrl);
        const r = await fetch(keyUrl, { credentials: 'include' });
        if (!r.ok) throw new Error(`Không tải được khoá AES (HTTP ${r.status})`);
        const rawKey = await r.arrayBuffer();
        const ck = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-CBC' }, false, ['decrypt']);
        keyCache.set(keyUrl, ck);
        return ck;
      };

      const fetchSegBytes = async (seg) => {
        let lastErr;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const r = await fetch(seg.url, { credentials: 'include' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            let buf = await r.arrayBuffer();
            if (seg.key) {
              const ck = await getCryptoKey(seg.key.url);
              const iv = new Uint8Array(16);
              if (seg.key.ivHex) {
                const hex = seg.key.ivHex.padStart(32, '0');
                for (let i = 0; i < 16; i += 1) iv[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
              } else {
                const dv = new DataView(iv.buffer);
                dv.setUint32(12, seg.sequence, false);
              }
              buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, ck, buf);
            }
            return new Uint8Array(buf);
          } catch (e) {
            lastErr = e;
            await new Promise((res) => setTimeout(res, 500 * (attempt + 1)));
          }
        }
        throw lastErr;
      };

      const allJobs = initUrl
        ? [{ url: initUrl, key: null, sequence: 0 }, ...segments]
        : segments;

      let cursor = 0;
      let failure = null;
      const concurrency = 4;

      const worker = async () => {
        for (;;) {
          if (state.cancelled || failure) return;
          const seq = cursor;
          cursor += 1;
          if (seq >= allJobs.length) return;
          try {
            const bytes = await fetchSegBytes(allJobs[seq]);
            if (state.cancelled) return;
            const pushed = await sendRuntime({
              type: 'relay-chunk',
              id: state.id,
              seq,
              fmp4: isFmp4,
              base64: bytesToBase64(bytes),
            });
            if (!pushed?.ok) throw new Error(pushed?.error || 'Lỗi gửi đoạn video sang OpenDL');
            state.done += 1;
            if (state.done % 3 === 0 || state.done === state.total) {
              statusText = `Đang tải qua trình duyệt: ${state.done}/${state.total} đoạn...`;
              render();
            }
          } catch (e) {
            failure = e;
            return;
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (state.cancelled) {
        await sendRuntime({ type: 'relay-abort', payload: { id: state.id } });
        statusText = 'Đã dừng tải qua trình duyệt';
        statusErr = false;
      } else if (failure) {
        const msg = failure instanceof Error ? failure.message : String(failure);
        await sendRuntime({ type: 'relay-abort', payload: { id: state.id, error: msg } });
        throw failure;
      } else {
        statusText = 'Đang ghép video thành MP4 trên OpenDL...';
        render();
        const done = await sendRuntime({ type: 'relay-finish', payload: { id: state.id, isFmp4 } });
        if (!done?.ok) throw new Error(done?.error || 'Không ghép được video');
        statusText = `Đã tải xong: ${done.fileName || 'video.mp4'} ✓`;
        statusErr = false;
      }
    } catch (err) {
      statusText = err instanceof Error ? err.message : String(err);
      statusErr = true;
    } finally {
      relayState = null;
      render();
    }
  }

  function formatRecTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  async function toggleRecordVideo() {
    // Nếu đang ghi -> dừng ghi và hoàn tất file trên OpenDL.
    if (recState) {
      if (recState.stopping) return;
      recState.stopping = true;
      statusText = 'Đang lưu video đã ghi vào OpenDL...';
      statusErr = false;
      render();
      try {
        if (recState.recorder.state !== 'inactive') recState.recorder.stop();
      } catch {
        /* ignore */
      }
      return;
    }

    const videoEl = findVisibleVideo();
    let stream = null;
    let usingDisplay = false;

    if (videoEl) {
      try {
        const capture = videoEl.captureStream || videoEl.mozCaptureStream;
        if (typeof capture === 'function') {
          const s = capture.call(videoEl);
          if (s && s.getTracks().length > 0) stream = s;
        }
      } catch {
        stream = null;
      }
    }

    // Fallback: nếu <video> bị giới hạn cross-origin hoặc không lấy được stream -> dùng chia sẻ tab đang phát.
    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30 } },
          audio: true,
        });
        usingDisplay = true;
      } catch {
        statusText = 'Đã huỷ ghi hình (hoặc trình duyệt chưa cấp quyền)';
        statusErr = true;
        render();
        return;
      }
    }

    // Ưu tiên H.264 8-bit ngay từ MediaRecorder (tương thích upload TikTok/YouTube/FB), sau đó mới rơi về VP9/VP8 để ffmpeg chuyển H.264.
    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/webm;codecs=h264,opus',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    const mimeType = mimeCandidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));

    const started = await sendRuntime({
      type: 'relay-start',
      payload: {
        url: location.href,
        title: `${(tabTitle || document.title || 'Video').slice(0, 120)} (Ghi hinh)`,
        mode: 'record',
        mimeType: mimeType || 'video/webm',
      },
    });
    if (!started?.ok || !started.id) {
      if (usingDisplay) stream.getTracks().forEach((t) => t.stop());
      statusText = started?.error || 'Hãy mở app OpenDL trước khi ghi hình';
      statusErr = true;
      render();
      return;
    }

    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);

    const state = {
      id: started.id,
      recorder,
      stream,
      usingDisplay,
      startedAt: Date.now(),
      seq: 0,
      queue: Promise.resolve(),
      stopping: false,
      timer: null,
    };
    recState = state;

    recorder.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      const chunkSeq = state.seq;
      state.seq += 1;
      state.queue = state.queue.then(async () => {
        const buf = new Uint8Array(await ev.data.arrayBuffer());
        await sendRuntime({
          type: 'relay-chunk',
          id: state.id,
          seq: chunkSeq,
          fmp4: false,
          base64: bytesToBase64(buf),
        });
      });
    };

    recorder.onstop = () => {
      if (state.timer) clearInterval(state.timer);
      if (state.usingDisplay) state.stream.getTracks().forEach((t) => t.stop());
      void state.queue.then(async () => {
        const done = await sendRuntime({ type: 'relay-finish', payload: { id: state.id } });
        recState = null;
        if (done?.ok) {
          statusText = `Đã lưu bản ghi: ${done.fileName || 'video.mp4'} ✓`;
          statusErr = false;
        } else {
          statusText = done?.error || 'Lỗi khi lưu file ghi hình';
          statusErr = true;
        }
        render();
      });
    };

    if (usingDisplay) {
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (recState === state && !state.stopping) void toggleRecordVideo();
      });
    }

    recorder.start(2000);
    state.timer = setInterval(() => render(), 1000);
    statusText = 'Đang ghi hình video trực tiếp sang OpenDL...';
    statusErr = false;
    render();
  }

  async function sendItem(item) {
    if (sendingUrls.has(item.url)) return;
    sendingUrls.add(item.url);
    statusText = 'Đang gửi sang OpenDL...';
    statusErr = false;
    render();

    const payload = {
      url: item.url,
      referer: item.referer || location.href,
      origin: item.origin || location.origin,
      cookie: document.cookie || undefined,
      title: (item.title || tabTitle || document.title || '').slice(0, 160),
      hls: Boolean(item.hls),
    };

    const response = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'send', payload }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'extension bị lỗi' });
            return;
          }
          resolve(res ?? { ok: false, error: 'không có phản hồi từ extension' });
        });
      } catch {
        resolve({ ok: false, error: 'extension bị ngắt kết nối — hãy tải lại trang' });
      }
    });

    sendingUrls.delete(item.url);
    if (response?.ok) {
      sentUrls.add(item.url);
      statusText = 'Đã gửi sang OpenDL ✓';
      statusErr = false;
    } else {
      statusText = response?.error || 'Không kết nối được OpenDL';
      statusErr = true;
    }
    render();

    if (!statusErr) {
      setTimeout(() => {
        if (!statusErr) {
          statusText = '';
          render();
        }
      }, 3200);
    }
  }

  function render() {
    ensureHost();
    root.querySelectorAll('.wrap').forEach((node) => node.remove());

    // Nếu là subframe: chỉ hiện khi có <video> đang hiển thị.
    if (!IS_TOP && !anchorEl) {
      host.style.display = 'none';
      return;
    }
    // Top-frame nhường cho subframe <video> nếu subframe đã gắn thanh lên video rồi.
    const visibleVideo = findVisibleVideo();
    if (IS_TOP && !visibleVideo && hasVideoSubframe) {
      host.style.display = 'none';
      return;
    }
    // Hiện thanh nếu có media/file HOẶC có thẻ <video> đang hiển thị (để bấm Ghi hình trực tiếp).
    if (hidden || (items.length === 0 && !visibleVideo && !recState && !relayState)) {
      host.style.display = 'none';
      return;
    }

    host.style.display = 'block';
    const primary = items[0] || null;
    const primaryHls = items.find((it) => it.hls) || null;
    const primarySending = primary ? sendingUrls.has(primary.url) : false;
    const primarySent = primary ? sentUrls.has(primary.url) : false;

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const bar = document.createElement('div');
    bar.className = 'bar';

    if (primary) {
      const mainBtn = document.createElement('button');
      mainBtn.className = 'bar-main';
      mainBtn.disabled = primarySending;
      const countHtml = items.length > 1 ? `<span class="count">${items.length}</span>` : '';
      const defaultLabel = primary.isList
        ? 'Tải tất cả video'
        : primary.kind === 'file'
          ? 'Tải file này'
          : 'Tải video này';
      const mainLabel = primarySending ? 'Đang gửi...' : primarySent ? 'Đã gửi ✓' : defaultLabel;
      mainBtn.innerHTML = `<span class="bar-icon"></span><span>${mainLabel}</span>${countHtml}`;
      mainBtn.title = `OpenDL · ${labelFor(primary).name}`;
      mainBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void sendItem(primary);
      });
      bar.appendChild(mainBtn);
    }

    // Nút tải HLS trực tiếp qua phiên trình duyệt (khi tải ngoài app bị 403)
    if (primaryHls || relayState) {
      const relayBtn = document.createElement('button');
      relayBtn.className = `bar-btn${relayState ? ' relay-on' : ''}`;
      relayBtn.textContent = relayState ? `⏹ ${relayState.done}/${relayState.total || '?'}` : '⚡';
      relayBtn.title = relayState
        ? 'Dừng tải HLS qua trình duyệt'
        : 'Tải HLS trực tiếp qua phiên trình duyệt (dùng khi link bị 403)';
      relayBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void downloadHlsViaBrowser(primaryHls || primary);
      });
      bar.appendChild(relayBtn);
    }

    // Nút ghi hình trực tiếp thẻ <video> đang phát
    if (visibleVideo || recState) {
      const recBtn = document.createElement('button');
      recBtn.className = `bar-btn${recState ? ' rec-on' : ''}`;
      recBtn.textContent = recState ? `■ ${formatRecTime(Date.now() - recState.startedAt)}` : '● Ghi';
      recBtn.title = recState
        ? 'Dừng ghi hình và lưu file vào OpenDL'
        : 'Ghi hình trực tiếp video đang phát lưu sang OpenDL';
      recBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void toggleRecordVideo();
      });
      bar.appendChild(recBtn);
    }

    if (items.length > 1) {
      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'bar-btn';
      toggleBtn.textContent = expanded ? '▴' : '▾';
      toggleBtn.title = 'Xem các nguồn video khác trên trang';
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        expanded = !expanded;
        render();
      });
      bar.appendChild(toggleBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.className = 'bar-btn';
    closeBtn.textContent = '✕';
    closeBtn.title = 'Ẩn trên video này';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      hidden = true;
      expanded = false;
      render();
    });
    bar.appendChild(closeBtn);

    wrap.appendChild(bar);

    if (statusText) {
      const toast = document.createElement('div');
      toast.className = `toast${statusErr ? ' err' : ''}`;
      toast.textContent = statusText;
      wrap.appendChild(toast);
    }

    if (expanded && items.length > 1) {
      const dd = document.createElement('div');
      dd.className = 'dropdown';
      const list = document.createElement('div');
      list.className = 'list';

      for (const item of items.slice(0, 8)) {
        const row = document.createElement('div');
        row.className = 'row';

        const meta = document.createElement('div');
        meta.className = 'meta';
        const { name, host: hostName } = labelFor(item);
        const tagLabel = item.tag || (item.hls ? 'HLS' : item.kind === 'file' ? 'FILE' : 'MEDIA');
        meta.innerHTML = `<span class="name"><span class="tag">${escapeHtml(tagLabel)}</span>${escapeHtml(name)}</span><span class="host">${escapeHtml(hostName)}</span>`;

        const btn = document.createElement('button');
        btn.className = 'dl';
        const isSending = sendingUrls.has(item.url);
        const isSent = sentUrls.has(item.url);
        btn.disabled = isSending;
        btn.textContent = isSending ? '...' : isSent ? 'Đã gửi ✓' : 'Tải';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          void sendItem(item);
        });

        row.append(meta, btn);
        if (item.hls) {
          const brBtn = document.createElement('button');
          brBtn.className = 'dl-alt';
          brBtn.disabled = Boolean(relayState);
          brBtn.textContent = '⚡';
          brBtn.title = 'Tải HLS qua phiên trình duyệt rồi ghép MP4 trên OpenDL';
          brBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void downloadHlsViaBrowser(item);
          });
          row.appendChild(brBtn);
        }
        list.appendChild(row);
      }

      dd.appendChild(list);
      wrap.appendChild(dd);
    }

    root.appendChild(wrap);
    positionWrap();
  }

  async function refresh() {
    if (document.visibilityState === 'hidden') return;
    if (location.href !== lastPageHref) {
      lastPageHref = location.href;
      hidden = false;
      expanded = false;
      statusText = '';
      statusErr = false;
      sentUrls.clear();
    }

    const videoEl = findVisibleVideo();
    if (videoEl && !IS_TOP) {
      try {
        chrome.runtime.sendMessage({ type: 'video-frame-active' });
      } catch {
        /* ignore */
      }
    }

    anchorEl = videoEl || findVisiblePlayerIframe();

    // Nếu là subframe không có video nào thì khỏi hỏi background cho nhẹ.
    if (!IS_TOP && !videoEl) {
      items = [];
      render();
      return;
    }

    const res = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'get-media' }, (r) => resolve(r ?? { items: [] }));
      } catch {
        resolve({ items: [] });
      }
    });

    const rawItems = Array.isArray(res?.items) ? res.items : [];
    hasVideoSubframe = Boolean(res?.hasVideoSubframe);
    tabTitle = res?.tabTitle || document.title || '';

    const pageItem = detectPageMedia();
    items = pageItem
      ? [pageItem, ...rawItems.filter((it) => it.url !== pageItem.url)]
      : rawItems;

    if (items.length === 0 && !videoEl) {
      hidden = false;
      expanded = false;
    }
    render();
  }

  // Cập nhật vị trí bám theo video mượt khi cuộn hoặc đổi kích thước.
  const onViewportMove = () => positionWrap();
  window.addEventListener('scroll', onViewportMove, { passive: true, capture: true });
  window.addEventListener('resize', onViewportMove, { passive: true });
  document.addEventListener('fullscreenchange', () => setTimeout(positionWrap, 120), { passive: true });
  document.addEventListener('visibilitychange', () => void refresh(), { passive: true });

  // Hỗ trợ tính năng "Tải tất cả file/video trên trang bằng OpenDL" và lệnh từ Popup (Ghi hình / Relay).
  if (IS_TOP) {
    const DOWNLOADABLE_LINK =
      /\.(exe|msi|msix|zip|rar|7z|gz|tgz|tar|bz2|xz|iso|pdf|docx?|xlsx?|pptx?|apk|dmg|deb|rpm|mp4|mkv|webm|mov|avi|mp3|flac|wav|m4a|m3u8)(\?|#|$)/i;
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'collect-all-links') {
        const seen = new Set();
        const urls = [];
        for (const a of document.querySelectorAll('a[href]')) {
          const href = a.href;
          if (!/^https?:\/\//i.test(href) || seen.has(href)) continue;
          if (a.hasAttribute('download') || DOWNLOADABLE_LINK.test(href)) {
            seen.add(href);
            urls.push(href);
            if (urls.length >= 100) break;
          }
        }
        sendResponse({ urls });
        return true;
      }
      if (message?.type === 'trigger-record') {
        hidden = false;
        void toggleRecordVideo();
        sendResponse({ ok: true, recording: Boolean(recState) });
        return true;
      }
      if (message?.type === 'trigger-relay' && message.item) {
        hidden = false;
        void downloadHlsViaBrowser(message.item);
        sendResponse({ ok: true });
        return true;
      }
      if (message?.type === 'get-record-state') {
        sendResponse({ recording: Boolean(recState) });
        return true;
      }
      return false;
    });
  }

  refresh();
  setInterval(refresh, 2200);
})();
