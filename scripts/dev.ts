import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';

const PREFERRED_PORT = Number(process.env.VITE_PORT) || 5173;

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

async function findFreePort(startPort: number, maxTries = 50): Promise<number> {
  for (let offset = 0; offset < maxTries; offset += 1) {
    const candidate = startPort + offset;
    if (await isPortAvailable(candidate)) {
      return candidate;
    }
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function waitForPort(port: number, timeoutMs = 20000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.createConnection({ port, host: '127.0.0.1' });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timed out waiting for Vite on port ${port}`));
        } else {
          setTimeout(attempt, 250);
        }
      });
    };
    attempt();
  });
}

function killTree(proc: ChildProcess | null): void {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } else {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      if (!proc.killed) proc.kill('SIGTERM');
    }
  }
}

function runCommandSync(cmd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, { shell: true, stdio: 'inherit' });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Command failed (${code}): ${cmd}`));
    });
  });
}

async function main(): Promise<void> {
  console.log('[dev] Compiling Electron main & preload...');
  await runCommandSync('pnpm run build:electron');

  const port = await findFreePort(PREFERRED_PORT);
  const devUrl = `http://127.0.0.1:${port}`;
  console.log(`[dev] Starting Vite dev server on ${devUrl}...`);

  const viteProc = spawn(
    `pnpm exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    { shell: true, detached: process.platform !== 'win32', stdio: 'inherit' },
  );

  let electronProc: ChildProcess | null = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    killTree(electronProc);
    killTree(viteProc);
    setTimeout(() => process.exit(0), 200);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  viteProc.on('close', (code) => {
    if (!cleaned && code !== 0) {
      console.error(`[dev] Vite exited unexpectedly with code ${code}`);
      cleanup();
    }
  });

  await waitForPort(port);
  console.log(`[dev] Launching Electron -> ${devUrl}`);

  const electronEnv = { ...process.env, VITE_DEV_SERVER_URL: devUrl };
  delete electronEnv.ELECTRON_RUN_AS_NODE;

  electronProc = spawn('pnpm exec electron .', {
    shell: true,
    detached: process.platform !== 'win32',
    stdio: 'inherit',
    env: electronEnv,
  });

  electronProc.on('close', () => {
    cleanup();
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
