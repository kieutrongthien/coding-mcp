import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

  it("does not hand the server's secrets to git, and never lets git prompt on a terminal", async () => {
    vi.stubEnv("AUTH_API_KEYS", "supersecret-admin-key:admin:a1");
    try {
      const leaked = await runner.run({ ...base, projectPath: repo, args: ["-c", "alias.leak=!printenv AUTH_API_KEYS", "leak"] });
      const prompt = await runner.run({ ...base, projectPath: repo, args: ["-c", "alias.prompt=!printenv GIT_TERMINAL_PROMPT", "prompt"] });

      expect(leaked.stdout).toBe("");
      expect(leaked.exitCode).not.toBe(0);
      expect(prompt.stdout.trim()).toBe("0");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps passing the variables git needs to reach the network when they are set", async () => {
    vi.stubEnv("SSH_AUTH_SOCK", "/tmp/test-agent.sock");
    vi.stubEnv("HTTPS_PROXY", "http://proxy.local:3128");
    vi.stubEnv("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    try {
      const seen = async (name: string) =>
        (await runner.run({ ...base, projectPath: repo, args: ["-c", `alias.penv=!printenv ${name}`, "penv"] })).stdout.trim();

      expect(await seen("SSH_AUTH_SOCK")).toBe("/tmp/test-agent.sock");
      expect(await seen("HTTPS_PROXY")).toBe("http://proxy.local:3128");
      expect(await seen("GIT_SSH_COMMAND")).toBe("ssh -o BatchMode=yes");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
