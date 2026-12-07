import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type {
  ProjectLogEntry,
  ProjectRuntimeState,
  ProjectTaskKind,
} from '../shared/types';
import { getChildProcessEnv } from './shellEnv';

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const MAX_LOGS_PER_PROJECT = 500;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, '');
}

export function createIdleRuntimeState(): ProjectRuntimeState {
  return {
    status: 'idle',
    activeTask: null,
    activeCommand: null,
    pid: null,
    lastExitCode: null,
    lastError: null,
    startedAt: null,
  };
}

interface ManagedProcess {
  child: ChildProcess;
  task: ProjectTaskKind;
  commandLabel: string;
  stopping: boolean;
  exitPromise: Promise<number | null>;
}

export interface ProcessManagerEvents {
  stateChange: (projectId: string, state: ProjectRuntimeState) => void;
  log: (projectId: string, entry: ProjectLogEntry) => void;
  taskFinished: (projectId: string, task: ProjectTaskKind, code: number | null) => void;
}

export class ProcessManager extends EventEmitter {
  private readonly states = new Map<string, ProjectRuntimeState>();
  private readonly processes = new Map<string, ManagedProcess>();
  private readonly logs = new Map<string, ProjectLogEntry[]>();
  private logSeq = 1;

  getState(projectId: string): ProjectRuntimeState {
    const state = this.states.get(projectId);
    return state ? { ...state } : createIdleRuntimeState();
  }

  getLogs(projectId: string): ProjectLogEntry[] {
    return (this.logs.get(projectId) ?? []).map((entry) => ({ ...entry }));
  }

  clearLogs(projectId: string): void {
    this.logs.set(projectId, []);
  }

  isRunning(projectId: string): boolean {
    return this.processes.has(projectId);
  }

  private appendLog(
    projectId: string,
    stream: ProjectLogEntry['stream'],
    rawText: string,
  ): void {
    const cleaned = stripAnsi(rawText).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = cleaned.split('\n');
    const bucket = this.logs.get(projectId) ?? [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (i === lines.length - 1 && line === '') {
        continue;
      }
      const entry: ProjectLogEntry = {
        id: this.logSeq++,
        timestamp: Date.now(),
        stream,
        text: line,
      };
      bucket.push(entry);
      if (bucket.length > MAX_LOGS_PER_PROJECT) {
        bucket.splice(0, bucket.length - MAX_LOGS_PER_PROJECT);
      }
      this.emit('log', projectId, entry);
    }

    this.logs.set(projectId, bucket);
  }

  private setState(projectId: string, state: ProjectRuntimeState): void {
    this.states.set(projectId, state);
    this.emit('stateChange', projectId, { ...state });
  }

  runCommand(options: {
    projectId: string;
    cwd: string;
    commandLine: string;
    task: ProjectTaskKind;
    logPrefix?: string;
  }): { ok: boolean; error?: string } {
    const { projectId, cwd, commandLine, task, logPrefix = '' } = options;
    if (this.processes.has(projectId)) {
      return {
        ok: false,
        error: '当前项目已有任务正在运行，请先停止后再执行。',
      };
    }

    const statusMap: Record<ProjectTaskKind, ProjectRuntimeState['status']> = {
      pull: 'pulling',
      install: 'installing',
      run: 'running',
    };

    const displayCommand = `${logPrefix}${commandLine}`;
    this.appendLog(projectId, 'system', `> ${displayCommand}`);

    let child: ChildProcess;
    try {
      child = spawn(commandLine, {
        cwd,
        shell: true,
        detached: process.platform !== 'win32',
        windowsHide: true,
        env: getChildProcessEnv({
          FORCE_COLOR: '0',
          NO_COLOR: '1',
        }),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.appendLog(projectId, 'stderr', `启动进程失败: ${message}`);
      this.setState(projectId, {
        ...createIdleRuntimeState(),
        status: 'error',
        lastError: message,
      });
      return { ok: false, error: message };
    }

    let resolveExit!: (code: number | null) => void;
    const exitPromise = new Promise<number | null>((resolve) => {
      resolveExit = resolve;
    });

    const managed: ManagedProcess = {
      child,
      task,
      commandLabel: displayCommand,
      stopping: false,
      exitPromise,
    };

    this.processes.set(projectId, managed);
    this.setState(projectId, {
      status: statusMap[task],
      activeTask: task,
      activeCommand: displayCommand,
      pid: child.pid ?? null,
      lastExitCode: null,
      lastError: null,
      startedAt: Date.now(),
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      this.appendLog(projectId, 'stdout', chunk.toString('utf-8'));
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      this.appendLog(projectId, 'stderr', chunk.toString('utf-8'));
    });

    child.on('error', (err) => {
      const message = err.message || String(err);
      this.appendLog(projectId, 'stderr', `进程错误: ${message}`);
      if (this.processes.get(projectId) === managed) {
        this.processes.delete(projectId);
        this.setState(projectId, {
          ...createIdleRuntimeState(),
          status: 'error',
          lastError: message,
        });
      }
      resolveExit(null);
    });

    child.on('close', (code, signal) => {
      const wasStopping = managed.stopping;
      if (this.processes.get(projectId) === managed) {
        this.processes.delete(projectId);
      }

      if (wasStopping) {
        this.appendLog(projectId, 'system', '任务已停止。');
        this.setState(projectId, {
          ...createIdleRuntimeState(),
          status: 'idle',
          lastExitCode: code,
        });
      } else if (code === 0) {
        this.appendLog(projectId, 'system', `执行完成 (exit 0)。`);
        this.setState(projectId, {
          ...createIdleRuntimeState(),
          status: 'idle',
          lastExitCode: 0,
        });
      } else {
        const reason = signal ? `信号 ${signal}` : `退出码 ${code ?? 'unknown'}`;
        this.appendLog(projectId, 'stderr', `执行异常结束 (${reason})。`);
        this.setState(projectId, {
          ...createIdleRuntimeState(),
          status: 'error',
          lastExitCode: code,
          lastError: `执行失败 (${reason})`,
        });
      }

      resolveExit(code);
      this.emit('taskFinished', projectId, task, code);
    });

    return { ok: true };
  }

  async stopProject(projectId: string): Promise<void> {
    const managed = this.processes.get(projectId);
    if (!managed) {
      return;
    }

    managed.stopping = true;
    const current = this.getState(projectId);
    this.setState(projectId, {
      ...current,
      status: 'stopping',
    });
    this.appendLog(projectId, 'system', '正在停止进程...');

    const pid = managed.child.pid;
    if (pid) {
      await killProcessTree(pid);
    } else {
      managed.child.kill();
    }

    await Promise.race([
      managed.exitPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 4000)),
    ]);

    if (this.processes.get(projectId) === managed) {
      this.processes.delete(projectId);
      this.setState(projectId, createIdleRuntimeState());
    }
  }

  async stopAll(): Promise<void> {
    const ids = Array.from(this.processes.keys());
    await Promise.all(ids.map((id) => this.stopProject(id)));
  }

  removeProjectState(projectId: string): void {
    this.states.delete(projectId);
    this.logs.delete(projectId);
  }
}

export async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // Process may have already exited.
        }
        resolve();
      });
      killer.on('close', () => resolve());
    });
    return;
  }

  // On macOS / Linux, spawned commands run in their own process group (detached: true),
  // so sending signals to -pid terminates the shell and all descendant pnpm/node processes.
  const sendSignal = (signal: NodeJS.Signals): boolean => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      try {
        process.kill(pid, signal);
        return true;
      } catch {
        return false;
      }
    }
  };

  if (!sendSignal('SIGTERM')) {
    return;
  }

  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    try {
      process.kill(-pid, 0);
    } catch {
      return;
    }
  }

  sendSignal('SIGKILL');
}
