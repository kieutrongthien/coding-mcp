import type { IncomingMessage } from "node:http";
import { ValidationError } from "../core/errors.js";

export interface HttpSecurityConfig {
  httpHost: string;
  httpPort: number;
  enableAuth: boolean;
  allowInsecureHttp: boolean;
  allowedHosts: readonly string[];
  allowedOrigins: readonly string[];
  publicBaseUrl?: string | undefined;
}

export type RequestVerdict = { allowed: true } | { allowed: false; code: "FORBIDDEN_HOST" | "FORBIDDEN_ORIGIN"; message: string };

const HOST_HEADER = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::\d{1,5})?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV4_LOOPBACK = /^127\.(?:\d{1,3}\.){2}\d{1,3}$/;

export function isLoopbackHost(host: string): boolean {
  const normalized = stripBrackets(host.trim().toLowerCase());
  return normalized === "localhost" || normalized === "::1" || IPV4_LOOPBACK.test(normalized);
}

/**
 * A server that executes commands and writes files must not be reachable by everyone on a network
 * without credentials. Binding beyond loopback with authentication off is refused unless the
 * operator opts in explicitly.
 */
export function assertSafeHttpExposure(config: Pick<HttpSecurityConfig, "httpHost" | "httpPort" | "enableAuth" | "allowInsecureHttp">): { warning?: string } {
  if (config.enableAuth || isLoopbackHost(config.httpHost)) {
    return {};
  }

  if (config.allowInsecureHttp) {
    return {
      warning: `HTTP transport is exposed on ${config.httpHost}:${config.httpPort} without authentication (ALLOW_INSECURE_HTTP=true). Anyone who can reach it can read and write project files and run allowlisted commands.`
    };
  }

  throw new ValidationError(
    `Refusing to start: the HTTP server would listen on ${config.httpHost}:${config.httpPort} without authentication. ` +
      "Enable authentication (ENABLE_AUTH=true with AUTH_API_KEYS), bind to 127.0.0.1, " +
      "or set ALLOW_INSECURE_HTTP=true to accept the risk.",
    { host: config.httpHost, port: config.httpPort }
  );
}

/**
 * Host and Origin validation, as the MCP transport specification requires, against DNS rebinding:
 * a web page can make a browser send requests to a server on localhost under an attacker's
 * domain name. The check is active when the server is bound to loopback (the exposed case) or
 * when the operator configured ALLOWED_HOSTS / ALLOWED_ORIGINS; requests without an Origin header
 * (every non-browser client) are unaffected.
 */
export function createRequestGuard(config: HttpSecurityConfig): (req: IncomingMessage) => RequestVerdict {
  const loopbackBound = isLoopbackHost(config.httpHost);
  const hostCheckActive = loopbackBound || config.allowedHosts.length > 0;
  const originCheckActive = hostCheckActive || config.allowedOrigins.length > 0;

  const allowedHostnames = new Set<string>();
  for (const entry of config.allowedHosts) {
    const hostname = hostnameOf(entry);
    if (hostname) {
      allowedHostnames.add(hostname);
    }
  }

  const publicUrl = parseUrl(config.publicBaseUrl);
  if (publicUrl) {
    allowedHostnames.add(stripBrackets(publicUrl.hostname.toLowerCase()));
  }

  if (loopbackBound) {
    for (const name of ["localhost", "127.0.0.1", "::1", stripBrackets(config.httpHost.toLowerCase())]) {
      allowedHostnames.add(name);
    }
  }

  const allowedOrigins = new Set<string>();
  for (const entry of config.allowedOrigins) {
    const origin = parseUrl(entry)?.origin;
    if (origin) {
      allowedOrigins.add(origin);
    }
  }
  if (publicUrl) {
    allowedOrigins.add(publicUrl.origin);
  }

  return (req) => {
    if (hostCheckActive) {
      const host = singleHeader(req.headers.host);
      if (host !== undefined && !isAllowedHost(host)) {
        return { allowed: false, code: "FORBIDDEN_HOST", message: "Host header is not allowed" };
      }
    }

    const origin = singleHeader(req.headers.origin);
    if (originCheckActive && origin !== undefined && !isAllowedOrigin(origin)) {
      return { allowed: false, code: "FORBIDDEN_ORIGIN", message: "Origin is not allowed" };
    }

    return { allowed: true };
  };

  function isAllowedHost(host: string): boolean {
    const hostname = hostnameOf(host);
    if (!hostname) {
      return false;
    }

    // An IP literal cannot be produced by DNS rebinding, so it is always acceptable.
    return isIpLiteral(hostname) || allowedHostnames.has(hostname);
  }

  function isAllowedOrigin(origin: string): boolean {
    const url = parseUrl(origin);
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
      return false;
    }

    const hostname = stripBrackets(url.hostname.toLowerCase());
    return allowedOrigins.has(url.origin) || allowedHostnames.has(hostname) || (loopbackBound && isLoopbackHost(hostname));
  }
}

function hostnameOf(hostHeader: string): string | undefined {
  const match = HOST_HEADER.exec(hostHeader.trim());
  return match?.[1] ? stripBrackets(match[1].toLowerCase()) : undefined;
}

function isIpLiteral(hostname: string): boolean {
  return IPV4.test(hostname) || hostname.includes(":");
}

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function parseUrl(value: string | undefined): URL | undefined {
  if (!value) {
    return undefined;
  }

  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
