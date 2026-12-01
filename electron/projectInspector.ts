import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProjectGitInfo } from '../shared/types';
import { getChildProcessEnv } from './shellEnv';

const execFileAsync = promisify(execFile);

export interface InspectedDirectory {
  exists: boolean;
  resolvedPath: string;
  defaultName: string;
  git: ProjectGitInfo;
  hasPackageJson: boolean;
  scripts: Record<string, string>;
  recommendedScript: string;
}

const PREFERRED_SCRIPTS = ['dev', 'start', 'serve', 'preview', 'watch', 'build'];

export function pickDefaultScript(scripts: Record<string, string>): string {
  const keys = Object.keys(scripts);
  if (keys.length === 0) {
    return '';
  }
  for (const preferred of PREFERRED_SCRIPTS) {
    if (Object.prototype.hasOwnProperty.call(scripts, preferred)) {
      return preferred;
    }
  }
  return keys[0];
}

async function runGitQuery(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: 5000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      env: getChildProcessEnv(),
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function inspectProjectDirectory(dirPath: string): Promise<InspectedDirectory> {
  const resolvedPath = path.resolve(dirPath);
  const defaultName = path.basename(resolvedPath) || resolvedPath;

  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
    return {
      exists: false,
      resolvedPath,
      defaultName,
      git: {
        isGitRepo: false,
        branch: null,
        hasChanges: false,
        lastCommit: null,
      },
      hasPackageJson: false,
      scripts: {},
      recommendedScript: '',
    };
  }

  let hasPackageJson = false;
  let scripts: Record<string, string> = {};
  const pkgPath = path.join(resolvedPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    hasPackageJson = true;
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
        scripts?: Record<string, unknown>;
      };
      if (parsed.scripts && typeof parsed.scripts === 'object') {
        const cleaned: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed.scripts)) {
          if (typeof value === 'string') {
            cleaned[key] = value;
          }
        }
        scripts = cleaned;
      }
    } catch {
      scripts = {};
    }
  }

  const hasDotGit = fs.existsSync(path.join(resolvedPath, '.git'));
  const insideWorkTree = hasDotGit
    ? 'true'
    : await runGitQuery(resolvedPath, ['rev-parse', '--is-inside-work-tree']);
  const isGitRepo = insideWorkTree === 'true';

  let branch: string | null = null;
  let hasChanges = false;
  let lastCommit: string | null = null;

  if (isGitRepo) {
    const [branchOut, statusOut, commitOut] = await Promise.all([
      runGitQuery(resolvedPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      runGitQuery(resolvedPath, ['status', '--porcelain']),
      runGitQuery(resolvedPath, ['log', '-1', '--pretty=format:%h %s']),
    ]);
    branch = branchOut || null;
    hasChanges = Boolean(statusOut && statusOut.length > 0);
    lastCommit = commitOut || null;
  }

  return {
    exists: true,
    resolvedPath,
    defaultName,
    git: {
      isGitRepo,
      branch,
      hasChanges,
      lastCommit,
    },
    hasPackageJson,
    scripts,
    recommendedScript: pickDefaultScript(scripts),
  };
}
