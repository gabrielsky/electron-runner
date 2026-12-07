import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AppSettings,
  ProjectActionType,
  ProjectConfig,
  ProjectLogEntry,
  ProjectView,
  RunnerBridge,
} from '../shared/types';

const bridge: RunnerBridge = {
  getState: () => ipcRenderer.invoke('app:get-state'),
  pickAndAddDirectory: () => ipcRenderer.invoke('project:pick-and-add'),
  addDirectory: (dirPath: string) => ipcRenderer.invoke('project:add', dirPath),
  removeProject: (projectId: string) => ipcRenderer.invoke('project:remove', projectId),
  refreshProject: (projectId: string) => ipcRenderer.invoke('project:refresh', projectId),
  refreshAll: () => ipcRenderer.invoke('project:refresh-all'),
  updateProjectConfig: (
    projectId: string,
    patch: Partial<Pick<ProjectConfig, 'name' | 'workDir' | 'selectedScript' | 'customCommand'>>,
  ) => ipcRenderer.invoke('project:update-config', projectId, patch),
  runAction: (projectId: string, action: ProjectActionType, scriptOverride?: string) =>
    ipcRenderer.invoke('project:run-action', projectId, action, scriptOverride),
  getLogs: (projectId: string) => ipcRenderer.invoke('project:get-logs', projectId),
  clearLogs: (projectId: string) => ipcRenderer.invoke('project:clear-logs', projectId),
  openInExplorer: (projectId: string) => ipcRenderer.invoke('project:open-explorer', projectId),
  openInTerminal: (projectId: string) => ipcRenderer.invoke('project:open-terminal', projectId),
  updateSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('settings:update', patch),
  resetWindowBounds: () => ipcRenderer.invoke('window:reset-bounds'),
  hideWindow: () => ipcRenderer.invoke('window:hide'),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  onStateChanged: (cb: (projects: ProjectView[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, projects: ProjectView[]) => cb(projects);
    ipcRenderer.on('projects:updated', listener);
    return () => {
      ipcRenderer.removeListener('projects:updated', listener);
    };
  },
  onProjectLog: (cb: (payload: { projectId: string; entry: ProjectLogEntry }) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { projectId: string; entry: ProjectLogEntry },
    ) => cb(payload);
    ipcRenderer.on('project:log', listener);
    return () => {
      ipcRenderer.removeListener('project:log', listener);
    };
  },
  onSettingsChanged: (cb: (settings: AppSettings) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: AppSettings) => cb(settings);
    ipcRenderer.on('settings:updated', listener);
    return () => {
      ipcRenderer.removeListener('settings:updated', listener);
    };
  },
  onShortcutStatusChanged: (cb: (registered: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, registered: boolean) => cb(registered);
    ipcRenderer.on('shortcut:status', listener);
    return () => {
      ipcRenderer.removeListener('shortcut:status', listener);
    };
  },
  onNotification: (cb: (payload: { kind: 'info' | 'error'; text: string }) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { kind: 'info' | 'error'; text: string },
    ) => cb(payload);
    ipcRenderer.on('app:notification', listener);
    return () => {
      ipcRenderer.removeListener('app:notification', listener);
    };
  },
};

contextBridge.exposeInMainWorld('runnerApi', bridge);
