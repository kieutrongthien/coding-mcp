interface FailureWindow {
  count: number;
  startedAt: number;
}

const PRUNE_THRESHOLD = 10_000;
const HARD_LIMIT = 100_000;

/**
 * Counts failed attempts per key (typically a client address) in a fixed window and reports
 * when a key has used up its allowance. Only failures count, so well-behaved clients are never
 * slowed down; the limit exists to make guessing API keys impractical.
 */
export class FailureRateLimiter {
  private readonly windows = new Map<string, FailureWindow>();
  private lastPrunedAt = 0;

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now
  ) {}

  get size(): number {
    return this.windows.size;
  }

  isBlocked(key: string): boolean {
    const window = this.activeWindow(key);
    return window !== undefined && window.count >= this.maxFailures;
  }

  retryAfterSeconds(key: string): number {
    const window = this.activeWindow(key);
    if (!window) {
      return 0;
    }

    return Math.max(1, Math.ceil((window.startedAt + this.windowMs - this.now()) / 1000));
  }

  recordFailure(key: string): void {
    const current = this.activeWindow(key);
    if (current) {
      current.count += 1;
      return;
    }

    this.makeRoom();
    this.windows.set(key, { count: 1, startedAt: this.now() });
  }

  private activeWindow(key: string): FailureWindow | undefined {
    const window = this.windows.get(key);
    if (!window) {
      return undefined;
    }

    if (this.now() - window.startedAt >= this.windowMs) {
      this.windows.delete(key);
      return undefined;
    }

    return window;
  }

  private makeRoom(): void {
    const now = this.now();
    if (this.windows.size > PRUNE_THRESHOLD && now - this.lastPrunedAt >= this.windowMs) {
      this.lastPrunedAt = now;
      for (const [key, window] of this.windows) {
        if (now - window.startedAt >= this.windowMs) {
          this.windows.delete(key);
        }
      }
    }

    // Hard cap against a flood of distinct addresses: drop the oldest entries.
    while (this.windows.size >= HARD_LIMIT) {
      const oldest = this.windows.keys().next();
      if (oldest.done) {
        break;
      }
      this.windows.delete(oldest.value);
    }
  }
}
