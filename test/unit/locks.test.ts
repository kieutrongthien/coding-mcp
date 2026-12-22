import { describe, expect, it } from "vitest";
import { ProjectLockManager } from "../../src/core/locks.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("ProjectLockManager", () => {
  it("runs actions for the same project sequentially", async () => {
    const locks = new ProjectLockManager();
    const events: string[] = [];

    const first = locks.withProjectLock("p1", async () => {
      events.push("first:start");
      await sleep(20);
      events.push("first:end");
    });
    const second = locks.withProjectLock("p1", async () => {
      events.push("second:start");
      events.push("second:end");
    });

    await Promise.all([first, second]);
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  it("does not block different projects on each other", async () => {
    const locks = new ProjectLockManager();
    const events: string[] = [];

    const slow = locks.withProjectLock("a", async () => {
      await sleep(30);
      events.push("a");
    });
    const fast = locks.withProjectLock("b", async () => {
      events.push("b");
    });

    await Promise.all([slow, fast]);
    expect(events).toEqual(["b", "a"]);
  });

  it("releases the lock when an action throws", async () => {
    const locks = new ProjectLockManager();

    await expect(
      locks.withProjectLock("p1", async () => {
        throw new Error("fail");
      })
    ).rejects.toThrow("fail");

    await expect(locks.withProjectLock("p1", async () => "next")).resolves.toBe("next");
  });

  it("returns the action's result", async () => {
    const locks = new ProjectLockManager();
    await expect(locks.withProjectLock("p1", async () => 42)).resolves.toBe(42);
  });
});
