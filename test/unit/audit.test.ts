import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditLogger } from "../../src/core/audit.js";
import type { AppLogger } from "../../src/core/logger.js";

const logger = { info: vi.fn() } as unknown as AppLogger;

describe("AuditLogger", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const event = { timestamp: "2026-01-01T00:00:00.000Z", request_id: "r1", operation: "write_file", actor: "mcp-client" };

  it("appends one JSON line per event", () => {
    const file = path.join(dir, "nested", "audit.log");
    new AuditLogger(file, logger).append(event);

    expect(JSON.parse(fs.readFileSync(file, "utf8").trim())).toMatchObject({ operation: "write_file" });
  });

  it.skipIf(process.platform === "win32")("keeps the audit log readable only by its owner, even if it already existed", () => {
    const file = path.join(dir, "audit.log");
    fs.writeFileSync(file, "", { mode: 0o644 });
    fs.chmodSync(file, 0o644);

    const audit = new AuditLogger(file, logger);
    audit.append(event);

    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
