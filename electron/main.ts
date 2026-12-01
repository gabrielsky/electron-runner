import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  screen,
  shell,
  Tray,
} from 'electron';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type {
  ActionResult,
  AddProjectResult,
  AppSettings,
  AppSnapshot,
  ProjectActionType,
  ProjectConfig,
  ProjectView,
  WindowBounds,
} from '../shared/types';
import { ConfigStore } from './store';
import { inspectProjectDirectory, type InspectedDirectory } from './projectInspector';
import { ProcessManager } from './processManager';
import { DesktopPinController } from './desktopPin';
import { createTrayIcon } from './trayIcon';

const DEFAULT_WIDTH = 440;
const DEFAULT_HEIGHT = 650;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 340;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let pinController: DesktopPinController | null = null;
let store: ConfigStore;
const processManager = new ProcessManager();
const inspectionCache = new Map<string, InspectedDirectory>();
let isQuitting = false;
let isRecreatingWindow = false;
let currentMacWindowPinMode: AppSettings['pinMode'] | null = null;
let boundsSaveTimer: NodeJS.Timeout | null = null;

function computeDefaultBounds(): WindowBounds {
  const { workArea } = screen.getPrimaryDisplay();
  const width = Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, workArea.width - 48));
  const height = Math.min(DEFAULT_HEIGHT, Math.max(MIN_HEIGHT, workArea.height - 64));
  const x = workArea.x + workArea.width - width - 20;
  const y = workArea.y + 24;
  return { x, y, width, height };
}

function isBoundsVisible(bounds: WindowBounds): boolean {
  const displays = screen.getAllDisplays();
  return displays.some(({ workArea }) => {
    const overlapX =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) -
      Math.max(bounds.x, workArea.x);
    const overlapY =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y);
    return overlapX >= 80 && overlapY >= 80;
  });
}

function buildProjectView(config: ProjectConfig, inspected?: InspectedDirectory): ProjectView {
  const info = inspected ?? inspectionCache.get(config.id);
  return {
    config,
    exists: info?.exists ?? true,
    git: info?.git ?? {
      isGitRepo: true,
      branch: null,
      hasChanges: false,
      lastCommit: null,
    },
    scripts: info?.scripts ?? {},
    hasPackageJson: info?.hasPackageJson ?? false,
    runtime: processManager.getState(config.id),
  };
}

async function inspectAndCache(config: ProjectConfig): Promise<ProjectView> {
  const inspected = await inspectProjectDirectory(config.path);
  inspectionCache.set(config.id, inspected);

  // If the stored selectedScript is empty or removed from package.json, pick a sensible default.
  if (
    inspected.recommendedScript &&
    (!config.selectedScript ||
      (Object.keys(inspected.scripts).length > 0 &&
        !Object.prototype.hasOwnProperty.call(inspected.scripts, config.selectedScript)))
  ) {
    const updated = store.updateProject(config.id, {
      selectedScript: inspected.recommendedScript,
    });
    if (updated) {
      return buildProjectView(updated, inspected);
    }
  }

  return buildProjectView(config, inspected);
}

async function getAllProjectViews(forceRefresh = false): Promise<ProjectView[]> {
  const configs = store.getProjects();
  if (forceRefresh) {
    return Promise.all(configs.map((cfg) => inspectAndCache(cfg)));
  }
  return Promise.all(
    configs.map((cfg) => {
      if (inspectionCache.has(cfg.id)) {
        return Promise.resolve(buildProjectView(cfg));
      }
      return inspectAndCache(cfg);
    }),
  );
}

function broadcastProjects(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const views = store.getProjects().map((cfg) => buildProjectView(cfg));
  mainWindow.webContents.send('projects:updated', views);
}

function broadcastSettings(settings: AppSettings): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('settings:updated', settings);
}

function applyWindowSettings(settings: AppSettings): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  // On macOS, switching between `type: 'desktop'` (kCGDesktopWindowLevel - 1 + Stationary)
  // and topmost floating panel requires recreating the BrowserWindow so macOS restores the
  // genuine desktop window level cleanly.
  if (
    process.platform === 'darwin' &&
    currentMacWindowPinMode !== null &&
    currentMacWindowPinMode !== settings.pinMode
  ) {
    recreateMainWindow();
    return;
  }

  mainWindow.setSkipTaskbar(true);
  mainWindow.setMinimizable(false);
  mainWindow.setMovable(!settings.locked);
  mainWindow.setResizable(!settings.locked);
  mainWindow.setOpacity(settings.opacity);
  pinController?.applyMode(settings.pinMode);

  try {
    app.setLoginItemSettings({
      openAtLogin: settings.autoStart,
    });
  } catch {
    // Ignore login item failures in restricted or dev environments.
  }

  updateTrayMenu();
}

function recreateMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    store.updateSettings({ bounds: mainWindow.getBounds() });
    isRecreatingWindow = true;
    const oldWin = mainWindow;
    mainWindow = null;
    pinController = null;
    oldWin.destroy();
    isRecreatingWindow = false;
  }
  createMainWindow();
}

function scheduleSaveBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (boundsSaveTimer) {
    clearTimeout(boundsSaveTimer);
  }
  boundsSaveTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const bounds = mainWindow.getBounds();
    store.updateSettings({ bounds });
  }, 250);
}

function updateTrayMenu(): void {
  if (!tray) return;
  const settings = store.getSettings();
  const menu = Menu.buildFromTemplate([
    {
      label: 'Git Desktop Runner',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: '显示并前置一下',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      label: '放回桌面底层',
      enabled: settings.pinMode === 'desktop',
      click: () => {
        pinController?.sendToDesktopLayer();
      },
    },
    { type: 'separator' },
    {
      label: '模式：永久固定在桌面',
      type: 'radio',
      checked: settings.pinMode === 'desktop',
      click: () => {
        const next = store.updateSettings({ pinMode: 'desktop' });
        applyWindowSettings(next);
        broadcastSettings(next);
      },
    },
    {
      label: '模式：窗口置顶悬浮',
      type: 'radio',
      checked: settings.pinMode === 'topmost',
      click: () => {
        const next = store.updateSettings({ pinMode: 'topmost' });
        applyWindowSettings(next);
        broadcastSettings(next);
      },
    },
    {
      label: '锁定桌面位置与大小',
      type: 'checkbox',
      checked: settings.locked,
      click: (item) => {
        const next = store.updateSettings({ locked: item.checked });
        applyWindowSettings(next);
        broadcastSettings(next);
      },
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: settings.autoStart,
      click: (item) => {
        const next = store.updateSettings({ autoStart: item.checked });
        applyWindowSettings(next);
        broadcastSettings(next);
      },
    },
    { type: 'separator' },
    {
      label: '重置窗口位置',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const bounds = computeDefaultBounds();
        mainWindow.setBounds(bounds);
        store.updateSettings({ bounds });
        pinController?.reapplyCurrentMode();
      },
    },
    {
      label: '停止全部运行中的项目',
      click: () => {
        void processManager.stopAll();
      },
    },
    { type: 'separator' },
    {
      label: '退出程序',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray(): void {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('Git Desktop Runner - 桌面项目管理');
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  updateTrayMenu();
}

function createMainWindow(): void {
  const settings = store.getSettings();
  const initialBounds =
    settings.bounds && isBoundsVisible(settings.bounds)
      ? settings.bounds
      : computeDefaultBounds();

  const isMac = process.platform === 'darwin';
  const useMacDesktopType = isMac && settings.pinMode === 'desktop';
  currentMacWindowPinMode = isMac ? settings.pinMode : null;

  mainWindow = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    skipTaskbar: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    resizable: !settings.locked,
    movable: !settings.locked,
    show: false,
    ...(useMacDesktopType ? { type: 'desktop' } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  pinController = new DesktopPinController(mainWindow, useMacDesktopType);

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (useMacDesktopType) {
      mainWindow.showInactive();
    } else {
      mainWindow.show();
    }
    applyWindowSettings(store.getSettings());
  });

  mainWindow.on('move', scheduleSaveBounds);
  mainWindow.on('resize', scheduleSaveBounds);

  // Prevent accidental close (e.g. Alt+F4 / Cmd+W) since the widget lives permanently on the desktop.
  mainWindow.on('close', (event) => {
    if (!isQuitting && !isRecreatingWindow) {
      event.preventDefault();
      pinController?.reapplyCurrentMode();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
}

async function addDirectoryInternal(dirPath: string): Promise<AddProjectResult> {
  const inspected = await inspectProjectDirectory(dirPath);
  if (!inspected.exists) {
    return { ok: false, error: '所选目录不存在或无法访问。' };
  }
  if (!inspected.git.isGitRepo) {
    return { ok: false, error: '所选目录不是 Git 代码仓库（未检测到 .git）。' };
  }

  const existing = store.getProjectByPath(inspected.resolvedPath);
  if (existing) {
    return { ok: false, error: `该目录已添加：${existing.name}` };
  }

  const config: ProjectConfig = {
    id: crypto.randomUUID(),
    name: inspected.defaultName,
    path: inspected.resolvedPath,
    selectedScript: inspected.recommendedScript,
    customCommand: '',
    addedAt: Date.now(),
  };

  store.addProject(config);
  inspectionCache.set(config.id, inspected);
  const view = buildProjectView(config, inspected);
  broadcastProjects();
  return { ok: true, project: view };
}

function buildStartCommand(config: ProjectConfig, scriptOverride?: string): string | null {
  if (scriptOverride && scriptOverride.trim()) {
    return `pnpm run ${scriptOverride.trim()}`;
  }
  if (config.customCommand.trim()) {
    return config.customCommand.trim();
  }
  if (config.selectedScript.trim()) {
    return `pnpm run ${config.selectedScript.trim()}`;
  }
  return null;
}

async function executeProjectAction(
  projectId: string,
  action: ProjectActionType,
  scriptOverride?: string,
): Promise<ActionResult> {
  const config = store.getProjectById(projectId);
  if (!config) {
    return { ok: false, error: '未找到该项目。' };
  }

  if (action === 'stop') {
    await processManager.stopProject(projectId);
    return { ok: true };
  }

  if (action === 'restart') {
    if (processManager.isRunning(projectId)) {
      await processManager.stopProject(projectId);
    }
    return executeProjectAction(projectId, 'start', scriptOverride);
  }

  const inspected = await inspectProjectDirectory(config.path);
  inspectionCache.set(projectId, inspected);
  if (!inspected.exists) {
    broadcastProjects();
    return { ok: false, error: '项目目录已不存在，请检查路径。' };
  }

  if (action === 'pull') {
    if (!inspected.git.isGitRepo) {
      return { ok: false, error: '当前目录不是有效的 Git 仓库。' };
    }
    return processManager.runCommand({
      projectId,
      cwd: config.path,
      commandLine: 'git pull',
      task: 'pull',
    });
  }

  if (action === 'install') {
    return processManager.runCommand({
      projectId,
      cwd: config.path,
      commandLine: 'pnpm i',
      task: 'install',
    });
  }

  if (action === 'start') {
    const commandLine = buildStartCommand(config, scriptOverride);
    if (!commandLine) {
      return {
        ok: false,
        error: '未找到可启动脚本，请先选择 package.json 脚本或在配置中填写启动命令。',
      };
    }
    return processManager.runCommand({
      projectId,
      cwd: config.path,
      commandLine,
      task: 'run',
    });
  }

  return { ok: false, error: '不支持的操作类型。' };
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-state', async (): Promise<AppSnapshot> => {
    const projects = await getAllProjectViews(true);
    return {
      projects,
      settings: store.getSettings(),
      platform: process.platform,
      desktopPinActive: pinController?.isDesktopPinActive() ?? false,
    };
  });

  ipcMain.handle('project:pick-and-add', async (): Promise<AddProjectResult> => {
    // On macOS with Dock hidden, bring the dialog to foreground; on Windows, omit parent
    // window so the picker is not placed behind normal apps.
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
    const result = await dialog.showOpenDialog({
      title: '选择 Git 代码目录',
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return addDirectoryInternal(result.filePaths[0]);
  });

  ipcMain.handle('project:add', async (_event, dirPath: string): Promise<AddProjectResult> => {
    return addDirectoryInternal(dirPath);
  });

  ipcMain.handle('project:remove', async (_event, projectId: string): Promise<void> => {
    await processManager.stopProject(projectId);
    processManager.removeProjectState(projectId);
    inspectionCache.delete(projectId);
    store.removeProject(projectId);
    broadcastProjects();
  });

  ipcMain.handle('project:refresh', async (_event, projectId: string): Promise<ProjectView | null> => {
    const config = store.getProjectById(projectId);
    if (!config) return null;
    const view = await inspectAndCache(config);
    broadcastProjects();
    return view;
  });

  ipcMain.handle('project:refresh-all', async (): Promise<ProjectView[]> => {
    const views = await getAllProjectViews(true);
    broadcastProjects();
    return views;
  });

  ipcMain.handle(
    'project:update-config',
    async (
      _event,
      projectId: string,
      patch: Partial<Pick<ProjectConfig, 'name' | 'selectedScript' | 'customCommand'>>,
    ): Promise<ProjectView | null> => {
      const updated = store.updateProject(projectId, patch);
      if (!updated) return null;
      const view = buildProjectView(updated);
      broadcastProjects();
      return view;
    },
  );

  ipcMain.handle(
    'project:run-action',
    async (
      _event,
      projectId: string,
      action: ProjectActionType,
      scriptOverride?: string,
    ): Promise<ActionResult> => {
      return executeProjectAction(projectId, action, scriptOverride);
    },
  );

  ipcMain.handle('project:get-logs', (_event, projectId: string) => {
    return processManager.getLogs(projectId);
  });

  ipcMain.handle('project:clear-logs', (_event, projectId: string) => {
    processManager.clearLogs(projectId);
  });

  ipcMain.handle('project:open-explorer', async (_event, projectId: string) => {
    const config = store.getProjectById(projectId);
    if (!config) return;
    await shell.openPath(config.path);
  });

  ipcMain.handle('project:open-terminal', (_event, projectId: string) => {
    const config = store.getProjectById(projectId);
    if (!config) return;
    if (process.platform === 'win32') {
      const escaped = config.path.replace(/'/g, "''");
      spawn(
        'cmd.exe',
        ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-Command', `Set-Location -LiteralPath '${escaped}'`],
        { windowsHide: true, detached: true, stdio: 'ignore' },
      ).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', ['-a', 'Terminal', config.path], {
        detached: true,
        stdio: 'ignore',
      }).unref();
    } else {
      void shell.openPath(config.path);
    }
  });

  ipcMain.handle('settings:update', (_event, patch: Partial<AppSettings>): AppSettings => {
    const updated = store.updateSettings(patch);
    applyWindowSettings(updated);
    broadcastSettings(updated);
    return updated;
  });

  ipcMain.handle('window:reset-bounds', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const bounds = computeDefaultBounds();
    mainWindow.setBounds(bounds);
    const updated = store.updateSettings({ bounds });
    pinController?.reapplyCurrentMode();
    broadcastSettings(updated);
  });
}

processManager.on('stateChange', () => {
  broadcastProjects();
});

processManager.on('log', (projectId: string, entry) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('project:log', { projectId, entry });
});

processManager.on('taskFinished', (projectId: string, task: string) => {
  if (task === 'pull' || task === 'install') {
    const config = store.getProjectById(projectId);
    if (config) {
      void inspectAndCache(config).then(() => broadcastProjects());
    }
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    // Hide from macOS Dock & Cmd+Tab so the widget lives solely on the desktop + menu bar.
    if (process.platform === 'darwin') {
      app.dock?.hide();
    }
    const configPath = path.join(app.getPath('userData'), 'config.json');
    store = new ConfigStore(configPath);
    registerIpcHandlers();
    createTray();
    createMainWindow();
  });

  app.on('window-all-closed', () => {
    if (isQuitting) {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (!isQuitting) {
      isQuitting = true;
    }
    const hasRunning = store
      ? store.getProjects().some((p) => processManager.isRunning(p.id))
      : false;
    if (hasRunning) {
      event.preventDefault();
      void processManager.stopAll().finally(() => {
        app.exit(0);
      });
    }
  });
}
