import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { bridge } from './api';
import { DetailsPanel, JobTable, Sidebar, StatusBar, Toolbar, type View } from './components';
import { AddUrlDialog, OptionsDialog, RefreshUrlDialog } from './dialogs';
import { ExtensionDialog } from './ExtensionDialog';
import { categoryFromName } from './format';
import type { Category, DownloadJob, JobPatch, MenuCommand, Settings, ToolStatus } from '../shared/types';

function applyPatches(jobs: DownloadJob[], patches: JobPatch[]): DownloadJob[] {
  if (patches.length === 0) return jobs;
  const byId = new Map(jobs.map((job) => [job.id, job]));
  for (const patch of patches) {
    const job = byId.get(patch.id);
    if (!job) continue;
    const next: DownloadJob = { ...job };
    if (patch.status !== undefined) next.status = patch.status;
    if (patch.bytesDone !== undefined) next.bytesDone = patch.bytesDone;
    if (patch.totalBytes !== undefined) next.totalBytes = patch.totalBytes;
    if (patch.speed !== undefined) next.speed = patch.speed;
    if (patch.segments !== undefined) next.segments = patch.segments;
    if (patch.error !== undefined) next.error = patch.error ?? undefined;
    if (patch.finishedAt !== undefined) next.finishedAt = patch.finishedAt;
    if (patch.lastTry !== undefined) next.lastTry = patch.lastTry;
    if (patch.savePath !== undefined) next.savePath = patch.savePath;
    if (patch.fileName !== undefined) next.fileName = patch.fileName;
    if (patch.resumeSupported !== undefined) next.resumeSupported = patch.resumeSupported;
    if (patch.etag !== undefined) next.etag = patch.etag;
    if (patch.lastModified !== undefined) next.lastModified = patch.lastModified;
    if (patch.note !== undefined) next.note = patch.note;
    if (patch.category !== undefined) next.category = patch.category;
    if (patch.kind !== undefined) next.kind = patch.kind;
    if (patch.description !== undefined) next.description = patch.description;
    byId.set(patch.id, next);
  }
  return jobs.map((job) => byId.get(job.id) ?? job);
}

export default function App() {
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [meta, setMeta] = useState<{
    dataDir: string;
    portable: boolean;
    appVersion?: string;
    ingest?: { listening: boolean; port: number; error?: string };
    tools?: ToolStatus;
  }>({ dataDir: '', portable: false });
  const [view, setView] = useState<View>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'add' | 'options' | 'extension' | 'refresh' | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(null);
  const [prefillUrl, setPrefillUrl] = useState('');
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [samples, setSamples] = useState<number[]>([]);
  const [dragOver, setDragOver] = useState(false);

  const jobsRef = useRef<DownloadJob[]>([]);
  jobsRef.current = jobs;

  const showToast = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setToast({ text, kind });
    window.setTimeout(() => setToast((current) => (current?.text === text ? null : current)), 4200);
  }, []);

  useEffect(() => {
    let alive = true;
    void bridge()
      .getState()
      .then((state) => {
        if (!alive) return;
        setJobs(state.jobs);
        setSettings(state.settings);
        setMeta({
          dataDir: state.dataDir,
          portable: state.portable,
          appVersion: state.appVersion,
          ingest: state.ingest,
          tools: state.tools,
        });
      })
      .catch((err: unknown) => showToast(`Không đọc được trạng thái: ${String(err)}`, 'error'));

    const offJobs = bridge().onJobs((list) => setJobs(list));
    const offProgress = bridge().onProgress((patches) => setJobs((prev) => applyPatches(prev, patches)));
    const offClipboard = bridge().onClipboard((url) => setClipboardUrl(url));
    const updateTimer = window.setTimeout(() => {
      void bridge()
        .checkUpdate()
        .then((res) => {
          if (alive && res.hasUpdate) {
            showToast(`Có bản cập nhật mới v${res.latestVersion} — mở Tuỳ chọn → Kiểm tra cập nhật`);
          }
        })
        .catch(() => undefined);
    }, 5000);
    return () => {
      alive = false;
      window.clearTimeout(updateTimer);
      offJobs();
      offProgress();
      offClipboard();
    };
  }, [showToast]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const speed = jobsRef.current.reduce((sum, job) => sum + (job.status === 'downloading' ? job.speed : 0), 0);
      setSamples((prev) => [...prev.slice(-79), speed]);
    }, 600);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!settings) return;
    document.documentElement.dataset.theme = settings.theme === 'dark' ? 'dark' : 'light';
  }, [settings]);

  const selectedJobs = useMemo(
    () => jobs.filter((job) => selectedIds.has(job.id)),
    [jobs, selectedIds],
  );

  const selected = useMemo(
    () => (activeId ? jobs.find((job) => job.id === activeId) : null) ?? selectedJobs[0] ?? null,
    [jobs, activeId, selectedJobs],
  );

  const filtered = useMemo(() => {
    let list: DownloadJob[];
    switch (view.kind) {
      case 'unfinished':
        list = jobs.filter((job) => job.status !== 'complete');
        break;
      case 'finished':
        list = jobs.filter((job) => job.status === 'complete');
        break;
      case 'category':
        list = jobs.filter((job) => (job.category ?? categoryFromName(job.fileName)) === view.value);
        break;
      default:
        list = jobs;
    }
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (job) =>
        job.fileName.toLowerCase().includes(q) ||
        job.url.toLowerCase().includes(q) ||
        (job.description ?? '').toLowerCase().includes(q),
    );
  }, [jobs, view, search]);

  const inspectUrl = useCallback(
    (url: string, options?: { expandPlaylist?: boolean }) => bridge().inspectUrl(url, options),
    [],
  );

  const addUrls = useCallback(
    async (
      urls: string[],
      options: { category?: Category; startLater: boolean; fileName?: string; formatId?: string },
    ) => {
      try {
        const result = await bridge().addUrls({ urls, ...options });
        if (result.errors.length > 0) showToast(result.errors.join(' · '), 'error');
        else showToast(`Đã thêm ${result.added} mục vào hàng đợi`);
      } catch (err) {
        showToast(`Không thêm được URL: ${String(err)}`, 'error');
      }
    },
    [showToast],
  );

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setActiveId(null);
    setAnchorId(null);
  }, []);

  const handleRowClick = useCallback(
    (id: string, event: ReactMouseEvent<HTMLTableRowElement>) => {
      if (event.shiftKey && anchorId) {
        const idxA = filtered.findIndex((j) => j.id === anchorId);
        const idxB = filtered.findIndex((j) => j.id === id);
        if (idxA >= 0 && idxB >= 0) {
          const start = Math.min(idxA, idxB);
          const end = Math.max(idxA, idxB);
          const rangeIds = new Set(filtered.slice(start, end + 1).map((j) => j.id));
          setSelectedIds(rangeIds);
          setActiveId(id);
          return;
        }
      }
      if (event.ctrlKey || event.metaKey) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        setActiveId(id);
        setAnchorId(id);
        return;
      }
      setSelectedIds(new Set([id]));
      setActiveId(id);
      setAnchorId(id);
    },
    [anchorId, filtered],
  );

  const handleMarqueeSelect = useCallback((ids: Set<string>, lastHit: string | null) => {
    setSelectedIds(ids);
    if (lastHit) {
      setActiveId(lastHit);
      setAnchorId(lastHit);
    } else if (ids.size === 0) {
      setActiveId(null);
    }
  }, []);

  const startSelected = useCallback(async () => {
    if (selectedJobs.length === 0) return;
    if (selectedJobs.length === 1 && selectedJobs[0].status === 'complete') {
      const error = await bridge().openFile(selectedJobs[0].id);
      if (error) showToast(error, 'error');
      return;
    }
    const targets = selectedJobs.filter((j) => j.status !== 'complete' && j.status !== 'downloading');
    await Promise.all(targets.map((j) => bridge().resume(j.id)));
  }, [selectedJobs, showToast]);

  const pauseSelected = useCallback(async () => {
    if (selectedJobs.length === 0) return;
    const targets = selectedJobs.filter(
      (j) => j.status === 'downloading' || j.status === 'queued' || j.status === 'connecting',
    );
    await Promise.all(targets.map((j) => bridge().pause(j.id)));
  }, [selectedJobs]);

  const removeSelected = useCallback(async () => {
    if (selectedJobs.length === 0) return;
    const count = selectedJobs.length;
    await Promise.all(selectedJobs.map((j) => bridge().remove(j.id)));
    clearSelection();
    showToast(count > 1 ? `Đã bỏ ${count} mục khỏi danh sách (file vẫn còn trên đĩa)` : 'Đã bỏ khỏi danh sách (file vẫn còn trên đĩa)');
  }, [selectedJobs, clearSelection, showToast]);

  const deleteSelected = useCallback(async () => {
    if (selectedJobs.length === 0) return;
    const count = selectedJobs.length;
    await Promise.all(selectedJobs.map((j) => bridge().deleteFile(j.id)));
    clearSelection();
    showToast(
      count > 1
        ? `Đã xoá ${count} mục vào Recycle Bin và bỏ khỏi danh sách`
        : 'Đã xoá file vào Recycle Bin và bỏ khỏi danh sách',
    );
  }, [selectedJobs, clearSelection, showToast]);

  const openSelected = useCallback(async () => {
    if (!selected) return;
    const error = await bridge().openFile(selected.id);
    if (error) showToast(error, 'error');
  }, [selected, showToast]);

  const showFolder = useCallback(async () => {
    if (!selected) return;
    await bridge().showInFolder(selected.id);
  }, [selected]);

  const saveSettings = useCallback(
    async (draft: Settings) => {
      try {
        const next = await bridge().setSettings(draft);
        setSettings(next);
        setDialog(null);
        showToast('Đã lưu tuỳ chọn');
      } catch (err) {
        showToast(`Không lưu được tuỳ chọn: ${String(err)}`, 'error');
      }
    },
    [showToast],
  );

  const handleMenu = useCallback(
    (command: MenuCommand) => {
      switch (command) {
        case 'add-url':
          setDialog('add');
          break;
        case 'options':
          setDialog('options');
          break;
        case 'install-extension':
          setDialog('extension');
          break;
        case 'start':
          void startSelected();
          break;
        case 'stop':
          void pauseSelected();
          break;
        case 'remove':
          void removeSelected();
          break;
        case 'delete':
          void deleteSelected();
          break;
        case 'pause-all':
          void bridge().pauseAll();
          break;
        case 'resume-all':
          void bridge().resumeAll();
          break;
        case 'check-update':
          setDialog('options');
          break;
        default:
          break;
      }
    },
    [deleteSelected, pauseSelected, removeSelected, startSelected],
  );

  useEffect(() => bridge().onMenu(handleMenu), [handleMenu]);

  const activate = useCallback(
    (job: DownloadJob) => {
      setSelectedIds(new Set([job.id]));
      setActiveId(job.id);
      setAnchorId(job.id);
      if (job.status === 'complete') {
        void bridge().openFile(job.id).then((error) => error && showToast(error, 'error'));
      } else if (job.status !== 'downloading') {
        void bridge().resume(job.id);
      }
    },
    [showToast],
  );

  // ---------- Phím tắt bàn phím chuẩn Windows / IDM ----------
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key;
      const ctrl = event.ctrlKey || event.metaKey;
      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);

      if (key === 'Escape') {
        if (dialog) {
          setDialog(null);
          return;
        }
        if (clipboardUrl) {
          setClipboardUrl(null);
          return;
        }
        if (inInput && target === searchInputRef.current) {
          setSearch('');
          searchInputRef.current?.blur();
          return;
        }
        if (selectedIds.size > 0) {
          clearSelection();
        }
        return;
      }

      if (dialog || clipboardUrl) return;

      if (ctrl && key.toLowerCase() === 'f') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (inInput) return;

      if (ctrl && key.toLowerCase() === 'a') {
        event.preventDefault();
        const all = new Set(filtered.map((j) => j.id));
        setSelectedIds(all);
        if (filtered[0]) {
          setActiveId(filtered[0].id);
          setAnchorId(filtered[0].id);
        }
        return;
      }

      if (ctrl && key.toLowerCase() === 'n') {
        event.preventDefault();
        setPrefillUrl('');
        setDialog('add');
        return;
      }

      if (ctrl && key.toLowerCase() === 'o') {
        event.preventDefault();
        setDialog('options');
        return;
      }

      if (ctrl && key.toLowerCase() === 'v') {
        event.preventDefault();
        void bridge()
          .readClipboard()
          .then((clip) => {
            const lines = clip
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => /^https?:\/\//i.test(l));
            if (lines.length > 0) {
              setPrefillUrl(lines.join('\n'));
              setDialog('add');
            } else {
              showToast('Clipboard không có đường link http/https', 'error');
            }
          });
        return;
      }

      if (ctrl && key.toLowerCase() === 'c' && selectedJobs.length > 0) {
        const textSel = window.getSelection()?.toString();
        if (!textSel) {
          event.preventDefault();
          const urlsText = selectedJobs.map((j) => j.url).join('\n');
          void bridge()
            .writeClipboard(urlsText)
            .then(() =>
              showToast(
                selectedJobs.length > 1 ? `Đã sao chép ${selectedJobs.length} URL` : 'Đã sao chép URL',
              ),
            );
        }
        return;
      }

      if (key === 'Delete' && selectedJobs.length > 0) {
        event.preventDefault();
        if (event.shiftKey) void deleteSelected();
        else void removeSelected();
        return;
      }

      if ((key === 'F2' || (ctrl && key.toLowerCase() === 'r')) && selected && selectedJobs.length === 1 && selected.status !== 'complete') {
        event.preventDefault();
        setDialog('refresh');
        return;
      }

      if (key === ' ' && selectedJobs.length > 0) {
        event.preventDefault();
        const hasActive = selectedJobs.some(
          (j) => j.status === 'downloading' || j.status === 'queued' || j.status === 'connecting',
        );
        if (hasActive) void pauseSelected();
        else void startSelected();
        return;
      }

      if (key === 'Enter' && selectedJobs.length > 0) {
        event.preventDefault();
        void startSelected();
        return;
      }

      if ((key === 'ArrowDown' || key === 'ArrowUp') && filtered.length > 0) {
        event.preventDefault();
        const curIdx = activeId ? filtered.findIndex((j) => j.id === activeId) : -1;
        const nextIdx =
          key === 'ArrowDown'
            ? curIdx < 0
              ? 0
              : Math.min(filtered.length - 1, curIdx + 1)
            : curIdx < 0
              ? filtered.length - 1
              : Math.max(0, curIdx - 1);
        const nextJob = filtered[nextIdx];
        if (!nextJob) return;
        if (event.shiftKey && anchorId) {
          const ancIdx = filtered.findIndex((j) => j.id === anchorId);
          if (ancIdx >= 0) {
            const start = Math.min(ancIdx, nextIdx);
            const end = Math.max(ancIdx, nextIdx);
            setSelectedIds(new Set(filtered.slice(start, end + 1).map((j) => j.id)));
            setActiveId(nextJob.id);
            return;
          }
        }
        setSelectedIds(new Set([nextJob.id]));
        setActiveId(nextJob.id);
        setAnchorId(nextJob.id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    dialog,
    clipboardUrl,
    selectedIds,
    selectedJobs,
    selected,
    filtered,
    activeId,
    anchorId,
    clearSelection,
    deleteSelected,
    removeSelected,
    pauseSelected,
    startSelected,
    showToast,
  ]);

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const text = event.dataTransfer.getData('text/plain') || event.dataTransfer.getData('text/uri-list');
    const urls = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^https?:\/\//i.test(line));
    if (urls.length === 0) {
      showToast('Không tìm thấy URL http/https trong nội dung kéo thả', 'error');
      return;
    }
    setPrefillUrl(urls.join('\n'));
    clearSelection();
    setDialog('add');
  };

  if (!settings) {
    return (
      <div className="boot">
        <span>Đang khởi động OpenDL...</span>
      </div>
    );
  }

  return (
    <div
      className={`app ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <Toolbar
        job={selected}
        selectedJobs={selectedJobs}
        search={search}
        searchInputRef={searchInputRef}
        onSearch={setSearch}
        theme={settings.theme === 'dark' ? 'dark' : 'light'}
        onToggleTheme={() =>
          void saveSettings({ ...settings, theme: settings.theme === 'dark' ? 'light' : 'dark' })
        }
        onAdd={() => {
          setPrefillUrl('');
          setDialog('add');
        }}
        onStart={() => void startSelected()}
        onPause={() => void pauseSelected()}
        onRefreshUrl={() => {
          if (selected && selected.status !== 'complete') setDialog('refresh');
        }}
        onRemove={() => void removeSelected()}
        onDelete={() => void deleteSelected()}
        onOpen={() => void openSelected()}
        onShowFolder={() => void showFolder()}
        onOptions={() => setDialog('options')}
      />

      <div className="workspace">
        <Sidebar jobs={jobs} view={view} onChange={setView} />
        <main className="main">
          <JobTable
            jobs={filtered}
            selectedIds={selectedIds}
            onRowClick={handleRowClick}
            onMarqueeSelect={handleMarqueeSelect}
            onClearSelection={clearSelection}
            onActivate={activate}
          />
          <DetailsPanel
            job={selected}
            onCopy={(label, value) => {
              void bridge()
                .writeClipboard(value)
                .then(() => showToast(`Đã sao chép ${label}`));
            }}
          />
        </main>
      </div>

      <StatusBar jobs={jobs} samples={samples} speedLimitKBps={settings.speedLimitKBps} />

      {dialog === 'add' && (
        <AddUrlDialog
          settings={settings}
          initialUrl={prefillUrl}
          onClose={() => setDialog(null)}
          onInspect={inspectUrl}
          onSubmit={(urls, options) => void addUrls(urls, options)}
        />
      )}

      {dialog === 'options' && (
        <OptionsDialog
          settings={settings}
          dataDir={meta.dataDir}
          portable={meta.portable}
          appVersion={meta.appVersion}
          ingest={meta.ingest}
          tools={meta.tools}
          onClose={() => setDialog(null)}
          onSave={(draft) => void saveSettings(draft)}
          onChooseFolder={() => bridge().chooseFolder()}
          onInstallExtension={() => setDialog('extension')}
          onCheckUpdate={() => bridge().checkUpdate()}
          onInstallUpdate={async (url, name) => {
            showToast('Đang tải bộ cài cập nhật từ GitHub...');
            await bridge().installUpdate(url, name);
          }}
        />
      )}

      {dialog === 'refresh' && selected && (
        <RefreshUrlDialog
          job={selected}
          onClose={() => setDialog(null)}
          onSubmit={(newUrl) => {
            void bridge()
              .refreshUrl(selected.id, newUrl)
              .then(() => showToast('Đã cập nhật link mới và tiếp tục tải'))
              .catch((err: unknown) => showToast(`Không đổi được link: ${String(err)}`, 'error'));
          }}
        />
      )}

      {dialog === 'extension' && (
        <ExtensionDialog
          ops={{
            extensionInfo: () => bridge().extensionInfo(),
            openExtensionFolder: () => bridge().openExtensionFolder(),
            openExtensionsPage: (browserId) => bridge().openExtensionsPage(browserId),
            launchBrowserWithExtension: (browserId) => bridge().launchBrowserWithExtension(browserId),
          }}
          onClose={() => setDialog(null)}
        />
      )}

      {clipboardUrl && (
        <div className="modal-overlay">
          <div className="modal modal-small" role="dialog" aria-label="Link trong clipboard">
            <div className="modal-head">
              <h2>Phát hiện link trong clipboard</h2>
            </div>
            <div className="modal-body">
              <code className="clip-url">{clipboardUrl}</code>
              <p className="hint">Bạn có muốn thêm link này vào hàng đợi tải xuống?</p>
            </div>
            <div className="modal-foot">
              <span className="spacer" />
              <button className="btn" onClick={() => setClipboardUrl(null)}>
                Bỏ qua
              </button>
              <button
                className="btn"
                onClick={() => {
                  setPrefillUrl(clipboardUrl);
                  setClipboardUrl(null);
                  setDialog('add');
                }}
              >
                Chọn chất lượng...
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  void addUrls([clipboardUrl], { startLater: false });
                  setClipboardUrl(null);
                }}
              >
                Tải ngay
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
      {dragOver && <div className="drop-hint">Thả link để thêm vào OpenDL</div>}
    </div>
  );
}
