import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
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
    ingest?: { listening: boolean; port: number; error?: string };
    tools?: ToolStatus;
  }>({ dataDir: '', portable: false });
  const [view, setView] = useState<View>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'add' | 'options' | 'extension' | 'refresh' | null>(null);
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
        setMeta({ dataDir: state.dataDir, portable: state.portable, ingest: state.ingest, tools: state.tools });
      })
      .catch((err: unknown) => showToast(`Không đọc được trạng thái: ${String(err)}`, 'error'));

    const offJobs = bridge().onJobs((list) => setJobs(list));
    const offProgress = bridge().onProgress((patches) => setJobs((prev) => applyPatches(prev, patches)));
    const offClipboard = bridge().onClipboard((url) => setClipboardUrl(url));
    return () => {
      alive = false;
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

  const selected = useMemo(() => jobs.find((job) => job.id === selectedId) ?? null, [jobs, selectedId]);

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

  const startSelected = useCallback(async () => {
    if (!selected) return;
    if (selected.status === 'complete') {
      const error = await bridge().openFile(selected.id);
      if (error) showToast(error, 'error');
      return;
    }
    await bridge().resume(selected.id);
  }, [selected, showToast]);

  const pauseSelected = useCallback(async () => {
    if (!selected) return;
    await bridge().pause(selected.id);
  }, [selected]);

  const removeSelected = useCallback(async () => {
    if (!selected) return;
    await bridge().remove(selected.id);
    setSelectedId(null);
    showToast('Đã bỏ khỏi danh sách (file vẫn còn trên đĩa)');
  }, [selected, showToast]);

  const deleteSelected = useCallback(async () => {
    if (!selected) return;
    await bridge().deleteFile(selected.id);
    setSelectedId(null);
    showToast('Đã xoá file vào Recycle Bin và bỏ khỏi danh sách');
  }, [selected, showToast]);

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
        default:
          break;
      }
    },
    [deleteSelected, pauseSelected, removeSelected, startSelected],
  );

  useEffect(() => bridge().onMenu(handleMenu), [handleMenu]);

  const activate = useCallback(
    (job: DownloadJob) => {
      setSelectedId(job.id);
      if (job.status === 'complete') {
        void bridge().openFile(job.id).then((error) => error && showToast(error, 'error'));
      } else if (job.status !== 'downloading') {
        void bridge().resume(job.id);
      }
    },
    [showToast],
  );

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
    setSelectedId(null);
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
        search={search}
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
          <JobTable jobs={filtered} selectedId={selectedId} onSelect={setSelectedId} onActivate={activate} />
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
          ingest={meta.ingest}
          tools={meta.tools}
          onClose={() => setDialog(null)}
          onSave={(draft) => void saveSettings(draft)}
          onChooseFolder={() => bridge().chooseFolder()}
          onInstallExtension={() => setDialog('extension')}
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
