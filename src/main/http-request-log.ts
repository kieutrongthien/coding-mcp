import fs from "node:fs";
import type { AppLogger } from "../core/logger.js";
import { ensurePrivateFile } from "../core/private-file.js";

// Credentials (authorization, x-api-key, cookies, ...) must never reach the log, so headers
// are allowlisted instead of filtered by a denylist that new secret headers would slip past.
export const REQUEST_HEADER_ALLOWLIST = ["user-agent", "content-type", "content-length", "accept", "origin", "host"] as const;
export const RESPONSE_HEADER_ALLOWLIST = ["content-type", "content-length"] as const;

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export function pickHeaders(headers: Record<string, unknown>, allowlist: readonly string[]): Record<string, unknown> {
  const allowed = new Set(allowlist.map((name) => name.toLowerCase()));
  const picked: Record<string, unknown> = {};

  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && allowed.has(name.toLowerCase())) {
      picked[name.toLowerCase()] = value;
    }
  }

  return picked;
}

/** Append-only JSON-lines request log: owner-only file, rotated to `<file>.1` at a size limit. */
export class HttpRequestLog {
  private size: number;

  constructor(
    private readonly filePath: string,
    private readonly logger: AppLogger,
    private readonly maxBytes: number = DEFAULT_MAX_BYTES
  ) {
    ensurePrivateFile(filePath);
    this.size = fs.statSync(filePath).size;
  }

  append(payload: Record<string, unknown>): void {
    const line = `${JSON.stringify(payload)}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");

    if (this.size > 0 && this.size + lineBytes > this.maxBytes) {
      this.rotate();
    }

    this.size += lineBytes;
    fs.appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 }, (error) => {
      if (error) {
        this.logger.warn({ error }, "Failed to append HTTP request log");
      }
    });
  }

  private rotate(): void {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.1`);
    } catch (error) {
      this.logger.warn({ error }, "Failed to rotate HTTP request log");
    }

    ensurePrivateFile(this.filePath);
    this.size = 0;
  }
}
