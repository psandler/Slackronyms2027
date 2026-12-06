export type Cancel = () => void;

/** Clock and timers, injected so tests can control time. */
export interface Scheduler {
  now(): number;
  schedule(delayMs: number, task: () => void): Cancel;
}

export const realScheduler: Scheduler = {
  now: () => Date.now(),
  schedule(delayMs, task) {
    const handle = setTimeout(task, delayMs);
    return () => clearTimeout(handle);
  },
};
