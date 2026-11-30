import type { RunnerBridge } from '../shared/types';

declare global {
  interface Window {
    runnerApi: RunnerBridge;
  }
}

export {};
