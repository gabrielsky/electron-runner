import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProjectGitInfo, ProjectPackageTarget } from '../shared/types';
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
  packageTargets: ProjectPackageTarget[];
  recommendedWorkDir: string;
}

const PREFERRED_SCRIPTS = ['dev', 'start', 'serve', 'preview', 'watch', 'build'];

const IGNORED_SUBDIRS = new Set([
  'node_modules',
  'dist',
  'dist-electron',
  'build',
  'target',
  'out',
  'release',
  'coverage',
  '__pycache__',
  'vendor',
]);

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

function scorePackageTarget(target: ProjectPackageTarget): number {
  for (let i = 0; i < PREFERRED_SCRIPTS.length; i += 1) {
    if (Object.prototype.hasOwnProperty.call(target.scripts, PREFERRED_SCRIPTS[i])) {
      return i;
    }
  }
  return Object.keys(target.scripts).length > 0
    ? PREFERRED_SCRIPTS.length
    : PREFERRED_SCRIPTS.length + 1;
}

export function pickRecommendedTarget(
  targets: ProjectPackageTarget[],
): ProjectPackageTarget | null {
  if (targets.length === 0) {
    return null;
  }

  let best = targets[0];
  let bestScore = scorePackageTarget(best);

  for (let i = 1; i < targets.length; i += 1) {
    const candidate = targets[i];
    const score = scorePackageTarget(candidate);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    } else if (score === bestScore) {
      if (candidate.workDir === '' && best.workDir !== '') {
        best = candidate;
      } else if (
        candidate.workDir !== '' &&
        best.workDir !== '' &&
        candidate.workDir.localeCompare(best.workDir) < 0
      ) {
        best = candidate;
      }
    }
  }

  return best;
}

function readPackageTarget(dirPath: string, workDir: string): ProjectPackageTarget | null {
  const pkgPath = path.join(dirPath, 'package.json');
  try {
    if (!fs.existsSync(pkgPath) || !fs.statSync(pkgPath).isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  let scripts: Record<string, string> = {};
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

  return {
    workDir,
    scripts,
    recommendedScript: pickDefaultScript(scripts),
  };
}

export function scanPackageTargets(rootPath: string): ProjectPackageTarget[] {
  const candidates: ProjectPackageTarget[] = [];

  const rootTarget = readPackageTarget(rootPath, '');
  if (rootTarget) {
    candidates.push(rootTarget);
  }

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(rootPath, { withFileTypes: true });
  } catch {
    entries = [];
  }

  const subTargets: ProjectPackageTarget[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_SUBDIRS.has(entry.name)) {
      continue;
    }

    const fullPath = path.join(rootPath, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(fullPath).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) {
      continue;
    }

    const target = readPackageTarget(fullPath, entry.name);
    if (target) {
      subTargets.push(target);
    }
  }

  subTargets.sort((a, b) => a.workDir.localeCompare(b.workDir));
  candidates.push(...subTargets);

  const withScripts = candidates.filter((t) => Object.keys(t.scripts).length > 0);
  return withScripts.length > 0 ? withScripts : candidates;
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
      packageTargets: [],
      recommendedWorkDir: '',
    };
  }

  const packageTargets = scanPackageTargets(resolvedPath);
  const recommendedTarget = pickRecommendedTarget(packageTargets);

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
    hasPackageJson: packageTargets.length > 0,
    scripts: recommendedTarget?.scripts ?? {},
    recommendedScript: recommendedTarget?.recommendedScript ?? '',
    packageTargets,
    recommendedWorkDir: recommendedTarget?.workDir ?? '',
  };
}
