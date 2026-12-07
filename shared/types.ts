export type PinMode = 'menubar' | 'topmost' | 'desktop';

export type ProjectRuntimeStatus =
  | 'idle'
  | 'pulling'
  | 'installing'
  | 'running'
  | 'stopping'
  | 'error';

export type ProjectTaskKind = 'pull' | 'install' | 'run';

export interface ProjectConfig {
  id: string;
  name: string;
  path: string;
  /** Relative subdirectory for frontend package commands ('' means repository root). */
  workDir: string;
  selectedScript: string;
  customCommand: string;
  addedAt: number;
}

export interface ProjectPackageTarget {
  /** Relative subdirectory from repository root ('' means repository root). */
  workDir: string;
  scripts: Record<string, string>;
  recommendedScript: string;
}

export interface ProjectGitInfo {
  isGitRepo: boolean;
  branch: string | null;
  hasChanges: boolean;
  lastCommit: string | null;
}

export interface ProjectRuntimeState {
  status: ProjectRuntimeStatus;
  activeTask: ProjectTaskKind | null;
  activeCommand: string | null;
  pid: number | null;
  lastExitCode: number | null;
  lastError: string | null;
  startedAt: number | null;
}

export interface ProjectLogEntry {
  id: number;
  timestamp: number;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export interface ProjectView {
  config: ProjectConfig;
  exists: boolean;
  git: ProjectGitInfo;
  scripts: Record<string, string>;
  hasPackageJson: boolean;
  packageTargets: ProjectPackageTarget[];
  runtime: ProjectRuntimeState;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AppSettings {
  pinMode: PinMode;
  locked: boolean;
  opacity: number;
  autoStart: boolean;
  toggleShortcut: string;
  bounds: WindowBounds | null;
}

export interface AppSnapshot {
  projects: ProjectView[];
  settings: AppSettings;
  platform: string;
  desktopPinActive: boolean;
  shortcutRegistered: boolean;
}

export type ProjectActionType = 'pull' | 'install' | 'start' | 'stop' | 'restart';

export interface ActionResult {
  ok: boolean;
  error?: string;
}

export interface AddProjectResult {
  ok: boolean;
  canceled?: boolean;
  project?: ProjectView;
  error?: string;
}

export interface RunnerBridge {
  getState: () => Promise<AppSnapshot>;
  pickAndAddDirectory: () => Promise<AddProjectResult>;
  addDirectory: (dirPath: string) => Promise<AddProjectResult>;
  removeProject: (projectId: string) => Promise<void>;
  refreshProject: (projectId: string) => Promise<ProjectView | null>;
  refreshAll: () => Promise<ProjectView[]>;
  updateProjectConfig: (
    projectId: string,
    patch: Partial<Pick<ProjectConfig, 'name' | 'workDir' | 'selectedScript' | 'customCommand'>>,
  ) => Promise<ProjectView | null>;
  runAction: (
    projectId: string,
    action: ProjectActionType,
    scriptOverride?: string,
  ) => Promise<ActionResult>;
  getLogs: (projectId: string) => Promise<ProjectLogEntry[]>;
  clearLogs: (projectId: string) => Promise<void>;
  openInExplorer: (projectId: string) => Promise<void>;
  openInTerminal: (projectId: string) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  resetWindowBounds: () => Promise<void>;
  hideWindow: () => Promise<void>;
  getPathForFile: (file: File) => string;
  onStateChanged: (cb: (projects: ProjectView[]) => void) => () => void;
  onProjectLog: (cb: (payload: { projectId: string; entry: ProjectLogEntry }) => void) => () => void;
  onSettingsChanged: (cb: (settings: AppSettings) => void) => () => void;
  onShortcutStatusChanged: (cb: (registered: boolean) => void) => () => void;
  onNotification: (cb: (payload: { kind: 'info' | 'error'; text: string }) => void) => () => void;
}
