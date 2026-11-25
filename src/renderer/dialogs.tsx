import { useEffect, useState } from 'react';
import {
  CATEGORIES,
  CATEGORY_LABELS,
  type AfterCompleteAction,
  type Category,
  type DownloadJob,
  type InspectResult,
  type Settings,
  type ThemeMode,
  type ToolStatus,
  type UpdateCheckResult,
} from '../shared/types';
import { formatBytes } from './format';

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function AddUrlDialog(props: {
  onClose: () => void;
  onSubmit: (
    urls: string[],
    options: { category?: Category; startLater: boolean; fileName?: string; formatId?: string },
  ) => void;
  onInspect: (url: string, options?: { expandPlaylist?: boolean }) => Promise<InspectResult>;
  settings: Settings;
  initialUrl?: string;
}) {
  const [text, setText] = useState(props.initialUrl ?? '');
  const [category, setCategory] = useState<Category | 'auto'>('auto');
  const [startLater, setStartLater] = useState(false);
  const [fileName, setFileName] = useState('');
  const [formatId, setFormatId] = useState<string>('best');
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<InspectResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());

  const urls = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const singleHttpUrl = urls.length === 1 && /^https?:\/\/\S+$/i.test(urls[0]) ? urls[0] : '';

  const runInspect = (targetUrl: string, expandPlaylist = false) => {
    setInspecting(true);
    setInspectError(null);
    return props
      .onInspect(targetUrl, expandPlaylist ? { expandPlaylist: true } : undefined)
      .then((res) => {
        setInspectResult(res);
        setInspecting(false);
        if (res.formats && res.formats.length > 0) {
          setFormatId(res.formats[0].id);
        } else {
          setFormatId('best');
        }
        if (res.isPlaylist && res.entries) {
          setSelectedEntries(new Set(res.entries.map((e) => e.url)));
        } else {
          setSelectedEntries(new Set());
        }
      })
      .catch((err: unknown) => {
        setInspectResult(null);
        setInspecting(false);
        setSelectedEntries(new Set());
        setInspectError(err instanceof Error ? err.message : String(err));
      });
  };

  useEffect(() => {
    if (!singleHttpUrl) {
      setInspectResult(null);
      setInspectError(null);
      setInspecting(false);
      setSelectedEntries(new Set());
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      setInspecting(true);
      setInspectError(null);
      void props
        .onInspect(singleHttpUrl)
        .then((res) => {
          if (cancelled) return;
          setInspectResult(res);
          setInspecting(false);
          if (res.formats && res.formats.length > 0) {
            setFormatId(res.formats[0].id);
          } else {
            setFormatId('best');
          }
          if (res.isPlaylist && res.entries) {
            setSelectedEntries(new Set(res.entries.map((e) => e.url)));
          } else {
            setSelectedEntries(new Set());
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setInspectResult(null);
          setInspecting(false);
          setSelectedEntries(new Set());
          setInspectError(err instanceof Error ? err.message : String(err));
        });
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [singleHttpUrl, props.onInspect]);

  const selectedFormat = inspectResult?.formats?.find((f) => f.id === formatId);
  const playlistEntries = inspectResult?.isPlaylist ? inspectResult.entries ?? [] : [];
  const chosenPlaylistUrls = playlistEntries.filter((e) => selectedEntries.has(e.url)).map((e) => e.url);

  const toggleEntry = (url: string) => {
    setSelectedEntries((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const submit = () => {
    const isPlaylistReady = playlistEntries.length > 0;
    const targetUrls = isPlaylistReady ? chosenPlaylistUrls : urls;
    if (targetUrls.length === 0) return;

    const isYtdlp = inspectResult?.kind === 'ytdlp';
    const resolvedCategory: Category | undefined =
      category !== 'auto'
        ? category
        : selectedFormat?.kind === 'audio'
          ? 'music'
          : undefined;
    props.onSubmit(targetUrls, {
      category: resolvedCategory,
      startLater,
      fileName: targetUrls.length === 1 ? fileName.trim() || undefined : undefined,
      formatId: isYtdlp ? formatId : undefined,
    });
    props.onClose();
  };

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div className="modal" role="dialog" aria-label="Thêm URL">
        <div className="modal-head">
          <h2>Thêm URL</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Đóng">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span>Địa chỉ URL (file trực tiếp, .m3u8, hoặc link YouTube / TikTok / Facebook...)</span>
            <textarea
              autoFocus
              rows={4}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={'https://www.youtube.com/watch?v=...\nhttps://example.com/file.zip'}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit();
              }}
            />
          </label>

          {singleHttpUrl && (inspecting || inspectResult || inspectError) && (
            <div className={`inspect-box ${inspectResult?.warning || inspectError ? 'warn' : ''}`}>
              {inspecting && <div className="inspect-loading">Đang tự nhận diện loại file / nguồn video...</div>}

              {!inspecting && inspectError && (
                <div className="inspect-warn">Không nhận diện trước được: {inspectError} (bạn vẫn có thể bấm Tải xuống)</div>
              )}

              {!inspecting && inspectResult && (
                <>
                  <div className="inspect-head">
                    <span className={`inspect-badge kind-${inspectResult.kind}`}>
                      {inspectResult.kind === 'ytdlp'
                        ? inspectResult.extractor || 'Video'
                        : inspectResult.kind === 'hls'
                          ? 'HLS Video'
                          : CATEGORY_LABELS[inspectResult.category]}
                    </span>
                    <strong className="inspect-title" title={inspectResult.title || inspectResult.fileName}>
                      {inspectResult.title || inspectResult.fileName}
                    </strong>
                  </div>

                  <div className="inspect-meta">
                    {inspectResult.uploader && <span>Kênh: {inspectResult.uploader}</span>}
                    {inspectResult.durationSec ? <span>Thời lượng: {formatDuration(inspectResult.durationSec)}</span> : null}
                    {(selectedFormat?.sizeBytes ?? inspectResult.totalBytes) > 0 && (
                      <span>
                        Kích thước: ~{formatBytes(selectedFormat?.sizeBytes ?? inspectResult.totalBytes)}
                      </span>
                    )}
                    {inspectResult.kind === 'http' && (
                      <span>{inspectResult.resumeSupported ? 'Hỗ trợ tải đa luồng' : 'Tải 1 luồng'}</span>
                    )}
                    {inspectResult.contentType && <span>MIME: {inspectResult.contentType.split(';')[0]}</span>}
                  </div>

                  {inspectResult.formats && inspectResult.formats.length > 0 && (
                    <label className="field inspect-format">
                      <span>Chất lượng / Định dạng</span>
                      <select value={formatId} onChange={(event) => setFormatId(event.target.value)}>
                        {inspectResult.formats.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                            {opt.sizeBytes ? ` (~${formatBytes(opt.sizeBytes)})` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {inspectResult.hasPlaylistContext && !inspectResult.isPlaylist && (
                    <div className="playlist-prompt">
                      <span>Link này thuộc một danh sách phát (Playlist).</span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void runInspect(singleHttpUrl, true)}
                      >
                        Quét cả Playlist
                      </button>
                    </div>
                  )}

                  {playlistEntries.length > 0 && (
                    <div className="playlist-picker">
                      <div className="playlist-bar">
                        <span>
                          Đã chọn <strong>{chosenPlaylistUrls.length}/{playlistEntries.length}</strong> mục
                        </span>
                        <span className="spacer" />
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => setSelectedEntries(new Set(playlistEntries.map((e) => e.url)))}
                        >
                          Chọn hết
                        </button>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => setSelectedEntries(new Set())}
                        >
                          Bỏ chọn
                        </button>
                      </div>
                      <div className="playlist-list">
                        {playlistEntries.map((entry, idx) => (
                          <label key={entry.url} className="playlist-item">
                            <input
                              type="checkbox"
                              checked={selectedEntries.has(entry.url)}
                              onChange={() => toggleEntry(entry.url)}
                            />
                            <span className="playlist-idx">{idx + 1}.</span>
                            <span className="playlist-name" title={entry.title}>
                              {entry.title}
                            </span>
                            {entry.durationSec ? (
                              <span className="playlist-dur">{formatDuration(entry.durationSec)}</span>
                            ) : null}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {inspectResult.warning && <div className="inspect-warn">{inspectResult.warning}</div>}
                </>
              )}
            </div>
          )}

          <div className="field-row">
            <label className="field">
              <span>Danh mục</span>
              <select value={category} onChange={(event) => setCategory(event.target.value as Category | 'auto')}>
                <option value="auto">
                  {inspectResult
                    ? `Tự động (${CATEGORY_LABELS[selectedFormat?.kind === 'audio' ? 'music' : inspectResult.category]})`
                    : 'Tự nhận theo nội dung / đuôi file'}
                </option>
                {CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {CATEGORY_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Tên file (tuỳ chọn)</span>
              <input
                value={fileName}
                onChange={(event) => setFileName(event.target.value)}
                placeholder={inspectResult?.fileName || 'Để trống = tự đặt theo máy chủ / tiêu đề'}
              />
            </label>
          </div>
          <div className="hint">
            Thư mục lưu: <code>{props.settings.downloadRoot}</code>
          </div>
          <div className="hint">
            Tự nhận diện: Playlist & kênh YouTube, tất cả video trang TikTok (@user), Facebook, Instagram, X, Douyin, Bilibili, SoundCloud, Bandcamp, HLS (.m3u8) và file HTTP.
          </div>
          <label className="check">
            <input type="checkbox" checked={startLater} onChange={(event) => setStartLater(event.target.checked)} />
            <span>Tải sau (thêm vào danh sách ở trạng thái tạm dừng)</span>
          </label>
        </div>
        <div className="modal-foot">
          <span className="dim">
            {playlistEntries.length > 0
              ? `${chosenPlaylistUrls.length}/${playlistEntries.length} mục`
              : urls.length > 0
                ? `${urls.length} URL`
                : 'Chưa có URL hợp lệ'}
          </span>
          <span className="spacer" />
          <button className="btn" onClick={props.onClose}>
            Huỷ
          </button>
          <button
            className="btn primary"
            disabled={playlistEntries.length > 0 ? chosenPlaylistUrls.length === 0 : urls.length === 0}
            onClick={submit}
          >
            {playlistEntries.length > 0
              ? `Tải ${chosenPlaylistUrls.length} ${selectedFormat?.kind === 'audio' ? 'bài nhạc' : 'video'}`
              : selectedFormat?.kind === 'audio'
                ? 'Tải âm thanh'
                : inspectResult?.kind === 'ytdlp' || inspectResult?.kind === 'hls'
                  ? 'Tải video'
                  : 'Tải xuống'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function OptionsDialog(props: {
  settings: Settings;
  dataDir: string;
  portable: boolean;
  appVersion?: string;
  onClose: () => void;
  onSave: (settings: Settings) => void;
  onChooseFolder: () => Promise<string | null>;
  onInstallExtension: () => void;
  onCheckUpdate: () => Promise<UpdateCheckResult>;
  onInstallUpdate: (downloadUrl: string, assetName?: string) => Promise<void>;
  ingest?: { listening: boolean; port: number; error?: string };
  tools?: ToolStatus;
}) {
  const [draft, setDraft] = useState<Settings>({
    ...props.settings,
    categoryFolders: { ...props.settings.categoryFolders },
  });
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateErr, setUpdateErr] = useState<string | null>(null);

  const runCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateErr(null);
    try {
      const res = await props.onCheckUpdate();
      setUpdateInfo(res);
    } catch (err) {
      setUpdateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const runInstallUpdate = async () => {
    if (!updateInfo?.downloadUrl) return;
    setInstallingUpdate(true);
    setUpdateErr(null);
    try {
      await props.onInstallUpdate(updateInfo.downloadUrl, updateInfo.assetName);
    } catch (err) {
      setUpdateErr(err instanceof Error ? err.message : String(err));
      setInstallingUpdate(false);
    }
  };

  const patch = (partial: Partial<Settings>) => setDraft((current) => ({ ...current, ...partial }));

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div className="modal modal-wide" role="dialog" aria-label="Tuỳ chọn">
        <div className="modal-head">
          <h2>Tuỳ chọn OpenDL</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Đóng">
            ✕
          </button>
        </div>
        <div className="modal-body options-body">
          <section>
            <h3>Kết nối</h3>
            <div className="field-row">
              <label className="field">
                <span>Số file tải song song (1–8)</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={draft.maxConcurrentDownloads}
                  onChange={(event) => patch({ maxConcurrentDownloads: Number(event.target.value) })}
                />
              </label>
              <label className="field">
                <span>Số kết nối mỗi file (1–8)</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={draft.maxConnectionsPerFile}
                  onChange={(event) => patch({ maxConnectionsPerFile: Number(event.target.value) })}
                />
              </label>
              <label className="field">
                <span>Giới hạn tốc độ (KB/s, 0 = không)</span>
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={draft.speedLimitKBps}
                  onChange={(event) => patch({ speedLimitKBps: Number(event.target.value) })}
                />
              </label>
            </div>
            <p className="hint">Hai thông số đầu độc lập: file song song là số job chạy cùng lúc, kết nối/file là số đoạn Range của mỗi job.</p>
          </section>

          <section>
            <h3>Lưu trữ</h3>
            <label className="field">
              <span>Thư mục tải</span>
              <div className="field-inline">
                <input value={draft.downloadRoot} onChange={(event) => patch({ downloadRoot: event.target.value })} />
                <button
                  className="btn"
                  onClick={async () => {
                    const folder = await props.onChooseFolder();
                    if (folder) patch({ downloadRoot: folder });
                  }}
                >
                  Chọn...
                </button>
              </div>
            </label>
            <div className="folder-grid">
              {CATEGORIES.map((category) => (
                <label className="field" key={category}>
                  <span>{CATEGORY_LABELS[category]}</span>
                  <input
                    value={draft.categoryFolders[category]}
                    onChange={(event) =>
                      patch({ categoryFolders: { ...draft.categoryFolders, [category]: event.target.value } })
                    }
                  />
                </label>
              ))}
            </div>
          </section>

          <section>
            <h3>Tích hợp Windows</h3>
            <label className="check">
              <input type="checkbox" checked={draft.clipboardWatch} onChange={(event) => patch({ clipboardWatch: event.target.checked })} />
              <span>Theo dõi clipboard và gợi ý tải link mới</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={draft.closeToTray} onChange={(event) => patch({ closeToTray: event.target.checked })} />
              <span>Đóng cửa sổ thì thu về khay hệ thống</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={draft.autoLaunch} onChange={(event) => patch({ autoLaunch: event.target.checked })} />
              <span>Khởi động cùng Windows</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.antivirusScan}
                onChange={(event) => patch({ antivirusScan: event.target.checked })}
              />
              <span>Tự động quét virus bằng Windows Defender sau khi tải xong</span>
            </label>
            <div className="field-row" style={{ marginTop: 8 }}>
              <label className="field">
                <span>Giao diện (Theme)</span>
                <select
                  value={draft.theme}
                  onChange={(event) => patch({ theme: event.target.value as ThemeMode })}
                >
                  <option value="light">Sáng (Light)</option>
                  <option value="dark">Tối (Dark Theme kiểu IDM)</option>
                </select>
              </label>
              <label className="field">
                <span>Hẹn giờ bắt đầu hàng đợi (HH:mm)</span>
                <input
                  type="time"
                  value={draft.scheduleStartTime || ''}
                  onChange={(event) => patch({ scheduleStartTime: event.target.value })}
                />
              </label>
              <label className="field">
                <span>Khi tải xong tất cả</span>
                <select
                  value={draft.afterComplete}
                  onChange={(event) => patch({ afterComplete: event.target.value as AfterCompleteAction })}
                >
                  <option value="none">Không làm gì</option>
                  <option value="quit">Thoát OpenDL</option>
                  <option value="sleep">Đưa máy về chế độ Ngủ (Sleep)</option>
                  <option value="shutdown">Tắt máy tính (sau 30 giây)</option>
                </select>
              </label>
            </div>
          </section>

          <section>
            <h3>Extension trình duyệt</h3>
            <p className="hint">
              Extension “Tải video này” đã được đóng gói sẵn trong app. Mở hộp thoại cài đặt để bật trong
              Chrome/Edge/Cốc Cốc.
            </p>
            <div className="ext-status-row">
              <span className={props.ingest?.listening ? 'ext-ok' : 'ext-bad'}>
                {props.ingest?.listening
                  ? `Đang nghe 127.0.0.1:${props.ingest.port} — extension gửi link được`
                  : `Chưa nghe được cổng ${props.ingest?.port ?? 47823}${props.ingest?.error ? `: ${props.ingest.error}` : ''}`}
              </span>
              <button className="btn" onClick={props.onInstallExtension}>
                Cài extension trình duyệt...
              </button>
            </div>
          </section>

          <section>
            <h3>Công cụ nhận diện video (yt-dlp & ffmpeg)</h3>
            <div className="ext-status-row">
              <span className={props.tools?.ytdlp ? 'ext-ok' : 'ext-bad'}>
                {props.tools?.ytdlp
                  ? `yt-dlp: Đã sẵn sàng (${props.tools.ytdlpPath ?? 'PATH'})`
                  : 'yt-dlp: Chưa tìm thấy (cài qua winget install yt-dlp.yt-dlp để tải YouTube/TikTok/Facebook)'}
              </span>
            </div>
            <div className="ext-status-row" style={{ marginTop: 6 }}>
              <span className={props.tools?.ffmpeg ? 'ext-ok' : 'ext-bad'}>
                {props.tools?.ffmpeg
                  ? `ffmpeg: Đã sẵn sàng (${props.tools.ffmpegPath ?? 'PATH'})`
                  : 'ffmpeg: Chưa tìm thấy (cần để ghép video 1080p/4K và chuyển MP3)'}
              </span>
            </div>
          </section>

          <section>
            <h3>Cập nhật OpenDL (Quick Update)</h3>
            <div className="ext-status-row">
              <span>
                Phiên bản hiện tại: <strong>v{props.appVersion || '1.0.1'}</strong>
                {updateInfo && (
                  <>
                    {' · '}
                    <span className={updateInfo.hasUpdate ? 'ext-ok' : 'dim'}>
                      {updateInfo.hasUpdate
                        ? `Có bản mới v${updateInfo.latestVersion}!`
                        : `Đang là bản mới nhất (v${updateInfo.latestVersion})`}
                    </span>
                  </>
                )}
                {updateErr && <span className="ext-bad"> · {updateErr}</span>}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn" disabled={checkingUpdate || installingUpdate} onClick={() => void runCheckUpdate()}>
                  {checkingUpdate ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}
                </button>
                {updateInfo?.hasUpdate && updateInfo.downloadUrl && (
                  <button
                    className="btn primary"
                    disabled={installingUpdate}
                    onClick={() => void runInstallUpdate()}
                  >
                    {installingUpdate ? 'Đang tải bộ cài...' : 'Tải & Cài ngay'}
                  </button>
                )}
              </div>
            </div>
            <p className="hint">
              Kiểm tra bản phát hành mới từ GitHub <code>HardCore-spz/OpenDL</code> và tự tải bộ cài đè (giữ nguyên dữ liệu tải xuống).
            </p>
          </section>

          <section>
            <h3>Dữ liệu</h3>
            <p className="hint">
              {props.portable ? 'Chế độ portable: dữ liệu nằm cạnh file .exe trong OpenDL-data\\' : 'Dữ liệu ứng dụng (jobs.json, settings.json)'}:{' '}
              <code>{props.dataDir}</code>
            </p>
            <p className="hint">Bản portable: đặt file <code>portable.flag</code> cạnh .exe để mang theo lịch sử và cài đặt trên USB.</p>
            <p className="hint">
              Extension trình duyệt gửi link tới <code>http://127.0.0.1:47823</code> (chỉ nhận origin của extension, xem thư mục <code>extension/</code>).
            </p>
          </section>
        </div>
        <div className="modal-foot">
          <span className="dim">Thay đổi áp dụng ngay cho job mới</span>
          <span className="spacer" />
          <button className="btn" onClick={props.onClose}>
            Huỷ
          </button>
          <button className="btn primary" onClick={() => props.onSave(draft)}>
            Lưu
          </button>
        </div>
      </div>
    </div>
  );
}

export function RefreshUrlDialog(props: {
  job: DownloadJob;
  onClose: () => void;
  onSubmit: (newUrl: string) => void;
}) {
  const [url, setUrl] = useState(props.job.url);
  const valid = /^https?:\/\/\S+$/i.test(url.trim());

  const submit = () => {
    if (!valid) return;
    props.onSubmit(url.trim());
    props.onClose();
  };

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div className="modal modal-small" role="dialog" aria-label="Làm mới link tải">
        <div className="modal-head">
          <h2>Làm mới link tải (Refresh URL)</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Đóng">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <div className="hint">
            File: <strong>{props.job.fileName}</strong>
          </div>
          <label className="field">
            <span>Địa chỉ tải mới (giữ nguyên dữ liệu .part đã tải để tiếp tục)</span>
            <input
              autoFocus
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://..."
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
              }}
            />
          </label>
          <div className="hint">
            Dùng khi link tải bị hết hạn token (HTTP 403/410) như Microsoft ISO, Google Drive, Fshare…
          </div>
        </div>
        <div className="modal-foot">
          <span className="spacer" />
          <button className="btn" onClick={props.onClose}>
            Huỷ
          </button>
          <button className="btn primary" disabled={!valid} onClick={submit}>
            Cập nhật & Tiếp tục tải
          </button>
        </div>
      </div>
    </div>
  );
}
