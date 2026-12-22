import fs from "node:fs";
import type { AppLogger } from "./logger.js";
import { ensurePrivateFile } from "./private-file.js";

export interface AuditEvent {
  timestamp: string;
  request_id: string;
  project_id?: string;
  operation: string;
  actor: string;
  details?: Record<string, unknown>;
}

export class AuditLogger {
  constructor(
    private readonly auditLogFile: string,
    private readonly logger: AppLogger
  ) {
    ensurePrivateFile(this.auditLogFile);
  }

  append(event: AuditEvent): void {
    const line = JSON.stringify(event);
    fs.appendFileSync(this.auditLogFile, `${line}\n`, "utf8");
    this.logger.info({ event }, "Audit event recorded");
  }
}
