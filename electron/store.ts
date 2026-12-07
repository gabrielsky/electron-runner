import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, PinMode, ProjectConfig } from '../shared/types';
import { DEFAULT_TOGGLE_SHORTCUT } from '../shared/shortcut';

export const CURRENT_SCHEMA_VERSION = 2;

export interface PersistedData {
  schemaVersion?: number;
  projects: ProjectConfig[];
  settings: AppSettings;
}

export function getDefaultPinMode(platform: string = process.platform): PinMode {
  return platform === 'darwin' ? 'menubar' : 'desktop';
}

export function createDefaultSettings(platform: string = process.platform): AppSettings {
  return {
    pinMode: getDefaultPinMode(platform),
    locked: false,
    opacity: 0.94,
    autoStart: false,
    toggleShortcut: DEFAULT_TOGGLE_SHORTCUT,
    bounds: null,
  };
}

export const DEFAULT_SETTINGS: AppSettings = createDefaultSettings();

function parsePinMode(value: unknown, fallback: PinMode): PinMode {
  if (value === 'menubar' || value === 'topmost' || value === 'desktop') {
    return value;
  }
  return fallback;
}

export function normalizeWorkDir(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned === '.') return '';
  if (cleaned.includes('..') || cleaned.includes('/')) return '';
  return cleaned;
}

export class ConfigStore {
  private readonly filePath: string;
  private readonly platform: string;
  private data: PersistedData;

  constructor(filePath: string, platform: string = process.platform) {
    this.filePath = filePath;
    this.platform = platform;
    this.data = this.load();
  }

  private load(): PersistedData {
    const defaults = createDefaultSettings(this.platform);
    try {
      if (!fs.existsSync(this.filePath)) {
        return {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          projects: [],
          settings: defaults,
        };
      }
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedData>;
      const projects = Array.isArray(parsed.projects)
        ? parsed.projects.map((p) => ({
            id: String(p.id),
            name: String(p.name),
            path: String(p.path),
            workDir: normalizeWorkDir(p.workDir),
            selectedScript: typeof p.selectedScript === 'string' ? p.selectedScript : '',
            customCommand: typeof p.customCommand === 'string' ? p.customCommand : '',
            addedAt: typeof p.addedAt === 'number' ? p.addedAt : Date.now(),
          }))
        : [];

      const rawSettings: Partial<AppSettings> = parsed.settings ?? {};
      const parsedVersion = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1;
      let pinMode = parsePinMode(rawSettings.pinMode, defaults.pinMode);
      let migrated = false;

      // Migrate legacy macOS v1 configs from desktop-pinned mode to menubar popover mode once.
      if (parsedVersion < CURRENT_SCHEMA_VERSION && this.platform === 'darwin' && pinMode === 'desktop') {
        pinMode = 'menubar';
        migrated = true;
      }

      const settings: AppSettings = {
        pinMode,
        locked: Boolean(rawSettings.locked),
        opacity:
          typeof rawSettings.opacity === 'number' &&
          rawSettings.opacity >= 0.5 &&
          rawSettings.opacity <= 1
            ? rawSettings.opacity
            : defaults.opacity,
        autoStart: Boolean(rawSettings.autoStart),
        toggleShortcut:
          typeof rawSettings.toggleShortcut === 'string'
            ? rawSettings.toggleShortcut.trim()
            : defaults.toggleShortcut,
        bounds:
          rawSettings.bounds &&
          typeof rawSettings.bounds.x === 'number' &&
          typeof rawSettings.bounds.y === 'number' &&
          typeof rawSettings.bounds.width === 'number' &&
          typeof rawSettings.bounds.height === 'number'
            ? rawSettings.bounds
            : null,
      };

      const loaded: PersistedData = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        projects,
        settings,
      };

      if (migrated) {
        this.data = loaded;
        this.save();
      }

      return loaded;
    } catch {
      return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        projects: [],
        settings: defaults,
      };
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getProjects(): ProjectConfig[] {
    return this.data.projects.map((p) => ({ ...p }));
  }

  getProjectById(id: string): ProjectConfig | undefined {
    const found = this.data.projects.find((p) => p.id === id);
    return found ? { ...found } : undefined;
  }

  getProjectByPath(dirPath: string): ProjectConfig | undefined {
    const normalize = (p: string) =>
      this.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
    const target = normalize(dirPath);
    const found = this.data.projects.find((p) => normalize(p.path) === target);
    return found ? { ...found } : undefined;
  }

  addProject(project: ProjectConfig): void {
    this.data.projects.push({ ...project, workDir: normalizeWorkDir(project.workDir) });
    this.save();
  }

  updateProject(
    id: string,
    patch: Partial<Pick<ProjectConfig, 'name' | 'workDir' | 'selectedScript' | 'customCommand'>>,
  ): ProjectConfig | null {
    const target = this.data.projects.find((p) => p.id === id);
    if (!target) {
      return null;
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      target.name = patch.name.trim();
    }
    if (typeof patch.workDir === 'string') {
      target.workDir = normalizeWorkDir(patch.workDir);
    }
    if (typeof patch.selectedScript === 'string') {
      target.selectedScript = patch.selectedScript;
    }
    if (typeof patch.customCommand === 'string') {
      target.customCommand = patch.customCommand;
    }
    this.save();
    return { ...target };
  }

  removeProject(id: string): boolean {
    const prevLen = this.data.projects.length;
    this.data.projects = this.data.projects.filter((p) => p.id !== id);
    if (this.data.projects.length !== prevLen) {
      this.save();
      return true;
    }
    return false;
  }

  getSettings(): AppSettings {
    return {
      ...this.data.settings,
      bounds: this.data.settings.bounds ? { ...this.data.settings.bounds } : null,
    };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.data.settings;
    if (patch.pinMode === 'menubar' || patch.pinMode === 'topmost' || patch.pinMode === 'desktop') {
      current.pinMode = patch.pinMode;
    }
    if (typeof patch.locked === 'boolean') {
      current.locked = patch.locked;
    }
    if (typeof patch.opacity === 'number' && !Number.isNaN(patch.opacity)) {
      current.opacity = Math.min(1, Math.max(0.55, Number(patch.opacity.toFixed(2))));
    }
    if (typeof patch.autoStart === 'boolean') {
      current.autoStart = patch.autoStart;
    }
    if (typeof patch.toggleShortcut === 'string') {
      current.toggleShortcut = patch.toggleShortcut.trim();
    }
    if (patch.bounds !== undefined) {
      current.bounds = patch.bounds ? { ...patch.bounds } : null;
    }
    this.data.schemaVersion = CURRENT_SCHEMA_VERSION;
    this.save();
    return this.getSettings();
  }
}
