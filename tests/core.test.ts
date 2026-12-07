import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../electron/store';
import { inspectProjectDirectory, pickDefaultScript } from '../electron/projectInspector';
import { ProcessManager, stripAnsi } from '../electron/processManager';
import { extractMarkedPath } from '../electron/shellEnv';
import { encodeRgbaToPng } from '../electron/trayIcon';
import {
  buildAcceleratorFromKeyboardEvent,
  DEFAULT_TOGGLE_SHORTCUT,
  formatShortcutForDisplay,
} from '../shared/shortcut';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ConfigStore', () => {
  it('persists projects and settings across reloads', () => {
    const root = createTempDir('runner-store-');
    const file = path.join(root, 'config.json');

    const store1 = new ConfigStore(file);
    store1.addProject({
      id: 'p1',
      name: 'demo-app',
      path: path.join(root, 'demo-app'),
      workDir: 'frontend',
      selectedScript: 'dev',
      customCommand: '',
      addedAt: 1000,
    });
    store1.updateSettings({ locked: true, pinMode: 'topmost', opacity: 0.85 });

    const store2 = new ConfigStore(file);
    expect(store2.getProjects()).toHaveLength(1);
    expect(store2.getProjectById('p1')?.workDir).toBe('frontend');
    expect(store2.getProjectByPath(path.join(root, 'demo-app'))?.id).toBe('p1');
    expect(new ConfigStore(file, 'win32').getProjectByPath(path.join(root, 'DEMO-APP'))?.id).toBe(
      'p1',
    );
    expect(store2.getSettings()).toMatchObject({
      locked: true,
      pinMode: 'topmost',
      opacity: 0.85,
    });

    store2.updateProject('p1', { customCommand: 'pnpm run dev --port 4000', workDir: '../bad' });
    expect(store2.getProjectById('p1')?.customCommand).toBe('pnpm run dev --port 4000');
    expect(store2.getProjectById('p1')?.workDir).toBe('');

    expect(store2.removeProject('p1')).toBe(true);
    expect(store2.getProjects()).toHaveLength(0);
  });

  it('uses menubar default on macOS and desktop default on Windows, migrating legacy macOS v1 configs', () => {
    const root = createTempDir('runner-store-platform-');
    const macFresh = new ConfigStore(path.join(root, 'mac.json'), 'darwin');
    expect(macFresh.getSettings().pinMode).toBe('menubar');
    expect(macFresh.getSettings().toggleShortcut).toBe(DEFAULT_TOGGLE_SHORTCUT);

    const winFresh = new ConfigStore(path.join(root, 'win.json'), 'win32');
    expect(winFresh.getSettings().pinMode).toBe('desktop');

    // Legacy v1 config on macOS with pinMode: 'desktop' migrates once to 'menubar'.
    const legacyFile = path.join(root, 'legacy-mac.json');
    fs.writeFileSync(
      legacyFile,
      JSON.stringify({
        projects: [],
        settings: { pinMode: 'desktop', locked: false, opacity: 0.9, autoStart: false, bounds: null },
      }),
      'utf-8',
    );
    const migrated = new ConfigStore(legacyFile, 'darwin');
    expect(migrated.getSettings().pinMode).toBe('menubar');

    // Explicit v2 user preference back to 'desktop' is respected on reload.
    migrated.updateSettings({ pinMode: 'desktop', toggleShortcut: 'Alt+Space' });
    const reloaded = new ConfigStore(legacyFile, 'darwin');
    expect(reloaded.getSettings().pinMode).toBe('desktop');
    expect(reloaded.getSettings().toggleShortcut).toBe('Alt+Space');
  });
});

describe('inspectProjectDirectory', () => {
  it('picks preferred scripts in priority order', () => {
    expect(pickDefaultScript({ lint: 'eslint', start: 'node .', dev: 'vite' })).toBe('dev');
    expect(pickDefaultScript({ build: 'tsc', start: 'node .' })).toBe('start');
    expect(pickDefaultScript({ custom: 'echo hi' })).toBe('custom');
    expect(pickDefaultScript({})).toBe('');
  });

  it('inspects a real git repository with package.json scripts', async () => {
    const repoDir = createTempDir('runner-git-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'sample-repo',
        scripts: { dev: 'vite', build: 'vite build' },
      }),
      'utf-8',
    );

    const inspected = await inspectProjectDirectory(repoDir);
    expect(inspected.exists).toBe(true);
    expect(inspected.git.isGitRepo).toBe(true);
    expect(inspected.git.hasChanges).toBe(true);
    expect(inspected.hasPackageJson).toBe(true);
    expect(inspected.scripts).toEqual({ dev: 'vite', build: 'vite build' });
    expect(inspected.recommendedScript).toBe('dev');
  });

  it('flags non-git directory properly', async () => {
    const plainDir = createTempDir('runner-plain-');
    const inspected = await inspectProjectDirectory(plainDir);
    expect(inspected.exists).toBe(true);
    expect(inspected.git.isGitRepo).toBe(false);
  });

  it('scans level-1 frontend subdirectories, ignores noise folders, and picks highest-priority target', async () => {
    const repoDir = createTempDir('runner-nested-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });

    // Root package.json has only a utility script; frontend/ has dev; admin/ has serve; ignored dirs have dev.
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'root-tools', scripts: { prepare: 'husky' } }),
      'utf-8',
    );
    fs.mkdirSync(path.join(repoDir, 'frontend'));
    fs.writeFileSync(
      path.join(repoDir, 'frontend', 'package.json'),
      JSON.stringify({ name: 'web-ui', scripts: { dev: 'vite', build: 'vite build' } }),
      'utf-8',
    );
    fs.mkdirSync(path.join(repoDir, 'admin'));
    fs.writeFileSync(
      path.join(repoDir, 'admin', 'package.json'),
      JSON.stringify({ name: 'admin-ui', scripts: { serve: 'vue-cli-service serve' } }),
      'utf-8',
    );
    fs.mkdirSync(path.join(repoDir, 'empty-pkg'));
    fs.writeFileSync(
      path.join(repoDir, 'empty-pkg', 'package.json'),
      JSON.stringify({ name: 'no-scripts' }),
      'utf-8',
    );
    fs.mkdirSync(path.join(repoDir, 'node_modules'));
    fs.writeFileSync(
      path.join(repoDir, 'node_modules', 'package.json'),
      JSON.stringify({ scripts: { dev: 'should-be-ignored' } }),
      'utf-8',
    );
    fs.mkdirSync(path.join(repoDir, '.hidden-ui'));
    fs.writeFileSync(
      path.join(repoDir, '.hidden-ui', 'package.json'),
      JSON.stringify({ scripts: { dev: 'should-be-ignored' } }),
      'utf-8',
    );

    const inspected = await inspectProjectDirectory(repoDir);
    expect(inspected.git.isGitRepo).toBe(true);
    expect(inspected.recommendedWorkDir).toBe('frontend');
    expect(inspected.recommendedScript).toBe('dev');
    expect(inspected.packageTargets.map((t) => t.workDir)).toEqual(['', 'admin', 'frontend']);
  });

  it('falls back to script-less package.json subdirs when no target defines scripts', async () => {
    const repoDir = createTempDir('runner-fallback-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    fs.mkdirSync(path.join(repoDir, 'frontend'));
    fs.writeFileSync(
      path.join(repoDir, 'frontend', 'package.json'),
      JSON.stringify({ name: 'frontend-only-deps' }),
      'utf-8',
    );

    const inspected = await inspectProjectDirectory(repoDir);
    expect(inspected.hasPackageJson).toBe(true);
    expect(inspected.recommendedWorkDir).toBe('frontend');
    expect(inspected.packageTargets.map((t) => t.workDir)).toEqual(['frontend']);
  });
});

describe('ProcessManager', () => {
  it('strips ANSI sequences from output', () => {
    expect(stripAnsi('\u001b[32mready\u001b[0m in 120ms')).toBe('ready in 120ms');
  });

  it('runs a process, streams logs, blocks concurrent runs, and stops cleanly', async () => {
    const cwd = createTempDir('runner-proc-');
    const manager = new ProcessManager();

    const startRes = manager.runCommand({
      projectId: 'proj-1',
      cwd,
      commandLine: 'node -e "console.log(\'BOOT_OK\'); setInterval(() => {}, 10000);"',
      task: 'run',
    });

    expect(startRes.ok).toBe(true);
    expect(manager.getState('proj-1').status).toBe('running');

    // Second concurrent command on the same project should be rejected cleanly.
    const dupRes = manager.runCommand({
      projectId: 'proj-1',
      cwd,
      commandLine: 'node -v',
      task: 'pull',
    });
    expect(dupRes.ok).toBe(false);

    // Wait briefly for stdout to flush.
    await new Promise<void>((resolve) => {
      const check = () => {
        if (manager.getLogs('proj-1').some((l) => l.text.includes('BOOT_OK'))) {
          resolve();
        } else {
          setTimeout(check, 50);
        }
      };
      check();
    });

    await manager.stopProject('proj-1');
    expect(manager.isRunning('proj-1')).toBe(false);
    expect(manager.getState('proj-1').status).toBe('idle');
  }, 15000);
});

describe('cross-platform utilities', () => {
  it('extracts shell PATH cleanly even with shell startup banner noise', () => {
    const raw = 'Welcome to zsh\n__RUNNER_PATH_START__/opt/homebrew/bin:/usr/local/bin__RUNNER_PATH_END__\n';
    expect(extractMarkedPath(raw)).toBe('/opt/homebrew/bin:/usr/local/bin');
    expect(extractMarkedPath('no markers here')).toBeNull();
  });

  it('encodes valid PNG buffers for tray/menu-bar icons', () => {
    const rgba = Buffer.alloc(16 * 16 * 4, 255);
    const png = encodeRgbaToPng(16, 16, rgba);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.includes(Buffer.from('IHDR', 'ascii'))).toBe(true);
    expect(png.includes(Buffer.from('IDAT', 'ascii'))).toBe(true);
    expect(png.includes(Buffer.from('IEND', 'ascii'))).toBe(true);
  });

  it('builds and formats global shortcut accelerators across platforms', () => {
    // On macOS, Option+G yields '©' in event.key, so key resolution must rely on event.code.
    expect(
      buildAcceleratorFromKeyboardEvent(
        { key: '©', code: 'KeyG', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false },
        'darwin',
      ),
    ).toBe('CommandOrControl+Alt+G');

    expect(
      buildAcceleratorFromKeyboardEvent(
        { key: ' ', code: 'Space', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false },
        'darwin',
      ),
    ).toBe('Alt+Space');

    // Bare non-function keys without modifiers are rejected.
    expect(
      buildAcceleratorFromKeyboardEvent(
        { key: 'g', code: 'KeyG', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        'darwin',
      ),
    ).toBeNull();

    expect(formatShortcutForDisplay('CommandOrControl+Alt+G', 'darwin')).toBe('⌘⌥G');
    expect(formatShortcutForDisplay('CommandOrControl+Alt+G', 'win32')).toBe('Ctrl+Alt+G');
    expect(formatShortcutForDisplay('', 'darwin')).toBe('未启用');
  });
});
