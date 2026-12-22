import type { CommandResult } from "../../core/types.js";
import { ValidationError } from "../../core/errors.js";

export function assertGitSuccess(result: CommandResult, operation: string): void {
  if (result.exitCode !== 0) {
    throw new ValidationError(`Git operation failed: ${operation}`, {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode
    });
  }
}

export function validateCommitMessage(message: string): void {
  if (!message.trim()) {
    throw new ValidationError("Commit message cannot be empty");
  }
  if (message.trim().length < 3) {
    throw new ValidationError("Commit message is too short");
  }
}

/**
 * Values that end up as positional git arguments (refs, branches, remotes, tags) must not
 * be parsed by git as options: `--output=<file>` or `--receive-pack=<cmd>` would write files
 * or run programs.
 */
export function assertSafeGitArg(value: string, label: string): void {
  if (!value || value.startsWith("-") || /[\0\r\n]/.test(value)) {
    throw new ValidationError(`Invalid ${label}`, { label });
  }
}
