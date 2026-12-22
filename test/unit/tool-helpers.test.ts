import { describe, expect, it, vi } from "vitest";
import { SecurityError } from "../../src/core/errors.js";
import type { AppServices } from "../../src/main/bootstrap.js";
import { encodeToolResult, executeOperation } from "../../src/mcp/tools/tool-helpers.js";
import { runWithAuthContext } from "../../src/services/auth/auth-context.js";

function makeServices(authz: { enabled: boolean; authorizeOperation: (op: string, role: string) => void }, enableHttp = true) {
  const runInSpan = vi.fn(async (_name: string, _attrs: Record<string, unknown>, action: () => Promise<unknown>) => await action());
  const services = {
    config: { enableHttp },
    authz,
    telemetry: { runInSpan },
    createContext: (operation: string, projectId?: string) => ({ requestId: "r1", startedAt: Date.now(), operation, projectId })
  } as unknown as AppServices;

  return { services, runInSpan };
}

const openAuthz = { enabled: false, authorizeOperation: vi.fn() };

describe("encodeToolResult", () => {
  it("returns pretty JSON text and the same structured content", () => {
    const response = { ok: true as const, operation: "op", data: { a: 1 }, warnings: [], errors: [] };
    const encoded = encodeToolResult(response);

    expect(encoded.structuredContent).toBe(response);
    expect(encoded.content).toEqual([{ type: "text", text: JSON.stringify(response, null, 2) }]);
  });
});

describe("executeOperation", () => {
  it("wraps successful actions in a traced ok response", async () => {
    const { services, runInSpan } = makeServices(openAuthz);
    const result = await executeOperation(services, "list_projects", async () => ({ items: [] }), "p1");

    expect(result.structuredContent).toMatchObject({ ok: true, operation: "list_projects", project_id: "p1", data: { items: [] } });
    expect(runInSpan).toHaveBeenCalledWith(
      "mcp.tool.list_projects",
      { "mcp.operation": "list_projects", "mcp.project_id": "p1", "mcp.transport": "http" },
      expect.any(Function)
    );
  });

  it("reports stdio transport and an empty project id when not applicable", async () => {
    const { services, runInSpan } = makeServices(openAuthz, false);
    await executeOperation(services, "op", async () => ({}));

    expect(runInSpan).toHaveBeenCalledWith("mcp.tool.op", expect.objectContaining({ "mcp.project_id": "", "mcp.transport": "stdio" }), expect.any(Function));
  });

  it("converts thrown errors into failure responses", async () => {
    const { services } = makeServices(openAuthz);
    const result = await executeOperation(services, "op", async () => {
      throw new SecurityError("denied");
    });

    expect(result.structuredContent).toMatchObject({ ok: false, error_code: "SECURITY_ERROR", message: "denied" });
  });

  it("authorizes the operation against the caller's role when authz is enabled", async () => {
    const authorizeOperation = vi.fn((_op: string, role: string) => {
      if (role === "viewer") throw new SecurityError("Operation forbidden for role");
    });
    const { services } = makeServices({ enabled: true, authorizeOperation });
    const action = vi.fn(async () => ({ done: true }));

    const denied = await runWithAuthContext({ apiKeyId: "k1", role: "viewer" }, () => executeOperation(services, "write_file", action));
    expect(denied.structuredContent).toMatchObject({ ok: false, error_code: "SECURITY_ERROR" });
    expect(action).not.toHaveBeenCalled();

    const allowed = await runWithAuthContext({ apiKeyId: "k2", role: "admin" }, () => executeOperation(services, "write_file", action));
    expect(allowed.structuredContent).toMatchObject({ ok: true, data: { done: true } });
    expect(authorizeOperation).toHaveBeenCalledWith("write_file", "admin");
  });
});
