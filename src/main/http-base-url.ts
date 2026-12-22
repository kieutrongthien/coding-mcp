import type { IncomingMessage } from "node:http";

export interface BaseUrlConfig {
  publicBaseUrl?: string | undefined;
  trustProxy: boolean;
  httpHost: string;
  httpPort: number;
}

const HOST_PATTERN = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/;

/**
 * Base URL that is advertised in OAuth metadata and in the WWW-Authenticate challenge.
 *
 * It is never taken blindly from the request: a configured PUBLIC_BASE_URL wins, forwarded
 * headers are only honoured behind a trusted proxy, and anything that is not a plain host[:port]
 * falls back to the address the server listens on. That keeps client-controlled headers from
 * redirecting OAuth clients (and their secrets) elsewhere or injecting into response headers.
 */
export function resolveBaseUrl(req: IncomingMessage, config: BaseUrlConfig): string {
  if (config.publicBaseUrl) {
    return config.publicBaseUrl.replace(/\/+$/, "");
  }

  const protocol = resolveProtocol(req, config.trustProxy);
  const host = config.trustProxy ? firstHeaderValue(req.headers["x-forwarded-host"]) ?? firstHeaderValue(req.headers.host) : firstHeaderValue(req.headers.host);

  if (host && isSafeHost(host)) {
    return `${protocol}://${host}`;
  }

  return `${protocol}://${listenAddress(config)}`;
}

/** Address used to attribute failed authentication attempts to a client. */
export function resolveClientAddress(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = firstHeaderValue(req.headers["x-forwarded-for"])?.split(",")[0]?.trim();
    if (forwarded) {
      return forwarded;
    }
  }

  return req.socket?.remoteAddress ?? "unknown";
}

function resolveProtocol(req: IncomingMessage, trustProxy: boolean): "http" | "https" {
  if (!trustProxy) {
    return "http";
  }

  const forwarded = firstHeaderValue(req.headers["x-forwarded-proto"])?.toLowerCase();
  return forwarded === "https" ? "https" : "http";
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  const trimmed = first?.split(",")[0]?.trim();
  return trimmed ? trimmed : undefined;
}

function isSafeHost(host: string): boolean {
  const match = HOST_PATTERN.exec(host);
  if (!match) {
    return false;
  }

  return match[1] === undefined || Number(match[1]) <= 65535;
}

function listenAddress(config: BaseUrlConfig): string {
  const { httpHost, httpPort } = config;
  if (httpHost === "0.0.0.0" || httpHost === "::") {
    return `localhost:${httpPort}`;
  }

  return httpHost.includes(":") ? `[${httpHost}]:${httpPort}` : `${httpHost}:${httpPort}`;
}
