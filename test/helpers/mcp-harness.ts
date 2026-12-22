import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { vi } from "vitest";
import { bootstrap, type AppServices } from "../../src/main/bootstrap.js";
import { createMcpServer } from "../../src/mcp/server.js";

export interface McpHarness {
  dir: string;
  projectRoot: string;
  projectId: string;
  services: AppServices;
  /** Calls a tool through the real MCP server and returns the parsed response envelope. */
  call(name: string, args: Record<string, unknown>): Promise<Record<string, any>>;
  stop(): Promise<void>;
}

/** Real services and a real MCP server wired to an in-memory client, rooted in a temp directory. */
export async function startMcpHarness(env: Record<string, string> = {}): Promise<McpHarness> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcp-harness-")));
  const projectRoot = path.join(dir, "projects", "demo");
  fs.mkdirSync(projectRoot, { recursive: true });

  const values: Record<string, string> = {
    PROJECTS_ROOTS: path.join(dir, "projects"),
    REGISTRY_FILE: path.join(dir, "registry.json"),
    AUDIT_LOG_FILE: path.join(dir, "audit.log"),
    HTTP_REQUEST_LOG_FILE: path.join(dir, "http-requests.log"),
    ENABLE_HTTP: "false",
    LOG_LEVEL: "silent",
    ...env
  };
  for (const [key, value] of Object.entries(values)) {
    vi.stubEnv(key, value);
  }

  const services = bootstrap();
  const server = createMcpServer(services);
  const client = new Client({ name: "test-client", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport as never), client.connect(clientTransport)]);

  const project = services.projectRegistry.listProjects()[0];
  if (!project) {
    throw new Error("harness project was not discovered");
  }

  return {
    dir,
    projectRoot,
    projectId: project.id,
    services,
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      return (result as { structuredContent: Record<string, any> }).structuredContent;
    },
    async stop() {
      await client.close();
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}
