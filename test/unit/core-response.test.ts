import { describe, expect, it } from "vitest";
import {
  AppError,
  ConflictError,
  NotFoundError,
  SecurityError,
  ValidationError,
  asAppError
} from "../../src/core/errors.js";
import { failure, safeExecute, success } from "../../src/core/response.js";
import type { RequestContext } from "../../src/core/types.js";

function makeContext(overrides: Partial<RequestContext> = {}): RequestContext {
  return { requestId: "req-1", startedAt: Date.now() - 5, operation: "test_op", projectId: "proj-1", ...overrides };
}

describe("errors", () => {
  it("assigns stable codes and names to each error class", () => {
    expect(new ValidationError("x")).toMatchObject({ code: "VALIDATION_ERROR", name: "ValidationError" });
    expect(new SecurityError("x")).toMatchObject({ code: "SECURITY_ERROR", name: "SecurityError" });
    expect(new NotFoundError("x")).toMatchObject({ code: "NOT_FOUND", name: "NotFoundError" });
    expect(new ConflictError("x", { a: 1 })).toMatchObject({ code: "CONFLICT", details: { a: 1 } });
  });

  it("asAppError keeps AppError instances and wraps everything else", () => {
    const original = new SecurityError("nope");
    expect(asAppError(original)).toBe(original);

    const wrapped = asAppError(new Error("boom"));
    expect(wrapped).toBeInstanceOf(AppError);
    expect(wrapped).toMatchObject({ code: "INTERNAL_ERROR", message: "boom" });

    expect(asAppError("string failure")).toMatchObject({ code: "INTERNAL_ERROR", message: "Unknown failure" });
  });
});

describe("response helpers", () => {
  it("success builds an ok envelope with request metadata", () => {
    const result = success(makeContext(), { value: 1 }, ["careful"]);

    expect(result).toMatchObject({
      ok: true,
      operation: "test_op",
      project_id: "proj-1",
      data: { value: 1 },
      warnings: ["careful"],
      errors: [],
      request_id: "req-1"
    });
    expect(result.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("failure maps AppError code, message and details", () => {
    const result = failure(makeContext(), new NotFoundError("missing", { id: "p1" }));

    expect(result).toMatchObject({
      ok: false,
      operation: "test_op",
      error_code: "NOT_FOUND",
      message: "missing",
      details: { id: "p1" },
      request_id: "req-1"
    });
  });

  it("safeExecute returns success for resolved actions and failure for thrown errors", async () => {
    const ok = await safeExecute(makeContext(), async () => "done");
    expect(ok).toMatchObject({ ok: true, data: "done" });

    const bad = await safeExecute(makeContext(), async () => {
      throw new ValidationError("bad input");
    });
    expect(bad).toMatchObject({ ok: false, error_code: "VALIDATION_ERROR", message: "bad input" });
  });
});
