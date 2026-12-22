import { describe, expect, it } from "vitest";
import { CommandPolicy } from "../../src/services/commands/command-policy.js";
import { CommandRunnerService } from "../../src/services/commands/command-runner.service.js";

const runner = new CommandRunnerService(new CommandPolicy({ allowedCommands: ["node"] }));

const base = {
  command: "node",
  cwd: process.cwd(),
  timeoutMs: 5000,
  maxOutputSize: 10_000,
  retryMaxAttempts: 1,
  retryBaseDelayMs: 1
};

describe("CommandRunnerService", () => {
  it("captures stdout and exit code 0", async () => {
    const result = await runner.run({ ...base, args: ["-e", "console.log('hello')"] });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("hello");
    expect(result.timedOut).toBe(false);
  });

  it("reports a custom non-zero exit code", async () => {
    const result = await runner.run({ ...base, args: ["-e", "process.exit(3)"] });

    expect(result.exitCode).toBe(3);
  });

  it("captures stderr when the process throws", async () => {
    const result = await runner.run({ ...base, args: ["-e", "throw new Error('bad')"] });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("bad");
  });

  it("kills the process and reports timedOut when the timeout elapses", async () => {
    const result = await runner.run({ ...base, timeoutMs: 100, args: ["-e", "setInterval(function () {}, 1000)"] });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  });

  it("rejects commands that are not allowlisted", async () => {
    await expect(runner.run({ ...base, command: "ls", args: [] })).rejects.toMatchObject({ code: "SECURITY_ERROR" });
  });

  it("rejects arguments containing shell tokens", async () => {
    await expect(runner.run({ ...base, args: ["-e", "1 && 2"] })).rejects.toMatchObject({ code: "SECURITY_ERROR" });
  });
});
