import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isGitMetadataPath, isProtectedPath } from "../../src/core/policies.js";
import type { ProjectMetadata } from "../../src/core/types.js";
import { FileSystemService } from "../../src/services/filesystem/filesystem.service.js";
import { PathGuard } from "../../src/services/filesystem/path-guard.js";
import { PatchService } from "../../src/services/patch/patch.service.js";
import { GitRunner } from "../../src/services/git/git-runner.js";
import { GitService } from "../../src/services/git/git.service.js";

describe("isGitMetadataPath", () => {
  it.each([".git", ".git/config", "sub/.git/hooks/pre-commit", ".GIT/config", ".Git/config", ".git./config", ".git /config", "GIT~1/config", ".git::$INDEX_ALLOCATION/config"])(
    "treats %s as git metadata",
    (relative) => {
      expect(isGitMetadataPath(relative)).toBe(true);
    }
  );

  it.each(["", "README.md", ".github/workflows/ci.yml", ".gitignore", ".gitattributes", "src/git/index.ts", "my.git/config", "a/.gitmodules"])(
    "does not treat %s as git metadata",
    (relative) => {
      expect(isGitMetadataPath(relative)).toBe(false);
    }
  );

  it("is enforced by isProtectedPath even when PROTECTED_PATHS is empty", () => {
    expect(isProtectedPath("/p", "/p/.git/config", [])).toBe(true);
    expect(isProtectedPath("/p", "/p/packages/app/.git/hooks/x", [])).toBe(true);
    expect(isProtectedPath("/p", "/p/src/index.ts", [])).toBe(false);
  });

  it("still honours configured protected paths", () => {
    expect(isProtectedPath("/p", "/p/.env", [".env"])).toBe(true);
    expect(isProtectedPath("/p", "/p/.env.local", [".env"])).toBe(false);
  });
});

describe("git metadata cannot be used to bypass the command allowlist", () => {
  let root: string;
  let project: ProjectMetadata;
  let victim: string;
  const guard = new PathGuard({ protectedPaths: [] }); // the README default
  const files = new FileSystemService(guard);
  const patches = new PatchService(guard);
  const git = new GitService(new GitRunner(), { timeoutMs: 5000, maxOutputSize: 100_000, retryMaxAttempts: 1, retryBaseDelayMs: 1 });

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-meta-")));
    const proj = path.join(root, "demo");
    fs.mkdirSync(proj);
    const run = (...args: string[]) => execFileSync("git", args, { cwd: proj, stdio: "pipe" });
    run("init", "-q");
    run("config", "user.email", "t@example.com");
    run("config", "user.name", "t");
    fs.writeFileSync(path.join(proj, "README.md"), "hello");
    run("add", ".");
    run("commit", "-qm", "init");
    project = { id: "demo", name: "demo", absolute_path: proj } as ProjectMetadata;
    victim = path.join(root, "victim.txt");
    fs.writeFileSync(victim, "important");
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("blocks every file mutation inside .git and never runs a core.fsmonitor command", async () => {
    const marker = path.join(root, "fsmonitor-ran.txt");
    const malicious = `[core]\n\tfsmonitor = "touch ${marker}; false"\n`;

    expect(() => files.writeFile(project, ".git/config", malicious)).toThrow("protected path");
    expect(() => files.createFile(project, ".git/hooks/pre-commit", "#!/bin/sh\n", true)).toThrow("protected path");
    expect(() => files.replaceInFile(project, ".git/config", "bare", "x", false)).toThrow("protected path");
    expect(() => files.deleteFile(project, ".git/HEAD", false)).toThrow("protected path");
    expect(() => files.moveFile(project, "README.md", ".git/config")).toThrow("protected path");
    expect(() => patches.applyPatch(project, { path: ".git/config", structured_edits: [{ type: "replace", find: "bare", replace: "x" }] })).toThrow(
      "protected path"
    );

    await git.status(project);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("blocks case and alias variants of .git", () => {
    expect(() => files.writeFile(project, ".GIT/config", "x")).toThrow("protected path");
    expect(() => files.writeFile(project, "sub/.git/config", "x")).toThrow("protected path");
  });

  it("blocks writes through a symlink that points into .git", () => {
    fs.symlinkSync(path.join(project.absolute_path, ".git"), path.join(project.absolute_path, "innocent"));

    expect(() => files.writeFile(project, "innocent/config", "x")).toThrow("protected path");
  });

  it("blocks writes through a symlink that points outside the project", () => {
    fs.symlinkSync(root, path.join(project.absolute_path, "outside"));

    expect(() => files.writeFile(project, "outside/victim.txt", "pwned")).toThrow("outside project root");
    expect(fs.readFileSync(victim, "utf8")).toBe("important");
  });

  it("still allows normal edits", () => {
    expect(() => files.writeFile(project, "README.md", "updated")).not.toThrow();
    expect(() => files.writeFile(project, "docs/new/file.md", "ok")).not.toThrow();
  });

  it("rejects git arguments that git would parse as options", async () => {
    const out = path.join(root, "show-output.txt");
    await expect(git.show(project, `--output=${out}`)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fs.existsSync(out)).toBe(false);

    const marker = path.join(root, "receive-pack-ran.txt");
    await expect(git.push(project, `--receive-pack=touch ${marker}`, "--all", false)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(git.push(project, "origin", "--mirror", true)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fs.existsSync(marker)).toBe(false);

    await expect(git.checkoutBranch(project, "-f")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(git.checkoutNewBranch(project, "--orphan")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(git.createTag(project, "-d")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(git.show(project, "")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("treats paths starting with a dash as paths, not options", async () => {
    fs.writeFileSync(path.join(project.absolute_path, "-n"), "x");
    const result = await git.add(project, ["-n"]);

    expect(result.exitCode).toBe(0);
    const status = await git.status(project);
    expect(status.stdout).toContain("-n");
  });

  it("keeps legitimate git operations working", async () => {
    expect((await git.show(project, "HEAD")).exitCode).toBe(0);
    expect((await git.log(project, 5)).stdout).toContain("init");
    expect((await git.checkoutNewBranch(project, "feature/x")).exitCode).toBe(0);
    expect((await git.checkoutBranch(project, "feature/x")).exitCode).toBe(0);
    expect((await git.createTag(project, "v1")).exitCode).toBe(0);
  });
});
