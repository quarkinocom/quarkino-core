import { describe, expect, it } from "vitest";
import { dirname, join, relative, resolve } from "node:path";
import { readSource, sourceFiles, withoutComments, REPO_ROOT } from "./org-scope-predicates.js";
import { manifestGroups } from "./manifest-groups.js";

/**
 * Every `/admin/entries/{id}/…` operation resolves `{id}` in the caller's reach
 * (#866).
 *
 * ## The hole, and why the guard next door was right to be green
 *
 * `organization-scope-parent-reads.test.ts` protects models declared
 * `scoped("<Parent>")`, and both `EntryReference` and `EntryVersion` are
 * declared exactly that. It passed — under its **form 2**, *"it addresses the
 * row through its declared parent … the parent relation or its foreign key"* —
 * because `where: { toEntryId }` and `where: { entryId }` are precisely that.
 * Its own ⚠️ note says what form 2 does not prove:
 *
 * > Being addressed by a parent id is safe only if that id was itself resolved
 * > in scope, and nothing in the type, the call or any test carries that
 * > provenance.
 *
 * This file carries that provenance for one family, and the family was worth
 * doing first because the census found **seven** of its 39 operations resolving
 * nothing: five reads, of which two answered `200` with an empty list for an id
 * the caller cannot reach, and **two writes** that set spec values and term
 * assignments on another organisation's entry.
 *
 * ## What it checks
 *
 * The corpus is derived, never listed: the route files mounted at `/entries`
 * come from the module manifests (`manifestGroups`), so a fifth file declared
 * there joins this table the day it is written rather than the day somebody
 * remembers.
 * Each operation's handler is followed through its imports until a call to
 * `findEntryInOrganization` is reached, and {@link RESOLVED_IN} declares the
 * function that makes that call.
 *
 * **Both directions fail.** An operation missing from the table fails; a
 * declared function the walk does not reach fails; a declaration naming a
 * function other than the one that resolves fails, with both names printed.
 *
 * ## Bound, stated before the numbers are read as a result
 *
 * The walk is textual — imports resolved by path, calls matched by name — and
 * follows named imports only. A handler reaching the resolver through a dynamic
 * import, a re-export chain, or a value passed as a callback is invisible to
 * it, and would present as a missing resolution rather than a false green. Six
 * levels deep, which is two more than the deepest real chain here
 * (`patchBlock → updateEntryBlock → requireBlockOfEntry → requireEntry`).
 */

const SRC = new Map<string, string>();
for (const file of sourceFiles()) SRC.set(file, withoutComments(readSource(file)));

/** Top-level function bodies of a module, by name. */
function blocks(source: string): Map<string, string> {
  const starts: { name: string; index: number }[] = [];
  const pattern =
    /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(/gm;
  for (const m of source.matchAll(pattern)) {
    const name = m[1] ?? m[2];
    if (name) starts.push({ name, index: m.index });
  }
  const out = new Map<string, string>();
  starts.forEach((s, i) =>
    out.set(s.name, source.slice(s.index, starts[i + 1]?.index ?? undefined)),
  );
  return out;
}

const BLOCKS = new Map<string, Map<string, string>>();
for (const [file, source] of SRC) BLOCKS.set(file, blocks(source));

/** Named imports of a module, mapped to the repo-relative file they resolve to. */
function importedFrom(file: string): Map<string, string> {
  const out = new Map<string, string>();
  const here = dirname(join(REPO_ROOT, file));
  for (const m of SRC.get(file)!.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g)) {
    const [, names, spec] = m as unknown as [string, string, string];
    if (!spec.startsWith(".")) continue;
    const target = relative(REPO_ROOT, resolve(here, spec.replace(/\.js$/, ".ts")));
    if (!SRC.has(target)) continue;
    for (const raw of names.split(",")) {
      const name = raw
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (name) out.set(name, target);
    }
  }
  return out;
}

const IMPORTS = new Map<string, Map<string, string>>();
for (const file of SRC.keys()) IMPORTS.set(file, importedFrom(file));

const RESOLVER = "findEntryInOrganization";

/**
 * The chain from `fn` to the first call of {@link RESOLVER}, or null.
 *
 * Depth-first and memo-free: the corpus is 39 handlers and the chains are four
 * calls long, so the cost of re-walking a shared helper is nothing next to the
 * cost of a memo that caches a miss reached under a different `seen` set.
 */
function resolutionChain(
  file: string,
  fn: string,
  depth = 0,
  seen: ReadonlySet<string> = new Set(),
): string[] | null {
  const key = `${file} → ${fn}`;
  if (depth > 6 || seen.has(key)) return null;
  const body = BLOCKS.get(file)?.get(fn);
  if (body === undefined) return null;
  if (new RegExp(`\\b${RESOLVER}\\s*\\(`).test(body)) return [fn];
  const next = new Set(seen).add(key);
  for (const m of body.matchAll(/\b(\w+)\s*\(/g)) {
    const callee = m[1]!;
    if (callee === fn) continue;
    const imported = IMPORTS.get(file)?.get(callee);
    const target = imported ?? (BLOCKS.get(file)?.has(callee) ? file : null);
    if (!target) continue;
    const chain = resolutionChain(target, callee, depth + 1, next);
    if (chain) return [fn, ...chain];
  }
  return null;
}

/** Split the argument list of the call whose `(` sits at `open`. */
function callArguments(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = open; i < source.length; i++) {
    const c = source[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        args.push(current);
        break;
      }
    }
    if (depth === 1 && c === ",") {
      args.push(current);
      current = "";
    } else if (!(i === open && c === "(")) {
      current += c;
    }
  }
  return args.filter((a) => a.trim().length > 0);
}

/** The route files registered under the `/entries` prefix — derived, not listed. */
function entryRouteFiles(): string[] {
  const files = manifestGroups(REPO_ROOT)
    .filter((group) => group.mountedAt === "/admin/entries")
    .map((group) => group.file);
  return [...new Set(files)].sort();
}

export interface SubresourceOperation {
  key: string;
  file: string;
  handler: string;
  handlerFile: string;
}

/** Every `fastify.<method>("/:id/…")` in those files, with the handler it registers. */
function subresourceOperations(): SubresourceOperation[] {
  const out: SubresourceOperation[] = [];
  for (const file of entryRouteFiles()) {
    const source = SRC.get(file)!;
    const controllers = IMPORTS.get(file)!;
    for (const m of source.matchAll(/\bfastify\.(get|post|patch|put|delete)\b/g)) {
      // Skip the generic parameter list, which may span lines and contain `(`.
      let cursor = m.index + m[0].length;
      if (source[cursor] === "<") {
        let angle = 0;
        for (; cursor < source.length; cursor++) {
          if (source[cursor] === "<") angle++;
          else if (source[cursor] === ">" && --angle === 0) break;
        }
      }
      const open = source.indexOf("(", cursor);
      if (open === -1) continue;
      const args = callArguments(source, open);
      if (args.length < 2) continue;
      const route = /^\s*"([^"]+)"/.exec(args[0]!)?.[1];
      if (!route?.startsWith("/:id/")) continue;
      const last = args[args.length - 1]!.trim();
      // A named controller, or an arrow written inline at the route. The
      // inline form is NOT skipped: three of the 39 (`/:id/prices`) are
      // written that way, and a corpus that quietly drops the shapes it
      // cannot parse is the failure this whole file is about. An inline
      // handler is entered at the first awaited call it makes to an imported
      // function; one that names nothing importable is kept with no handler
      // file, so it fails by name below.
      const inline = [...last.matchAll(/await\s+(\w+)\(/g)]
        .map((call) => call[1]!)
        .find((name) => controllers.has(name));
      const handler = /^\w+$/.test(last) ? last : (inline ?? "(inline)");
      out.push({
        key: `${m[1]!.toUpperCase()} ${route}`,
        file,
        handler,
        handlerFile: controllers.get(handler) ?? file,
      });
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Where each operation resolves its parent entry — the function that calls
 * `findEntryInOrganization`, not merely the fact that something does.
 *
 * 🔴 **Naming the function is the point.** "Something in this chain narrows"
 * is what form 2 of the sibling guard already gives, and #866 is seven proofs
 * that it is not enough. A reader who wants to know whether
 * `GET /:id/versions` is safe needs one grep, and a refactor that moves the
 * resolution somewhere else re-opens the question here rather than silently
 * inheriting the answer.
 */
const RESOLVED_IN: Record<string, string> = {
  "DELETE /:id/blocks/:blockId": "requireEntry",
  "DELETE /:id/pin": "loadPinnable",
  "DELETE /:id/prices/:priceId": "requireEntry",
  "DELETE /:id/rows/:rowId": "requireEntry",
  "DELETE /:id/translations/link": "requireEntry",
  "GET /:id/effective": "getEntryEffectiveForAdmin",
  "GET /:id/prices": "requireEntry",
  "GET /:id/references/incoming": "getIncomingReferences",
  "GET /:id/rows": "requireEntry",
  "GET /:id/specs": "loadEntry",
  "GET /:id/terms": "entryTermsForAdmin",
  "GET /:id/translation-coverage": "getEntryCoverage",
  "GET /:id/translations": "requireEntry",
  "GET /:id/versions": "listEntryVersionsForAdmin",
  "GET /:id/versions/:versionId": "getEntryVersionForAdmin",
  "PATCH /:id/blocks/:blockId": "requireEntry",
  "PATCH /:id/blocks/reorder": "requireEntry",
  "PATCH /:id/layout/arrange": "requireEntry",
  "PATCH /:id/rows/:rowId": "requireEntry",
  "PATCH /:id/rows/reorder": "requireEntry",
  "PATCH /:id/schedule": "setEntryScheduleForAdmin",
  "POST /:id/blocks": "requireEntry",
  "POST /:id/duplicate": "duplicateEntry",
  "POST /:id/layout/apply": "requireEntry",
  "POST /:id/pin": "loadPinnable",
  "POST /:id/preview-token": "mintPreviewToken",
  "POST /:id/preview-token/revoke": "revokePreviewTokens",
  "POST /:id/publish": "publishEntryForAdmin",
  "POST /:id/rows": "requireEntry",
  "POST /:id/restore": "restoreEntryForAdmin",
  "POST /:id/rows/copy": "requireEntry",
  "POST /:id/translate": "createTranslationJob",
  "POST /:id/translations": "requireEntry",
  "POST /:id/translations/link": "requireEntry",
  "POST /:id/unpublish": "unpublishEntryForAdmin",
  "POST /:id/versions/:versionId/rollback": "rollbackEntryForAdmin",
  "PUT /:id/parent": "placeEntryInTree",
  "PUT /:id/prices": "requireEntry",
  "PUT /:id/specs": "loadEntry",
  "PUT /:id/terms": "setEntryTermsDirect",
};

/**
 * Operations that reach the same guarantee by narrowing the CHILD query on the
 * parent's organisation, with the reason each is equivalent.
 *
 * 🔒 Equivalent only for a **single-row** read, and the distinction is the one
 * #866 turns on. A `findFirst` narrowed by `entry: whereForOrg(…)` answers
 * "no such row" for an id out of reach, which the service turns into a 404 —
 * the same answer resolving the parent would give. A `findMany` narrowed the
 * same way answers `200 []`, which is the enumeration answer wearing a success
 * code, and is exactly what `GET /:id/versions` did. Nothing may be added here
 * without that sentence being true of it.
 */
const NARROWED_ON_THE_CHILD: Record<string, string> = {
  "GET /:id/translate/:jobId":
    "`readTranslationJob` is a `findFirst` on `TranslationJob` keyed by the job id AND " +
    "`entry: whereForOrg(access.orgScope, access.organizationId)`, so a job under another " +
    "organisation's entry is indistinguishable from one that does not exist — one row, so " +
    "absence is already the 404.",
};

describe("every entry sub-resource operation resolves its parent (#866)", () => {
  const operations = subresourceOperations();

  it("declares an answer for every operation, and every declaration has an operation", () => {
    const found = operations.map((op) => op.key).sort();
    const declared = [...Object.keys(RESOLVED_IN), ...Object.keys(NARROWED_ON_THE_CHILD)].sort();

    expect(
      found.filter((key) => !declared.includes(key)),
      "a new `/admin/entries/{id}/…` operation. Say where it resolves `{id}` — RESOLVED_IN for " +
        "the normal answer, NARROWED_ON_THE_CHILD only if it is a single-row read.",
    ).toEqual([]);
    expect(
      declared.filter((key) => !found.includes(key)),
      "a declaration for an operation that no longer exists. Delete the row.",
    ).toEqual([]);
  });

  it("no operation is declared twice", () => {
    const both = Object.keys(RESOLVED_IN).filter((key) => key in NARROWED_ON_THE_CHILD);
    expect(both, "an operation cannot answer both ways — pick the one that is true").toEqual([]);
  });

  it.each(Object.entries(RESOLVED_IN))("%s resolves its parent in %s", (key, expected) => {
    const op = operations.find((candidate) => candidate.key === key)!;
    const chain = resolutionChain(op.handlerFile, op.handler);
    expect(
      chain === null ? null : chain[chain.length - 1],
      chain === null
        ? `${key} (${op.handler}) reaches no call to ${RESOLVER}. An entry id the caller cannot ` +
            `reach must be a 404, not an empty list and not a write.`
        : `${key} resolves in ${chain[chain.length - 1]}, not ${expected}: ${chain.join(" → ")}`,
    ).toBe(expected);
  });

  it.each(Object.keys(NARROWED_ON_THE_CHILD))("%s narrows its child query on the parent", (key) => {
    const op = operations.find((candidate) => candidate.key === key)!;
    // The reason claims a `whereForOrg` applied to the `entry` relation. Find
    // the service the handler calls and read it, rather than believing the
    // sentence — an exemption nobody re-checks is an exemption that expires
    // silently.
    const handler = BLOCKS.get(op.handlerFile)?.get(op.handler) ?? "";
    const bodies = [...handler.matchAll(/\b(\w+)\s*\(/g)]
      .map((m) => IMPORTS.get(op.handlerFile)?.get(m[1]!))
      .filter((file): file is string => Boolean(file))
      .flatMap((file) => [...(BLOCKS.get(file)?.values() ?? [])]);
    expect(
      bodies.some((body) => /entry:\s*whereForOrg\(/.test(body)),
      `${key} claims it narrows the child query on the parent's organisation, and no ` +
        `\`entry: whereForOrg(…)\` is reachable from ${op.handler}.`,
    ).toBe(true);
  });

  it("is looking at a population that exists", () => {
    // A floor rather than an equality: 39 is what #866 measured, and a 40th
    // operation should fail the completeness check above with its own name
    // rather than this one with a number. Zero is the failure this guards —
    // a route-file derivation that stops matching empties the corpus and
    // leaves every assertion above passing over nothing.
    expect(entryRouteFiles().length).toBeGreaterThanOrEqual(4);
    expect(operations.length).toBeGreaterThanOrEqual(39);
  });
});
