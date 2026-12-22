import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { assertSafeHttpExposure, createRequestGuard, isLoopbackHost, type HttpSecurityConfig } from "../../src/main/http-security.js";

const config = (overrides: Partial<HttpSecurityConfig> = {}): HttpSecurityConfig => ({
  httpHost: "127.0.0.1",
  httpPort: 3000,
  enableAuth: false,
  allowInsecureHttp: false,
  allowedHosts: [],
  allowedOrigins: [],
  publicBaseUrl: undefined,
  ...overrides
});

const request = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;

describe("isLoopbackHost", () => {
  it.each(["localhost", "LOCALHOST", "127.0.0.1", "127.8.9.10", "::1", "[::1]"])("%s is loopback", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(["0.0.0.0", "::", "192.168.1.5", "10.0.0.1", "example.com", "127.0.0.1.evil.com", ""])("%s is not loopback", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe("assertSafeHttpExposure", () => {
  it("accepts loopback binds without auth", () => {
    expect(assertSafeHttpExposure(config({ httpHost: "127.0.0.1" }))).toEqual({});
    expect(assertSafeHttpExposure(config({ httpHost: "localhost" }))).toEqual({});
  });

  it.each(["0.0.0.0", "::", "192.168.1.5", "mcp.internal"])("refuses to listen on %s without authentication", (httpHost) => {
    expect(() => assertSafeHttpExposure(config({ httpHost }))).toThrow(/without authentication/);
  });

  it("accepts a non-loopback bind when authentication is enabled", () => {
    expect(assertSafeHttpExposure(config({ httpHost: "0.0.0.0", enableAuth: true }))).toEqual({});
  });

  it("lets the operator accept the risk explicitly, and warns about it", () => {
    const result = assertSafeHttpExposure(config({ httpHost: "0.0.0.0", allowInsecureHttp: true }));

    expect(result.warning).toMatch(/ALLOW_INSECURE_HTTP/);
  });

  it("tells the operator how to fix it", () => {
    expect(() => assertSafeHttpExposure(config({ httpHost: "0.0.0.0" }))).toThrow(/ENABLE_AUTH=true.*127\.0\.0\.1.*ALLOW_INSECURE_HTTP/s);
  });
});

describe("createRequestGuard on a loopback bind", () => {
  const guard = createRequestGuard(config());

  it.each(["localhost", "localhost:3000", "LOCALHOST:8080", "127.0.0.1:3000", "[::1]:3000", "127.0.0.1", "192.168.1.5:3000"])(
    "accepts the Host %s",
    (host) => {
      expect(guard(request({ host }))).toEqual({ allowed: true });
    }
  );

  it.each(["evil.example", "evil.example:3000", "localhost.evil.example", "127.0.0.1.evil.example", "a b", ""])(
    "rejects the Host %j (DNS rebinding)",
    (host) => {
      expect(guard(request({ host }))).toMatchObject({ allowed: false, code: "FORBIDDEN_HOST" });
    }
  );

  it("accepts requests without a Host header (HTTP/1.0)", () => {
    expect(guard(request({}))).toEqual({ allowed: true });
  });

  it("accepts requests without an Origin header, which is what non-browser clients send", () => {
    expect(guard(request({ host: "localhost:3000" }))).toEqual({ allowed: true });
  });

  it.each(["http://localhost:6274", "http://127.0.0.1:5173", "https://localhost", "http://[::1]:3000"])("accepts the local Origin %s", (origin) => {
    expect(guard(request({ host: "localhost:3000", origin }))).toEqual({ allowed: true });
  });

  it.each(["https://evil.example", "http://localhost.evil.example", "http://192.168.1.5:3000", "null", "not a url", "file://"])(
    "rejects the Origin %j",
    (origin) => {
      expect(guard(request({ host: "localhost:3000", origin }))).toMatchObject({ allowed: false, code: "FORBIDDEN_ORIGIN" });
    }
  );
});

describe("createRequestGuard configuration", () => {
  it("allows the host and origin of PUBLIC_BASE_URL", () => {
    const guard = createRequestGuard(config({ publicBaseUrl: "https://mcp.example.com" }));

    expect(guard(request({ host: "mcp.example.com", origin: "https://mcp.example.com" }))).toEqual({ allowed: true });
    expect(guard(request({ host: "other.example.com" }))).toMatchObject({ allowed: false });
  });

  it("allows ALLOWED_HOSTS, with or without a port, and the origins served from them", () => {
    const guard = createRequestGuard(config({ allowedHosts: ["mcp.internal", "tools.example.com:8443"] }));

    expect(guard(request({ host: "mcp.internal:3000" }))).toEqual({ allowed: true });
    expect(guard(request({ host: "tools.example.com" }))).toEqual({ allowed: true });
    expect(guard(request({ host: "mcp.internal", origin: "https://mcp.internal" }))).toEqual({ allowed: true });
    expect(guard(request({ host: "evil.example" }))).toMatchObject({ allowed: false, code: "FORBIDDEN_HOST" });
  });

  it("allows exactly the origins in ALLOWED_ORIGINS", () => {
    const guard = createRequestGuard(config({ allowedOrigins: ["https://app.example.com/"] }));

    expect(guard(request({ host: "localhost", origin: "https://app.example.com" }))).toEqual({ allowed: true });
    expect(guard(request({ host: "localhost", origin: "https://app.example.com:444" }))).toMatchObject({ allowed: false });
    expect(guard(request({ host: "localhost", origin: "https://other.example.com" }))).toMatchObject({ allowed: false });
  });

  it("does no Host or Origin checking on a non-loopback bind unless the operator configures it", () => {
    const guard = createRequestGuard(config({ httpHost: "0.0.0.0", enableAuth: true }));

    expect(guard(request({ host: "anything.example", origin: "https://anything.example" }))).toEqual({ allowed: true });
  });

  it("checks a non-loopback bind once ALLOWED_HOSTS is set", () => {
    const guard = createRequestGuard(config({ httpHost: "0.0.0.0", enableAuth: true, allowedHosts: ["mcp.example.com"] }));

    expect(guard(request({ host: "mcp.example.com" }))).toEqual({ allowed: true });
    expect(guard(request({ host: "evil.example" }))).toMatchObject({ allowed: false });
  });
});
