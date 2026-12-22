import { describe, expect, it } from "vitest";
import { assertGitSuccess, validateCommitMessage } from "../../src/services/git/git-helpers.js";

const result = (exitCode: number) => ({ exitCode, stdout: "out", stderr: "err", timedOut: false, durationMs: 1 });

describe("assertGitSuccess", () => {
  it("passes for exit code 0", () => {
    expect(() => assertGitSuccess(result(0), "status")).not.toThrow();
  });

  it("throws a ValidationError carrying command output otherwise", () => {
    try {
      assertGitSuccess(result(128), "commit");
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "Git operation failed: commit",
        details: { stdout: "out", stderr: "err", exitCode: 128 }
      });
    }
  });
});

describe("validateCommitMessage", () => {
  it("accepts a normal message", () => {
    expect(() => validateCommitMessage("fix: handle empty input")).not.toThrow();
  });

  it("rejects empty or whitespace-only messages", () => {
    expect(() => validateCommitMessage("")).toThrow("cannot be empty");
    expect(() => validateCommitMessage("   ")).toThrow("cannot be empty");
  });

  it("rejects messages shorter than 3 characters", () => {
    expect(() => validateCommitMessage("ab")).toThrow("too short");
  });
});
