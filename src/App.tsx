import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FolderPlus,
  Lock,
  Monitor,
  Pin,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  ProjectActionType,
  ProjectLogEntry,
  ProjectView,
} from '@shared/types';
import { ProjectCard } from './components/ProjectCard';
import { LogPanel } from './components/LogPanel';

interface ToastMessage {
  kind: 'error' | 'info';
  text: string;
}

const DEFAULT_UI_SETTINGS: AppSettings = {
  pinMode: 'desktop',
  locked: false,
  opacity: 0.94,
  autoStart: false,
  bounds: null,
};

export const App: React.FC = () => {
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_UI_SETTINGS);
  const [platform, setPlatform] = useState<string>('win32');
  const [showSettings, setShowSettings] = useState(false);
  const [activeLogProjectId, setActiveLogProjectId] = useState<string | null>(null);
  const [logs, setLogs] = useState<ProjectLogEntry[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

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
    });

    const unsubState = window.runnerApi.onStateChanged((updated) => {
      setProjects(updated);
    });

    const unsubSettings = window.runnerApi.onSettingsChanged((updated) => {
      setSettings(updated);
    });

    return () => {
      unsubState();
      unsubSettings();
    };
  }, []);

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

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    const updated = await window.runnerApi.updateSettings(patch);
    setSettings(updated);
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
            <span className="badge-pill mode-badge">
              {settings.pinMode === 'desktop' ? '贴在桌面' : '置顶悬浮'}
            </span>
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
            title={
              settings.pinMode === 'desktop'
                ? platform === 'darwin'
                  ? '当前：永久固定在桌面（所有桌面空间可见、显示桌面不收起），点击切换为置顶悬浮'
                  : '当前：永久固定在桌面（Win+D 不最小化），点击切换为置顶悬浮'
                : '当前：窗口置顶悬浮，点击切回永久固定在桌面'
            }
            onClick={() =>
              void handleUpdateSettings({
                pinMode: settings.pinMode === 'desktop' ? 'topmost' : 'desktop',
              })
            }
          >
            {settings.pinMode === 'desktop' ? <Monitor size={14} /> : <Pin size={14} />}
          </button>

          <button
            className={`icon-btn ${settings.locked ? 'active' : ''}`}
            title={settings.locked ? '已锁定位置与大小（点击解锁拖动）' : '锁定桌面位置与大小'}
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
            title="桌面固定与窗口设置"
            onClick={() => setShowSettings((prev) => !prev)}
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>
      </header>

      {showSettings && (
        <section className="settings-drawer">
          <div className="settings-row">
            <span>固定层级</span>
            <div className="segmented">
              <button
                className={settings.pinMode === 'desktop' ? 'active' : ''}
                onClick={() => void handleUpdateSettings({ pinMode: 'desktop' })}
              >
                贴在桌面
              </button>
              <button
                className={settings.pinMode === 'topmost' ? 'active' : ''}
                onClick={() => void handleUpdateSettings({ pinMode: 'topmost' })}
              >
                置顶悬浮
              </button>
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
              重置到右上角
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
              点击右上角「添加目录」或直接将本地 Git 文件夹拖入此桌面面板，即可一键执行 git pull、pnpm i 与 pnpm run。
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
