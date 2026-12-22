import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitRunner } from "../../src/services/git/git-runner.js";

const base = { timeoutMs: 5000, maxOutputSize: 10_000, retryMaxAttempts: 1, retryBaseDelayMs: 1 };

describe("GitRunner", () => {
  const runner = new GitRunner();
  let repo: string;
  let plain: string;

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "git-runner-repo-"));
    plain = fs.mkdtempSync(path.join(os.tmpdir(), "git-runner-plain-"));
    execFileSync("git", ["init", "-q"], { cwd: repo });
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(plain, { recursive: true, force: true });
  });

  it("runs git commands inside a repository", async () => {
    fs.writeFileSync(path.join(repo, "a.txt"), "hi");
    const result = await runner.run({ ...base, projectPath: repo, args: ["status", "--porcelain"] });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("a.txt");
  });

  it("returns a non-zero exit code for failing git commands", async () => {
    const result = await runner.run({ ...base, projectPath: repo, args: ["rev-parse", "--verify", "nope"] });
    expect(result.exitCode).not.toBe(0);
  });

  it("rejects directories that are not git repositories", async () => {
    await expect(runner.run({ ...base, projectPath: plain, args: ["status"] })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Project is not a git repository"
    });
  });
});
