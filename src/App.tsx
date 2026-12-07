import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FolderPlus,
  Keyboard,
  Lock,
  Monitor,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  PinMode,
  ProjectActionType,
  ProjectLogEntry,
  ProjectView,
} from '@shared/types';
import {
  buildAcceleratorFromKeyboardEvent,
  DEFAULT_TOGGLE_SHORTCUT,
  formatShortcutForDisplay,
} from '@shared/shortcut';
import { ProjectCard } from './components/ProjectCard';
import { LogPanel } from './components/LogPanel';

interface ToastMessage {
  kind: 'error' | 'info';
  text: string;
}

const DEFAULT_UI_SETTINGS: AppSettings = {
  pinMode: 'menubar',
  locked: false,
  opacity: 0.94,
  autoStart: false,
  toggleShortcut: DEFAULT_TOGGLE_SHORTCUT,
  bounds: null,
};

export const App: React.FC = () => {
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_UI_SETTINGS);
  const [platform, setPlatform] = useState<string>('darwin');
  const [shortcutRegistered, setShortcutRegistered] = useState(true);
  const [recordingShortcut, setRecordingShortcut] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [activeLogProjectId, setActiveLogProjectId] = useState<string | null>(null);
  const [logs, setLogs] = useState<ProjectLogEntry[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const isMac = platform === 'darwin';

  const showToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    setToast({ kind, text });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    void window.runnerApi.getState().then((snapshot) => {
      setProjects(snapshot.projects);
      setSettings(snapshot.settings);
      setPlatform(snapshot.platform);
      setShortcutRegistered(snapshot.shortcutRegistered);
    });

    const unsubState = window.runnerApi.onStateChanged((updated) => {
      setProjects(updated);
    });

    const unsubSettings = window.runnerApi.onSettingsChanged((updated) => {
      setSettings(updated);
    });

    const unsubShortcut = window.runnerApi.onShortcutStatusChanged((registered) => {
      setShortcutRegistered(registered);
    });

    const unsubNotify = window.runnerApi.onNotification(({ kind, text }) => {
      showToast(kind, text);
    });

    return () => {
      unsubState();
      unsubSettings();
      unsubShortcut();
      unsubNotify();
    };
  }, [showToast]);

  const handleUpdateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const updated = await window.runnerApi.updateSettings(patch);
    setSettings(updated);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (recordingShortcut) {
        event.preventDefault();
        event.stopPropagation();

        if (event.key === 'Escape') {
          setRecordingShortcut(false);
          return;
        }

        if (
          (event.key === 'Backspace' || event.key === 'Delete') &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey
        ) {
          setRecordingShortcut(false);
          void handleUpdateSettings({ toggleShortcut: '' });
          showToast('info', '已禁用全局快捷键');
          return;
        }

        const accelerator = buildAcceleratorFromKeyboardEvent(event, platform);
        if (!accelerator) return;

        setRecordingShortcut(false);
        void handleUpdateSettings({ toggleShortcut: accelerator });
        showToast('info', `快捷键已设为 ${formatShortcutForDisplay(accelerator, platform)}`);
        return;
      }

      if (event.key === 'Escape') {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT')
        ) {
          return;
        }
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        if (settings.pinMode === 'menubar') {
          void window.runnerApi.hideWindow();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingShortcut, platform, showSettings, settings.pinMode, handleUpdateSettings, showToast]);

  useEffect(() => {
    if (!showSettings && recordingShortcut) {
      setRecordingShortcut(false);
    }
  }, [showSettings, recordingShortcut]);

  useEffect(() => {
    if (!activeLogProjectId) {
      setLogs([]);
      return undefined;
    }

    void window.runnerApi.getLogs(activeLogProjectId).then((existing) => {
      setLogs(existing);
    });

    const unsubLog = window.runnerApi.onProjectLog(({ projectId, entry }) => {
      if (projectId !== activeLogProjectId) return;
      setLogs((prev) => {
        const next = [...prev, entry];
        return next.length > 500 ? next.slice(next.length - 500) : next;
      });
    });

    return () => {
      unsubLog();
    };
  }, [activeLogProjectId]);

  const runningCount = useMemo(
    () =>
      projects.filter(
        (p) =>
          p.runtime.status === 'running' ||
          p.runtime.status === 'pulling' ||
          p.runtime.status === 'installing',
      ).length,
    [projects],
  );

  const activeLogProject = useMemo(
    () => projects.find((p) => p.config.id === activeLogProjectId) ?? null,
    [projects, activeLogProjectId],
  );

  const modeBadgeLabel = useMemo(() => {
    if (settings.pinMode === 'menubar') {
      return isMac ? '菜单栏弹窗' : '托盘弹窗';
    }
    if (settings.pinMode === 'topmost') {
      return '置顶悬浮';
    }
    return '贴在桌面';
  }, [settings.pinMode, isMac]);

  const modeOptions = useMemo<Array<{ mode: PinMode; label: string }>>(
    () =>
      isMac
        ? [
            { mode: 'menubar', label: '菜单栏弹窗' },
            { mode: 'topmost', label: '置顶悬浮' },
            { mode: 'desktop', label: '贴在桌面' },
          ]
        : [
            { mode: 'desktop', label: '贴在桌面' },
            { mode: 'topmost', label: '置顶悬浮' },
            { mode: 'menubar', label: '托盘弹窗' },
          ],
    [isMac],
  );

  const quickToggleNextMode: PinMode = useMemo(() => {
    if (isMac) {
      if (settings.pinMode === 'menubar') return 'topmost';
      return 'menubar';
    }
    return settings.pinMode === 'topmost' ? 'desktop' : 'topmost';
  }, [isMac, settings.pinMode]);

  const quickToggleTitle = useMemo(() => {
    if (isMac) {
      if (settings.pinMode === 'menubar') {
        return '当前：菜单栏弹窗（点外部或按 Esc 自动收起），点击钉住为置顶悬浮';
      }
      if (settings.pinMode === 'topmost') {
        return '当前：置顶悬浮（不会自动收起），点击切回菜单栏弹窗';
      }
      return '当前：贴在桌面，点击切换为菜单栏弹窗';
    }
    if (settings.pinMode === 'desktop') {
      return '当前：永久固定在桌面（Win+D 不最小化），点击切换为置顶悬浮';
    }
    if (settings.pinMode === 'menubar') {
      return '当前：托盘弹窗（点外部自动收起），点击切换为置顶悬浮';
    }
    return '当前：窗口置顶悬浮，点击切回永久固定在桌面';
  }, [isMac, settings.pinMode]);

  const shortcutDisplay = useMemo(
    () => formatShortcutForDisplay(settings.toggleShortcut, platform),
    [settings.toggleShortcut, platform],
  );

  const handlePickDirectory = async () => {
    const res = await window.runnerApi.pickAndAddDirectory();
    if (res.canceled) return;
    if (!res.ok) {
      showToast('error', res.error || '添加目录失败');
      return;
    }
    if (res.project) {
      showToast('info', `已添加：${res.project.config.name}`);
    }
  };

  const handleRefreshAll = async () => {
    setRefreshing(true);
    try {
      const updated = await window.runnerApi.refreshAll();
      setProjects(updated);
    } finally {
      setRefreshing(false);
    }
  };

  const handleAction = async (
    projectId: string,
    action: ProjectActionType,
    scriptOverride?: string,
  ) => {
    if (action !== 'stop') {
      setActiveLogProjectId(projectId);
    }
    const res = await window.runnerApi.runAction(projectId, action, scriptOverride);
    if (!res.ok && res.error) {
      showToast('error', res.error);
    }
  };

  const handleSelectWorkDir = async (projectId: string, workDir: string) => {
    await window.runnerApi.updateProjectConfig(projectId, { workDir });
  };

  const handleSelectScript = async (projectId: string, script: string) => {
    await window.runnerApi.updateProjectConfig(projectId, { selectedScript: script });
  };

  const handleSaveConfig = async (
    projectId: string,
    patch: { name: string; customCommand: string },
  ) => {
    await window.runnerApi.updateProjectConfig(projectId, patch);
    showToast('info', '项目配置已保存');
  };

  const handleRemoveProject = async (projectId: string) => {
    await window.runnerApi.removeProject(projectId);
    if (activeLogProjectId === projectId) {
      setActiveLogProjectId(null);
    }
  };

  const handleClearLogs = async () => {
    if (!activeLogProjectId) return;
    await window.runnerApi.clearLogs(activeLogProjectId);
    setLogs([]);
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;

    let addedCount = 0;
    let lastError: string | null = null;
    for (const file of files) {
      const filePath = window.runnerApi.getPathForFile(file);
      if (!filePath) continue;
      const res = await window.runnerApi.addDirectory(filePath);
      if (res.ok) {
        addedCount += 1;
      } else if (res.error) {
        lastError = res.error;
      }
    }
    if (addedCount > 0) {
      showToast('info', `已添加 ${addedCount} 个 Git 目录`);
    } else if (lastError) {
      showToast('error', lastError);
    }
  };

  return (
    <div
      className={`widget-shell ${isDragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setIsDragOver(false);
      }}
      onDrop={(e) => void handleDrop(e)}
    >
      <header className={`titlebar ${settings.locked ? 'locked' : ''}`}>
        <div className="title-left">
          <span className="brand-dot" />
          <span className="app-title">Git Runner</span>
          {runningCount > 0 ? (
            <span className="badge-pill">{runningCount} 运行中</span>
          ) : (
            <span className="badge-pill mode-badge">{modeBadgeLabel}</span>
          )}
        </div>

        <div className="title-actions">
          <button
            className="primary-add-btn"
            title="选择并添加 Git 代码目录"
            onClick={() => void handlePickDirectory()}
          >
            <Plus size={13} />
            <span>添加目录</span>
          </button>

          <button
            className={`icon-btn ${settings.pinMode === 'topmost' ? 'active' : ''}`}
            title={quickToggleTitle}
            onClick={() => void handleUpdateSettings({ pinMode: quickToggleNextMode })}
          >
            {settings.pinMode === 'desktop' ? <Monitor size={14} /> : <Pin size={14} />}
          </button>

          <button
            className={`icon-btn ${settings.locked ? 'active' : ''}`}
            title={settings.locked ? '已锁定位置与大小（点击解锁拖动）' : '锁定窗口位置与大小'}
            onClick={() => void handleUpdateSettings({ locked: !settings.locked })}
          >
            {settings.locked ? <Lock size={14} /> : <Unlock size={14} />}
          </button>

          <button
            className="icon-btn"
            title="刷新所有项目的 Git 分支与脚本"
            onClick={() => void handleRefreshAll()}
          >
            <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
          </button>

          <button
            className={`icon-btn ${showSettings ? 'active' : ''}`}
            title="窗口模式与快捷键设置"
            onClick={() => setShowSettings((prev) => !prev)}
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>
      </header>

      {showSettings && (
        <section className="settings-drawer">
          <div className="settings-row">
            <span>窗口模式</span>
            <div className="segmented">
              {modeOptions.map((item) => (
                <button
                  key={item.mode}
                  className={settings.pinMode === item.mode ? 'active' : ''}
                  onClick={() => void handleUpdateSettings({ pinMode: item.mode })}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-label-inline">
              <Keyboard size={12} />
              <span>呼出快捷键</span>
            </span>
            <div className="shortcut-controls">
              <button
                className={`shortcut-btn ${recordingShortcut ? 'recording' : ''} ${
                  settings.toggleShortcut && !shortcutRegistered ? 'conflict' : ''
                }`}
                title="点击后按下组合键设置全局呼出快捷键（Esc 取消，Backspace 禁用）"
                onClick={() => setRecordingShortcut((prev) => !prev)}
              >
                {recordingShortcut ? '请按下快捷键…' : shortcutDisplay}
              </button>
              {settings.toggleShortcut && !shortcutRegistered && (
                <span className="shortcut-warn" title="该快捷键已被其他应用占用，请更换">
                  已被占用
                </span>
              )}
              {settings.toggleShortcut !== DEFAULT_TOGGLE_SHORTCUT && (
                <button
                  className="icon-btn compact"
                  title={`恢复默认快捷键 (${formatShortcutForDisplay(DEFAULT_TOGGLE_SHORTCUT, platform)})`}
                  onClick={() => {
                    setRecordingShortcut(false);
                    void handleUpdateSettings({ toggleShortcut: DEFAULT_TOGGLE_SHORTCUT });
                  }}
                >
                  <RotateCcw size={12} />
                </button>
              )}
              {settings.toggleShortcut && (
                <button
                  className="icon-btn compact"
                  title="禁用全局快捷键"
                  onClick={() => {
                    setRecordingShortcut(false);
                    void handleUpdateSettings({ toggleShortcut: '' });
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="settings-row">
            <span>窗口透明度</span>
            <div className="range-group">
              <input
                type="range"
                min={0.6}
                max={1}
                step={0.02}
                value={settings.opacity}
                onChange={(e) =>
                  void handleUpdateSettings({ opacity: Number(e.target.value) })
                }
              />
              <span>{Math.round(settings.opacity * 100)}%</span>
            </div>
          </div>

          <div className="settings-footer">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={settings.autoStart}
                onChange={(e) =>
                  void handleUpdateSettings({ autoStart: e.target.checked })
                }
              />
              <span>开机自动启动</span>
            </label>

            <button
              className="link-btn"
              onClick={() => void window.runnerApi.resetWindowBounds()}
            >
              {settings.pinMode === 'menubar'
                ? isMac
                  ? '对齐菜单栏'
                  : '对齐托盘'
                : '重置到右上角'}
            </button>
          </div>
        </section>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`}>
          <span>{toast.text}</span>
          <button className="icon-btn" onClick={() => setToast(null)}>
            <X size={12} />
          </button>
        </div>
      )}

      <main className="project-list">
        {projects.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">
              <FolderPlus size={22} />
            </div>
            <div className="empty-title">还没有添加 Git 项目</div>
            <div className="empty-desc">
              {isMac
                ? `点击右上角「添加目录」或将本地 Git 文件夹直接拖到顶部菜单栏图标上，随时按 ${shortcutDisplay} 呼出面板一键执行 git pull、pnpm i 与 pnpm run。`
                : '点击右上角「添加目录」或直接将本地 Git 文件夹拖入此桌面面板，即可一键执行 git pull、pnpm i 与 pnpm run。'}
            </div>
            <button
              className="primary-add-btn"
              onClick={() => void handlePickDirectory()}
            >
              <Plus size={14} />
              <span>添加第一个 Git 目录</span>
            </button>
          </div>
        ) : (
          projects.map((project) => (
            <ProjectCard
              key={project.config.id}
              project={project}
              isLogOpen={activeLogProjectId === project.config.id}
              onAction={(id, action, scriptOverride) =>
                void handleAction(id, action, scriptOverride)
              }
              onSelectWorkDir={(id, workDir) => void handleSelectWorkDir(id, workDir)}
              onSelectScript={(id, script) => void handleSelectScript(id, script)}
              onSaveConfig={handleSaveConfig}
              onToggleLog={(id) =>
                setActiveLogProjectId((prev) => (prev === id ? null : id))
              }
              onOpenExplorer={(id) => void window.runnerApi.openInExplorer(id)}
              onOpenTerminal={(id) => void window.runnerApi.openInTerminal(id)}
              onRemove={(id) => void handleRemoveProject(id)}
            />
          ))
        )}
      </main>

      {activeLogProject && (
        <LogPanel
          projectName={activeLogProject.config.name}
          logs={logs}
          onClear={() => void handleClearLogs()}
          onClose={() => setActiveLogProjectId(null)}
        />
      )}

      {isDragOver && (
        <div className="drop-overlay">
          <FolderPlus size={28} />
          <span>松开鼠标添加 Git 代码目录</span>
        </div>
      )}
    </div>
  );
};
