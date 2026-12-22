import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { vi } from "vitest";
import { bootstrap } from "../../src/main/bootstrap.js";
import { startHttpServer } from "../../src/main/http-server.js";

export interface HttpHarness {
  port: number;
  dir: string;
  registryFile: string;
  requestLogFile: string;
  stop(): Promise<void>;
}

export async function findFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** Boots the real HTTP server against an isolated temp directory (never touches ~/.coding-mcp). */
export async function startHarness(extraEnv: Record<string, string> = {}): Promise<HttpHarness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "http-harness-"));
  const projects = path.join(dir, "projects");
  fs.mkdirSync(path.join(projects, "demo"), { recursive: true });
  const port = await findFreePort();

  const env: Record<string, string> = {
    PROJECTS_ROOTS: projects,
    REGISTRY_FILE: path.join(dir, "registry.json"),
    AUDIT_LOG_FILE: path.join(dir, "audit.log"),
    HTTP_REQUEST_LOG_FILE: path.join(dir, "http-requests.log"),
    HTTP_HOST: "127.0.0.1",
    HTTP_PORT: String(port),
    ENABLE_HTTP: "true",
    LOG_LEVEL: "silent",
    ...extraEnv
  };
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }

  let services: ReturnType<typeof bootstrap>;
  let server: Server;
  try {
    services = bootstrap();
    server = (await startHttpServer(services)) as Server;
  } catch (error) {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  return {
    port,
    dir,
    registryFile: env.REGISTRY_FILE as string,
    requestLogFile: env.HTTP_REQUEST_LOG_FILE as string,
    async stop() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Sends raw bytes and returns whatever the server answers (empty string if it stays silent). */
export async function rawRequest(port: number, payload: string, waitMs = 1500): Promise<string> {
  return await new Promise<string>((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    const timer = setTimeout(() => socket.destroy(), waitMs);
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(received);
    });
    socket.on("error", () => undefined);
    socket.write(payload);
  });
}

export function statusOf(rawResponse: string): number | undefined {
  const match = /^HTTP\/1\.[01] (\d{3})/.exec(rawResponse);
  return match ? Number(match[1]) : undefined;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
