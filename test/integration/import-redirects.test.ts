import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import {
  EVIL_HOST,
  OPEN_REDIRECT_EVASIONS,
  VALID_INTERNAL_TARGETS,
} from "../fixtures/open-redirect-corpus.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Redirect import and export (M57 T57.5, #496).
 *
 * **The corpus is driven through the IMPORTER in full, not sampled.** A
 * validator the import path does not call does nothing, and an import that
 * accepts `//evil.example` because a second copy of the rule was written a
 * little differently is an open redirect with a delay. So every entry in
 * `OPEN_REDIRECT_EVASIONS` — the same list `redirect.service.ts` and the short
 * link surface are held to — goes through this importer and must be refused.
 *
 * **The two things this must never do quietly** are the other reason to read
 * on: build a loop, and retarget a redirect a human chose. The loop case is
 * decided per row against the state the file has built so far, which is why
 * `/a → /b`, `/b → /c`, `/c → /a` refuses the third row and not the first.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? "media/0.bin", body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => void objects.delete(key),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getImporter } = await import("../../src/services/import/registry.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { resolveRedirect } = await import("../../src/services/seo/redirect-resolver.js");
const { enTransfer } = await import("../../src/i18n/messages/en/transfer.js");

let app: FastifyInstance;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_redir_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

function importer() {
  return getImporter("seo.redirects")!;
}

function contextFor(who: Awaited<ReturnType<typeof operator>>) {
  return { scope: resolveExportScope(getExporter("seo.redirects")!, who.actor), now: new Date() };
}

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A file carrying every column the importer has, plus the values given. */
function csvFor(rows: Record<string, string>[]): Buffer {
  const columns = importer().columns;
  const header = columns.map((column) => cell(column.label));
  const body = rows.map((values) =>
    columns.map((column) => cell(values[column.key] ?? "")).join(","),
  );
  return Buffer.from(`${header.join(",")}\r\n${body.join("\r\n")}\r\n`, "utf8");
}

async function runImport(csv: Buffer, who: Awaited<ReturnType<typeof operator>>) {
  const context = contextFor(who);
  const parsed = await parseImportFile(csv, "csv", importer());
  const preview = await previewImport(importer(), parsed, context);
  const applied = await applyImport(importer(), parsed, context, { mode: "best_effort" });
  return { parsed, preview, applied };
}

function row(values: Record<string, string>) {
  return { statusCode: "301", enabled: "true", ...values };
}

describe("🔒 AC2 — the whole open-redirect corpus, through the importer", () => {
  it.each(OPEN_REDIRECT_EVASIONS)("refuses $target ($why)", async ({ target }) => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(csvFor([row({ sourcePath: "/old", target })]), who);

    // The DAMAGE first: nothing was stored. A count of failures would be true
    // of a dozen faults and would not say whether the row reached the table.
    expect(await prisma.redirect.count({ where: { sourcePath: "/old" } })).toBe(0);
    expect(applied.counts.failed).toBe(1);
    // The validator's own reason travels, so an operator is told which rule
    // they broke. `redirect.` rather than `transfer.` — it is the save route's
    // refusal, unchanged.
    expect(applied.failures[0]?.errors[0]?.column).toBe("target");
    expect(applied.failures[0]?.errors[0]?.key).toMatch(/^redirect\./);
  });

  it.each(VALID_INTERNAL_TARGETS)("accepts the ordinary path %s", async (target) => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(csvFor([row({ sourcePath: "/from-here", target })]), who);
    // The corpus cuts both ways: a validator that refused everything would pass
    // every case above and be useless.
    expect(applied.counts).toMatchObject({ created: 1, failed: 0 });
  });

  it("refuses an off-allow-list host even when it is a well-formed URL", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/away", target: `https://${EVIL_HOST}/landing` })]),
      who,
    );
    expect(applied.failures[0]?.errors[0]?.key).toBe("redirect.target_host_not_allowed");
    expect(await prisma.redirect.count()).toBe(0);
  });
});

describe("🔒 AC3-AC5 — loops are refused, and the row that CLOSES one is the one refused", () => {
  it("refuses a redirect pointing at its own source", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/self", target: "/self" })]),
      who,
    );
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "target",
      key: "transfer.import.redirect.self_loop",
    });
    expect(enTransfer["transfer.import.redirect.self_loop"]).toBeTruthy();
  });

  it("accepts a chain and refuses only the row that closes the ring", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([
        row({ sourcePath: "/a", target: "/b" }),
        row({ sourcePath: "/b", target: "/c" }),
        row({ sourcePath: "/c", target: "/a" }),
      ]),
      who,
    );

    // Two stored, one refused — and WHICH one matters. A pre-pass over the file
    // could report "this file contains a cycle" and refuse all three; deciding
    // per row against the state built so far refuses the third alone, which is
    // the row an operator can actually fix.
    expect(
      (await prisma.redirect.findMany({ orderBy: { sourcePath: "asc" } })).map((r) => r.sourcePath),
    ).toEqual(["/a", "/b"]);
    expect(applied.failures[0]?.rowNumber).toBe(4);
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "target",
      key: "transfer.import.redirect.would_loop",
    });
  });

  it("the PREVIEW sees the chain the file is building, before any of it is committed", async () => {
    const who = await operator(["content:manage"]);
    const csv = csvFor([
      row({ sourcePath: "/a", target: "/b" }),
      row({ sourcePath: "/b", target: "/c" }),
      row({ sourcePath: "/c", target: "/a" }),
    ]);

    // This is the case the transaction client is FOR, and the apply above does
    // not prove it. In `best_effort` each row commits before the next, so a
    // loop walk on the global client would see `/a → /b` and `/b → /c` anyway
    // and refuse the third row for the wrong reason. The PREVIEW runs all three
    // inside one transaction that never commits, so nothing outside it exists —
    // and a preview that reported three clean rows for a file whose apply
    // refuses one is a preview that lies about what will happen, which is the
    // single worst thing a preview can do.
    const parsed = await parseImportFile(csv, "csv", importer());
    const summary = await previewImport(importer(), parsed, contextFor(who));

    expect(summary.counts).toMatchObject({ create: 2, error: 1 });
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("refuses a cycle formed jointly by the file and a redirect that already exists", async () => {
    const who = await operator(["content:manage"]);
    // The existing half, written outside the file entirely.
    await prisma.redirect.create({
      data: { sourcePath: "/x", target: "/y", targetKind: "internal", provenance: "AUTOMATIC" },
    });

    const { applied } = await runImport(csvFor([row({ sourcePath: "/y", target: "/x" })]), who);
    // A pre-pass over the file would see one row and no cycle at all.
    expect(applied.failures[0]?.errors[0]?.key).toBe("transfer.import.redirect.would_loop");
    expect(await prisma.redirect.count({ where: { sourcePath: "/y" } })).toBe(0);
  });
});

describe("🔒 AC6/AC7 (D57.5) — a redirect somebody typed is never silently retargeted", () => {
  it("refuses to retarget a MANUAL redirect, and names the target it would have replaced", async () => {
    const who = await operator(["content:manage"]);
    await prisma.redirect.create({
      data: {
        sourcePath: "/offer",
        target: "/campaigns/spring",
        targetKind: "internal",
        provenance: "MANUAL",
      },
    });

    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/offer", target: "/campaigns/autumn" })]),
      who,
    );

    const stored = await prisma.redirect.findUniqueOrThrow({ where: { sourcePath: "/offer" } });
    expect(stored.target).toBe("/campaigns/spring");
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "target",
      key: "transfer.import.redirect.manual_conflict",
      // The EXISTING target, not the supplied one: the operator needs to see
      // what they would have overwritten in order to decide.
      value: "/campaigns/spring",
    });
  });

  it("updates an AUTOMATIC one, which is what a migration file is for", async () => {
    const who = await operator(["content:manage"]);
    await prisma.redirect.create({
      data: {
        sourcePath: "/old-slug",
        target: "/new-slug",
        targetKind: "internal",
        provenance: "AUTOMATIC",
      },
    });

    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/old-slug", target: "/newer-slug" })]),
      who,
    );
    expect(applied.counts).toMatchObject({ updated: 1, failed: 0 });
    const stored = await prisma.redirect.findUniqueOrThrow({ where: { sourcePath: "/old-slug" } });
    expect(stored.target).toBe("/newer-slug");
  });

  it("AC7 — the refusal cannot break the round trip: an unmodified MANUAL row still skips", async () => {
    const who = await operator(["content:manage"]);
    await prisma.redirect.create({
      data: {
        sourcePath: "/offer",
        target: "/campaigns/spring",
        targetKind: "internal",
        provenance: "MANUAL",
      },
    });

    // The same target it already has. D57.5 refuses a DIFFERENT target, not the
    // presence of a MANUAL row — otherwise a round trip of a table containing
    // any hand-written redirect could never be clean.
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/offer", target: "/campaigns/spring" })]),
      who,
    );
    expect(applied.counts).toMatchObject({ skipped: 1, failed: 0 });
  });
});

describe("AC1 — an unmodified export re-imports to nothing", () => {
  it("round-trips through the real export engine as all skips", async () => {
    const who = await operator(["content:manage"]);
    await prisma.redirect.createMany({
      data: [
        {
          sourcePath: "/one",
          target: "/first",
          targetKind: "internal",
          provenance: "AUTOMATIC",
          note: "with, a comma",
        },
        { sourcePath: "/two", target: "/second", targetKind: "internal", provenance: "AUTOMATIC" },
      ],
    });

    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: "seo.redirects" },
    });
    expect(created.statusCode).toBe(202);
    await runExport(created.json().job.id, who.actor);
    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: created.json().job.id },
    });

    const { applied } = await runImport(objects.get(job.objectKey!)!, who);
    expect(applied.counts).toMatchObject({ created: 0, updated: 0, skipped: 2, failed: 0 });
  });
});

describe("AC8-AC11 — the remaining column rules", () => {
  it("refuses a status code that is not 301 or 302", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/teapot", target: "/pot", statusCode: "418" })]),
      who,
    );
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "statusCode",
      key: "redirect.status_code_not_allowed",
    });
  });

  it("stores a disabled redirect, and the resolver serves nothing for it", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/dormant", target: "/live", enabled: "false" })]),
      who,
    );
    expect(applied.counts).toMatchObject({ created: 1, failed: 0 });

    // Asserted through the PUBLIC path rather than over the column: `enabled`
    // being false in the table is only interesting if the resolver honours it.
    expect(await resolveRedirect("/dormant")).toBeNull();
    expect(await resolveRedirect("/live")).toBeNull();
  });

  it("never writes hitCount, because the exporter computes it", async () => {
    const who = await operator(["content:manage"]);
    await prisma.redirect.create({
      data: {
        sourcePath: "/popular",
        target: "/here",
        targetKind: "internal",
        provenance: "AUTOMATIC",
        hitCount: 99,
      },
    });

    // Enforced at MODULE LOAD — `define.ts` refuses an importer that leaves a
    // computed column writable — so this asserts the consequence rather than
    // the mechanism.
    expect(importer().columns.find((c) => c.key === "hitCount")?.readOnly).toBe(true);
    expect(importer().columns.find((c) => c.key === "targetKind")?.readOnly).toBe(true);

    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/popular", target: "/elsewhere", hitCount: "0" })]),
      who,
    );
    expect(applied.counts).toMatchObject({ updated: 1, failed: 0 });
    const stored = await prisma.redirect.findUniqueOrThrow({ where: { sourcePath: "/popular" } });
    expect(stored.hitCount).toBe(99);
  });

  // ---------------------------------------------------------------------------
  // M65 T65.1 — the matching mode travels in the file, and every rule the admin
  // route enforces is enforced here too.
  // ---------------------------------------------------------------------------

  it("creates a PATTERN rule from a file, and the resolver uses it", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([
        row({
          sourcePath: "/old-section/*",
          target: "/new-section/*",
          matchKind: "pattern",
          sortOrder: "3",
        }),
      ]),
      who,
    );
    expect(applied.counts).toMatchObject({ created: 1, failed: 0 });

    const stored = await prisma.redirect.findUniqueOrThrow({
      where: { sourcePath: "/old-section/*" },
    });
    expect(stored).toMatchObject({ matchKind: "pattern", sortOrder: 3 });
    // Through the resolver, because a column saying "pattern" is only
    // interesting if resolution reads it.
    expect(await resolveRedirect("/old-section/thing")).toMatchObject({
      target: "/new-section/thing",
    });
  });

  it("refuses a pattern rule that maps its own output, through the file too", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/old/*", target: "/old/*-new", matchKind: "pattern" })]),
      who,
    );
    // The SAME function the admin route calls. A second copy of "is this
    // pattern safe" would be a second answer, and the two would disagree the
    // first time either changed.
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "target",
      key: "redirect.pattern_self_match",
    });
  });

  it("refuses a wildcard in an EXACT row rather than storing a rule nothing requests", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/old/*", target: "/new" })]),
      who,
    );
    // Without `matchKind` the file means `exact`, which is what it has always
    // meant — and an exact redirect from the literal path `/old/*` is a row
    // that would sit in the list looking like a working rule.
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "sourcePath",
      key: "redirect.exact_source_has_wildcard",
    });
  });

  it("refuses a matching mode it does not recognise rather than defaulting it", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/a", target: "/b", matchKind: "patern" })]),
      who,
    );
    // Coerced to `exact` this would silently become a rule matching one literal
    // path, and it would look correct in the list.
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "matchKind",
      key: "transfer.import.redirect.match_kind_unknown",
    });
  });

  it("derives targetKind rather than believing the file", async () => {
    const who = await operator(["content:manage"]);
    const { applied } = await runImport(
      csvFor([row({ sourcePath: "/inside", target: "/somewhere", targetKind: "external" })]),
      who,
    );
    expect(applied.counts).toMatchObject({ created: 1, failed: 0 });
    const stored = await prisma.redirect.findUniqueOrThrow({ where: { sourcePath: "/inside" } });
    // A file that could declare an internal target "external" could walk past
    // the allow-list, which is why the column is computed.
    expect(stored.targetKind).toBe("internal");
  });
});

describe("🔒 AC12 — the two permissions are separate", () => {
  it("shows neither definition to an operator with no power over links", async () => {
    const who = await operator(["media:manage"]);
    const imports = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: who.cookie },
    });
    expect(imports.json().importers.map((i: { key: string }) => i.key)).not.toContain(
      "seo.redirects",
    );

    const exports_ = await app.inject({
      method: "GET",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
    });
    expect(exports_.json().exporters.map((e: { key: string }) => e.key)).not.toContain(
      "seo.redirects",
    );
  });

  it("shows both to an operator who actually holds the new permission", async () => {
    // `links.export` is newly added to `catalog.ts`. A permission no capability
    // expands to is a gate nobody can pass, indistinguishable from one that
    // works until somebody needs it — so this BUILDS the operator and checks
    // the catalogue, rather than asserting the string is in a list.
    const who = await operator(["content:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
    });
    expect(response.json().exporters.map((e: { key: string }) => e.key)).toContain("seo.redirects");
  });
});
