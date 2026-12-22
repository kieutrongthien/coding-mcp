import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { ValidationError } from "../../core/errors.js";
import type { CommandResult } from "../../core/types.js";
import { truncateText } from "../../core/policies.js";
import { isTransientError, retryWithBackoff } from "../../core/retry.js";
import { buildChildEnv } from "../../core/child-env.js";

export interface GitRunInput {
  projectPath: string;
  args: string[];
  timeoutMs: number;
  maxOutputSize: number;
  retryMaxAttempts: number;
  retryBaseDelayMs: number;
}

export interface GitRunnerOptions {
  /** Names of parent environment variables the operator lets git see (COMMAND_ENV_PASSTHROUGH). */
  envPassthrough?: readonly string[];
}

// What git legitimately needs beyond the basics: credentials agents, proxies, TLS roots and its own GIT_* settings.
const GIT_ENV_NAMES = ["SSH_AUTH_SOCK", "SSH_ASKPASS", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR"];

export class GitRunner {
  constructor(private readonly options: GitRunnerOptions = {}) {}

  async run(input: GitRunInput): Promise<CommandResult> {
    assertGitRepo(input.projectPath);

    return await retryWithBackoff(
      async () => await this.runOnce(input),
      isTransientError,
      {
        maxAttempts: input.retryMaxAttempts,
        baseDelayMs: input.retryBaseDelayMs
      }
    );
  }

  private async runOnce(input: GitRunInput): Promise<CommandResult> {
    assertGitRepo(input.projectPath);

    const startedAt = Date.now();

    return await new Promise<CommandResult>((resolve, reject) => {
      const child = spawn("git", input.args, {
        cwd: input.projectPath,
        env: buildChildEnv(process.env, {
          passthrough: this.options.envPassthrough,
          allow: GIT_ENV_NAMES,
          allowPrefixes: ["GIT_"],
          // A server has no terminal: git must fail instead of waiting for a password on /dev/tty.
          overrides: { GIT_TERMINAL_PROMPT: "0" }
        }),
        shell: false
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, input.timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        const out = truncateText(stdout, input.maxOutputSize);
        const err = truncateText(stderr, input.maxOutputSize);

        resolve({
          exitCode: code ?? 1,
          stdout: out.value,
          stderr: err.value,
          timedOut,
          durationMs: Date.now() - startedAt
        });
      });
    });
  }
}

function assertGitRepo(projectPath: string): void {
  const gitDir = path.join(projectPath, ".git");
  if (!fs.existsSync(gitDir)) {
    throw new ValidationError("Project is not a git repository", { projectPath });
  }
}
