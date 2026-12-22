import { describe, expect, it, vi } from "vitest";
import { createTelemetryService } from "../../src/core/telemetry.js";
import type { AppLogger } from "../../src/core/logger.js";

const logger = { info: vi.fn() } as unknown as AppLogger;
const config = { enabled: false, serviceName: "test-svc", endpoint: "http://127.0.0.1:1/v1/traces", headers: {} };

describe("createTelemetryService", () => {
  it("passes through the action when disabled", async () => {
    const telemetry = createTelemetryService(config, logger);
    await expect(telemetry.runInSpan("op", { a: 1 }, async () => "ok")).resolves.toBe("ok");
  });

  it("runs actions inside a span when enabled and logs startup", async () => {
    const telemetry = createTelemetryService({ ...config, enabled: true }, logger);

    await expect(telemetry.runInSpan("op", { k: "v", n: 1, b: true }, async () => 42)).resolves.toBe(42);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ service: "test-svc" }), "OpenTelemetry tracing enabled");
  });

  it("rethrows errors from the action when enabled", async () => {
    const telemetry = createTelemetryService({ ...config, enabled: true }, logger);

    await expect(
      telemetry.runInSpan("op", {}, async () => {
        throw new Error("traced failure");
      })
    ).rejects.toThrow("traced failure");
  });
});
