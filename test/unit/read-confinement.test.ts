import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProjectMetadata } from "../../src/core/types.js";
import { FileSystemService } from "../../src/services/filesystem/filesystem.service.js";
import { PathGuard } from "../../src/services/filesystem/path-guard.js";

describe("reads stay inside the project root", () => {
  let base: string;
  let project: ProjectMetadata;
  let outside: string;
  const guard = new PathGuard({ protectedPaths: [] });
  const files = new FileSystemService(guard);

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "read-confinement-")));
    const root = path.join(base, "project");
    outside = path.join(base, "outside");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(root, "src", "app.ts"), "export const answer = 42;\n");
    fs.writeFileSync(path.join(outside, "secret.txt"), "TOPSECRET outside\n");
    project = { id: "p", name: "project", absolute_path: root } as ProjectMetadata;
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const link = (target: string, name: string) => fs.symlinkSync(target, path.join(project.absolute_path, name));

  describe("PathGuard.resolve", () => {
    it("rejects a symlinked file that points outside the project", () => {
      link(path.join(outside, "secret.txt"), "leak.txt");

      expect(() => guard.resolve(project.absolute_path, "leak.txt")).toThrow("outside project root");
    });

    it("rejects paths that go through a symlinked directory pointing outside", () => {
      link(outside, "linkdir");

      expect(() => guard.resolve(project.absolute_path, "linkdir/secret.txt")).toThrow("outside project root");
      expect(() => guard.resolve(project.absolute_path, "linkdir/new-file.txt")).toThrow("outside project root");
    });

    it("rejects a dangling symlink whose target lies outside the project", () => {
      link(path.join(outside, "not-created-yet.txt"), "dangling.txt");

      expect(() => guard.resolve(project.absolute_path, "dangling.txt")).toThrow("outside project root");
    });

    it("follows chains of symlinks", () => {
      link(outside, "hop1");
      fs.symlinkSync(path.join(project.absolute_path, "hop1"), path.join(project.absolute_path, "hop2"));

      expect(() => guard.resolve(project.absolute_path, "hop2/secret.txt")).toThrow("outside project root");
    });

    it("rejects circular symlinks instead of looping", () => {
      fs.symlinkSync(path.join(project.absolute_path, "b"), path.join(project.absolute_path, "a"));
      fs.symlinkSync(path.join(project.absolute_path, "a"), path.join(project.absolute_path, "b"));

      expect(() => guard.resolve(project.absolute_path, "a")).toThrow();
    });

    it("allows symlinks that stay inside the project", () => {
      link(path.join(project.absolute_path, "src"), "source-alias");

      expect(() => guard.resolve(project.absolute_path, "source-alias/app.ts")).not.toThrow();
    });

    it("allows paths that do not exist yet", () => {
      expect(() => guard.resolve(project.absolute_path, "src/new/deep/file.ts")).not.toThrow();
    });

    it("works when the project root itself is reached through a symlink", () => {
      const aliasRoot = path.join(base, "alias-root");
      fs.symlinkSync(project.absolute_path, aliasRoot);

      expect(() => guard.resolve(aliasRoot, "src/app.ts")).not.toThrow();
      expect(() => guard.resolve(aliasRoot, "../outside/secret.txt")).toThrow();
    });

    it("does not mistake file names that merely start with two dots for traversal", () => {
      fs.writeFileSync(path.join(project.absolute_path, "..hidden"), "x");

      expect(() => guard.resolve(project.absolute_path, "..hidden")).not.toThrow();
      expect(() => guard.resolve(project.absolute_path, "../outside")).toThrow("outside project root");
    });
  });

  describe("PathGuard.assertMutationAllowed", () => {
    it("blocks writing through a dangling symlink that points outside the project", () => {
      link(path.join(outside, "created-by-attacker.txt"), "dangling.txt");
      const target = path.join(project.absolute_path, "dangling.txt");

      expect(() => guard.assertMutationAllowed(project.absolute_path, target)).toThrow("outside project root");
    });
  });

  describe("FileSystemService read operations", () => {
    it("readFile refuses a symlink to a file outside the project", () => {
      link(path.join(outside, "secret.txt"), "leak.txt");

      expect(() => files.readFile(project, "leak.txt", { maxFileSize: 1000 })).toThrow("outside project root");
      expect(() => files.readMultipleFiles(project, ["src/app.ts", "leak.txt"], 1000)).toThrow("outside project root");
    });

    it("readFileForResource refuses a symlink to a file outside the project", () => {
      link(path.join(outside, "secret.txt"), "leak.txt");

      expect(() => files.readFileForResource(project, "leak.txt", 1000)).toThrow("outside project root");
    });

    it("listDirectory refuses a symlinked directory outside the project", () => {
      link(outside, "linkdir");

      expect(() => files.listDirectory(project, "linkdir")).toThrow("outside project root");
    });

    it("still reads regular files and internal symlinks", () => {
      link(path.join(project.absolute_path, "src", "app.ts"), "app-alias.ts");

      expect(files.readFile(project, "src/app.ts", { maxFileSize: 1000 }).content).toContain("answer");
      expect(files.readFile(project, "app-alias.ts", { maxFileSize: 1000 }).content).toContain("answer");
      expect(files.listDirectory(project, "src").map((entry) => entry.name)).toEqual(["app.ts"]);
    });
  });

  describe("search globs", () => {
    const options = { limit: 100 };
    const grepOptions = { limit: 100, maxFileSizeBytes: 1_000_000, concurrency: 2 };

    it.each(["../outside/*", "**/../outside/*", "src/../../outside/*", "{../outside,src}/*", "/etc/*", "~/*", "C:\\Windows\\*", "..\\outside\\*"])(
      "search_files rejects the include glob %j",
      async (includeGlob) => {
        await expect(files.searchFiles(project, "secret", { ...options, includeGlob })).rejects.toThrow(/glob/i);
      }
    );

    it("grep_content rejects globs that leave the project, and never reads outside files", async () => {
      await expect(files.grepContent(project, "TOPSECRET", { ...grepOptions, includeGlob: "../outside/*" })).rejects.toThrow(/glob/i);
      await expect(files.grepContent(project, "TOPSECRET", { ...grepOptions, excludeGlob: "../x" })).rejects.toThrow(/glob/i);
    });

    it("grep_content does not read through symlinked files", async () => {
      link(path.join(outside, "secret.txt"), "leak.txt");

      const result = await files.grepContent(project, "TOPSECRET", grepOptions);

      expect(result.matches).toEqual([]);
    });

    it("accepts ordinary globs, including file names containing two dots", async () => {
      fs.writeFileSync(path.join(project.absolute_path, "src", "a..b.ts"), "x");

      const found = await files.searchFiles(project, "app", { ...options, includeGlob: "src/**/*.ts" });
      const dotted = await files.searchFiles(project, "a..b", { ...options, includeGlob: "**/*..*" });

      expect(found.matches).toEqual(["src/app.ts"]);
      expect(dotted.matches).toEqual(["src/a..b.ts"]);
    });
  });
});
