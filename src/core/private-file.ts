import fs from "node:fs";
import path from "node:path";

/**
 * Makes sure a log file exists and is readable/writable only by its owner (0600).
 * Logs can contain request metadata and operation details, so a world-readable default
 * umask must not expose them. Tightening is best effort: some filesystems (and Windows)
 * do not support POSIX modes, and a failure here must not stop the server.
 */
export function ensurePrivateFile(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  try {
    fs.closeSync(fs.openSync(filePath, "a", 0o600));
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best effort, see above. Later appends report real I/O problems.
  }
}
