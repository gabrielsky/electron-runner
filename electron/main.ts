import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  screen,
  shell,
  Tray,
} from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
import { formatShortcutForDisplay } from '../shared/shortcut';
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
let lastBlurHideAt = 0;
let suppressAutoHideCount = 0;
let registeredShortcut: string | null = null;
let shortcutRegistered = false;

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

function hasValidRect(rect?: Electron.Rectangle | null): rect is Electron.Rectangle {
  return Boolean(rect && rect.width > 0 && rect.height > 0);
}

function computePopoverBounds(
  anchorBounds?: Electron.Rectangle,
  preferCursorDisplay = false,
): WindowBounds {
  const saved = store.getSettings().bounds;
  const current = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null;
  const desiredWidth = current?.width ?? saved?.width ?? DEFAULT_WIDTH;
  const desiredHeight = current?.height ?? saved?.height ?? DEFAULT_HEIGHT;

  const trayRect = hasValidRect(anchorBounds)
    ? anchorBounds
    : tray && hasValidRect(tray.getBounds())
      ? tray.getBounds()
      : null;

  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const trayDisplay = trayRect ? screen.getDisplayMatching(trayRect) : null;

  // Anchor directly under the tray icon when invoked from tray click or when cursor is on the same display.
  if (trayRect && trayDisplay && (!preferCursorDisplay || trayDisplay.id === cursorDisplay.id)) {
    const { workArea } = trayDisplay;
    const width = Math.min(Math.max(MIN_WIDTH, desiredWidth), Math.max(MIN_WIDTH, workArea.width - 16));
    const height = Math.min(Math.max(MIN_HEIGHT, desiredHeight), Math.max(MIN_HEIGHT, workArea.height - 16));

    const centeredX = Math.round(trayRect.x + trayRect.width / 2 - width / 2);
    const x = Math.max(workArea.x + 8, Math.min(centeredX, workArea.x + workArea.width - width - 8));

    const trayNearTop = trayRect.y < workArea.y + workArea.height / 2;
    const rawY = trayNearTop
      ? Math.max(trayRect.y + trayRect.height + 6, workArea.y + 6)
      : Math.min(trayRect.y - height - 6, workArea.y + workArea.height - height - 8);
    const y = Math.round(
      Math.max(workArea.y + 6, Math.min(rawY, workArea.y + workArea.height - height - 8)),
    );

    return { x, y, width, height };
  }

  // Fallback for secondary displays or platforms without tray coordinates: top-right of active display.
  const { workArea } = cursorDisplay;
  const width = Math.min(Math.max(MIN_WIDTH, desiredWidth), Math.max(MIN_WIDTH, workArea.width - 16));
  const height = Math.min(Math.max(MIN_HEIGHT, desiredHeight), Math.max(MIN_HEIGHT, workArea.height - 16));
  const x = Math.round(workArea.x + workArea.width - width - 16);
  const y = Math.round(workArea.y + 8);
  return { x, y, width, height };
}

function countActiveProjects(): number {
  if (!store) return 0;
  return store.getProjects().filter((p) => {
    const status = processManager.getState(p.id).status;
    return status === 'running' || status === 'pulling' || status === 'installing';
  }).length;
}

function updateTrayStatus(): void {
  if (!tray) return;
  const activeCount = countActiveProjects();
  if (process.platform === 'darwin') {
    tray.setTitle(activeCount > 0 ? ` ${activeCount}` : '');
  }
  tray.setToolTip(
    activeCount > 0
      ? `Git Desktop Runner (${activeCount} 运行中)`
      : 'Git Desktop Runner - 项目管理',
  );
}

function resolveProjectWorkPath(config: ProjectConfig): string {
  return config.workDir ? path.join(config.path, config.workDir) : config.path;
}

function buildProjectView(config: ProjectConfig, inspected?: InspectedDirectory): ProjectView {
  const info = inspected ?? inspectionCache.get(config.id);
  const packageTargets = info?.packageTargets ?? [];
  const activeTarget = packageTargets.find((target) => target.workDir === config.workDir) ?? null;
  return {
    config,
    exists: info?.exists ?? true,
    git: info?.git ?? {
      isGitRepo: true,
      branch: null,
      hasChanges: false,
      lastCommit: null,
    },
    scripts: activeTarget?.scripts ?? {},
    hasPackageJson: Boolean(activeTarget) || packageTargets.length > 0,
    packageTargets,
    runtime: processManager.getState(config.id),
  };
}

function reconcileProjectWithInspection(
  config: ProjectConfig,
  inspected: InspectedDirectory,
): ProjectConfig {
  const patch: Partial<Pick<ProjectConfig, 'workDir' | 'selectedScript'>> = {};
  let nextWorkDir = config.workDir;

  if (inspected.packageTargets.length > 0) {
    const matchedTarget = inspected.packageTargets.find((t) => t.workDir === config.workDir);
    if (!matchedTarget) {
      nextWorkDir = inspected.recommendedWorkDir;
      patch.workDir = nextWorkDir;
    }
  } else if (config.workDir && !fs.existsSync(path.join(config.path, config.workDir))) {
    nextWorkDir = '';
    patch.workDir = '';
  }

  const activeTarget = inspected.packageTargets.find((t) => t.workDir === nextWorkDir) ?? null;
  if (
    activeTarget &&
    activeTarget.recommendedScript &&
    (!config.selectedScript ||
      (Object.keys(activeTarget.scripts).length > 0 &&
        !Object.prototype.hasOwnProperty.call(activeTarget.scripts, config.selectedScript)))
  ) {
    patch.selectedScript = activeTarget.recommendedScript;
  } else if (!activeTarget && config.selectedScript) {
    patch.selectedScript = '';
  }

  if (patch.workDir !== undefined || patch.selectedScript !== undefined) {
    return store.updateProject(config.id, patch) ?? config;
  }
  return config;
}

async function inspectAndCache(config: ProjectConfig): Promise<ProjectView> {
  const inspected = await inspectProjectDirectory(config.path);
  inspectionCache.set(config.id, inspected);
  const synced = reconcileProjectWithInspection(config, inspected);
  return buildProjectView(synced, inspected);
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
  updateTrayStatus();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const views = store.getProjects().map((cfg) => buildProjectView(cfg));
  mainWindow.webContents.send('projects:updated', views);
}

function broadcastSettings(settings: AppSettings): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('settings:updated', settings);
}

function broadcastShortcutStatus(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('shortcut:status', shortcutRegistered);
}

function notifyRenderer(kind: 'info' | 'error', text: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('app:notification', { kind, text });
}

function syncGlobalShortcut(accelerator: string): boolean {
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      // Ignore unregister errors.
    }
    registeredShortcut = null;
  }

  const trimmed = accelerator.trim();
  if (!trimmed) {
    shortcutRegistered = false;
    broadcastShortcutStatus();
    return true;
  }

  try {
    const ok = globalShortcut.register(trimmed, () => {
      toggleMainWindow('shortcut');
    });
    shortcutRegistered = ok;
    if (ok) {
      registeredShortcut = trimmed;
    }
  } catch {
    shortcutRegistered = false;
  }

  broadcastShortcutStatus();
  return shortcutRegistered;
}

function showMainWindow(options?: {
  anchorBounds?: Electron.Rectangle;
  preferCursorDisplay?: boolean;
}): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const settings = store.getSettings();

  if (settings.pinMode === 'menubar') {
    const bounds = computePopoverBounds(options?.anchorBounds, options?.preferCursorDisplay);
    mainWindow.setBounds(bounds, false);
    pinController?.applyMode('menubar');
  } else if (settings.pinMode === 'topmost') {
    pinController?.applyMode('topmost');
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function hideMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (store.getSettings().pinMode === 'desktop') return;
  mainWindow.hide();
}

function toggleMainWindow(
  source: 'tray' | 'shortcut',
  anchorBounds?: Electron.Rectangle,
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const settings = store.getSettings();

  if (settings.pinMode === 'menubar') {
    // On macOS, clicking the tray icon blurs the open popover right before the tray click fires.
    // Ignore the immediate re-show so clicking the icon cleanly dismisses the popover.
    if (source === 'tray' && !mainWindow.isVisible() && Date.now() - lastBlurHideAt < 250) {
      return;
    }
    if (mainWindow.isVisible()) {
      hideMainWindow();
    } else {
      showMainWindow({
        anchorBounds,
        preferCursorDisplay: source === 'shortcut',
      });
    }
    return;
  }

  if (settings.pinMode === 'topmost') {
    if (mainWindow.isVisible()) {
      hideMainWindow();
    } else {
      showMainWindow();
    }
    return;
  }

  // Desktop mode
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function applyWindowSettings(settings: AppSettings): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  // On macOS, only switching into or out of `type: 'desktop'` requires recreating the BrowserWindow
  // because kCGDesktopWindowLevel - 1 + Stationary is configured at NSWindow creation time.
  // Switching between 'menubar' and 'topmost' happens smoothly in-place without flicker.
  if (process.platform === 'darwin' && currentMacWindowPinMode !== null) {
    const wasDesktop = currentMacWindowPinMode === 'desktop';
    const nextDesktop = settings.pinMode === 'desktop';
    if (wasDesktop !== nextDesktop) {
      recreateMainWindow();
      return;
    }
    currentMacWindowPinMode = settings.pinMode;
  }

  mainWindow.setSkipTaskbar(true);
  mainWindow.setMinimizable(false);
  mainWindow.setMovable(!settings.locked);
  mainWindow.setResizable(!settings.locked);
  mainWindow.setOpacity(settings.opacity);
  pinController?.applyMode(settings.pinMode);

  if (settings.pinMode === 'topmost' && !mainWindow.isVisible()) {
    mainWindow.show();
    mainWindow.focus();
  }

  try {
    app.setLoginItemSettings({
      openAtLogin: settings.autoStart,
    });
  } catch {
    // Ignore login item failures in restricted or dev environments.
  }

  syncGlobalShortcut(settings.toggleShortcut);
  updateTrayMenu();
}

function recreateMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isVisible()) {
      store.updateSettings({ bounds: mainWindow.getBounds() });
    }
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
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
  if (boundsSaveTimer) {
    clearTimeout(boundsSaveTimer);
  }
  boundsSaveTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
    const bounds = mainWindow.getBounds();
    store.updateSettings({ bounds });
  }, 250);
}

function buildTrayMenu(): Menu {
  const settings = store.getSettings();
  const isMac = process.platform === 'darwin';
  const shortcutLabel = settings.toggleShortcut
    ? ` (${formatShortcutForDisplay(settings.toggleShortcut, process.platform)})`
    : '';

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: `Git Desktop Runner${shortcutLabel}`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: settings.pinMode === 'desktop' ? '显示并前置一下' : '显示 / 隐藏面板',
      click: () => {
        toggleMainWindow('tray');
      },
    },
  ];

  if (settings.pinMode === 'desktop') {
    template.push({
      label: '放回桌面底层',
      click: () => {
        pinController?.sendToDesktopLayer();
      },
    });
  }

  template.push(
    { type: 'separator' },
    {
      label: isMac ? '模式：菜单栏弹窗（推荐）' : '模式：托盘弹窗',
      type: 'radio',
      checked: settings.pinMode === 'menubar',
      click: () => {
        const next = store.updateSettings({ pinMode: 'menubar' });
        applyWindowSettings(next);
        broadcastSettings(next);
        showMainWindow();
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
      label: '模式：永久固定在桌面',
      type: 'radio',
      checked: settings.pinMode === 'desktop',
      click: () => {
        const next = store.updateSettings({ pinMode: 'desktop' });
        applyWindowSettings(next);
        broadcastSettings(next);
      },
    },
    { type: 'separator' },
    {
      label: '锁定窗口位置与大小',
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
        const bounds =
          store.getSettings().pinMode === 'menubar'
            ? computePopoverBounds()
            : computeDefaultBounds();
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
  );

  return Menu.buildFromTemplate(template);
}

function updateTrayMenu(): void {
  if (!tray) return;
  // On macOS, calling setContextMenu intercepts left-clicks and prevents popover toggling.
  // Instead, macOS opens the context menu explicitly on right-click.
  if (process.platform !== 'darwin') {
    tray.setContextMenu(buildTrayMenu());
  }
}

function createTray(): void {
  tray = new Tray(createTrayIcon());
  updateTrayStatus();

  tray.on('click', (_event, bounds) => {
    toggleMainWindow('tray', bounds);
  });

  if (process.platform === 'darwin') {
    tray.on('right-click', () => {
      tray?.popUpContextMenu(buildTrayMenu());
    });

    tray.on('drop-files', (_event, files) => {
      void (async () => {
        let addedCount = 0;
        let lastError: string | null = null;
        for (const filePath of files) {
          const res = await addDirectoryInternal(filePath);
          if (res.ok) {
            addedCount += 1;
          } else if (res.error) {
            lastError = res.error;
          }
        }
        showMainWindow();
        if (addedCount > 0) {
          notifyRenderer('info', `已添加 ${addedCount} 个 Git 目录`);
        } else if (lastError) {
          notifyRenderer('error', lastError);
        }
      })();
    });
  } else {
    updateTrayMenu();
  }
}

function createMainWindow(): void {
  const settings = store.getSettings();
  const isMac = process.platform === 'darwin';
  const useMacDesktopType = isMac && settings.pinMode === 'desktop';
  currentMacWindowPinMode = isMac ? settings.pinMode : null;

  const initialBounds =
    settings.pinMode === 'menubar'
      ? computePopoverBounds()
      : settings.bounds && isBoundsVisible(settings.bounds)
        ? settings.bounds
        : computeDefaultBounds();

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
    hasShadow: settings.pinMode !== 'desktop',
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
    const latestSettings = store.getSettings();
    applyWindowSettings(latestSettings);

    if (useMacDesktopType) {
      mainWindow.showInactive();
      return;
    }

    if (latestSettings.pinMode === 'menubar') {
      const openedAtLogin =
        process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin;
      if (!openedAtLogin) {
        showMainWindow();
      }
      return;
    }

    mainWindow.show();
  });

  mainWindow.on('blur', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (suppressAutoHideCount > 0) return;
    if (store.getSettings().pinMode !== 'menubar') return;
    if (mainWindow.isVisible()) {
      lastBlurHideAt = Date.now();
      mainWindow.hide();
    }
  });

  mainWindow.on('move', scheduleSaveBounds);
  mainWindow.on('resize', scheduleSaveBounds);

  // Prevent accidental close (e.g. Alt+F4 / Cmd+W) since the runner lives in the tray / desktop.
  mainWindow.on('close', (event) => {
    if (!isQuitting && !isRecreatingWindow) {
      event.preventDefault();
      if (store.getSettings().pinMode === 'menubar') {
        hideMainWindow();
      } else {
        pinController?.reapplyCurrentMode();
      }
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
    workDir: inspected.recommendedWorkDir,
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

  const syncedConfig = reconcileProjectWithInspection(config, inspected);
  if (
    syncedConfig.workDir !== config.workDir ||
    syncedConfig.selectedScript !== config.selectedScript
  ) {
    broadcastProjects();
  }

  if (action === 'pull') {
    if (!inspected.git.isGitRepo) {
      return { ok: false, error: '当前目录不是有效的 Git 仓库。' };
    }
    return processManager.runCommand({
      projectId,
      cwd: syncedConfig.path,
      commandLine: 'git pull',
      task: 'pull',
    });
  }

  const workCwd = resolveProjectWorkPath(syncedConfig);
  if (!fs.existsSync(workCwd)) {
    return { ok: false, error: `前端工作目录不存在：${workCwd}` };
  }
  const logPrefix = syncedConfig.workDir ? `[${syncedConfig.workDir}] ` : '';

  if (action === 'install') {
    return processManager.runCommand({
      projectId,
      cwd: workCwd,
      commandLine: 'pnpm i',
      task: 'install',
      logPrefix,
    });
  }

  if (action === 'start') {
    const commandLine = buildStartCommand(syncedConfig, scriptOverride);
    if (!commandLine) {
      return {
        ok: false,
        error: '未找到可启动脚本，请先选择 package.json 脚本或在配置中填写启动命令。',
      };
    }
    return processManager.runCommand({
      projectId,
      cwd: workCwd,
      commandLine,
      task: 'run',
      logPrefix,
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
      shortcutRegistered,
    };
  });

  ipcMain.handle('project:pick-and-add', async (): Promise<AddProjectResult> => {
    suppressAutoHideCount += 1;
    try {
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
      return await addDirectoryInternal(result.filePaths[0]);
    } finally {
      suppressAutoHideCount = Math.max(0, suppressAutoHideCount - 1);
      if (store.getSettings().pinMode === 'menubar' && mainWindow && !mainWindow.isDestroyed()) {
        showMainWindow();
      }
    }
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
      patch: Partial<Pick<ProjectConfig, 'name' | 'workDir' | 'selectedScript' | 'customCommand'>>,
    ): Promise<ProjectView | null> => {
      let updated = store.updateProject(projectId, patch);
      if (!updated) return null;

      if (patch.workDir !== undefined && patch.selectedScript === undefined) {
        const info = inspectionCache.get(projectId);
        const target = info?.packageTargets.find((t) => t.workDir === updated!.workDir);
        if (target) {
          const validScript = Object.prototype.hasOwnProperty.call(
            target.scripts,
            updated.selectedScript,
          )
            ? updated.selectedScript
            : target.recommendedScript;
          updated = store.updateProject(projectId, { selectedScript: validScript }) ?? updated;
        }
      }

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
    const workPath = resolveProjectWorkPath(config);
    await shell.openPath(fs.existsSync(workPath) ? workPath : config.path);
  });

  ipcMain.handle('project:open-terminal', (_event, projectId: string) => {
    const config = store.getProjectById(projectId);
    if (!config) return;
    const workPath = resolveProjectWorkPath(config);
    const targetPath = fs.existsSync(workPath) ? workPath : config.path;
    if (process.platform === 'win32') {
      const escaped = targetPath.replace(/'/g, "''");
      spawn(
        'cmd.exe',
        ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-Command', `Set-Location -LiteralPath '${escaped}'`],
        { windowsHide: true, detached: true, stdio: 'ignore' },
      ).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', ['-a', 'Terminal', targetPath], {
        detached: true,
        stdio: 'ignore',
      }).unref();
    } else {
      void shell.openPath(targetPath);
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
    const bounds =
      store.getSettings().pinMode === 'menubar'
        ? computePopoverBounds()
        : computeDefaultBounds();
    mainWindow.setBounds(bounds);
    const updated = store.updateSettings({ bounds });
    pinController?.reapplyCurrentMode();
    broadcastSettings(updated);
  });

  ipcMain.handle('window:hide', () => {
    hideMainWindow();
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
    showMainWindow();
  });

  app.whenReady().then(() => {
    // Hide from macOS Dock & Cmd+Tab so the runner lives cleanly in the menu bar / desktop.
    if (process.platform === 'darwin') {
      app.dock?.hide();
    }
    const configPath = path.join(app.getPath('userData'), 'config.json');
    store = new ConfigStore(configPath);
    registerIpcHandlers();
    createTray();
    createMainWindow();
    syncGlobalShortcut(store.getSettings().toggleShortcut);
  });

  app.on('window-all-closed', () => {
    if (isQuitting) {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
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
