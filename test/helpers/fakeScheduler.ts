import type { Cancel, Scheduler } from '../../src/game/scheduler.js';

interface Task {
  at: number;
  seq: number;
  run: () => void;
  cancelled: boolean;
}

/** Manual clock: time only moves when a test calls advance() or runAll(). */
export class FakeScheduler implements Scheduler {
  private time = 0;
  private seq = 0;
  private tasks: Task[] = [];

  now(): number {
    return this.time;
  }

  schedule(delayMs: number, run: () => void): Cancel {
    const task: Task = { at: this.time + Math.max(0, delayMs), seq: this.seq++, run, cancelled: false };
    this.tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  }

  get pending(): number {
    return this.tasks.filter((t) => !t.cancelled).length;
  }

  /** Moves time forward, running every task that falls due, in order. */
  advance(ms: number): void {
    const target = this.time + ms;
    for (let task = this.nextDue(target); task; task = this.nextDue(target)) {
      this.time = task.at;
      task.run();
    }
    this.time = target;
  }

  /** Runs tasks until none are left (with a safety cap). */
  runAll(maxTasks = 10_000): void {
    for (let i = 0; i < maxTasks; i++) {
      const task = this.nextDue(Number.POSITIVE_INFINITY);
      if (!task) return;
      this.time = task.at;
      task.run();
    }
    throw new Error('FakeScheduler.runAll: too many tasks (infinite loop?)');
  }

  private nextDue(limit: number): Task | undefined {
    this.tasks = this.tasks.filter((t) => !t.cancelled);
    const due = this.tasks.filter((t) => t.at <= limit).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
    if (due) this.tasks.splice(this.tasks.indexOf(due), 1);
    return due;
  }
}
