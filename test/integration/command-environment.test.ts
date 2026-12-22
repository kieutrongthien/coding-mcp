import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startMcpHarness, type McpHarness } from "../helpers/mcp-harness.js";

describe("run_command_safe isolates the child process", () => {
  let harness: McpHarness | undefined;

  afterEach(async () => {
    await harness?.stop();
    harness = undefined;
  });

  const run = (args: string[], extra: Record<string, unknown> = {}) =>
    harness!.call("run_command_safe", { project_id: harness!.projectId, command: "node", args, ...extra });

  it("does not leak the server's secrets to the command", async () => {
    harness = await startMcpHarness({
      ALLOWED_COMMANDS: "node",
      ENABLE_AUTH: "false",
      AUTH_API_KEYS: "supersecret-admin-key:admin:a1",
      OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer otel-secret"
    });

    const keys = await run(["-e", "console.log(String(process.env.AUTH_API_KEYS))"]);
    const otel = await run(["-e", "console.log(String(process.env.OTEL_EXPORTER_OTLP_HEADERS))"]);
    const path_ = await run(["-e", "console.log(typeof process.env.PATH)"]);

    expect(keys.data.stdout.trim()).toBe("undefined");
    expect(otel.data.stdout.trim()).toBe("undefined");
    expect(path_.data.stdout.trim()).toBe("string");
  });

  it("passes variables the operator lists in COMMAND_ENV_PASSTHROUGH", async () => {
    harness = await startMcpHarness({ ALLOWED_COMMANDS: "node", COMMAND_ENV_PASSTHROUGH: "MY_TOOL_HOME", MY_TOOL_HOME: "/opt/tool", OTHER_VAR: "no" });

    const result = await run(["-e", "console.log(process.env.MY_TOOL_HOME + ':' + process.env.OTHER_VAR)"]);

    expect(result.data.stdout.trim()).toBe("/opt/tool:undefined");
  });

  it("runs in a sub-directory of the project", async () => {
    harness = await startMcpHarness({ ALLOWED_COMMANDS: "node" });
    fs.mkdirSync(path.join(harness.projectRoot, "packages", "app"), { recursive: true });

    const result = await run(["-e", "console.log(process.cwd())"], { cwd: "packages/app" });

    expect(result.ok).toBe(true);
    expect(fs.realpathSync(result.data.stdout.trim())).toBe(path.join(harness.projectRoot, "packages", "app"));
  });

  it.each(["../..", "..", "/tmp", "packages/../../.."])("refuses a working directory outside the project: %s", async (cwd) => {
    harness = await startMcpHarness({ ALLOWED_COMMANDS: "node" });

    const result = await run(["-e", "console.log(process.cwd())"], { cwd });

    expect(result.ok).toBe(false);
    expect(result.error_code).toBe("SECURITY_ERROR");
  });

  it("refuses a working directory reached through a symlink that leaves the project", async () => {
    harness = await startMcpHarness({ ALLOWED_COMMANDS: "node" });
    fs.symlinkSync(harness.dir, path.join(harness.projectRoot, "escape"));

    const result = await run(["-e", "console.log(process.cwd())"], { cwd: "escape" });

    expect(result.ok).toBe(false);
    expect(result.error_code).toBe("SECURITY_ERROR");
  });

  it("refuses a working directory that is a file or does not exist", async () => {
    harness = await startMcpHarness({ ALLOWED_COMMANDS: "node" });
    fs.writeFileSync(path.join(harness.projectRoot, "file.txt"), "x");

    const file = await run(["-e", "1"], { cwd: "file.txt" });
    const missing = await run(["-e", "1"], { cwd: "does-not-exist" });

    expect(file).toMatchObject({ ok: false, error_code: "VALIDATION_ERROR" });
    expect(missing).toMatchObject({ ok: false, error_code: "NOT_FOUND" });
  });
});
