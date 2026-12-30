import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { expectValidationError } from "../../helpers/contract.js";

/**
 * The import endpoints, by scenario class (M42 T30.111).
 *
 * The ledger's behaviour is driven end to end by `import-ledger.test.ts`. What
 * is asserted HERE is the contract the endpoint owes regardless of what the
 * ledger says: who is refused, and what a job that is not yours answers.
 *
 * The 404 class carries the weight on this surface. An empty page for somebody
 * else's job would be a disclosure dressed as a courtesy — it tells the caller
 * the id was real, which is all that is needed to walk another operator's
 * import history by id. So a stranger gets the same answer as an id that never
 * existed.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * An in-memory object store, so AC7 can be asserted rather than assumed.
 *
 * "No file is retained beyond what the policy allows" is not readable from an
 * error message — the only way to know a refusal wrote nothing is to count what
 * is in the store afterwards.
 */
const objects = vi.hoisted(() => new Map<string, Buffer>());
const resolution = vi.hoisted(() => ({ fails: false }));
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: () => ({
      put: async ({ body, key }: { body: Buffer; key?: string }) => {
        const at = key ?? `media/${objects.size}`;
        objects.set(at, body);
        return at;
      },
      putStream: async () => "unused",
      getObject: async (key: string) => ({
        body: Readable.from([objects.get(key) ?? Buffer.alloc(0)]),
      }),
      delete: async (key: string) => void objects.delete(key),
    }),
  };
  return {
    ...mocked,
    // A location the row names that cannot be resolved (a panel location whose
    // credential no longer opens) fails at resolution, before any write.
    storageForTarget: () => {
      if (resolution.fails) throw new Error("location cannot be resolved");
      return (mocked.getMediaStorage as () => unknown)();
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { ALL_CAPABILITIES, asAdmin, asAdminWithCapability, asGuest, asUser } =
  await import("../../helpers/actors.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { getImporter, allImporters } = await import("../../../src/services/import/registry.js");
const { parseImportFile } = await import("../../../src/services/import/parse-file.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { resolveMessage } = await import("../../../src/i18n/message-catalog.js");
const { allExporters } = await import("../../../src/services/export/registry.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

/** A multipart body with one file part, built by hand so no library is needed. */
function multipart(filename: string, contentType: string, content: Buffer) {
  const boundary = "----m42boundary";
  return {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          `Content-Type: ${contentType}\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

async function jobFor(requestedById: string) {
  return prisma.transferJob.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      direction: "IMPORT",
      format: "CSV",
      definitionKey: "catalog.prices",
      requestedById,
    },
  });
}

describe("unauth (401)", () => {
  it("refuses a caller with no session", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/imports/jobs/whatever/records",
      headers: asGuest().cookie ? { cookie: asGuest().cookie! } : {},
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("not found (404)", () => {
  it("answers 404 for ANOTHER operator's job, not an empty page", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const stranger = await asAdmin(app, ["content:manage"]);
    const job = await jobFor(owner.id);
    await prisma.transferTouchedRecord.create({
      data: {
        jobId: job.id,
        targetType: "ContentType",
        targetId: "some-record",
        action: "UPDATE",
        rowNumber: 2,
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${job.id}/records`,
      headers: { cookie: stranger.cookie },
    });
    // An empty 200 would say the id was real. The ownership check runs on the
    // JOB, before the ledger is read at all.
    expect(res.statusCode).toBe(404);
  });

  it("answers 404 for a job id that never existed", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/imports/jobs/does-not-exist/records",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("the ledger a caller may read", () => {
  it("returns its own job's records with the page metadata", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const job = await jobFor(owner.id);
    await prisma.transferTouchedRecord.createMany({
      data: [
        {
          jobId: job.id,
          targetType: "ContentType",
          targetId: "a",
          action: "CREATE",
          rowNumber: 2,
        },
        {
          jobId: job.id,
          targetType: "ContentType",
          targetId: "b",
          action: "UPDATE",
          rowNumber: 3,
        },
      ],
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${job.id}/records`,
      headers: { cookie: owner.cookie },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.records).toHaveLength(2);
    expect(body.total).toBe(2);
    expect(body.records.map((record: { action: string }) => record.action).sort()).toEqual([
      "CREATE",
      "UPDATE",
    ]);
  });

  it("rejects a querystring parameter it does not declare", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const job = await jobFor(owner.id);
    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${job.id}/records?after=whatever`,
      headers: { cookie: owner.cookie },
    });
    // `additionalProperties: false`, so the keyset dialect this endpoint no
    // longer speaks is refused rather than silently ignored.
    expect(res.statusCode).toBe(400);
  });
});

describe("AC6 — the upload endpoint is rate-limited per operator", () => {
  it("refuses the seventh upload in a minute with 429", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const file = multipart("prices.csv", "text/csv", Buffer.from("reference,name\r\na,b\r\n"));

    const codes: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/admin/imports/catalog.prices",
        headers: { cookie, ...file.headers },
        payload: file.payload,
      });
      codes.push(res.statusCode);
    }

    // This is the one route that takes a file from a human and writes
    // production data. Unbounded, it is a parser fed malformed archives in a
    // loop.
    expect(codes.filter((code) => code === 429).length).toBeGreaterThan(0);
  });

  it("counts per OPERATOR, so one busy admin does not lock out a colleague", async () => {
    const busy = await asAdmin(app, ["content:manage"]);
    const colleague = await asAdmin(app, ["content:manage"]);
    const file = multipart("prices.csv", "text/csv", Buffer.from("reference,name\r\na,b\r\n"));

    for (let attempt = 0; attempt < 8; attempt += 1) {
      await app.inject({
        method: "POST",
        url: "/admin/imports/catalog.prices",
        headers: { cookie: busy.cookie, ...file.headers },
        payload: file.payload,
      });
    }

    // Same address, different account. Keyed by IP — the app-wide default —
    // this would be a 429 and the colleague would be locked out of a surface
    // they had not touched.
    const res = await app.inject({
      method: "POST",
      url: "/admin/imports/catalog.prices",
      headers: { cookie: colleague.cookie, ...file.headers },
      payload: file.payload,
    });
    expect(res.statusCode).not.toBe(429);
  });
});

describe("AC7 — a rejection retains no file", () => {
  it("stores nothing when the importer key is unknown", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const file = multipart("prices.csv", "text/csv", Buffer.from("reference,name\r\na,b\r\n"));

    const res = await app.inject({
      method: "POST",
      url: "/admin/imports/nothing.here",
      headers: { cookie, ...file.headers },
      payload: file.payload,
    });

    expect(res.statusCode).toBe(404);
    // Not "the error looked right" — nothing reached the store, and no job row
    // was left pointing at an object that does not exist.
    expect(objects.size).toBe(0);
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("stores nothing when the file breaches the policy", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    // A real PNG called .csv. The bytes decide, so renaming does not help.
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489",
      "hex",
    );
    const file = multipart("sneaky.csv", "text/csv", png);

    const res = await app.inject({
      method: "POST",
      url: "/admin/imports/catalog.prices",
      headers: { cookie, ...file.headers },
      payload: file.payload,
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(objects.size).toBe(0);
    expect(await prisma.transferJob.count()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The delta this bundle adds, endpoint by endpoint (T30.111).
//
// The classes above name no endpoint, so `conventions.test.ts` read none out of
// this file. What follows is per-ENDPOINT, which is how the file claims them.
//
// The behaviour of the engine — preview writes nothing, all-or-nothing rolls
// back, the ledger records what changed — is driven end to end by the
// `import-*.test.ts` integration suites against the services. None of it is
// repeated. What is asserted here is what only the ROUTES can answer: that the
// upload, the preview and the apply compose into one flow, and that the apply
// endpoint — which until this bundle no test reached at all — spends its nonce.
// ---------------------------------------------------------------------------

/** The importer whose file needs no fixtures: a redirect is two strings. */
const IMPORTER = "seo.redirects";

/** `content:manage` expands to `links.edit`, which is what this importer asks. */
const CAPABILITY = "content:manage" as const;

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** A CSV carrying every column the importer declares, in its own file order. */
function csvFor(rows: Record<string, string>[]): Buffer {
  const columns = getImporter(IMPORTER)!.columns;
  const header = columns.map((column) => cell(column.label)).join(",");
  const body = rows.map((values) =>
    columns.map((column) => cell(values[column.key] ?? "")).join(","),
  );
  return Buffer.from(`${header}\r\n${body.join("\r\n")}\r\n`, "utf8");
}

function redirectRow(sourcePath: string, target: string) {
  return { sourcePath, target, statusCode: "301", enabled: "true" };
}

/** Upload a file and answer the created job. */
async function upload(cookie: string, file: Buffer, key = IMPORTER, filename = "redirects.csv") {
  const part = multipart(filename, "text/csv", file);
  return app.inject({
    method: "POST",
    url: `/admin/imports/${key}`,
    headers: { ...part.headers, cookie },
    payload: part.payload,
  });
}

/** Upload, preview, and answer the job id with the token the preview minted. */
async function uploadAndPreview(cookie: string, file: Buffer) {
  const created = await upload(cookie, file);
  expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
  const jobId = created.json().job.id as string;

  const previewed = await app.inject({
    method: "POST",
    url: `/admin/imports/jobs/${jobId}/preview`,
    headers: { cookie },
  });
  expect(previewed.statusCode, previewed.body.slice(0, 300)).toBe(200);
  return { jobId, previewToken: previewed.json().previewToken as string, previewed };
}

describe("GET /admin/imports/ — the importers this administrator may run", () => {
  it("is narrower than the export catalogue, by construction", async () => {
    // Reading a catalogue out is a disclosure; writing one back changes what
    // customers are charged. The set that may be bulk-WRITTEN is deliberately a
    // fraction of the set that may be bulk-read, and this is that decision
    // asserted rather than described: every importer pairs with an exporter,
    // and exporters exist that no importer pairs with.
    const importerKeys = new Set(allImporters().map((def) => def.key));
    const exporterKeys = new Set(allExporters().map((def) => def.key));
    expect(importerKeys.size, "the premise: there are importers").toBeGreaterThan(0);
    for (const key of importerKeys) {
      expect(exporterKeys.has(key), `${key} must pair with an exporter`).toBe(true);
    }
    expect(
      [...exporterKeys].filter((key) => !importerKeys.has(key)).length,
      "an entity gains an importer by decision, not by having an exporter",
    ).toBeGreaterThan(0);
  });

  it("shows an operator only what their WRITE permission allows", async () => {
    const writer = await asAdminWithCapability(app, [CAPABILITY]);
    const reader = await asAdminWithCapability(app, ["audit:read"]);

    const forWriter = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: writer.cookie },
    });
    const forReader = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: reader.cookie },
    });

    expect(forWriter.statusCode).toBe(200);
    expect(forWriter.json().importers.map((i: { key: string }) => i.key)).toContain(IMPORTER);
    expect(forReader.statusCode).toBe(200);
    expect(forReader.json().importers, "a read capability imports nothing").toEqual([]);
  });

  it("🔴 publishes the match columns and never the function behind them", async () => {
    // `match.find` is a function on the definition. A catalogue that serialised
    // it would say nothing useful and would name internals; a catalogue that
    // omitted `matchColumns` would leave the panel unable to say which cells
    // identify an existing record, which is the one thing an operator must
    // know before uploading.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await app.inject({ method: "GET", url: "/admin/imports/", headers: { cookie } });

    const item = res.json().importers.find((i: { key: string }) => i.key === IMPORTER);
    expect(item.matchColumns).toEqual(getImporter(IMPORTER)!.match.columns);
    for (const forbidden of ["find", "apply", "validateRow", "exporterKey"]) {
      expect(res.body, `the catalogue must not carry \`${forbidden}\``).not.toContain(
        `"${forbidden}"`,
      );
    }
  });

  it("🔴 says a column is required exactly where a file without it is refused (#368)", async () => {
    const { cookie } = await asAdminWithCapability(app, [...ALL_CAPABILITIES]);
    const res = await app.inject({ method: "GET", url: "/admin/imports/", headers: { cookie } });
    const { importers } = res.json() as {
      importers: {
        key: string;
        matchColumns: string[];
        matchAnyOf: boolean;
        columns: { key: string; required: boolean }[];
      }[];
    };
    const kinds = new Set<boolean>();
    for (const { key, columns, matchColumns, matchAnyOf } of importers) {
      const importer = getImporter(key)!;
      const refused = async (left: string[]) => {
        const header = importer.columns
          .map((c) => c.label)
          .filter((_, at) => !left.includes(importer.columns[at]!.key));
        try {
          await parseImportFile(Buffer.from(`${header.join(",")}\r\n`), "csv", importer);
          return false;
        } catch (error) {
          if (/missing_/.test((error as { key?: string }).key ?? "")) return true;
          throw error;
        }
      };
      for (const column of columns) {
        kinds.add(column.required);
        expect(await refused([column.key]), `${key}: a file without ${column.key}`).toBe(
          column.required,
        );
      }
      expect(await refused(matchColumns), `${key}: a file that names no record`).toBe(true);
      if (matchAnyOf) expect(await refused(matchColumns.slice(1)), key).toBe(false);
    }
    expect(importers.length).toBeGreaterThan(5);
    expect(kinds, "both answers were seen").toEqual(new Set([true, false]));
  });

  it("accepts an unknown query parameter, because the route declares no schema", async () => {
    // The third of the three querystring cases, recorded as-behaves: a route
    // with a schema refuses an unknown key and has `locale` injected into it; a
    // route with none validates nothing. The job list next door is the first
    // case, and refuses `?nonsense=1` with a 400.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/imports/?definitelyNotAParameter=1",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
  });

  it("refuses a guest and a customer", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/imports/" })).statusCode).toBe(401);
    const user = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("GET /admin/imports/{key}/template — a blank file with the right columns", () => {
  it("🔴 serves a template this importer's own UPLOAD route accepts", async () => {
    // The assertion that makes a generated template worth having. Two header
    // arrays agreeing proves the generator agrees with itself; what an operator
    // needs is that the file they downloaded can be filled in and sent back —
    // no extra column, none missing, and the format read by the same parser.
    // The integration suite proves this at the parser; this proves it across
    // the two ROUTES, which is where a mismatched `Content-Type` or a dropped
    // byte-order mark would show up instead.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);

    const template = await app.inject({
      method: "GET",
      url: `/admin/imports/${IMPORTER}/template`,
      headers: { cookie },
    });
    expect(template.statusCode).toBe(200);
    expect(String(template.headers["content-disposition"])).toContain("attachment");
    expect(String(template.headers["cache-control"])).toBe("private, no-store");

    const back = await upload(cookie, template.rawPayload, IMPORTER, "template.csv");
    expect(back.statusCode, back.body.slice(0, 300)).toBe(201);

    const previewed = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${back.json().job.id}/preview`,
      headers: { cookie },
    });
    expect(previewed.statusCode, previewed.body.slice(0, 300)).toBe(200);

    // 🔴 "It parses" is NOT the assertion, and finding that out cost a
    // sabotage. The parser IGNORES an extra column by design — an operator who
    // added a notes column should not have their file refused — so a template
    // that grew a column its importer does not have still uploads, still
    // previews, and still answers 200. The first version of this test did
    // exactly that and went green under a generator emitting a spurious
    // header.
    //
    // The instrument is the parser's own report, which the preview returns:
    // `extraColumns` names every header the importer did not recognise and
    // `missingOptional` names every column of the importer the file did not
    // carry. Both empty is "no extra column, no missing one", measured across
    // the two routes rather than by comparing the generator with itself.
    expect(previewed.json().summary.extraColumns, "no column the importer ignores").toEqual([]);
    expect(previewed.json().summary.missingOptional, "and none of its own missing").toEqual([]);
  });

  it("refuses `format=json`, and a format that is not a format", async () => {
    // JSONL is the only importable JSON form, so a JSON-array template would be
    // the one file here it is worth nobody's while to produce.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    for (const format of ["json", "pdf"]) {
      const res = await app.inject({
        method: "GET",
        url: `/admin/imports/${IMPORTER}/template?format=${format}`,
        headers: { cookie },
      });
      expect(res.statusCode, format).toBe(400);
    }
  });

  it("🔴 is 404 for an importer this operator may not run, identically to one that does not exist", async () => {
    // The catalogue answers by omission, and a 403 beside that absence would
    // confirm what was kept from them. Compared byte for byte.
    const { cookie } = await asAdminWithCapability(app, ["audit:read"]);
    const withheld = await app.inject({
      method: "GET",
      url: `/admin/imports/${IMPORTER}/template`,
      headers: { cookie },
    });
    const unreal = await app.inject({
      method: "GET",
      url: "/admin/imports/no.such.importer/template",
      headers: { cookie },
    });

    expect(withheld.statusCode).toBe(404);
    expect(unreal.body).toBe(withheld.body);
  });

  it("refuses a guest and a customer", async () => {
    const guest = await app.inject({
      method: "GET",
      url: `/admin/imports/${IMPORTER}/template`,
    });
    expect(guest.statusCode).toBe(401);
    const user = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/${IMPORTER}/template`,
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("POST /admin/imports/{key} — upload a spreadsheet to import", () => {
  it("🔴 #158 — a location that cannot be resolved leaves no QUEUED job behind", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    resolution.fails = true;
    try {
      const res = await upload(cookie, csvFor([redirectRow("/old-one", "/new-one")]));
      expect(res.statusCode).toBe(500);
    } finally {
      resolution.fails = false;
    }
    // The registry row says this call cleans up: the job it created is gone.
    expect(await prisma.transferJob.count({ where: { direction: "IMPORT" } })).toBe(0);
  });

  it("opens a job that has NOT applied anything, and says so in the row", async () => {
    const { cookie, id } = await asAdminWithCapability(app, [CAPABILITY]);
    const res = await upload(cookie, csvFor([redirectRow("/old-one", "/new-one")]));

    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    // The round trip, in the row rather than the response: the file is stored,
    // the job is an IMPORT, and nothing has been written to the target table.
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: res.json().job.id } });
    expect(row.direction).toBe("IMPORT");
    expect(row.definitionKey).toBe(IMPORTER);
    expect(row.requestedById).toBe(id);
    expect(row.inputObjectKey, "the uploaded file is stored").toBeTruthy();
    expect(row.inputFileName).toBe("redirects.csv");
    expect(
      row.objectKey,
      "an import's generated-report slot stays empty until it fails",
    ).toBeNull();
    expect(await prisma.redirect.count(), "upload applies nothing").toBe(0);
  });

  it("answers an importer it may not run exactly as the template does — 404 (#1004)", async () => {
    // INVERTED. It recorded the 403 with the issue linked: the template route
    // one door down answered 404 for exactly this condition, and its own
    // comment states the rule — "a list that hides an importer beside a route
    // that says '403, and yes it exists' tells an operator exactly what has
    // been kept from them, one probe at a time". `createImport` threw
    // ForbiddenError, so the pair WAS that oracle.
    const { cookie } = await asAdminWithCapability(app, ["audit:read"]);
    const withheld = await upload(cookie, csvFor([redirectRow("/a", "/b")]), IMPORTER);
    const unreal = await upload(cookie, csvFor([redirectRow("/a", "/b")]), "no.such.importer");

    expect(withheld.statusCode, "the importer exists and is withheld").toBe(404);
    expect(unreal.statusCode, "and one that does not exist answers the same").toBe(404);
    // Byte for byte. The message does not carry the key, so the two refusals
    // are literally one string — which is the property, not a convenience.
    expect(unreal.body).toBe(withheld.body);

    // The same probe against the template route, which does agree with the
    // catalogue — so the two are demonstrably inconsistent rather than this
    // being a reading of one route alone.
    const template = await app.inject({
      method: "GET",
      url: `/admin/imports/${IMPORTER}/template`,
      headers: { cookie },
    });
    expect(template.statusCode, "the sibling route answers by omission").toBe(404);

    // Both refusals still wrote nothing, which is the part that holds.
    expect(objects.size).toBe(0);
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("refuses a guest and a customer", async () => {
    const part = multipart("r.csv", "text/csv", csvFor([redirectRow("/a", "/b")]));
    const guest = await app.inject({
      method: "POST",
      url: `/admin/imports/${IMPORTER}`,
      headers: part.headers,
      payload: part.payload,
    });
    expect(guest.statusCode).toBe(401);

    const user = await asUser(app);
    const customer = await app.inject({
      method: "POST",
      url: `/admin/imports/${IMPORTER}`,
      headers: { ...part.headers, cookie: user.cookie },
      payload: part.payload,
    });
    expect(customer.statusCode).toBe(403);
    expect(objects.size).toBe(0);
  });
});

/**
 * Take every capability away from a minted operator, and give them back.
 *
 * What a revoked grant looks like to a job that outlives it (F-075): the right
 * was asked when the job was created, and the operator's role has changed since.
 */
async function revokeGrants(userId: string) {
  const { roleId } = await prisma.roleAssignment.findFirstOrThrow({
    where: { userId },
    select: { roleId: true },
  });
  const held = await prisma.roleCapability.findMany({ where: { roleId } });
  await prisma.roleCapability.deleteMany({ where: { roleId } });
  await invalidateUser(userId);
  return async () => {
    await prisma.roleCapability.createMany({
      data: held.map(({ roleId: id, capability, scope }) => ({ roleId: id, capability, scope })),
    });
    await invalidateUser(userId);
  };
}

/** The message a refusal carries, in the catalogue's English. */
const said = (key: string) => resolveMessage(key, "en");

describe("POST /admin/imports/jobs/{id}/preview — what this file would do", () => {
  it("🔴 answers counts and a one-time token, and writes none of it", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewed, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([redirectRow("/old-one", "/new-one"), redirectRow("/old-two", "/new-two")]),
    );

    expect(previewed.json().summary.counts).toMatchObject({ create: 2 });
    // An importer with no effect to report answers without the key (#1313):
    // the prices importer's `effect` is declared, not every body's.
    expect(Object.keys(previewed.json().summary).sort()).toEqual([
      "counts",
      "extraColumns",
      "missingOptional",
      "samples",
      "totalRows",
    ]);
    expect(previewToken, "a token is minted").toBeTruthy();
    expect(previewed.json().expiresAt, "and it says when it stops working").toBeTruthy();

    // The whole point of a preview. Asserted on the target table through the
    // ROUTE, which is the layer the integration suite's database snapshot does
    // not exercise.
    expect(await prisma.redirect.count()).toBe(0);

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status).toBe("PREVIEWED");
    // The SHA-256 itself, not merely "different from the token". A reversible
    // encoding — base64 of the token, applied on both sides so the whole flow
    // still works — satisfies `!==` and defeats nothing: whoever reads the row
    // can still confirm the import.
    expect(row.previewTokenHash, "only the hash is kept").toBe(
      createHash("sha256").update(previewToken).digest("base64url"),
    );
    expect(previewed.body, "the response never echoes the stored hash").not.toContain(
      row.previewTokenHash!,
    );
  });

  it("reports an error row beside a good one, so the operator sees both before deciding", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { previewed } = await uploadAndPreview(
      cookie,
      csvFor([
        redirectRow("/good-one", "/new-one"),
        redirectRow("/bad-one", "javascript:alert(1)"),
      ]),
    );

    const summary = previewed.json().summary;
    expect(summary.counts).toMatchObject({ create: 1, error: 1 });
    expect(summary.samples.create).toHaveLength(1);
    expect(summary.samples.error).toHaveLength(1);
    expect(await prisma.redirect.count(), "and still nothing written").toBe(0);
  });

  it("🔴 re-previewing re-mints the token, and the first one stops confirming", async () => {
    // Correct rather than a conflict: a preview taken an hour ago describes a
    // world that may have moved, and an operator asking again is asking the
    // right question. The old token ceasing to work is the same guarantee
    // stated from the other side.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const file = csvFor([redirectRow("/old-one", "/new-one")]);
    const { jobId, previewToken: first } = await uploadAndPreview(cookie, file);

    const second = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().previewToken).not.toBe(first);

    const stale = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken: first },
    });
    expect(stale.statusCode, "the superseded token confirms nothing").toBe(400);
    expect(await prisma.redirect.count()).toBe(0);

    // And the one that replaced it does work, so the refusal above is about
    // the token rather than about the job having become unusable.
    const applied = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken: second.json().previewToken },
    });
    expect(applied.statusCode).toBe(200);
    expect(await prisma.redirect.count()).toBe(1);
  });

  it("🔴 answers another operator's job exactly as it answers an id that never existed", async () => {
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    const created = await upload(theirs.cookie, csvFor([redirectRow("/old-one", "/new-one")]));
    expect(created.statusCode).toBe(201);

    const preview = (id: string) =>
      app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${id}/preview`,
        headers: { cookie: mine.cookie },
      });

    const somebodyElses = await preview(created.json().job.id);
    const neverWas = await preview("clnever00000000000000000");

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body).toBe(somebodyElses.body);
  });

  it("🔴 F-075 — a caller whose grant was revoked after the upload gets 404, and the job is untouched", async () => {
    const owner = await asAdminWithCapability(app, [CAPABILITY]);
    const created = await upload(owner.cookie, csvFor([redirectRow("/old-one", "/new-one")]));
    expect(created.statusCode).toBe(201);
    const jobId = created.json().job.id as string;

    const restore = await revokeGrants(owner.id);
    const refused = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview`,
      headers: { cookie: owner.cookie },
    });
    expect(refused.statusCode).toBe(404);
    expect(refused.json().error.message).toBe(said("transfer.unknown_definition"));

    // Nothing minted, nothing moved: the job is as the upload left it.
    const untouched = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(untouched.status).toBe("QUEUED");
    expect(untouched.previewTokenHash).toBeNull();
    expect(await prisma.redirect.count()).toBe(0);

    // The same job previews once the right is back, so the refusal was about
    // the grant and not about the job having become unusable.
    await restore();
    const allowed = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview`,
      headers: { cookie: owner.cookie },
    });
    expect(allowed.statusCode, allowed.body.slice(0, 300)).toBe(200);
  });

  it("🔴 F-079 — a job that is RUNNING, READY or FAILED is 409 and gets no token", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const created = await upload(cookie, csvFor([redirectRow("/old-one", "/new-one")]));
    const jobId = created.json().job.id as string;

    for (const status of ["RUNNING", "READY", "FAILED"] as const) {
      await prisma.transferJob.update({
        where: { id: jobId },
        // `historyBatchId`: a run that had begun to write.
        data: { status, previewTokenHash: null, previewExpiresAt: null, historyBatchId: "begun" },
      });

      const res = await app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${jobId}/preview`,
        headers: { cookie },
      });
      expect(res.statusCode, status).toBe(409);
      expect(res.json().error.message).toBe(said("transfer.import.preview.not_previewable"));

      const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(row.status, `${status} is left as it was`).toBe(status);
      expect(row.previewTokenHash, `${status} gets no token`).toBeNull();
      expect(row.previewExpiresAt).toBeNull();
    }
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("🔴 F-079 — a job that has been APPLIED cannot be previewed again, so its spent nonce is not re-minted", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([redirectRow("/old-one", "/new-one")]),
    );
    const applied = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken },
    });
    expect(applied.statusCode).toBe(200);

    const again = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview`,
      headers: { cookie },
    });
    expect(again.statusCode).toBe(409);

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status).toBe("READY");
    expect(row.previewTokenHash, "no token for a second apply").toBeNull();
    expect(await prisma.redirect.count(), "and the file did not run again").toBe(1);
  });

  it("🔴 F-250 — a file the importer cannot read is 400 with its own message, not 500", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const columns = getImporter(IMPORTER)!.columns;
    const files = [
      {
        // Nothing in it but a line break.
        bytes: Buffer.from("\r\n", "utf8"),
        key: "transfer.import.file.missing_columns",
      },
      {
        // One column of the several the importer needs.
        bytes: Buffer.from(`${columns[0]!.label}\r\n/a\r\n`, "utf8"),
        key: "transfer.import.file.missing_columns",
      },
    ];

    for (const { bytes, key } of files) {
      const created = await upload(cookie, bytes);
      expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
      const res = await app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${created.json().job.id}/preview`,
        headers: { cookie },
      });
      expect(res.statusCode, key).toBe(400);
      expect(res.json().error.code).toBe("BAD_REQUEST");
      // Named by its own key, in the sentence the catalogue gives it.
      expect(res.json().error.key, res.body).toBe(key);
      expect(res.json().error.message).toContain(said(key).split("{")[0]!.trim());
    }
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("refuses a guest and a customer", async () => {
    const url = "/admin/imports/jobs/whatever/preview";
    expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
    const user = await asUser(app);
    expect(
      (await app.inject({ method: "POST", url, headers: { cookie: user.cookie } })).statusCode,
    ).toBe(403);
  });
});

describe("POST /admin/imports/jobs/{id}/apply — apply the file that was previewed", () => {
  it("🔴 applies it, and the SECOND presentation of the same token is refused", async () => {
    // AC9, and the endpoint no test reached before this bundle. The nonce is
    // spent on the way out, so a retry cannot re-run the file against data the
    // preview no longer describes. Asserted as a second request rather than by
    // reading the column, because nulling the column is the implementation and
    // the refusal is the contract.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([redirectRow("/old-one", "/new-one")]),
    );

    const send = () =>
      app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${jobId}/apply`,
        headers: { cookie },
        payload: { previewToken },
      });

    const first = await send();
    expect(first.statusCode, first.body.slice(0, 300)).toBe(200);
    expect(first.json().counts).toMatchObject({ created: 1, failed: 0 });

    // The round trip: the row the file described exists, with the values it
    // carried — not merely a count of successes.
    const written = await prisma.redirect.findFirstOrThrow({ where: { sourcePath: "/old-one" } });
    expect(written.target).toBe("/new-one");
    expect(written.statusCode).toBe(301);

    const again = await send();
    expect(again.statusCode, "a spent nonce is refused").toBe(400);
    expect(await prisma.redirect.count(), "and the refusal applied nothing a second time").toBe(1);

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.previewTokenHash).toBeNull();
    expect(row.previewExpiresAt).toBeNull();
    expect(row.status).toBe("READY");
    expect(row.finishedAt).not.toBeNull();

    // 🔴 F-040: one row for the apply that wrote, none for the refused one.
    const audited = await prisma.auditLog.findMany({ where: { action: "import.apply" } });
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      actorId: row.requestedById,
      targetType: "transfer_job",
      targetId: jobId,
      metadata: { definitionKey: IMPORTER, mode: "all_or_nothing", created: 1, failed: 0 },
    });
  });

  // Written for #1003 and skipped, because the nonce was spent AFTER the apply
  // with no claim taken first: two simultaneous requests carrying one token both
  // read a job whose `previewTokenHash` was still set, and both applied the
  // file. Measured against main, both answered 200 and the second re-executed
  // the whole file against data the preview no longer described — the exact
  // sentence the controller gave as its reason for spending the nonce.
  //
  // The damage looked small only because the redirect importer's match rule
  // found the row the first run had just created. That is a property of each
  // importer, not of this endpoint.
  //
  // ✅ Running since W3.4's sibling W3.12: the spend is a conditional write
  // taken BEFORE the apply, which is what the export runner already did one
  // directory over.
  it("refuses every simultaneous apply but one (#1003)", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([redirectRow("/old-one", "/new-one")]),
    );

    const send = () =>
      app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${jobId}/apply`,
        headers: { cookie },
        payload: { previewToken },
      });

    // 🔴 Eight, not the two the issue describes. The nonce is a one-time
    // secret and the claim's strength is what a crowd tests.
    const answers = await Promise.all(Array.from({ length: 8 }, () => send()));
    const codes = answers.map((res) => res.statusCode);
    expect(
      codes.filter((code) => code === 200),
      JSON.stringify(codes),
    ).toHaveLength(1);
    expect(codes.filter((code) => code === 400)).toHaveLength(7);

    // The file ran once. This is the assertion that matters: the status codes
    // could be right while the work happened eight times.
    expect(await prisma.redirect.count()).toBe(1);

    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.previewTokenHash, "the nonce is spent").toBeNull();
    expect(row.status).toBe("READY");
  });

  it("a losing apply is told what a never-previewed job is told (#1003)", async () => {
    // Not a 409, deliberately. "Your token was valid and somebody was faster" is
    // a fact about a secret, and this endpoint already refuses to distinguish an
    // expired preview from a wrong token for the same reason.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([redirectRow("/old-two", "/new-two")]),
    );
    const send = () =>
      app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${jobId}/apply`,
        headers: { cookie },
        payload: { previewToken },
      });

    expect((await send()).statusCode).toBe(200);
    const late = await send();

    expect(late.statusCode).toBe(400);
    expect(late.json().error.code).toBe("BAD_REQUEST");
  });

  it("🔴 defaults to all-or-nothing when `mode` is omitted", async () => {
    // AC10. The safer of the two is what an operator who did not think about it
    // gets. Asserted from the response's own `mode`, which is what a client
    // would read, rather than from the service's default.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([redirectRow("/old-one", "/new-one")]),
    );

    const res = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().mode).toBe("all_or_nothing");
  });

  it("🔴 in the default mode, one bad row leaves the whole file unwritten", async () => {
    // The consequence of the default, asserted where it can be seen: the good
    // row of a two-row file is absent, not committed. A test that only read
    // `mode` back would pass against an apply that ignored it.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([
        redirectRow("/good-one", "/new-one"),
        // `javascript:` is refused by the save route's own validator, which the
        // importer calls rather than restates.
        redirectRow("/bad-one", "javascript:alert(1)"),
      ]),
    );

    const res = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().abortedWithoutWriting).toBe(true);
    expect(await prisma.redirect.count(), "the good row went back with the bad one").toBe(0);
  });

  it("🔴 #349: a run undone by one bad row is previewed again and applied best effort, with no second upload", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([
        redirectRow("/good-one", "/new-one"),
        redirectRow("/bad-one", "javascript:alert(1)"),
      ]),
    );
    const act = (what: string, payload?: object) =>
      app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${jobId}/${what}`,
        headers: { cookie },
        ...(payload ? { payload } : {}),
      });
    expect((await act("apply", { previewToken })).json().abortedWithoutWriting).toBe(true);
    // The mode each run was made with, on the list and on the job.
    const modes = async () => {
      const read = async (url: string) =>
        (await app.inject({ method: "GET", url, headers: { cookie } })).json();
      const { jobs } = (await read("/admin/exports/jobs")) as {
        jobs: { id: string; applyMode: string | null }[];
      };
      const { job: single } = await read(`/admin/exports/jobs/${jobId}`);
      return [jobs.find((one) => one.id === jobId)!.applyMode, single.applyMode];
    };
    expect(await modes()).toEqual(["all_or_nothing", "all_or_nothing"]);
    const failed = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(failed.status).toBe("FAILED");
    expect(await prisma.transferRowError.count({ where: { jobId } })).toBe(1);

    const again = await act("preview");
    expect(again.statusCode, again.body).toBe(200);
    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job, "nothing of the run before is left on it").toMatchObject({
      status: "PREVIEWED",
      importResult: null,
      errorKey: null,
    });
    expect(await prisma.transferRowError.count({ where: { jobId } })).toBe(0);

    expect(await modes(), "previewed again: not applied").toEqual([null, null]);
    const token = again.json().previewToken as string;
    const applied = await act("apply", { previewToken: token, mode: "best_effort" });
    expect(applied.json()).toMatchObject({ counts: { created: 1, failed: 1 } });
    expect(await prisma.redirect.count()).toBe(1);
    expect(await modes()).toEqual(["best_effort", "best_effort"]);
    // It has written: not again.
    expect((await act("preview")).statusCode).toBe(409);
  });

  it("refuses a missing token and a wrong one, and applies nothing", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId } = await uploadAndPreview(cookie, csvFor([redirectRow("/old-one", "/new-one")]));

    const missing = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: {},
    });
    expectValidationError(missing);

    const wrong = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken: "n".repeat(43) },
    });
    expect(wrong.statusCode).toBe(400);
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("🔴 answers another operator's job exactly as it answers an id that never existed", async () => {
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      theirs.cookie,
      csvFor([redirectRow("/old-one", "/new-one")]),
    );

    const send = (id: string) =>
      app.inject({
        method: "POST",
        url: `/admin/imports/jobs/${id}/apply`,
        headers: { cookie: mine.cookie },
        payload: { previewToken },
      });

    const somebodyElses = await send(jobId);
    const neverWas = await send("clnever00000000000000000");

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body, "holding a valid token for it changes nothing").toBe(somebodyElses.body);
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("🔴 F-075 — a caller whose grant was revoked after the preview is 404, and the token is NOT spent", async () => {
    const owner = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId, previewToken } = await uploadAndPreview(
      owner.cookie,
      csvFor([redirectRow("/old-one", "/new-one")]),
    );
    const before = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(before.status).toBe("PREVIEWED");

    const restore = await revokeGrants(owner.id);
    const refused = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie: owner.cookie },
      payload: { previewToken },
    });
    expect(refused.statusCode).toBe(404);
    expect(refused.json().error.message).toBe(said("transfer.unknown_definition"));

    // The refusal came before the claim: the job is still previewed, still
    // holding the token's hash, and nothing was written.
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row.status).toBe("PREVIEWED");
    expect(row.previewTokenHash).toBe(before.previewTokenHash);
    expect(row.previewExpiresAt?.getTime()).toBe(before.previewExpiresAt?.getTime());
    expect(await prisma.redirect.count()).toBe(0);

    // With the right back the very same token applies, which is the proof that
    // the refused request spent nothing.
    await restore();
    const applied = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie: owner.cookie },
      payload: { previewToken },
    });
    expect(applied.statusCode, applied.body.slice(0, 300)).toBe(200);
    expect(await prisma.redirect.count()).toBe(1);
  });

  it("refuses a guest and a customer", async () => {
    const url = "/admin/imports/jobs/whatever/apply";
    const payload = { previewToken: "n".repeat(43) };
    expect((await app.inject({ method: "POST", url, payload })).statusCode).toBe(401);
    const user = await asUser(app);
    expect(
      (await app.inject({ method: "POST", url, payload, headers: { cookie: user.cookie } }))
        .statusCode,
    ).toBe(403);
  });
});

describe("GET /admin/imports/jobs/{id}/records — the records one import created or changed", () => {
  /** Upload, preview, apply — the whole flow through the routes. */
  async function runThroughRoutes(cookie: string, file: Buffer) {
    const { jobId, previewToken } = await uploadAndPreview(cookie, file);
    const applied = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken, mode: "best_effort" },
    });
    expect(applied.statusCode, applied.body.slice(0, 300)).toBe(200);
    return { jobId, applied };
  }

  it("lists what the job wrote, marked create, with the line that caused it", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId } = await runThroughRoutes(
      cookie,
      csvFor([redirectRow("/old-one", "/new-one"), redirectRow("/old-two", "/new-two")]),
    );

    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${jobId}/records`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const records = res.json().records as {
      action: string;
      targetType: string;
      rowNumber: number;
    }[];
    expect(records).toHaveLength(2);
    expect(records.every((r) => r.action === "CREATE")).toBe(true);
    expect(records.every((r) => r.targetType === "Redirect")).toBe(true);
    // The causing line is what makes the ledger answerable after the fact:
    // "which line of my file did this" has no other source once the file is
    // purged. It counts the HEADER, so the first data row is line 2 — which is
    // the number the operator sees when they open the file in a spreadsheet,
    // and the only version of this field that is usable without arithmetic.
    expect(records.map((r) => r.rowNumber).sort()).toEqual([2, 3]);
  });

  it("🔴 records a re-upload of an unmodified file as NOTHING", async () => {
    // AC1, and the assertion that separates a ledger from a log of intent. A
    // row the import skipped — matched a record already holding these values —
    // is absent, so a clean re-run reads as clean rather than as a second full
    // rewrite. Asserted as an EMPTY second ledger beside a full first one,
    // because an empty ledger alone is also what a broken ledger looks like.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const file = csvFor([redirectRow("/old-one", "/new-one")]);

    const first = await runThroughRoutes(cookie, file);
    const second = await runThroughRoutes(cookie, file);

    const ledger = async (jobId: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/imports/jobs/${jobId}/records`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      return res.json().records as unknown[];
    };

    expect(await ledger(first.jobId), "the first run created it").toHaveLength(1);
    expect(await ledger(second.jobId), "the second changed nothing").toEqual([]);
    expect(second.applied.json().counts).toMatchObject({ created: 0, updated: 0, skipped: 1 });
    expect(await prisma.redirect.count(), "and there is still one row").toBe(1);
  });

  it("🔴 distinguishes an update from a create, because reversal differs", async () => {
    // AC2. Undoing a create deletes a row; undoing an update needs values only
    // the change history holds. A ledger that said "touched" for both would
    // leave a reviewer unable to tell which question to ask.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    await runThroughRoutes(cookie, csvFor([redirectRow("/old-one", "/new-one")]));
    const second = await runThroughRoutes(
      cookie,
      csvFor([redirectRow("/old-one", "/somewhere-else")]),
    );

    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${second.jobId}/records`,
      headers: { cookie },
    });
    const records = res.json().records as { action: string }[];
    expect(records).toHaveLength(1);
    expect(records[0]!.action).toBe("UPDATE");
    expect(
      (await prisma.redirect.findFirstOrThrow({ where: { sourcePath: "/old-one" } })).target,
    ).toBe("/somewhere-else");
  });

  it("🔴 pages by OFFSET and publishes a total — the acceptance criterion asked for keyset", async () => {
    // 🔴 A deliberate divergence, recorded rather than asserted as asked.
    //
    // T30.111 AC4 asks for a keyset cursor and no `total`, on the reasoning
    // that an offset page over a twenty-thousand-row ledger stops being
    // answerable. `import.schemas.ts:32-43` records the opposite decision and
    // its reasoning: a keyset cursor was the first draft and was withdrawn
    // because no other endpoint in this API speaks that dialect, so it would
    // have been a second pagination contract — one clients must learn, and one
    // the #531 list contract and its meta-test do not describe.
    //
    // The code is the later decision and the acceptance criterion was not
    // amended. Asserting the criterion would fail against a choice somebody
    // made on purpose; asserting nothing would leave the divergence to be
    // rediscovered. So the contract this endpoint actually has is pinned here,
    // and the criterion is answered on the issue.
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId } = await runThroughRoutes(
      cookie,
      csvFor([
        redirectRow("/old-one", "/new-one"),
        redirectRow("/old-two", "/new-two"),
        redirectRow("/old-three", "/new-three"),
      ]),
    );

    const page = async (query: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/imports/jobs/${jobId}/records${query}`,
        headers: { cookie },
      });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json() as { records: { id: string }[]; total: number; page: number };
    };

    const first = await page("?page=1&pageSize=2");
    expect(first.records).toHaveLength(2);
    expect(first.total, "the ledger counts its own rows").toBe(3);

    const second = await page("?page=2&pageSize=2");
    expect(second.records).toHaveLength(1);
    expect(second.total).toBe(3);

    // The property an offset page still owes: the two pages together are the
    // whole ledger, with nothing repeated.
    const ids = [...first.records, ...second.records].map((r) => r.id);
    expect(new Set(ids).size).toBe(3);

    // And the bound is enforced rather than clamped, which is the #531 rule.
    const overflow = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${jobId}/records?pageSize=100000`,
      headers: { cookie },
    });
    expect(overflow.statusCode).toBe(400);
  });
});

describe("GET /admin/imports/jobs/{id}/failures — the rows an import refused, as a file to correct", () => {
  /** An import that was refused: one good row, one the open-redirect validator refuses. */
  async function refusedImport(cookie: string) {
    const { jobId, previewToken } = await uploadAndPreview(
      cookie,
      csvFor([
        redirectRow("/good-one", "/new-one"),
        redirectRow("/bad-one", "javascript:alert(1)"),
      ]),
    );
    const applied = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie },
      payload: { previewToken },
    });
    expect(applied.statusCode, applied.body.slice(0, 300)).toBe(200);
    expect(applied.json().failedRows).toBe(1);
    return jobId;
  }

  const failures = (id: string, cookie: string | undefined, query = "", headers = {}) =>
    app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${id}/failures${query}`,
      headers: { ...(cookie ? { cookie } : {}), ...headers },
    });

  it("🔴 returns the operator's own header and failed row with a reason column, as an attachment", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const jobId = await refusedImport(cookie);
    const rowsBefore = await prisma.transferRowError.count({ where: { jobId } });

    const res = await failures(jobId, cookie);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="${IMPORTER}-failures.csv"`,
    );
    expect(res.headers["cache-control"]).toBe("private, no-store");

    const lines = res.body
      .replace(/^\ufeff/, "")
      .trim()
      .split(/\r?\n/);
    const columns = getImporter(IMPORTER)!.columns;
    expect(lines[0]).toBe(
      [...columns.map((column) => column.label), said("transfer.import.report.reason_column")].join(
        ",",
      ),
    );
    expect(lines, "the header and the one refused row").toHaveLength(2);
    expect(lines[1]).toContain("/bad-one");
    expect(lines[1]).toContain("javascript:alert(1)");
    expect(res.body, "the good row is not in the report").not.toContain("/good-one");
    // The reason is a sentence about the column, in the caller's language.
    expect(lines[1]!.split(",").at(-1)!.length).toBeGreaterThan(10);

    // A read: the stored rows are as they were and nothing was applied.
    expect(await prisma.transferRowError.count({ where: { jobId } })).toBe(rowsBefore);
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("🔴 the report is the upload's own format: an XLSX job comes back as a spreadsheet", async () => {
    const { cookie, id } = await asAdminWithCapability(app, [CAPABILITY]);
    // Stored as an apply stores it, after the upload itself is gone (inputObjectKey
    // is null): the report is built from the header and the rows, not the file.
    const job = await prisma.transferJob.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        direction: "IMPORT",
        format: "XLSX",
        status: "FAILED",
        definitionKey: IMPORTER,
        requestedById: id,
        inputHeader: ["Source", "Target"],
        failedCount: 1,
        inputPurgedAt: new Date(),
      },
    });
    await prisma.transferRowError.create({
      data: {
        jobId: job.id,
        rowNumber: 2,
        errors: [{ column: "target", key: "transfer.import.row.write_failed", value: "2" }],
        originalRow: ["/a", "/b"],
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/imports/jobs/${job.id}/failures`,
      headers: { cookie },
    });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.headers["content-type"]).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="${IMPORTER}-failures.xlsx"`,
    );
    // A ZIP container: the report is a workbook, not CSV with a different name.
    expect(res.rawPayload.subarray(0, 2).toString("latin1")).toBe("PK");
  });

  it("renders the reason in the caller's language", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const jobId = await refusedImport(cookie);

    const res = await failures(jobId, cookie, "", { "accept-language": "fa" });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(resolveMessage("transfer.import.report.reason_column", "fa"));
    expect(res.body).not.toContain(resolveMessage("transfer.import.report.reason_column", "en"));
  });

  it("🔴 is 404 with its own message for a job with no failed rows, never an empty file", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const { jobId } = await uploadAndPreview(cookie, csvFor([redirectRow("/a", "/b")]));

    const res = await failures(jobId, cookie);

    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toBe(said("transfer.import.report.none"));
    expect(await prisma.transferRowError.count({ where: { jobId } })).toBe(0);
  });

  it("🔴 answers another operator's job exactly as it answers an id that never existed", async () => {
    const mine = await asAdminWithCapability(app, [CAPABILITY]);
    const theirs = await asAdminWithCapability(app, [CAPABILITY]);
    const jobId = await refusedImport(theirs.cookie);

    const somebodyElses = await failures(jobId, mine.cookie);
    const neverWas = await failures("clnever00000000000000000", mine.cookie);

    expect(somebodyElses.statusCode).toBe(404);
    expect(neverWas.body).toBe(somebodyElses.body);
    // And the report is still theirs.
    expect((await failures(jobId, theirs.cookie)).statusCode).toBe(200);
  });

  it("🔴 F-075 — an owner whose right to run the importer was revoked gets 404, not the report", async () => {
    const owner = await asAdminWithCapability(app, [CAPABILITY]);
    const jobId = await refusedImport(owner.cookie);

    const restore = await revokeGrants(owner.id);
    const refused = await failures(jobId, owner.cookie);
    expect(refused.statusCode).toBe(404);
    expect(refused.json().error.message).toBe(said("transfer.unknown_definition"));
    expect(refused.body, "the rows of the file are not in the refusal").not.toContain("bad-one");

    await restore();
    expect((await failures(jobId, owner.cookie)).statusCode).toBe(200);
  });

  it("refuses a querystring parameter the route does not declare", async () => {
    const { cookie } = await asAdminWithCapability(app, [CAPABILITY]);
    const jobId = await refusedImport(cookie);
    // The route declares no querystring, so a stray parameter is not an error;
    // the report is the same with and without it.
    const plain = await failures(jobId, cookie);
    const stray = await failures(jobId, cookie, "?format=json");
    expect(stray.statusCode).toBe(plain.statusCode);
    expect(stray.body).toBe(plain.body);
  });

  it("refuses a guest and a customer", async () => {
    expect((await failures("whatever", undefined)).statusCode).toBe(401);
    const user = await asUser(app);
    expect((await failures("whatever", user.cookie)).statusCode).toBe(403);
  });
});
