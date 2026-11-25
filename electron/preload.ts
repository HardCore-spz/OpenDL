import { contextBridge, ipcRenderer } from 'electron';
import type { AddUrlsPayload, JobPatch, MenuCommand, Settings } from '../src/shared/types';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('opendl', {
  getState: () => ipcRenderer.invoke('app:state'),
  checkUpdate: () => ipcRenderer.invoke('app:check-update'),
  installUpdate: (downloadUrl: string, assetName?: string) => ipcRenderer.invoke('app:install-update', downloadUrl, assetName),
  inspectUrl: (url: string, options?: { expandPlaylist?: boolean }) => ipcRenderer.invoke('dl:inspect', url, options),
  addUrls: (payload: AddUrlsPayload) => ipcRenderer.invoke('dl:add', payload),
  pause: (id: string) => ipcRenderer.invoke('dl:pause', id),
  resume: (id: string) => ipcRenderer.invoke('dl:resume', id),
  refreshUrl: (id: string, newUrl: string) => ipcRenderer.invoke('dl:refresh-url', id, newUrl),
  pauseAll: () => ipcRenderer.invoke('dl:pause-all'),
  resumeAll: () => ipcRenderer.invoke('dl:resume-all'),
  remove: (id: string) => ipcRenderer.invoke('dl:remove', id),
  deleteFile: (id: string) => ipcRenderer.invoke('dl:delete', id),
  openFile: (id: string) => ipcRenderer.invoke('dl:open', id),
  showInFolder: (id: string) => ipcRenderer.invoke('dl:show', id),
  setSettings: (partial: Partial<Settings>) => ipcRenderer.invoke('settings:set', partial),
  chooseFolder: () => ipcRenderer.invoke('dialog:folder'),
  readClipboard: () => ipcRenderer.invoke('clipboard:text'),
  writeClipboard: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  extensionInfo: () => ipcRenderer.invoke('ext:info'),
  openExtensionFolder: () => ipcRenderer.invoke('ext:folder'),
  openExtensionsPage: (browserId: string) => ipcRenderer.invoke('ext:page', browserId),
  launchBrowserWithExtension: (browserId: string) => ipcRenderer.invoke('ext:launch', browserId),
  onJobs: (cb: (jobs: unknown) => void) => subscribe('dl:jobs', cb),
  onProgress: (cb: (patches: JobPatch[]) => void) => subscribe('dl:progress', cb),
  onMenu: (cb: (command: MenuCommand) => void) => subscribe('app:menu', cb),
  onClipboard: (cb: (url: string) => void) => subscribe('dl:clipboard', cb),
});
