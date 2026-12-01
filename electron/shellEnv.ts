import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let cachedShellPath: string | null = null;

export function extractMarkedPath(rawOutput: string): string | null {
  const startMarker = '__RUNNER_PATH_START__';
  const endMarker = '__RUNNER_PATH_END__';
  const startIdx = rawOutput.indexOf(startMarker);
  const endIdx = rawOutput.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx + startMarker.length) {
    return null;
  }
  const value = rawOutput.slice(startIdx + startMarker.length, endIdx).trim();
  return value || null;
}

function getCommonUnixPaths(): string[] {
  const home = os.homedir();
  const candidates = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(home, 'Library', 'pnpm'),
    path.join(home, '.local', 'share', 'pnpm'),
    path.join(home, '.pnpm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.local', 'share', 'mise', 'shims'),
    path.join(home, '.fnm', 'current', 'bin'),
    path.join(home, '.local', 'bin'),
  ];
  return candidates.filter((dir) => fs.existsSync(dir));
}

function mergePaths(primary: string, extras: string[]): string {
  const sep = path.delimiter;
  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of [...primary.split(sep), ...extras]) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }

  return result.join(sep);
}

/**
 * On macOS/Linux, GUI apps launched from Finder/Dock/Login Items do not inherit
 * the user's interactive shell PATH (Homebrew, pnpm, nvm, volta, etc.).
 * Resolve it once and cache it for git/pnpm child processes.
 */
export function resolveShellPath(): string {
  if (process.platform === 'win32') {
    return process.env.PATH ?? '';
  }

  if (cachedShellPath !== null) {
    return cachedShellPath;
  }

  const basePath = process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin';
  let loginPath = '';

  try {
    const userShell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    const output = execFileSync(
      userShell,
      ['-ilc', 'printf "__RUNNER_PATH_START__%s__RUNNER_PATH_END__" "$PATH"'],
      {
        encoding: 'utf-8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    loginPath = extractMarkedPath(output) ?? '';
  } catch {
    loginPath = '';
  }

  cachedShellPath = mergePaths(loginPath || basePath, [
    ...basePath.split(path.delimiter),
    ...getCommonUnixPaths(),
  ]);
  return cachedShellPath;
}

export function getChildProcessEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...extra,
  };
  if (process.platform !== 'win32') {
    env.PATH = resolveShellPath();
  }
  return env;
}
