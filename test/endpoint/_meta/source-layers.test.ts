import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./org-scope-predicates.js";
import { manifestGroups } from "./manifest-groups.js";
import {
  FOLDER_IN_MODULE,
  LAYERS,
  MODULE_FOLDERS,
  inLayer,
  layerDirs,
  layerOf,
  movedDomains,
} from "../../helpers/source-layers.js";

/**
 * The layer helper the path-based guards share (M70 T70.7), held to the tree.
 *
 * A guard that derives its population from `layerDirs` sees a moved domain
 * only if the helper does, so this is where "the guards still find the moved
 * files" is proved once instead of per guard.
 */

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

describe("source layers (M70 T70.7)", () => {
  it("finds every route file the manifests mount, in either layout", () => {
    const seen = new Set(
      layerDirs(REPO_ROOT, "routes").flatMap((dir) =>
        walk(dir).map((file) => relative(REPO_ROOT, file)),
      ),
    );
    const mounted = [...new Set(manifestGroups(REPO_ROOT).map((group) => group.file))];
    expect(mounted.length).toBeGreaterThan(100);
    expect(mounted.filter((file) => !seen.has(file))).toEqual([]);
    // The newsletter is the first domain that moved; if the walk stops at
    // `src/routes`, this is the line that says so.
    expect(seen).toContain("src/modules/engagement/newsletter/routes/newsletter.routes.ts");
  });

  it("puts every file of a moved domain in one of the five layer folders", () => {
    // A file anywhere else in a domain would be invisible to every guard that
    // asks by layer. The layout is the contract, so it is enforced.
    const folders = new Set(Object.values(FOLDER_IN_MODULE));
    const domains = movedDomains(REPO_ROOT);
    expect(domains.map((domain) => relative(REPO_ROOT, domain))).toContain(
      "src/modules/engagement/newsletter",
    );
    const stray = domains
      .flatMap((domain) => walk(domain))
      .map((file) => relative(REPO_ROOT, file))
      .filter((file) => !folders.has(file.split("/")[4] ?? ""));
    expect(stray).toEqual([]);
  });

  it("lets a module's own folder hold only what it is for, so no code hides from the guards", () => {
    // `recipes/` is not a domain, so no layer guard walks it. That is only
    // safe while nothing but recipe documents lives there.
    const modules = join(REPO_ROOT, "src", "modules");
    const held = readdirSync(modules, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((module) =>
        Object.keys(MODULE_FOLDERS)
          .map((folder) => join(modules, module.name, folder))
          .filter((dir) => existsSync(dir))
          .flatMap((dir) => walk(dir)),
      )
      .map((file) => relative(REPO_ROOT, file));
    expect(held).toContain("src/modules/commerce/recipes/shop.recipe.json");
    const misplaced = held.filter(
      (file) => !MODULE_FOLDERS[file.split("/")[3]!]!.test(file.split("/").pop()!),
    );
    expect(misplaced).toEqual([]);
    expect(movedDomains(REPO_ROOT).map((domain) => relative(REPO_ROOT, domain))).not.toContain(
      "src/modules/content/recipes",
    );
  });

  it("classifies both layouts, and nothing else", () => {
    expect(layerOf("src/routes/admin/users.routes.ts")).toBe("routes");
    expect(layerOf("src/models/common.schemas.ts")).toBe("models");
    expect(layerOf("src/modules/engagement/newsletter/schemas/newsletter.schemas.ts")).toBe(
      "models",
    );
    expect(
      layerOf("src/modules/engagement/newsletter/repositories/newsletter-subscriber.repository.ts"),
    ).toBe("repositories");
    expect(layerOf("src/modules/engagement/module.ts")).toBeUndefined();
    expect(layerOf("src/lib/queue/queues.ts")).toBeUndefined();
    expect(
      inLayer("src/modules/engagement/newsletter/services/newsletter.service.ts", "services"),
    ).toBe(true);
    expect(LAYERS).toHaveLength(5);
  });
});
