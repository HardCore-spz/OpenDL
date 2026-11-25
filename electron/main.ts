import { app, BrowserWindow, Menu, Tray, ipcMain, dialog, shell, nativeImage, Notification, clipboard } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { Engine } from './engine/scheduler';
import { RelayManager } from './engine/relay';
import { getToolStatus } from './engine/ytdlp';
import { checkLatestRelease, downloadUpdateInstaller } from './engine/updater';
import { startIngestServer, INGEST_PORT } from './engine/ingest';
import { spawn } from 'node:child_process';
import {
  CATEGORIES,
  CATEGORY_DEFAULT_SUBFOLDER,
  type AddUrlsPayload,
  type BrowserInfo,
  type Category,
  type ExtensionInfo,
  type JobPatch,
  type MenuCommand,
  type Settings,
} from '../src/shared/types';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: Engine;
let isQuitting = false;
let shutdownDone = false;
let dataDir = '';
let portable = false;
let clipboardTimer: NodeJS.Timeout | null = null;
let scheduleTimer: NodeJS.Timeout | null = null;
let lastScheduleTriggerKey = '';
let lastClipboardUrl = '';
let ingestServer: import('node:http').Server | null = null;
let ingestState: { listening: boolean; port: number; error?: string } = {
  listening: false,
  port: INGEST_PORT,
};

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BROWSER_IDS = new Set(['chrome', 'edge', 'coccoc']);
const BROWSER_EXTENSIONS_URL: Record<string, string> = {
  chrome: 'chrome://extensions',
  edge: 'edge://extensions',
  coccoc: 'coccoc://extensions',
};

/** Extension được đóng gói sẵn: resources/extension khi cài, extension/ khi chạy dev. */
function extensionDir(): string {
  const packaged = path.join(process.resourcesPath ?? '', 'extension');
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  return path.join(app.getAppPath(), 'extension');
}

function detectBrowsers(): BrowserInfo[] {
  const local = process.env.LOCALAPPDATA ?? '';
  const candidates: Array<{ id: BrowserInfo['id']; name: string; paths: string[] }> = [
    {
      id: 'chrome',
      name: 'Google Chrome',
      paths: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ],
    },
    {
      id: 'edge',
      name: 'Microsoft Edge',
      paths: [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
    },
    {
      id: 'coccoc',
      name: 'Cốc Cốc',
      paths: [
        path.join(local, 'CocCoc', 'Browser', 'Application', 'browser.exe'),
        'C:\\Program Files (x86)\\CocCoc\\Browser\\Application\\browser.exe',
      ],
    },
  ];

  const found: BrowserInfo[] = [];
  for (const browser of candidates) {
    const hit = browser.paths.find((candidate) => fs.existsSync(candidate));
    if (hit) found.push({ id: browser.id, name: browser.name, path: hit });
  }
  return found;
}

function launchBrowser(browserPath: string, args: string[]): { ok: boolean; error?: string } {
  try {
    const child = spawn(browserPath, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => undefined);
    child.unref();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Portable: dữ liệu nằm cạnh .exe trong OpenDL-data\ (nếu ghi được). */
function resolveDataDir(): { dir: string; portable: boolean } {
  const exeDir = path.dirname(app.getPath('exe'));
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const wantsPortable = Boolean(portableDir) || fs.existsSync(path.join(exeDir, 'portable.flag'));

  if (app.isPackaged && wantsPortable) {
    const candidates = [portableDir ? path.join(portableDir, 'OpenDL-data') : '', path.join(exeDir, 'OpenDL-data')].filter(Boolean);
    for (const dir of candidates) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return { dir, portable: true };
      } catch {
        /* thử thư mục tiếp theo */
      }
    }
  }
  return { dir: app.getPath('userData'), portable: false };
}

function defaultSettings(): Settings {
  const categoryFolders = { ...CATEGORY_DEFAULT_SUBFOLDER } as Record<Category, string>;
  return {
    maxConcurrentDownloads: 2,
    maxConnectionsPerFile: 8,
    speedLimitKBps: 0,
    downloadRoot: path.join(app.getPath('downloads'), 'OpenDL'),
    categoryFolders,
    clipboardWatch: false,
    closeToTray: true,
    autoLaunch: false,
    theme: 'light',
    antivirusScan: false,
    afterComplete: 'none',
    scheduleStartTime: '',
  };
}

/** Quét virus tự động bằng Windows Defender có sẵn trên Windows (không cần cài thêm phần mềm). */
function scanWithDefender(jobId: string, filePath: string): void {
  if (process.platform !== 'win32' || !filePath || !fs.existsSync(filePath)) return;
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const mpCmd = path.join(programFiles, 'Windows Defender', 'MpCmdRun.exe');
  if (!fs.existsSync(mpCmd)) return;

  engine.setNote(jobId, 'Đang quét virus (Windows Defender)...');
  try {
    const child = spawn(mpCmd, ['-Scan', '-ScanType', '3', '-File', filePath], {
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('error', () => engine.setNote(jobId, 'Không chạy được Windows Defender'));
    child.on('close', (code) => {
      if (code === 0) {
        engine.setNote(jobId, 'Windows Defender: An toàn ✓');
      } else if (code === 2) {
        engine.setNote(jobId, 'Windows Defender: Phát hiện mối nguy hiểm!');
        if (Notification.isSupported()) {
          new Notification({
            title: 'Cảnh báo bảo mật OpenDL',
            body: `Windows Defender phát hiện mối nguy hiểm trong ${path.basename(filePath)}`,
          }).show();
        }
      } else {
        engine.setNote(jobId, `Windows Defender: Hoàn tất quét (mã ${code ?? '?'})`);
      }
    });
  } catch {
    /* ignore */
  }
}

function startQueueScheduler(): void {
  if (scheduleTimer) clearInterval(scheduleTimer);
  scheduleTimer = setInterval(() => {
    const target = engine?.settings.scheduleStartTime;
    if (!target) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const current = `${hh}:${mm}`;
    const key = `${now.toDateString()}-${current}`;
    if (current === target && lastScheduleTriggerKey !== key) {
      lastScheduleTriggerKey = key;
      void engine.resumeAll();
    }
  }, 15_000);
}

function runAfterCompleteAction(): void {
  const action = engine.settings.afterComplete;
  if (!action || action === 'none') return;
  // Đặt lại về 'none' để lần mở app sau không tự thực thi lại.
  engine.updateSettings({ afterComplete: 'none' });
  if (action === 'quit') {
    isQuitting = true;
    app.quit();
  } else if (action === 'sleep' && process.platform === 'win32') {
    spawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (action === 'shutdown' && process.platform === 'win32') {
    spawn('shutdown', ['/s', '/t', '30', '/c', 'OpenDL da tai xong toan bo hang doi'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  }
}

// ---------- gộp patch tiến độ 5 lần/giây ----------
const pendingPatches = new Map<string, JobPatch>();
let flushTimer: NodeJS.Timeout | null = null;

function queuePatch(patch: JobPatch): void {
  const previous = pendingPatches.get(patch.id);
  pendingPatches.set(patch.id, previous ? { ...previous, ...patch } : patch);
  if (!flushTimer) {
    flushTimer = setTimeout(flushPatches, 200);
  }
}

function flushPatches(): void {
  flushTimer = null;
  if (pendingPatches.size === 0) return;
  const patches = [...pendingPatches.values()];
  pendingPatches.clear();
  mainWindow?.webContents.send('dl:progress', patches);
}

// ---------- IPC ----------
function isTrustedSender(event: Electron.IpcMainInvokeEvent): boolean {
  const url = (event.senderFrame?.url ?? '').replace(/\\/g, '/');
  if (!url) return false;
  if (url.startsWith('file://') && url.includes('/dist/renderer/')) return true;
  const devServer = process.env.OPENDL_DEV_SERVER;
  if (devServer && url.startsWith(devServer)) return true;
  return false;
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('Yêu cầu IPC bị chặn');
    return fn(...args);
  });
}

function readId(value: unknown): string {
  const id = String(value ?? '');
  if (!ID_PATTERN.test(id)) throw new Error('ID không hợp lệ');
  return id;
}

function registerIpc(): void {
  handle('app:state', () => ({
    jobs: engine.list(),
    settings: engine.settings,
    dataDir,
    portable,
    appVersion: app.getVersion(),
    ingestPort: INGEST_PORT,
    ingest: ingestState,
    tools: getToolStatus(),
  }));

  handle('app:check-update', async () => checkLatestRelease(app.getVersion(), portable));

  handle('app:install-update', async (downloadUrl, assetName) => {
    const url = String(downloadUrl ?? '').trim();
    const name = typeof assetName === 'string' ? assetName.slice(0, 120) : undefined;
    const installerPath = await downloadUpdateInstaller(url, name);
    const child = spawn(installerPath, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    // Thoát app sau 400ms để bộ cài đè không bị khoá file OpenDL.exe.
    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 400);
    return { ok: true, path: installerPath };
  });

  handle('dl:inspect', async (rawUrl, rawOptions) => {
    const url = String(rawUrl ?? '').trim().slice(0, 4096);
    if (!url) throw new Error('Thiếu URL');
    const opts = (rawOptions ?? {}) as { expandPlaylist?: boolean };
    return engine.inspectUrl(url, undefined, { expandPlaylist: Boolean(opts.expandPlaylist) });
  });

  handle('dl:add', async (payload) => {
    const data = (payload ?? {}) as AddUrlsPayload;
    const urls: string[] = (Array.isArray(data.urls) ? data.urls : [])
      .slice(0, 300)
      .map((u: unknown) => String(u).slice(0, 4096));
    const category = data.category && CATEGORIES.includes(data.category) ? data.category : undefined;
    const headers: Record<string, string> = {};
    if (data.headers && typeof data.headers === 'object') {
      for (const [key, value] of Object.entries(data.headers)) {
        if (typeof value !== 'string') continue;
        const name = key.toLowerCase();
        if (name === 'cookie' || name === 'authorization' || name === 'referer') {
          headers[name] = value.slice(0, 8192);
        }
      }
    }
    return engine.addUrls({
      urls,
      category,
      fileName: typeof data.fileName === 'string' ? data.fileName.slice(0, 200) : undefined,
      startLater: Boolean(data.startLater),
      formatId: typeof data.formatId === 'string' ? data.formatId.slice(0, 64) : undefined,
      headers: Object.keys(headers).length ? headers : undefined,
    });
  });

  handle('dl:pause', (id) => engine.pause(readId(id)));
  handle('dl:resume', (id) => engine.resume(readId(id)));
  handle('dl:refresh-url', (id, newUrl) => engine.refreshUrl(readId(id), String(newUrl ?? '').slice(0, 4096)));
  handle('dl:pause-all', () => engine.pauseAll());
  handle('dl:resume-all', () => engine.resumeAll());
  handle('dl:remove', (id) => engine.remove(readId(id)));

  // Delete = đưa file đã tải vào Recycle Bin rồi bỏ khỏi danh sách.
  handle('dl:delete', async (id) => {
    const job = engine.get(readId(id));
    if (job?.status === 'complete' && job.savePath && fs.existsSync(job.savePath)) {
      await shell.trashItem(job.savePath);
    }
    await engine.remove(id as string);
  });

  handle('dl:open', async (id) => {
    const job = engine.get(readId(id));
    if (!job?.savePath) return 'Chưa có file';
    return shell.openPath(job.savePath);
  });

  handle('dl:show', (id) => {
    const job = engine.get(readId(id));
    if (job?.savePath) shell.showItemInFolder(job.savePath);
  });

  handle('settings:set', (partial) => {
    const next = engine.updateSettings((partial ?? {}) as Partial<Settings>);
    app.setLoginItemSettings({ openAtLogin: next.autoLaunch, path: process.execPath });
    return next;
  });

  handle('dialog:folder', async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Chọn thư mục tải',
      defaultPath: engine.settings.downloadRoot,
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0];
  });

  handle('clipboard:text', async () => (await clipboard.readText()).slice(0, 4096));
  handle('clipboard:write', (text) => {
    clipboard.writeText(String(text ?? '').slice(0, 16384));
    return true;
  });

  // ---------- extension đóng gói sẵn ----------
  handle('ext:info', (): ExtensionInfo => {
    const dir = extensionDir();
    return { dir, port: INGEST_PORT, browsers: detectBrowsers(), packaged: fs.existsSync(dir) };
  });

  handle('ext:folder', async () => {
    const dir = extensionDir();
    if (!fs.existsSync(dir)) return { ok: false, error: 'Không tìm thấy thư mục extension trong app' };
    await shell.openPath(dir);
    return { ok: true };
  });

  handle('ext:page', (browserId) => {
    const id = String(browserId ?? '');
    if (!BROWSER_IDS.has(id)) return { ok: false, error: 'trình duyệt không hợp lệ' };
    const browser = detectBrowsers().find((item) => item.id === id);
    if (!browser) return { ok: false, error: 'Không tìm thấy trình duyệt này' };
    return launchBrowser(browser.path, [BROWSER_EXTENSIONS_URL[browser.id] ?? 'chrome://extensions']);
  });

  handle('ext:launch', (browserId) => {
    const id = String(browserId ?? '');
    if (!BROWSER_IDS.has(id)) return { ok: false, error: 'trình duyệt không hợp lệ' };
    const browser = detectBrowsers().find((item) => item.id === id);
    if (!browser) return { ok: false, error: 'Không tìm thấy trình duyệt này' };
    const dir = extensionDir();
    if (!fs.existsSync(dir)) return { ok: false, error: 'Thiếu thư mục extension' };
    return launchBrowser(browser.path, [
      `--load-extension=${dir}`,
      BROWSER_EXTENSIONS_URL[browser.id] ?? 'chrome://extensions',
    ]);
  });
}

// ---------- menu / tray ----------
function sendMenu(command: MenuCommand): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('app:menu', command);
}

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Tác vụ',
      submenu: [
        { label: 'Thêm URL...', accelerator: 'Ctrl+N', click: () => sendMenu('add-url') },
        { type: 'separator' },
        { label: 'Tạm dừng tất cả', click: () => sendMenu('pause-all') },
        { label: 'Tiếp tục tất cả', click: () => sendMenu('resume-all') },
        { type: 'separator' },
        { label: 'Thoát', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: 'Tệp',
      submenu: [
        { label: 'Mở file đã chọn', click: () => sendMenu('start') },
        { label: 'Mở thư mục chứa file', click: () => sendMenu('remove') },
        { type: 'separator' },
        { label: 'Xoá khỏi danh sách', click: () => sendMenu('stop') },
        { label: 'Xoá file (Recycle Bin)', click: () => sendMenu('delete') },
      ],
    },
    {
      label: 'Tuỳ chọn',
      submenu: [
        { label: 'Cấu hình OpenDL...', accelerator: 'Ctrl+O', click: () => sendMenu('options') },
        { label: 'Cài extension trình duyệt...', click: () => sendMenu('install-extension') },
        { type: 'separator' },
        { label: 'Tải lại giao diện', role: 'reload' },
        { label: 'Công cụ nhà phát triển', role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Trợ giúp',
      submenu: [
        { label: 'Kiểm tra cập nhật...', click: () => sendMenu('check-update') },
        { type: 'separator' },
        {
          label: 'Giới thiệu OpenDL',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: 'OpenDL',
              message: `OpenDL ${app.getVersion()}`,
              detail: `Trình quản lý tải xuống nhiều kết nối.\nDữ liệu: ${dataDir}\nChế độ: ${portable ? 'Portable' : 'Cài đặt'}`,
              buttons: ['Đóng'],
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildTray(): void {
  try {
    const iconPath = path.join(app.getAppPath(), 'build', 'icon.png');
    const image = nativeImage.createFromPath(iconPath);
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 }));
    tray.setToolTip('OpenDL');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Mở OpenDL', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
        { type: 'separator' },
        { label: 'Tạm dừng tất cả', click: () => void engine.pauseAll() },
        { label: 'Tiếp tục tất cả', click: () => void engine.resumeAll() },
        { type: 'separator' },
        { label: 'Thoát', click: () => { isQuitting = true; app.quit(); } },
      ]),
    );
    tray.on('double-click', () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  } catch (err) {
    console.error('Không tạo được tray icon', err);
    tray = null;
  }
}

// ---------- cửa sổ ----------
function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 940,
    minHeight: 600,
    backgroundColor: '#eef1f5',
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  void mainWindow.loadFile(path.join(__dirname, '../../renderer/index.html'));

  // Chỉ dùng khi kiểm thử giao diện: OPENDL_CAPTURE=<file.png> npx electron .
  const capturePath = process.env.OPENDL_CAPTURE;
  if (capturePath) {
    mainWindow.once('ready-to-show', async () => {
      const wait = Number(process.env.OPENDL_CAPTURE_WAIT ?? 1500) || 1500;
      await new Promise((resolve) => setTimeout(resolve, wait));
      const image = await mainWindow?.webContents.capturePage();
      if (image) fs.writeFileSync(capturePath, image.toPNG());
      isQuitting = true;
      app.quit();
    });
  }

  mainWindow.on('close', (event) => {
    if (!isQuitting && engine.settings.closeToTray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Chặn mọi điều hướng ra ngoài app.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
}

async function pollClipboard(): Promise<void> {
  if (!engine.settings.clipboardWatch || !mainWindow || !mainWindow.isVisible()) return;
  const text = (await clipboard.readText()).trim();
  if (!text || text === lastClipboardUrl || text.length > 2048) return;
  if (!/^https?:\/\/\S+$/i.test(text)) return;
  if (engine.list().some((job) => job.url === text)) return;
  lastClipboardUrl = text;
  mainWindow.webContents.send('dl:clipboard', text);
}

function startClipboardWatcher(): void {
  if (clipboardTimer) clearInterval(clipboardTimer);
  clipboardTimer = setInterval(() => void pollClipboard(), 1200);
}

// Tách thư mục userData khi chạy dev để không xung đột GPUCache / single-instance với bản OpenDL đã cài.
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'OpenDL-dev'));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const resolved = resolveDataDir();
    dataDir = resolved.dir;
    portable = resolved.portable;

    engine = new Engine(dataDir, defaultSettings(), {
      patch: queuePatch,
      changed: () => {
        flushPatches();
        mainWindow?.webContents.send('dl:jobs', engine.list());
      },
      completed: (job) => {
        if (engine.settings.antivirusScan && job.savePath) {
          scanWithDefender(job.id, job.savePath);
        }
        if (Notification.isSupported()) {
          new Notification({
            title: 'Tải xong',
            body: job.fileName,
          }).show();
        }
      },
      queueDrained: () => {
        runAfterCompleteAction();
      },
    });
    engine.init();
    registerIpc();
    const relayManager = new RelayManager(engine);
    void startIngestServer({
      port: INGEST_PORT,
      relay: relayManager,
      onRelayStarted: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          if (!mainWindow.isVisible()) mainWindow.show();
          mainWindow.flashFrame(true);
        }
      },
      onAdd: async (payload) => {
        const headers: Record<string, string> = {};
        if (payload.referer) headers.referer = payload.referer;
        if (payload.origin) headers.origin = payload.origin;
        if (payload.cookie) headers.cookie = payload.cookie;
        const cleanTitle = (payload.title ?? '')
          .replace(/\s*[-|–—]\s*(YouTube|TikTok|Facebook|Instagram|X|Xem phim.*|PhimMoi.*)$/i, '')
          .trim();
        const explicitFileName = (payload.fileName ?? '').trim();
        const targetUrls = payload.urls && payload.urls.length > 0 ? payload.urls : [payload.url];
        const result = await engine.addUrls({
          urls: targetUrls,
          fileName: targetUrls.length === 1 ? explicitFileName || (payload.hls && cleanTitle ? cleanTitle : undefined) : undefined,
          forceHls: targetUrls.length === 1 && Boolean(payload.hls),
          headers: Object.keys(headers).length ? headers : undefined,
        });
        if (mainWindow && (result.added > 0 || payload.fromDownload)) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          if (!mainWindow.isVisible()) mainWindow.show();
          mainWindow.flashFrame(true);
        }
        return result;
      },
    })
      .then((server) => {
        ingestServer = server;
        ingestState = { listening: true, port: INGEST_PORT };
        mainWindow?.webContents.send('ext:status', ingestState);
      })
      .catch((err: unknown) => {
        ingestState = {
          listening: false,
          port: INGEST_PORT,
          error: err instanceof Error ? err.message : String(err),
        };
        console.error('Cổng nhận link không mở được', err);
      });
    buildMenu();
    createWindow();
    buildTray();
    startClipboardWatcher();
    startQueueScheduler();
    engine.start();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (shutdownDone || !engine) return;
    event.preventDefault();
    void engine.shutdown().finally(() => {
      ingestServer?.close();
      shutdownDone = true;
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    if (!engine?.settings.closeToTray) app.quit();
  });
}
