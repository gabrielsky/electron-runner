import React, { useState } from 'react';
import {
  Folder,
  FolderOpen,
  GitBranch,
  GitPullRequestArrow,
  Loader2,
  Package,
  Play,
  RotateCw,
  Settings2,
  Square,
  SquareTerminal,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { ProjectActionType, ProjectView } from '@shared/types';

interface ProjectCardProps {
  project: ProjectView;
  isLogOpen: boolean;
  onAction: (projectId: string, action: ProjectActionType, scriptOverride?: string) => void;
  onSelectWorkDir: (projectId: string, workDir: string) => void;
  onSelectScript: (projectId: string, script: string) => void;
  onSaveConfig: (
    projectId: string,
    patch: { name: string; customCommand: string },
  ) => Promise<void>;
  onToggleLog: (projectId: string) => void;
  onOpenExplorer: (projectId: string) => void;
  onOpenTerminal: (projectId: string) => void;
  onRemove: (projectId: string) => void;
}

function getStatusInfo(project: ProjectView): {
  dotClass: string;
  label: string;
  labelClass: string;
} {
  if (!project.exists) {
    return { dotClass: 'error', label: '目录不存在', labelClass: 'error' };
  }
  switch (project.runtime.status) {
    case 'pulling':
      return { dotClass: 'busy', label: '更新中...', labelClass: 'busy' };
    case 'installing':
      return { dotClass: 'busy', label: '安装依赖中...', labelClass: 'busy' };
    case 'running':
      return { dotClass: 'running', label: '运行中', labelClass: 'running' };
    case 'stopping':
      return { dotClass: 'busy', label: '停止中...', labelClass: 'busy' };
    case 'error':
      return {
        dotClass: 'error',
        label: project.runtime.lastError || '执行出错',
        labelClass: 'error',
      };
    default:
      return { dotClass: '', label: '空闲', labelClass: '' };
  }
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  isLogOpen,
  onAction,
  onSelectWorkDir,
  onSelectScript,
  onSaveConfig,
  onToggleLog,
  onOpenExplorer,
  onOpenTerminal,
  onRemove,
}) => {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(project.config.name);
  const [draftCustomCmd, setDraftCustomCmd] = useState(project.config.customCommand);

  const scriptEntries = Object.entries(project.scripts);
  const hasMultipleTargets = project.packageTargets.length > 1;
  const hasSingleSubdir = !hasMultipleTargets && Boolean(project.config.workDir);
  const workDirLabel = project.config.workDir ? `${project.config.workDir}/` : '';
  const displayPath = project.config.workDir
    ? `${project.config.path}/${project.config.workDir}`
    : project.config.path;
  const isBusy =
    project.runtime.status === 'pulling' ||
    project.runtime.status === 'installing' ||
    project.runtime.status === 'running' ||
    project.runtime.status === 'stopping';
  const isRunning = project.runtime.status === 'running';
  const canStart =
    project.exists &&
    !isBusy &&
    Boolean(project.config.customCommand.trim() || project.config.selectedScript);

  const statusInfo = getStatusInfo(project);

  const openEditor = () => {
    setDraftName(project.config.name);
    setDraftCustomCmd(project.config.customCommand);
    setEditing((prev) => !prev);
  };

  const handleSave = async () => {
    await onSaveConfig(project.config.id, {
      name: draftName.trim() || project.config.name,
      customCommand: draftCustomCmd.trim(),
    });
    setEditing(false);
  };

  return (
    <div className={`project-card ${isLogOpen ? 'active-log' : ''}`}>
      <div className="card-header">
        <div className="card-title-group">
          <span className={`status-dot ${statusInfo.dotClass}`} />
          <span className="project-name" title={project.config.name}>
            {project.config.name}
          </span>
          {project.git.branch && (
            <span
              className="branch-tag"
              title={`分支: ${project.git.branch}${project.git.hasChanges ? ' (有未提交改动)' : ''}`}
            >
              <GitBranch size={11} />
              <span>{project.git.branch}</span>
              {project.git.hasChanges && <span className="dirty-dot" />}
            </span>
          )}
        </div>

        <div className="card-tools">
          <button
            className={`icon-btn ${isLogOpen ? 'active' : ''}`}
            title="查看实时日志"
            onClick={() => onToggleLog(project.config.id)}
          >
            <Terminal size={14} />
          </button>
          <button
            className="icon-btn"
            title={workDirLabel ? `打开前端目录 (${workDirLabel})` : '打开项目目录'}
            onClick={() => onOpenExplorer(project.config.id)}
          >
            <FolderOpen size={14} />
          </button>
          <button
            className="icon-btn"
            title={workDirLabel ? `在终端中打开 (${workDirLabel})` : '在终端中打开'}
            onClick={() => onOpenTerminal(project.config.id)}
          >
            <SquareTerminal size={14} />
          </button>
          <button
            className={`icon-btn ${editing ? 'active' : ''}`}
            title="自定义名称与启动命令"
            onClick={openEditor}
          >
            <Settings2 size={14} />
          </button>
          <button
            className="icon-btn danger"
            title="从列表移除"
            onClick={() => onRemove(project.config.id)}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="card-meta">
        <span
          className="project-path"
          title={
            project.git.lastCommit
              ? `${displayPath}\n最近提交: ${project.git.lastCommit}`
              : displayPath
          }
        >
          {project.runtime.activeCommand ? `$ ${project.runtime.activeCommand}` : displayPath}
        </span>
        <span className={`status-label ${statusInfo.labelClass}`}>{statusInfo.label}</span>
      </div>

      <div className="script-row">
        {hasMultipleTargets ? (
          <select
            className="workdir-select"
            value={project.config.workDir}
            disabled={isBusy}
            onChange={(e) => onSelectWorkDir(project.config.id, e.target.value)}
            title="切换前端工作目录（安装与启动命令将在此目录执行）"
          >
            {project.packageTargets.map((target) => (
              <option key={target.workDir || '__root__'} value={target.workDir}>
                {target.workDir ? `${target.workDir}/` : '根目录 (.)'}
              </option>
            ))}
          </select>
        ) : hasSingleSubdir ? (
          <span
            className="workdir-badge"
            title={`自动扫描到下一级前端目录：${workDirLabel}（安装与启动命令将在此目录执行）`}
          >
            <Folder size={11} />
            <span>{workDirLabel}</span>
          </span>
        ) : null}

        {project.config.customCommand.trim() ? (
          <div className="custom-cmd-chip" title={`自定义启动命令: ${project.config.customCommand}`}>
            自定义: {project.config.customCommand}
          </div>
        ) : (
          <select
            className="script-select"
            value={project.config.selectedScript}
            disabled={scriptEntries.length === 0 || isBusy}
            onChange={(e) => onSelectScript(project.config.id, e.target.value)}
            title="选择 pnpm run 启动脚本"
          >
            {scriptEntries.length === 0 ? (
              <option value="">无 package.json 脚本（可点击右上齿轮自定义命令）</option>
            ) : (
              scriptEntries.map(([name, scriptCmd]) => (
                <option key={name} value={name}>
                  pnpm run {name}  ({scriptCmd})
                </option>
              ))
            )}
          </select>
        )}
      </div>

      <div className="action-row">
        <button
          className="action-btn"
          disabled={!project.exists || isBusy}
          title="在仓库根目录执行 git pull 更新源码"
          onClick={() => onAction(project.config.id, 'pull')}
        >
          {project.runtime.status === 'pulling' ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <GitPullRequestArrow size={13} />
          )}
          <span>更新</span>
        </button>

        <button
          className="action-btn"
          disabled={!project.exists || isBusy}
          title={workDirLabel ? `在 ${workDirLabel} 中执行 pnpm i` : '执行 pnpm i 安装依赖'}
          onClick={() => onAction(project.config.id, 'install')}
        >
          {project.runtime.status === 'installing' ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <Package size={13} />
          )}
          <span>安装</span>
        </button>

        {isRunning ? (
          <button
            className="action-btn start"
            title="停止后重新启动"
            onClick={() => onAction(project.config.id, 'restart')}
          >
            <RotateCw size={13} />
            <span>重启</span>
          </button>
        ) : (
          <button
            className="action-btn start"
            disabled={!canStart}
            title={
              project.config.customCommand.trim()
                ? `执行: ${project.config.customCommand}`
                : project.config.selectedScript
                  ? `执行: pnpm run ${project.config.selectedScript}`
                  : '请先配置启动脚本'
            }
            onClick={() => onAction(project.config.id, 'start')}
          >
            <Play size={13} />
            <span>启动</span>
          </button>
        )}

        <button
          className="action-btn stop"
          disabled={!isBusy || project.runtime.status === 'stopping'}
          title="停止当前运行的进程树"
          onClick={() => onAction(project.config.id, 'stop')}
        >
          {project.runtime.status === 'stopping' ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <Square size={12} />
          )}
          <span>停止</span>
        </button>
      </div>

      {editing && (
        <div className="config-editor">
          <div className="config-field">
            <label>显示名称</label>
            <input
              className="config-input"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="项目名称"
            />
          </div>
          <div className="config-field">
            <label>自定义启动命令（留空则使用上方 pnpm run 脚本）</label>
            <input
              className="config-input mono"
              value={draftCustomCmd}
              onChange={(e) => setDraftCustomCmd(e.target.value)}
              placeholder="例如: pnpm run dev --port 3000"
            />
          </div>
          <div className="config-editor-actions">
            <button className="mini-btn" onClick={() => setEditing(false)}>
              取消
            </button>
            <button className="mini-btn primary" onClick={() => void handleSave()}>
              保存
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
