import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpRequestLog, pickHeaders } from "../../src/main/http-request-log.js";
import type { AppLogger } from "../../src/core/logger.js";

const logger = { warn: vi.fn() } as unknown as AppLogger;

describe("pickHeaders", () => {
  it("keeps only allowlisted headers, whatever their case", () => {
    const picked = pickHeaders(
      { "User-Agent": "x", Authorization: "Bearer secret", "x-api-key": "secret", cookie: "a=b", "content-type": "text/plain" },
      ["user-agent", "content-type"]
    );

    expect(picked).toEqual({ "user-agent": "x", "content-type": "text/plain" });
  });

  it("drops header values that are undefined", () => {
    expect(pickHeaders({ accept: undefined }, ["accept"])).toEqual({});
  });
});

describe("HttpRequestLog", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "http-request-log-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

  it.skipIf(process.platform === "win32")("tightens permissions of an existing world-readable log", () => {
    const file = path.join(dir, "requests.log");
    fs.writeFileSync(file, "old\n", { mode: 0o644 });
    fs.chmodSync(file, 0o644);

    new HttpRequestLog(file, logger);

    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, "utf8")).toBe("old\n");
  });

  it("appends one JSON object per line", async () => {
    const file = path.join(dir, "requests.log");
    const log = new HttpRequestLog(file, logger);

    log.append({ a: 1 });
    log.append({ b: 2 });
    await settle();

    expect(fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("rotates to <file>.1 once the size limit is reached", async () => {
    const file = path.join(dir, "requests.log");
    const log = new HttpRequestLog(file, logger, 100);

    log.append({ pad: "x".repeat(80) });
    await settle();
    log.append({ pad: "y".repeat(80) });
    await settle();

    expect(fs.readFileSync(`${file}.1`, "utf8")).toContain("xxxx");
    expect(fs.readFileSync(file, "utf8")).toContain("yyyy");
    expect(fs.readFileSync(file, "utf8")).not.toContain("xxxx");
  });
});
