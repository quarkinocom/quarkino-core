/**
 * Every route group the module manifests declare, read from their source — the
 * shared answer to "which file is mounted where" for the rules that walk route
 * files by text.
 *
 * Since M70 T70.4 the route indexes register nothing themselves: each group is
 * declared by the manifest of the unit that owns it (`src/modules/<id>/module.ts`)
 * and composed from there. A rule that used to parse `src/routes/index.ts` or
 * `src/routes/admin/index.ts` for its corpus reads this instead, and there is
 * one parse, not one per rule.
 *
 * Textual, like the rules that use it, so it runs without building the app.
 * It cannot drift from what the app serves unseen: every group must parse or
 * this throws (a count of `scope:` against the entries matched, per manifest),
 * and `test/unit/module-manifests.test.ts` holds the manifests to the routes
 * the built app actually registers.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { SITEMAP_ROUTE_PREFIX } from "../../../src/services/seo/sitemap/paths.js";

export interface ManifestGroup {
  /** The manifest that declares it, repo-relative. */
  readonly manifest: string;
  readonly scope: "public" | "me" | "admin";
  /** The prefix as declared, relative to its scope's context; `""` for none. */
  readonly prefix: string;
  /** Where the group's routes are served from: `/admin` + `prefix` for an admin group. */
  readonly mountedAt: string;
  readonly feature: string | undefined;
  /** The route file, repo-relative. */
  readonly file: string;
  /** The named export mounted, or `null` for the file's default export. */
  readonly plugin: string | null;
}

/** The constants a manifest may name as a prefix. */
const CONSTANTS: Record<string, string> = { SITEMAP_ROUTE_PREFIX };

const ENTRY =
  /\{\s*scope:\s*"(public|me|admin)",\s*(?:prefix:\s*("[^"]*"|\w+),\s*)?(?:feature:\s*"([^"]+)",\s*)?plugin:\s*(\w+),?\s*\}/g;

export function manifestGroups(repo: string): ManifestGroup[] {
  const dir = join(repo, "src/modules");
  const manifests = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name, "module.ts"))
    .filter((file) => existsSync(file))
    .sort();
  if (manifests.length < 4) throw new Error(`found ${manifests.length} module manifests`);

  const out: ManifestGroup[] = [];
  for (const manifest of manifests) {
    const where = relative(repo, manifest);
    const source = readFileSync(manifest, "utf8");
    const at = (path: string) =>
      relative(repo, resolve(dirname(manifest), path.replace(/\.js$/, ".ts")));
    const bindings = new Map<string, { file: string; plugin: string | null }>();
    for (const m of source.matchAll(/import\s+(\w+)\s+from\s+"(\.[^"]+\.routes\.js)"/g)) {
      bindings.set(m[1]!, { file: at(m[2]!), plugin: null });
    }
    for (const m of source.matchAll(/import\s+\{([^}]+)\}\s+from\s+"(\.[^"]+\.routes\.js)"/g)) {
      for (const name of m[1]!.split(",")) {
        bindings.set(name.trim(), { file: at(m[2]!), plugin: name.trim() });
      }
    }

    // A group whose routes are another module's, registered here through that
    // module's public entry (M81 T81.7): `public/routes.ts` re-exports the
    // route file's default export under a name, and the binding is the file.
    for (const m of source.matchAll(
      /import\s+\{([^}]+)\}\s+from\s+"(\.[^"]+\/public\/routes\.js)"/g,
    )) {
      const entry = resolve(dirname(manifest), m[2]!.replace(/\.js$/, ".ts"));
      const reexports = readFileSync(entry, "utf8");
      for (const name of m[1]!.split(",").map((part) => part.trim())) {
        const from = new RegExp(
          `export\\s+\\{\\s*default\\s+as\\s+${name}\\s*\\}\\s+from\\s+"(\\.[^"]+\\.routes\\.js)"`,
        ).exec(reexports)?.[1];
        if (!from) {
          throw new Error(
            `${where}: ${name} is not a route file's default export in ${relative(repo, entry)}`,
          );
        }
        bindings.set(name, {
          file: relative(repo, resolve(dirname(entry), from.replace(/\.js$/, ".ts"))),
          plugin: null,
        });
      }
    }

    const entries = [...source.matchAll(ENTRY)];
    // `measurement-cross-check`: every group the manifest declares is parsed,
    // or it is the parse that broke — never a smaller corpus read as a pass.
    const declared = source.split(/\bscope:\s*"/).length - 1;
    if (entries.length !== declared) {
      throw new Error(`${where}: parsed ${entries.length} of its ${declared} route groups`);
    }
    for (const m of entries) {
      const scope = m[1] as ManifestGroup["scope"];
      const bound = bindings.get(m[4]!);
      if (!bound) throw new Error(`${where}: ${m[4]} is not imported from a route file`);
      const raw = m[2];
      const prefix =
        raw === undefined ? "" : raw.startsWith('"') ? raw.slice(1, -1) : CONSTANTS[raw];
      if (prefix === undefined) throw new Error(`${where}: unresolved prefix constant ${raw}`);
      out.push({
        manifest: where,
        scope,
        prefix,
        mountedAt: scope === "admin" ? `/admin${prefix}` : prefix,
        feature: m[3],
        ...bound,
      });
    }
  }
  return out;
}

/**
 * The route files mounted under `/admin`, in either layout. What
 * `file.startsWith("src/routes/admin/")` meant before a domain could move: a
 * moved domain's admin routes live in its own `routes/` folder, beside its
 * public ones, and only the manifest says which is which.
 */
export function adminRouteFiles(repo: string): Set<string> {
  return new Set(
    manifestGroups(repo)
      .filter((group) => group.scope === "admin")
      .map((group) => group.file),
  );
}
