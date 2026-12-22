import { afterEach, describe, expect, it } from "vitest";
import { rawRequest, startHarness, statusOf, type HttpHarness } from "../helpers/http-harness.js";

const KEY = "k-secret-123";
const authEnv = { ENABLE_AUTH: "true", AUTH_API_KEYS: `${KEY}:admin:a1` };

function bodyOf(raw: string): Record<string, unknown> {
  return JSON.parse(raw.slice(raw.indexOf("\r\n\r\n") + 4));
}

function headerOf(raw: string, name: string): string | undefined {
  const match = new RegExp(`^${name}: (.*)$`, "im").exec(raw);
  return match?.[1]?.trim();
}

const get = (port: number, target: string, extraHeaders = "") =>
  rawRequest(port, `GET ${target} HTTP/1.1\r\nHost: localhost:${port}\r\n${extraHeaders}Connection: close\r\n\r\n`);

const postToken = (port: number, secret: string, extraHeaders = "") => {
  const body = `grant_type=client_credentials&client_secret=${secret}`;
  return rawRequest(
    port,
    `POST /oauth/token HTTP/1.1\r\nHost: localhost:${port}\r\n${extraHeaders}Content-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`
  );
};

describe("OAuth discovery metadata", () => {
  let harness: HttpHarness | undefined;

  afterEach(async () => {
    await harness?.stop();
    harness = undefined;
  });

  it("only advertises what the server really supports", async () => {
    harness = await startHarness(authEnv);

    const metadata = bodyOf(await get(harness.port, "/.well-known/oauth-authorization-server"));

    expect(metadata.grant_types_supported).toEqual(["client_credentials"]);
    expect(metadata).not.toHaveProperty("code_challenge_methods_supported");
    expect(metadata).not.toHaveProperty("scopes_supported");
    expect(metadata).not.toHaveProperty("authorization_endpoint");
  });

  it("uses PUBLIC_BASE_URL for every advertised URL", async () => {
    harness = await startHarness({ ...authEnv, PUBLIC_BASE_URL: "https://mcp.example.com/" });

    const server = bodyOf(await get(harness.port, "/.well-known/oauth-authorization-server"));
    const resource = bodyOf(await get(harness.port, "/.well-known/oauth-protected-resource"));

    expect(server).toMatchObject({
      issuer: "https://mcp.example.com",
      token_endpoint: "https://mcp.example.com/oauth/token",
      registration_endpoint: "https://mcp.example.com/oauth/register"
    });
    expect(resource).toMatchObject({ resource: "https://mcp.example.com", authorization_servers: ["https://mcp.example.com"] });
  });

  it("does not let a client steer the advertised URLs with forwarded headers", async () => {
    harness = await startHarness(authEnv);

    const metadata = bodyOf(await get(harness.port, "/.well-known/oauth-authorization-server", "X-Forwarded-Host: evil.example\r\nX-Forwarded-Proto: https\r\n"));

    expect(metadata.issuer).toBe(`http://localhost:${harness.port}`);
    expect(JSON.stringify(metadata)).not.toContain("evil.example");
  });

  it("honours forwarded headers when the proxy is trusted", async () => {
    harness = await startHarness({ ...authEnv, TRUST_PROXY: "true" });

    const metadata = bodyOf(await get(harness.port, "/.well-known/oauth-authorization-server", "X-Forwarded-Host: mcp.example.com\r\nX-Forwarded-Proto: https\r\n"));

    expect(metadata.issuer).toBe("https://mcp.example.com");
  });

  it("points the 401 challenge at the configured base URL and cannot be header-injected", async () => {
    // Bound beyond loopback (auth is on) so the Host header is not validated and reaches the 401 path.
    harness = await startHarness({ ...authEnv, HTTP_HOST: "0.0.0.0", PUBLIC_BASE_URL: "https://mcp.example.com" });

    const response = await rawRequest(harness.port, `POST /mcp HTTP/1.1\r\nHost: a"b\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);

    expect(statusOf(response)).toBe(401);
    expect(headerOf(response, "www-authenticate")).toBe('Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"');
  });
});

describe("Authentication failure throttling", () => {
  let harness: HttpHarness | undefined;

  afterEach(async () => {
    await harness?.stop();
    harness = undefined;
  });

  it("blocks a client after repeated bad OAuth credentials, but keeps probes available", async () => {
    harness = await startHarness(authEnv);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(statusOf(await postToken(harness.port, `wrong-${attempt}`))).toBe(401);
    }
    const blocked = await postToken(harness.port, KEY);

    expect(statusOf(blocked)).toBe(429);
    expect(Number(headerOf(blocked, "retry-after"))).toBeGreaterThan(0);
    expect(statusOf(await get(harness.port, "/healthz"))).toBe(200);
  });

  it("blocks a client after repeated bad API keys on the MCP endpoint", async () => {
    harness = await startHarness(authEnv);
    const bad = () => rawRequest(harness!.port, `POST /mcp HTTP/1.1\r\nHost: localhost\r\nx-api-key: nope\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(statusOf(await bad())).toBe(401);
    }

    expect(statusOf(await bad())).toBe(429);
  });

  it("does not count successful requests as failures", async () => {
    harness = await startHarness(authEnv);

    for (let attempt = 0; attempt < 15; attempt += 1) {
      expect(statusOf(await postToken(harness.port, KEY))).toBe(200);
    }
  });
});
