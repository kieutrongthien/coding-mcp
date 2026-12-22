import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import crypto from "node:crypto";
import type { AppServices } from "./bootstrap.js";
import { createMcpServer } from "../mcp/server.js";
import { runWithAuthContext } from "../services/auth/auth-context.js";
import { SecurityError } from "../core/errors.js";
import { HttpMetrics } from "../core/http-metrics.js";
import { isSseMessagePath } from "./http-routes.js";
import { handlePublicAuthEndpoints } from "./http-oauth.js";
import { resolveBaseUrl, resolveClientAddress } from "./http-base-url.js";
import { FailureRateLimiter } from "../core/failure-rate-limiter.js";
import { assertSafeHttpExposure, createRequestGuard } from "./http-security.js";
import { HttpRequestLog, pickHeaders, REQUEST_HEADER_ALLOWLIST, RESPONSE_HEADER_ALLOWLIST } from "./http-request-log.js";

// Failed authentications allowed per client address and window before requests get a 429.
const AUTH_FAILURE_LIMIT = 10;
const AUTH_FAILURE_WINDOW_MS = 60_000;

const UNTHROTTLED_PATHS = new Set(["/healthz", "/readyz", "/metrics"]);

// Probes and public discovery documents never need credentials, so they are never throttled.
function isAuthThrottledPath(pathname: string): boolean {
  return !UNTHROTTLED_PATHS.has(pathname) && !pathname.startsWith("/.well-known/");
}

export async function startHttpServer(services: AppServices): Promise<Server | undefined> {
  if (!services.config.enableHttp) {
    services.logger.warn("HTTP transport disabled by configuration");
    return undefined;
  }

  const exposure = assertSafeHttpExposure(services.config);
  if (exposure.warning) {
    services.logger.warn(exposure.warning);
  }

  const requestGuard = createRequestGuard(services.config);
  const streamableTransports = new Map<string, StreamableTransport>();
  const sseModule = services.config.httpMode === "sse" ? await import("@modelcontextprotocol/sdk/server/sse.js") : undefined;
  const sseTransports = new Map<string, SseMessageTransport>();
  const startedAt = Date.now();
  const metrics = new HttpMetrics();
  const requestLog = new HttpRequestLog(services.config.httpRequestLogFile, services.logger);
  const authFailures = new FailureRateLimiter(AUTH_FAILURE_LIMIT, AUTH_FAILURE_WINDOW_MS);
  const getRequestBaseUrl = (req: IncomingMessage) => resolveBaseUrl(req, services.config);

  const httpServer = createServer(async (req, res) => {
    try {
      await handleHttpRequest(req, res);
    } catch (error) {
      // Anything that escapes the handler would otherwise be an unhandled rejection, which
      // terminates the process: one bad request must never take the server down.
      handleUnexpectedError(services, res, error);
    }
  });

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = crypto.randomUUID();
    const requestStartedAt = Date.now();
    const requestMethod = req.method ?? "";

    // The Host header is client-controlled and not needed to read the path, so it is not used
    // to build the URL (a malformed Host made `new URL` throw).
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendJson(res, 400, { ok: false, error_code: "BAD_REQUEST", message: "Invalid request URL" });
      return;
    }

    // Only the path is logged: query strings can carry credentials or session ids.
    const requestPath = parsedUrl.pathname;
    const throttled = services.authz.enabled && isAuthThrottledPath(requestPath);
    const clientAddress = resolveClientAddress(req, services.config.trustProxy);

    services.logger.info({ request_id: requestId, method: requestMethod, path: requestPath }, "HTTP request received");

    res.once("finish", () => {
      if (throttled && res.statusCode === 401) {
        authFailures.recordFailure(clientAddress);
      }

      const durationMs = Date.now() - requestStartedAt;
      metrics.recordRequest({ statusCode: res.statusCode, durationMs });
      services.logger.info(
        {
          request_id: requestId,
          method: requestMethod,
          path: requestPath,
          status_code: res.statusCode,
          duration_ms: durationMs
        },
        "HTTP request responded"
      );

      requestLog.append({
        timestamp: new Date().toISOString(),
        request_id: requestId,
        method: requestMethod,
        path: requestPath,
        status_code: res.statusCode,
        duration_ms: durationMs,
        http_version: req.httpVersion,
        // The socket is already gone when the client aborted mid-request.
        remote_address: req.socket?.remoteAddress,
        remote_port: req.socket?.remotePort,
        user_agent: req.headers["user-agent"],
        request_headers: pickHeaders(req.headers, REQUEST_HEADER_ALLOWLIST),
        response_headers: pickHeaders(res.getHeaders(), RESPONSE_HEADER_ALLOWLIST)
      });
    });

    const verdict = requestGuard(req);
    if (!verdict.allowed) {
      sendJson(res, 403, { ok: false, error_code: verdict.code, message: verdict.message });
      return;
    }

    if (throttled && authFailures.isBlocked(clientAddress)) {
      sendJson(
        res,
        429,
        { ok: false, error_code: "TOO_MANY_REQUESTS", message: "Too many failed authentication attempts" },
        { "Retry-After": String(authFailures.retryAfterSeconds(clientAddress)) }
      );
      return;
    }

    if (await handlePublicAuthEndpoints({ services, req, res, parsedUrl, sendJson, getRequestBaseUrl })) {
      return;
    }

    if (handleProbeEndpoints(services, req, res, parsedUrl, startedAt, metrics)) {
      return;
    }

    try {
      const auth = services.authz.authenticateHttpRequest(req.headers);
      await services.telemetry.runInSpan(
        "mcp.http.request",
        {
          "http.method": req.method ?? "",
          "http.path": req.url ?? "",
          "mcp.auth.role": auth.role,
          "mcp.auth.key_id": auth.apiKeyId
        },
        async () =>
          await runWithAuthContext(auth, async () => {
            await handleMcpTransportRequest({
              services,
              req,
              res,
              parsedUrl,
              streamableTransports,
              sseModule,
              sseTransports
            });
          })
      );
    } catch (error) {
      handleRequestError(services, req, res, error, getRequestBaseUrl);
    }
  }

  await new Promise<void>((resolve) => {
    httpServer.listen(services.config.httpPort, services.config.httpHost, () => {
      services.logger.info(
        {
          host: services.config.httpHost,
          port: services.config.httpPort,
          mode: services.config.httpMode
        },
        "Coding MCP server listening on HTTP"
      );
      resolve();
    });
  });

  return httpServer;
}

function handleProbeEndpoints(
  services: AppServices,
  req: IncomingMessage,
  res: ServerResponse,
  parsedUrl: URL,
  startedAt: number,
  metrics: HttpMetrics
): boolean {
  if (req.method === "GET" && parsedUrl.pathname === "/healthz") {
    sendJson(res, 200, {
      ok: true,
      status: "healthy",
      uptime_s: Math.floor(process.uptime())
    });
    return true;
  }

  if (req.method === "GET" && parsedUrl.pathname === "/readyz") {
    sendJson(res, 200, {
      ok: true,
      status: "ready",
      projects_count: services.projectRegistry.listProjects().length,
      uptime_s: Math.floor((Date.now() - startedAt) / 1000)
    });
    return true;
  }

  if (req.method === "GET" && parsedUrl.pathname === "/metrics") {
    sendJson(res, 200, {
      ok: true,
      ...metrics.snapshot()
    });
    return true;
  }

  return false;
}

async function handleMcpTransportRequest(input: {
  services: AppServices;
  req: IncomingMessage;
  res: ServerResponse;
  parsedUrl: URL;
  streamableTransports: Map<string, StreamableTransport>;
  sseModule: Awaited<typeof import("@modelcontextprotocol/sdk/server/sse.js")> | undefined;
  sseTransports: Map<string, SseMessageTransport>;
}): Promise<void> {
  const { services, req, res, parsedUrl, streamableTransports, sseModule, sseTransports } = input;

  if (services.config.httpMode === "streamable") {
    await handleStreamableRequest(services, req, res, streamableTransports);
    return;
  }

  if (!sseModule) {
    throw new Error("SSE transport module not initialized");
  }

  if (await handleSseRequest(services, req, res, parsedUrl, sseModule, sseTransports)) {
    return;
  }

  res.statusCode = 404;
  res.end("Not found");
}

async function handleStreamableRequest(
  services: AppServices,
  req: IncomingMessage,
  res: ServerResponse,
  streamableTransports: Map<string, StreamableTransport>
): Promise<void> {
  const sessionId = readSingleHeaderValue(req.headers["mcp-session-id"]);

  if (sessionId) {
    const existingTransport = streamableTransports.get(sessionId);
    if (!existingTransport) {
      res.statusCode = 404;
      res.end("Session not found");
      return;
    }

    await existingTransport.handleRequest(req, res);
    return;
  }

  const newTransport = await createConnectedStreamableTransport(services, streamableTransports);
  await newTransport.handleRequest(req, res);
}

async function handleSseRequest(
  services: AppServices,
  req: IncomingMessage,
  res: ServerResponse,
  parsedUrl: URL,
  sseModule: Awaited<typeof import("@modelcontextprotocol/sdk/server/sse.js")>,
  sseTransports: Map<string, SseMessageTransport>
): Promise<boolean> {
  if (req.method === "GET" && parsedUrl.pathname === "/sse") {
    const transport = new sseModule.SSEServerTransport("/sse", res);
    sseTransports.set(transport.sessionId, transport);

    res.on("close", () => {
      sseTransports.delete(transport.sessionId);
    });

    const sseServer = createMcpServer(services);
    await sseServer.connect(transport);
    return true;
  }

  if (!isSseMessagePath(req.method, parsedUrl.pathname)) {
    return false;
  }

  const sessionId = parsedUrl.searchParams.get("sessionId");
  if (!sessionId) {
    res.statusCode = 400;
    res.end("Missing sessionId parameter");
    return true;
  }

  const transport = sseTransports.get(sessionId);
  if (!transport) {
    res.statusCode = 404;
    res.end("Session not found");
    return true;
  }

  await transport.handlePostMessage(req, res, undefined);
  return true;
}

function handleRequestError(
  services: AppServices,
  req: IncomingMessage,
  res: ServerResponse,
  error: unknown,
  getRequestBaseUrl: (req: IncomingMessage) => string
): void {
  if (services.authz.enabled && error instanceof SecurityError) {
    const message = error instanceof Error ? error.message : "Unauthorized";
    const resourceMetadataUrl = `${getRequestBaseUrl(req)}/.well-known/oauth-protected-resource`;
    sendJson(
      res,
      401,
      {
        ok: false,
        error_code: "UNAUTHORIZED",
        message
      },
      { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"` }
    );
    return;
  }

  services.logger.error({ error }, "Failed to handle MCP HTTP request");
  res.statusCode = 500;
  res.end("internal error");
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: Record<string, unknown>,
  headers?: Record<string, string>
): void {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json");
  for (const [key, value] of Object.entries(headers ?? {})) {
    res.setHeader(key, value);
  }
  res.end(JSON.stringify(payload));
}

function handleUnexpectedError(services: AppServices, res: ServerResponse, error: unknown): void {
  services.logger.error({ error }, "Unhandled error while serving HTTP request");

  if (res.headersSent || res.writableEnded || res.destroyed) {
    res.destroy();
    return;
  }

  try {
    sendJson(res, 500, { ok: false, error_code: "INTERNAL_ERROR", message: "internal error" });
  } catch {
    res.destroy();
  }
}

type StreamableTransport = {
  handleRequest: (req: IncomingMessage, res: ServerResponse, parsedBody?: unknown) => Promise<void>;
};

type SseMessageTransport = {
  handlePostMessage: (req: IncomingMessage, res: ServerResponse, parsedBody?: unknown) => Promise<void>;
};

async function createConnectedStreamableTransport(
  services: AppServices,
  transportsBySessionId: Map<string, StreamableTransport>
): Promise<StreamableTransport> {
  const transport = await createStreamableTransportWithHooks({
    onSessionInitialized: (sessionId, initializedTransport) => {
      transportsBySessionId.set(sessionId, initializedTransport);
    },
    onSessionClosed: (sessionId) => {
      transportsBySessionId.delete(sessionId);
    }
  });
  const server = createMcpServer(services);
  await server.connect(transport as never);
  return transport;
}

async function createStreamableTransportWithHooks(options?: {
  onSessionInitialized?: (sessionId: string, transport: StreamableTransport) => void;
  onSessionClosed?: (sessionId: string) => void;
}): Promise<StreamableTransport> {
  const streamableModule = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const transport: StreamableTransport = new streamableModule.StreamableHTTPServerTransport({
    // Stateful mode is required when reusing a transport instance across requests.
    sessionIdGenerator: () => crypto.randomUUID(),
    onsessioninitialized: (sessionId: string) => {
      options?.onSessionInitialized?.(sessionId, transport);
    },
    onsessionclosed: (sessionId: string) => {
      options?.onSessionClosed?.(sessionId);
    }
  });

  return transport;
}

function readSingleHeaderValue(value: string | string[] | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  return Array.isArray(value) ? value[0] : value;
}
