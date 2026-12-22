import { describe, expect, it } from "vitest";
import { FailureRateLimiter } from "../../src/core/failure-rate-limiter.js";

function makeLimiter(maxFailures = 3, windowMs = 1000) {
  let now = 0;
  const limiter = new FailureRateLimiter(maxFailures, windowMs, () => now);
  return { limiter, advance: (ms: number) => (now += ms) };
}

describe("FailureRateLimiter", () => {
  it("does not block until the failure limit is reached", () => {
    const { limiter } = makeLimiter();

    limiter.recordFailure("a");
    limiter.recordFailure("a");

    expect(limiter.isBlocked("a")).toBe(false);
    limiter.recordFailure("a");
    expect(limiter.isBlocked("a")).toBe(true);
  });

  it("tracks each key separately", () => {
    const { limiter } = makeLimiter(1);

    limiter.recordFailure("a");

    expect(limiter.isBlocked("a")).toBe(true);
    expect(limiter.isBlocked("b")).toBe(false);
  });

  it("unblocks once the window has passed", () => {
    const { limiter, advance } = makeLimiter(1, 1000);
    limiter.recordFailure("a");

    advance(999);
    expect(limiter.isBlocked("a")).toBe(true);
    advance(2);
    expect(limiter.isBlocked("a")).toBe(false);
  });

  it("reports how long a blocked key has to wait, in whole seconds", () => {
    const { limiter, advance } = makeLimiter(1, 60_000);
    limiter.recordFailure("a");
    advance(1500);

    expect(limiter.retryAfterSeconds("a")).toBe(59);
    expect(limiter.retryAfterSeconds("unknown")).toBe(0);
  });

  it("starts a new window after the old one expired", () => {
    const { limiter, advance } = makeLimiter(2, 1000);
    limiter.recordFailure("a");
    advance(1500);
    limiter.recordFailure("a");

    expect(limiter.isBlocked("a")).toBe(false);
  });

  it("forgets expired keys so memory does not grow without bound", () => {
    const { limiter, advance } = makeLimiter(1, 1000);
    for (let index = 0; index < 20_000; index += 1) {
      limiter.recordFailure(`ip-${index}`);
    }
    advance(2000);
    limiter.recordFailure("fresh");

    expect(limiter.size).toBeLessThan(10);
  });
});
