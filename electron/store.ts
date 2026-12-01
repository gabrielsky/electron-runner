import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, ProjectConfig } from '../shared/types';

export interface PersistedData {
  projects: ProjectConfig[];
  settings: AppSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  pinMode: 'desktop',
  locked: false,
  opacity: 0.94,
  autoStart: false,
  bounds: null,
};

export class ConfigStore {
  private readonly filePath: string;
  private data: PersistedData;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): PersistedData {
    try {
      if (!fs.existsSync(this.filePath)) {
        return {
          projects: [],
          settings: { ...DEFAULT_SETTINGS },
        };
      }
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedData>;
      const projects = Array.isArray(parsed.projects)
        ? parsed.projects.map((p) => ({
            id: String(p.id),
            name: String(p.name),
            path: String(p.path),
            selectedScript: typeof p.selectedScript === 'string' ? p.selectedScript : '',
            customCommand: typeof p.customCommand === 'string' ? p.customCommand : '',
            addedAt: typeof p.addedAt === 'number' ? p.addedAt : Date.now(),
          }))
        : [];

      const rawSettings: Partial<AppSettings> = parsed.settings ?? {};
      const settings: AppSettings = {
        pinMode: rawSettings.pinMode === 'topmost' ? 'topmost' : 'desktop',
        locked: Boolean(rawSettings.locked),
        opacity:
          typeof rawSettings.opacity === 'number' &&
          rawSettings.opacity >= 0.5 &&
          rawSettings.opacity <= 1
            ? rawSettings.opacity
            : DEFAULT_SETTINGS.opacity,
        autoStart: Boolean(rawSettings.autoStart),
        bounds:
          rawSettings.bounds &&
          typeof rawSettings.bounds.x === 'number' &&
          typeof rawSettings.bounds.y === 'number' &&
          typeof rawSettings.bounds.width === 'number' &&
          typeof rawSettings.bounds.height === 'number'
            ? rawSettings.bounds
            : null,
      };

      return { projects, settings };
    } catch {
      return {
        projects: [],
        settings: { ...DEFAULT_SETTINGS },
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
      process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
    const target = normalize(dirPath);
    const found = this.data.projects.find((p) => normalize(p.path) === target);
    return found ? { ...found } : undefined;
  }

  addProject(project: ProjectConfig): void {
    this.data.projects.push({ ...project });
    this.save();
  }

  updateProject(
    id: string,
    patch: Partial<Pick<ProjectConfig, 'name' | 'selectedScript' | 'customCommand'>>,
  ): ProjectConfig | null {
    const target = this.data.projects.find((p) => p.id === id);
    if (!target) {
      return null;
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      target.name = patch.name.trim();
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
    if (patch.pinMode === 'desktop' || patch.pinMode === 'topmost') {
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
    if (patch.bounds !== undefined) {
      current.bounds = patch.bounds ? { ...patch.bounds } : null;
    }
    this.save();
    return this.getSettings();
  }
}
