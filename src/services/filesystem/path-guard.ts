import fs from "node:fs";
import path from "node:path";
import { NotFoundError, SecurityError } from "../../core/errors.js";
import { isProtectedPath, normalizeProjectPath } from "../../core/policies.js";

export interface PathGuardOptions {
  protectedPaths: string[];
}

export class PathGuard {
  constructor(private readonly options: PathGuardOptions) {}

  resolve(projectRoot: string, userPath: string): string {
    return normalizeProjectPath(projectRoot, userPath);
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
    const realRoot = realpathOrSelf(projectRoot);
    const realTarget = realpathOfNearestAncestor(normalized);
    const relative = path.relative(realRoot, realTarget);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new SecurityError("Path resolves outside project root", { targetPath: normalized });
    }

    if (isProtectedPath(realRoot, realTarget, this.options.protectedPaths)) {
      throw new SecurityError("Operation blocked for protected path", {
        targetPath: normalized
      });
    }
  }
}

function realpathOrSelf(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

// Resolves symlinks in the longest existing prefix of the path and re-appends the rest,
// so the check also works for files that are about to be created.
function realpathOfNearestAncestor(target: string): string {
  let current = target;
  const rest: string[] = [];

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return target;
    }
    rest.unshift(path.basename(current));
    current = parent;
  }

  return path.join(realpathOrSelf(current), ...rest);
}
