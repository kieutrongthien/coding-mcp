import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { resolveBaseUrl, resolveClientAddress, type BaseUrlConfig } from "../../src/main/http-base-url.js";

const config = (overrides: Partial<BaseUrlConfig> = {}): BaseUrlConfig => ({
  publicBaseUrl: undefined,
  trustProxy: false,
  httpHost: "127.0.0.1",
  httpPort: 3000,
  ...overrides
});

const request = (headers: Record<string, string | string[]>) => ({ headers }) as unknown as IncomingMessage;

describe("resolveBaseUrl", () => {
  it("uses the configured public base URL, without a trailing slash", () => {
    expect(resolveBaseUrl(request({ host: "evil.example" }), config({ publicBaseUrl: "https://mcp.example.com/" }))).toBe(
      "https://mcp.example.com"
    );
  });

  it("derives the base URL from the Host header when nothing is configured", () => {
    expect(resolveBaseUrl(request({ host: "localhost:3000" }), config())).toBe("http://localhost:3000");
  });

  it("ignores X-Forwarded-* headers unless the proxy is trusted", () => {
    const headers = { host: "localhost:3000", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" };

    expect(resolveBaseUrl(request(headers), config())).toBe("http://localhost:3000");
    expect(resolveBaseUrl(request(headers), config({ trustProxy: true }))).toBe("https://evil.example");
  });

  it("accepts the first value of repeated headers", () => {
    expect(resolveBaseUrl(request({ host: ["a.example", "b.example"] }), config())).toBe("http://a.example");
  });

  it("only accepts http and https as forwarded protocol", () => {
    const headers = { host: "localhost:3000", "x-forwarded-proto": "javascript" };

    expect(resolveBaseUrl(request(headers), config({ trustProxy: true }))).toBe("http://localhost:3000");
  });

  it.each(['a"b', "a b", "a.com/path", "a.com\r\nX-Injected: 1", "user@a.com", "a.com:99999999", ""])(
    "falls back to the listen address for the unsafe Host %j",
    (host) => {
      expect(resolveBaseUrl(request({ host }), config())).toBe("http://127.0.0.1:3000");
    }
  );

  it("falls back to the listen address when there is no Host header, mapping wildcard binds to localhost", () => {
    expect(resolveBaseUrl(request({}), config({ httpHost: "0.0.0.0", httpPort: 8080 }))).toBe("http://localhost:8080");
    expect(resolveBaseUrl(request({}), config({ httpHost: "::", httpPort: 8080 }))).toBe("http://localhost:8080");
    expect(resolveBaseUrl(request({}), config({ httpHost: "::1", httpPort: 8080 }))).toBe("http://[::1]:8080");
  });

  it("accepts bracketed IPv6 Host values", () => {
    expect(resolveBaseUrl(request({ host: "[::1]:3000" }), config())).toBe("http://[::1]:3000");
  });
});

describe("resolveClientAddress", () => {
  const withSocket = (headers: Record<string, string | string[]>, remoteAddress?: string) =>
    ({ headers, socket: remoteAddress === undefined ? null : { remoteAddress } }) as unknown as IncomingMessage;

  it("uses the socket address and ignores X-Forwarded-For by default", () => {
    expect(resolveClientAddress(withSocket({ "x-forwarded-for": "1.2.3.4" }, "10.0.0.1"), false)).toBe("10.0.0.1");
  });

  it("uses the first X-Forwarded-For entry behind a trusted proxy", () => {
    expect(resolveClientAddress(withSocket({ "x-forwarded-for": "1.2.3.4, 10.0.0.9" }, "10.0.0.1"), true)).toBe("1.2.3.4");
  });

  it("falls back to the socket address when the trusted proxy sent no header", () => {
    expect(resolveClientAddress(withSocket({}, "10.0.0.1"), true)).toBe("10.0.0.1");
  });

  it("does not throw once the socket is gone", () => {
    expect(resolveClientAddress(withSocket({}), false)).toBe("unknown");
  });
});
