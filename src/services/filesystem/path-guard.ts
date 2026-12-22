import fs from "node:fs";
import path from "node:path";
import { NotFoundError, SecurityError } from "../../core/errors.js";
import { isProtectedPath, normalizeProjectPath } from "../../core/policies.js";

export interface PathGuardOptions {
  protectedPaths: string[];
}

export class PathGuard {
  constructor(private readonly options: PathGuardOptions) {}

  /**
   * Resolves a user path inside the project. Besides the lexical check it follows symlinks, so a
   * link inside the project cannot be used to read or write outside it.
   */
  resolve(projectRoot: string, userPath: string): string {
    const target = normalizeProjectPath(projectRoot, userPath);
    assertInsideRealRoot(projectRoot, target);
    return target;
  }

  assertExists(target: string): void {
    if (!fs.existsSync(target)) {
      throw new NotFoundError("Path not found", { target });
    }
  }

  assertMutationAllowed(projectRoot: string, targetPath: string): void {
    const normalized = path.resolve(targetPath);
    if (isProtectedPath(projectRoot, normalized, this.options.protectedPaths)) {
      throw new SecurityError("Operation blocked for protected path", {
        targetPath: normalized
      });
    }

    // Check again on the real location so a symlink inside the project cannot be used
    // to reach a protected path (e.g. link -> .git) or to leave the project root.
    const realRoot = realLocation(projectRoot);
    const realTarget = assertInsideRealRoot(projectRoot, normalized);
    if (isProtectedPath(realRoot, realTarget, this.options.protectedPaths)) {
      throw new SecurityError("Operation blocked for protected path", {
        targetPath: normalized
      });
    }
  }
}

function assertInsideRealRoot(projectRoot: string, target: string): string {
  const realRoot = realLocation(projectRoot);
  const realTarget = realLocation(target);
  const relative = path.relative(realRoot, realTarget);

  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new SecurityError("Path resolves outside project root", { targetPath: path.resolve(target) });
  }

  return realTarget;
}

const MAX_SYMLINK_HOPS = 40;

/**
 * Where a path really lives once symlinks are resolved. Works for paths that do not exist yet
 * (the longest existing prefix is resolved and the rest appended) and for dangling symlinks
 * (their target is followed by hand, because realpath fails on them).
 */
function realLocation(target: string, hops = 0): string {
  if (hops > MAX_SYMLINK_HOPS) {
    throw new SecurityError("Too many levels of symbolic links", { target });
  }

  const resolved = path.resolve(target);
  let current = resolved;
  const missing: string[] = [];

  while (!lexists(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    missing.unshift(path.basename(current));
    current = parent;
  }

  if (fs.lstatSync(current).isSymbolicLink()) {
    const destination = path.resolve(path.dirname(current), fs.readlinkSync(current));
    return realLocation(path.join(destination, ...missing), hops + 1);
  }

  return path.join(fs.realpathSync(current), ...missing);
}

function lexists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}
