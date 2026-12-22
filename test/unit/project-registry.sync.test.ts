import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { JsonRegistryStore } from "../../src/services/project-registry/registry-store-json.js";
import { ProjectRegistryService } from "../../src/services/project-registry/project-registry.service.js";
import { ProjectScanner } from "../../src/services/project-registry/project-scanner.js";

function makeWorkspace() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "registry-sync-"));
  const root = path.join(work, "root");
  fs.mkdirSync(path.join(root, "proj1"), { recursive: true });
  return { work, root, registryPath: path.join(work, "registry.json") };
}

describe("ProjectRegistryService first run (roots come from the environment)", () => {
  it("scans the configured roots on the first refresh when the persisted registry is empty", () => {
    const { root, registryPath } = makeWorkspace();
    const store = new JsonRegistryStore(registryPath);
    const service = new ProjectRegistryService(new ProjectScanner([root]), store);

    // This is the exact sequence bootstrap() performs.
    expect(service.listProjects()).toEqual([]);
    const refreshed = service.refresh();

    expect(refreshed.refreshed).toBe(1);
    expect(service.listProjects().map((project) => project.name)).toEqual(["proj1"]);
    expect(service.listRoots()).toEqual([path.resolve(root)]);
    expect(store.load().roots).toEqual([path.resolve(root)]);
  });
});

describe("ProjectRegistryService store syncing", () => {
  it("does not re-read the registry file while it is unchanged", () => {
    const { root, registryPath } = makeWorkspace();
    const store = new JsonRegistryStore(registryPath);
    const service = new ProjectRegistryService(new ProjectScanner([root]), store);
    service.refresh();
    const load = vi.spyOn(store, "load");

    service.listProjects();
    service.listProjects();
    service.listRoots();

    expect(load).not.toHaveBeenCalled();
  });

  it("picks up changes written to the registry file by another process", () => {
    const { work, root, registryPath } = makeWorkspace();
    const store = new JsonRegistryStore(registryPath);
    const service = new ProjectRegistryService(new ProjectScanner([root]), store);
    service.refresh();
    expect(service.listProjects()).toHaveLength(1);

    const otherRoot = path.join(work, "other");
    fs.mkdirSync(path.join(otherRoot, "proj2"), { recursive: true });
    const otherProcess = new ProjectRegistryService(new ProjectScanner([]), new JsonRegistryStore(registryPath));
    otherProcess.addRoot(otherRoot);

    expect(service.listProjects().map((project) => project.name).sort()).toEqual(["proj1", "proj2"]);
    expect(service.listRoots()).toContain(path.resolve(otherRoot));
  });

  it("keeps the in-memory roots when the registry file is reset to no roots", () => {
    const { root, registryPath } = makeWorkspace();
    const store = new JsonRegistryStore(registryPath);
    const service = new ProjectRegistryService(new ProjectScanner([root]), store);
    service.refresh();

    store.save([], []);
    fs.utimesSync(registryPath, new Date(), new Date(Date.now() + 5000));

    expect(service.listRoots()).toEqual([path.resolve(root)]);
  });
});
