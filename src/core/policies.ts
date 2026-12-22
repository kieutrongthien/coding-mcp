import path from "node:path";
import { SecurityError } from "./errors.js";

export function normalizeProjectPath(projectRoot: string, userPath: string): string {
  const normalized = path.resolve(projectRoot, userPath);
  const relative = path.relative(projectRoot, normalized);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new SecurityError("Path traversal outside project root is not allowed", {
      projectRoot,
      userPath
    });
  }

  return normalized;
}

// Git metadata directory names, including the aliases some filesystems resolve to it:
// case variants, NTFS trailing dots/spaces, short names (GIT~1) and alternate data streams.
const GIT_DIR_SEGMENT = /^(?:\.git|git~\d+)[. ]*(?::.*)?$/i;

export function isGitMetadataPath(relativePath: string): boolean {
  return relativePath.split("/").some((segment) => GIT_DIR_SEGMENT.test(segment));
}

/**
 * Git metadata (.git, at any depth) is always protected, regardless of PROTECTED_PATHS:
 * .git/config and .git/hooks name programs that git runs, so letting file tools write
 * there would bypass the command allowlist.
 */
export function isProtectedPath(projectRoot: string, targetAbsolutePath: string, protectedPaths: string[]): boolean {
  const relative = path.relative(projectRoot, targetAbsolutePath).replaceAll("\\", "/");
  if (isGitMetadataPath(relative)) {
    return true;
  }

  return protectedPaths.some((entry) => relative === entry || relative.startsWith(`${entry}/`));
}

export function truncateText(content: string, maxBytes: number): { truncated: boolean; value: string } {
  const size = Buffer.byteLength(content, "utf8");
  if (size <= maxBytes) {
    return { truncated: false, value: content };
  }

  const truncated = content.slice(0, Math.max(0, maxBytes));
  return { truncated: true, value: truncated };
}
