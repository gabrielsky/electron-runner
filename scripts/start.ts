import { spawn } from 'node:child_process';

const electronEnv = { ...process.env };
delete electronEnv.ELECTRON_RUN_AS_NODE;

const child = spawn('pnpm exec electron .', {
  shell: true,
  stdio: 'inherit',
  env: electronEnv,
});

child.on('close', (code) => {
  process.exit(code ?? 0);
});
