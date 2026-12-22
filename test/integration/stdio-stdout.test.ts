import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");

const initialize = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdout-test", version: "0" } }
});

async function runStdioServer(entry: string[]): Promise<{ stdout: string; stderr: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdio-stdout-"));
  fs.mkdirSync(path.join(dir, "projects", "demo"), { recursive: true });

  const child = spawn(tsx, entry, {
    cwd: root,
    env: {
      ...process.env,
      PROJECTS_ROOTS: path.join(dir, "projects"),
      REGISTRY_FILE: path.join(dir, "registry.json"),
      AUDIT_LOG_FILE: path.join(dir, "audit.log"),
      HTTP_REQUEST_LOG_FILE: path.join(dir, "http-requests.log"),
      ENABLE_STDIO: "true",
      LOG_FORMAT: "json",
      LOG_LEVEL: "info"
    },
    stdio: ["pipe", "pipe", "pipe"]
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));

  child.stdin.write(`${initialize}\n`);
  const deadline = Date.now() + 20_000;
  while (!stdout.includes('"id":1') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await new Promise((resolve) => setTimeout(resolve, 200));

  child.kill("SIGKILL");
  fs.rmSync(dir, { recursive: true, force: true });
  return { stdout, stderr };
}

describe("stdio transport keeps stdout reserved for JSON-RPC", () => {
  it.each([
    ["stdio.ts", ["src/main/stdio.ts"]],
    ["cli.ts serve --transport stdio", ["src/main/cli.ts", "serve", "--transport", "stdio"]]
  ])("%s writes only JSON-RPC messages to stdout and logs to stderr", async (_name, entry) => {
    const { stdout, stderr } = await runStdioServer(entry);

    const lines = stdout.split("\n").filter((line) => line.trim().length > 0);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
    }
    expect(stderr).toContain("Coding MCP server running on STDIO");
  }, 40_000);
});
