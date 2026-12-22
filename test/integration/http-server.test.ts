import fs from "node:fs";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { rawRequest, sleep, startHarness, statusOf, type HttpHarness } from "../helpers/http-harness.js";

const ADMIN_KEY = "k-secret-123";

describe("HTTP server resilience", () => {
  let harness: HttpHarness | undefined;

  afterEach(async () => {
    await harness?.stop();
    harness = undefined;
  });

  const healthz = async (port: number) => statusOf(await rawRequest(port, "GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));

  it("answers instead of crashing when the Host header is not a valid URL authority", async () => {
    harness = await startHarness();

    const response = await rawRequest(harness.port, "GET /healthz HTTP/1.1\r\nHost: ^bad host\r\nConnection: close\r\n\r\n");

    expect([200, 400]).toContain(statusOf(response));
    expect(await healthz(harness.port)).toBe(200);
  });

  it("returns a 500 and stays alive when the registry file is corrupt", async () => {
    harness = await startHarness();
    expect(await healthz(harness.port)).toBe(200);

    fs.writeFileSync(harness.registryFile, "{ not json");
    const response = await rawRequest(harness.port, "GET /readyz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");

    expect(statusOf(response)).toBe(500);
    expect(await healthz(harness.port)).toBe(200);
  });

  it("rejects an oversized OAuth token body with 413", async () => {
    harness = await startHarness({ ENABLE_AUTH: "true", AUTH_API_KEYS: `${ADMIN_KEY}:admin:a1` });
    const body = `grant_type=client_credentials&client_secret=${"x".repeat(6000)}`;

    const response = await rawRequest(
      harness.port,
      `POST /oauth/token HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`
    );

    expect(statusOf(response)).toBe(413);
  });

  it("survives a client that aborts in the middle of an OAuth request body", async () => {
    harness = await startHarness({ ENABLE_AUTH: "true", AUTH_API_KEYS: `${ADMIN_KEY}:admin:a1` });

    await new Promise<void>((resolve) => {
      const socket = net.connect(harness!.port, "127.0.0.1", () => {
        socket.write("POST /oauth/token HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1000\r\n\r\ngrant_type=");
        setTimeout(() => {
          socket.destroy();
          resolve();
        }, 50);
      });
      socket.on("error", () => undefined);
    });
    await sleep(150);

    expect(await healthz(harness.port)).toBe(200);
  });
});

describe("HTTP request log", () => {
  let harness: HttpHarness | undefined;

  afterEach(async () => {
    await harness?.stop();
    harness = undefined;
  });

  async function waitForLog(file: string): Promise<string> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (fs.existsSync(file) && fs.statSync(file).size > 0) {
        return fs.readFileSync(file, "utf8");
      }
      await sleep(50);
    }
    return "";
  }

  it("never writes credentials or query strings to the request log", async () => {
    harness = await startHarness({ ENABLE_AUTH: "true", AUTH_API_KEYS: `${ADMIN_KEY}:admin:a1` });

    await rawRequest(
      harness.port,
      `GET /healthz?token=query-secret-456 HTTP/1.1\r\nHost: localhost\r\nUser-Agent: probe/1.0\r\nx-api-key: ${ADMIN_KEY}\r\nAuthorization: Bearer ${ADMIN_KEY}\r\nCookie: session=cookie-secret-789\r\nConnection: close\r\n\r\n`
    );
    const log = await waitForLog(harness.requestLogFile);

    expect(log).toContain('"path":"/healthz"');
    expect(log).toContain("probe/1.0");
    expect(log).not.toContain(ADMIN_KEY);
    expect(log).not.toContain("query-secret-456");
    expect(log).not.toContain("cookie-secret-789");
  });

  it.skipIf(process.platform === "win32")("creates the request log readable only by its owner", async () => {
    harness = await startHarness();

    await rawRequest(harness.port, "GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    await waitForLog(harness.requestLogFile);

    expect(fs.statSync(harness.requestLogFile).mode & 0o777).toBe(0o600);
  });
});
