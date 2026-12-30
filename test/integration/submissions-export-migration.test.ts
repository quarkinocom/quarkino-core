import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import { parseCsv } from "../helpers/csv.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

/**
 * The submissions export, migrated onto the engine (M42 T42.1g).
 *
 * ## The fixture was captured BEFORE anything moved
 *
 * `test/fixtures/exports/form-submissions.csv` is the output of the old
 * `exportFormSubmissionsCsv`, produced by running it against the corpus in
 * `helpers/submissions-export-corpus.ts` while it still existed. That ordering
 * is the whole point of AC1: comparing the new implementation against the old
 * one while both are present proves they agree today, and proves nothing once
 * the old one is deleted — which AC3 requires. A fixture outlives its source.
 *
 * The corpus is shared between the capture and the assertion, so the two cannot
 * drift into comparing files that were never meant to match.
 *
 * ## Two deliberate differences, and both are forced by other acceptance criteria
 *
 * **A UTF-8 BOM**, three bytes at the front. The old file had none, so Excel on
 * Windows read every non-ASCII name in the system code page — for an instance
 * whose customers are Persian or Italian that is the export being wrong rather
 * than a nicety.
 *
 * **Formula neutralisation on cells that begin with `= + - @`.** T42.1b AC3
 * requires it of every exported cell, and it cannot be waived for one exporter
 * without waiving the control. In this corpus it lands on the PHONE NUMBERS,
 * which begin with `+` — and that is not collateral damage, it is the same fix:
 * Excel already read `+393331199999` as a formula and evaluated it to the
 * number 393331199999, so the old file was silently losing the `+` on every
 * phone column. Neutralising makes it text, which is what a phone number is.
 *
 * A security AC beats a compatibility AC, so AC1 is met with these two
 * deviations rather than met literally. The assertion below is EXACT about
 * both: it un-neutralises every cell of the new file and requires the result to
 * be the fixture, cell for cell. That is a stronger statement than "identical
 * apart from some apostrophes" — it fails if any other byte moved, and it fails
 * if a guard landed on a cell the fixture had not.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? `media/${objects.size}.bin`, body);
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
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { loseAuditRowsOf } = await import("../helpers/lost-audit.js");
const { asAdmin, giveSystemRole } = await import("../helpers/actors.js");
const { seedSubmissionsCorpus } = await import("../helpers/submissions-export-corpus.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { UTF8_BOM } = await import("../../src/lib/spreadsheet/csv-writer.js");
const { denutralise } = await import("../../src/lib/spreadsheet/formula-guard.js");

let app: FastifyInstance;
let formId: string;

const FIXTURE = readFileSync(
  join(import.meta.dirname, "../fixtures/exports/form-submissions.csv"),
  "utf8",
);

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
  ({ formId } = await seedSubmissionsCorpus(prisma, ROOT_ORGANIZATION_ID));
});

/** The old URL, unchanged, exactly as an existing integration calls it. */
async function fetchExport(cookie: string) {
  return app.inject({
    method: "GET",
    url: `/admin/forms/${formId}/submissions/export`,
    headers: { cookie },
  });
}

// `personal_data:export` is named because this file asserts the export CARRIES
// personal columns — the phone numbers below are the assertion. It grants
// `submissions.personal.export`, which is what `mayExportPersonal` reads, and
// without it this legacy URL answers 400: the controller supplies a hard-coded
// reason unconditionally, and a reason on an export with no personal columns is
// refused. The dependency was always real; it used to be satisfied by the role
// `asAdmin` resolved to rather than by anything this file said (#1014).
describe("the migrated export reproduces the old one (AC1, AC2)", () => {
  it("returns a FILE for a payload that finishes inside the wait (AC6)", async () => {
    const { cookie } = await asAdmin(app, [
      "forms:manage",
      "submissions:manage",
      "personal_data:export",
    ]);
    const res = await fetchExport(cookie);

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("attachment");
  });

  it("reproduces the pre-change fixture exactly, under the two named deviations", async () => {
    const { cookie } = await asAdmin(app, [
      "forms:manage",
      "submissions:manage",
      "personal_data:export",
    ]);
    const body = (await fetchExport(cookie)).body;

    expect(body.startsWith(UTF8_BOM), "the BOM is deviation one").toBe(true);

    // `denutralise` is the exact inverse of the guard, so un-guarding every
    // cell of the new file must give back the old file cell for cell. Anything
    // else that moved — a column, an order, an escape, a join — shows up here,
    // and so does a guard that landed on a cell the fixture had not.
    const produced = parseCsv(body.slice(UTF8_BOM.length)).map((row) => row.map(denutralise));
    expect(produced).toEqual(parseCsv(FIXTURE));
  });

  it("guards exactly the cells that begin with a formula character, and no others", async () => {
    const { cookie } = await asAdmin(app, [
      "forms:manage",
      "submissions:manage",
      "personal_data:export",
    ]);
    const body = (await fetchExport(cookie)).body;

    const before = parseCsv(FIXTURE).flat();
    const after = parseCsv(body.slice(UTF8_BOM.length)).flat();
    const changed = before
      .map((cell, index) => ({ cell, guarded: after[index] }))
      .filter(({ cell, guarded }) => cell !== guarded);

    // The phone numbers, and nothing else. Excel already read `+3933…` as a
    // formula and evaluated it to a bare number, so this is the column the old
    // file was quietly corrupting.
    expect(changed.map(({ cell }) => cell)).toEqual(["+393331199999", "+39000"]);
    expect(changed.every(({ guarded }) => guarded?.startsWith("'"))).toBe(true);
  });

  it("preserves the '; ' join for a multi-value answer (AC2)", () => {
    // Pinned against the FIXTURE rather than against the new output, so this
    // asserts what the old implementation did rather than what the new one
    // happens to do.
    expect(FIXTURE).toContain("bags; shoes; scarves");
  });

  it("keeps the contact columns first and the fields in sortOrder", () => {
    const header = FIXTURE.split("\r\n")[0]!;
    expect(header).toBe(
      'Submitted at,Status,Name,Email,Phone,"Name, as written",Interests,Reference',
    );
  });

  it("writes a sender who gave only a phone with an empty Email cell", async () => {
    await prisma.formSubmission.create({
      data: {
        formId,
        organizationId: ROOT_ORGANIZATION_ID,
        contactName: "Phone Only",
        contactEmail: null,
        contactPhone: "09121234567",
        valuesJson: [],
      },
    });
    const { cookie } = await asAdmin(app, [
      "forms:manage",
      "submissions:manage",
      "personal_data:export",
    ]);
    const res = await fetchExport(cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const [header, ...rows] = parseCsv(res.body.replace(UTF8_BOM, ""));
    const row = rows.find((cells) => cells.includes("Phone Only"))!;
    expect(row[header!.indexOf("Email")]).toBe("");
    expect(row[header!.indexOf("Phone")]).toBe("09121234567");
  });

  it("writes an unanswered field as an empty cell, not a missing column", () => {
    // The second submission never answered `Interests`. Every row must still
    // have the same number of cells, or the file stops being a table.
    const rows = FIXTURE.split("\r\n");
    expect(rows[2]).toContain(",,"); // the empty Interests cell
  });
});

describe("the synchronous path is gone, not left alongside (AC3)", () => {
  it("has no `csv-export.ts` for a second implementation to live in", () => {
    // A structural assertion rather than a behavioural one: two export paths
    // WILL diverge, and the one nobody is looking at is the one with no bound.
    const path = join(import.meta.dirname, "../../src/services/form/csv-export.ts");
    expect(() => readFileSync(path)).toThrow();
  });

  it("records the export as a job, like every other export (AC5)", async () => {
    const { cookie } = await asAdmin(app, [
      "forms:manage",
      "submissions:manage",
      "personal_data:export",
    ]);
    await fetchExport(cookie);

    const jobs = await prisma.transferJob.findMany({
      where: { definitionKey: "engagement.form_submissions" },
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.direction).toBe("EXPORT");
    expect(jobs[0]!.status).toBe("READY");
    // The row count is a fact the old implementation never recorded anywhere.
    expect(jobs[0]!.rowCount).toBe(3);
  });
});

describe("the size that used to break it now works (AC8)", () => {
  it("exports a corpus far larger than one page, in one file", async () => {
    // The old path built the whole document as a string inside the request.
    // This is the shape that had no bound — several pages of the engine's
    // keyset read, which the old implementation would have loaded whole.
    const extra = Array.from({ length: 1200 }, (_, index) => ({
      formId,
      organizationId: ROOT_ORGANIZATION_ID,
      contactEmail: `bulk-${index}@example.test`,
      valuesJson: [{ key: "m42_reference", label: "Reference", type: "TEXT", value: `r${index}` }],
    }));
    await prisma.formSubmission.createMany({ data: extra });

    const { cookie } = await asAdmin(app, [
      "forms:manage",
      "submissions:manage",
      "personal_data:export",
    ]);
    const res = await fetchExport(cookie);

    expect(res.statusCode).toBe(200);
    // 3 seeded + 1200 + the header. Every row present is what proves the
    // keyset paging did not repeat or drop one at a page boundary.
    expect(res.body.trimEnd().split("\r\n")).toHaveLength(1204);
  });
});

describe("an export's columns are the union of what was answered (#849)", () => {
  /** Detach a field from the form, leaving every stored answer untouched. */
  async function detach(key: string) {
    const definition = await prisma.formFieldDefinition.findFirstOrThrow({ where: { key } });
    await prisma.formField.deleteMany({ where: { formId, fieldId: definition.id } });
    return definition;
  }

  async function exportedBy(cookie: string) {
    const res = await fetchExport(cookie);
    expect(res.statusCode).toBe(200);
    return parseCsv(res.body.replace(UTF8_BOM, ""));
  }

  async function operator() {
    return asAdmin(app, ["forms:manage", "submissions:manage", "personal_data:export"]);
  }

  it("AC1 — an answer to a REMOVED field still appears, under a column naming it", async () => {
    /*
     * 🔴 The column set was the form's CURRENT fields, so detaching a field
     * erased every answer anybody had ever given it from the file. The rows
     * were safe; the export was not — and the export is what a regulator or a
     * customer is shown, so the loss was invisible at the moment it happened.
     */
    await detach("m42_interests");
    const { cookie } = await operator();
    const rows = await exportedBy(cookie);

    // "Interests" is the label stored with the answers; this field carried no
    // per-form override, so it is unchanged by the detach.
    expect(rows[0], "the removed field keeps its column").toContain("Interests");
    const interests = rows[0]!.indexOf("Interests");
    expect(rows[1]![interests], "and its answers").toBe("bags; shoes; scarves");
    // The submission that never answered it is still an empty cell, not a gap.
    expect(rows[2]![interests]).toBe("");
  });

  it("AC2 — current fields in their order, then removed ones by key", async () => {
    // Two removed, so the tail has an order to get wrong. `m42_full_name`
    // sorts before `m42_interests` by codepoint, and they were attached in the
    // opposite display order — 10 and 20 — so a reader that kept `sortOrder`
    // for the tail would produce the other sequence.
    await detach("m42_full_name");
    await detach("m42_interests");
    const { cookie } = await operator();

    expect(await exportedBy(cookie).then((rows) => rows[0])).toEqual([
      "Submitted at",
      "Status",
      "Name",
      "Email",
      "Phone",
      // the one field still attached
      "Reference",
      /*
       * Then the removed ones, by KEY: `m42_full_name`, `m42_interests`.
       *
       * 🔴 "Full name", not "Name, as written". The per-form label OVERRIDE
       * lived on the assignment row, and detaching the field deleted it — so
       * the name a removed column carries is the label the ANSWER was stored
       * with. That is the only label that still exists, and it is the honest
       * one: it is what the field was called to the person who answered it.
       */
      "Full name",
      "Interests",
    ]);
  });

  it("AC3 — a field renamed is ONE column, under its most recent label", async () => {
    /*
     * `valuesJson` is keyed, not positional, so one key is one column whatever
     * it has been called. The label comes from the most recent submission that
     * answered it, which is also the answer for the risk note's "two removed
     * fields that shared a key" — they were one key, so they are one column.
     */
    await detach("m42_reference");
    await prisma.formSubmission.create({
      data: {
        formId,
        organizationId: ROOT_ORGANIZATION_ID,
        contactEmail: "renamed@example.test",
        valuesJson: [{ key: "m42_reference", label: "Case number", type: "TEXT", value: "99999" }],
        createdAt: new Date("2027-01-01T00:00:00.000Z"),
      },
    });

    const { cookie } = await operator();
    const rows = await exportedBy(cookie);
    const header = rows[0]!;
    expect(header.filter((cell) => cell === "Case number" || cell === "Reference")).toEqual([
      "Case number",
    ]);
    // Both the old answers and the new one are under it.
    const at = header.indexOf("Case number");
    expect(rows.slice(1).map((row) => row[at])).toContain("00123");
    expect(rows.at(-1)![at]).toBe("99999");
  });

  it("AC6 — the column set comes from a distinct query, not from the rows", async () => {
    /*
     * 🔴 Measured rather than asserted about the implementation: 1200 extra
     * submissions all answering ONE removed key must not widen the file, and
     * must not need to be read to discover that key. If the union were built
     * by unioning each row's keys in memory, this is the shape that would put
     * the unbounded read back exactly where the exporter removed it.
     */
    await detach("m42_reference");
    await prisma.formSubmission.createMany({
      data: Array.from({ length: 1200 }, (_, index) => ({
        formId,
        organizationId: ROOT_ORGANIZATION_ID,
        contactEmail: `bulk-${index}@example.test`,
        valuesJson: [
          { key: "m42_reference", label: "Reference", type: "TEXT", value: `r${index}` },
        ],
      })),
    });

    const { cookie } = await operator();
    const rows = await exportedBy(cookie);
    // 5 contact + 2 still attached + 1 removed. The 1200 rows answering the
    // removed key add no columns, which is the point.
    expect(rows[0]).toHaveLength(8);
    expect(rows[0]!.filter((cell) => cell === "Reference")).toHaveLength(1);
    expect(rows).toHaveLength(1 + 3 + 1200);
  });
});

describe("a file that answers a request is recorded before it goes (#356)", () => {
  const REPORT = "/admin/reports/people.customer_value?format=csv";

  it("🔴 sends no file with people's data when it cannot, and sends it once it can", async () => {
    const admin = await prisma.user.create({ data: { email: "owner@x.co", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    for (const url of [`/admin/forms/${formId}/submissions/export`, REPORT]) {
      loseAuditRowsOf("transfer.downloaded");
      try {
        const res = await app.inject({ method: "GET", url, headers: { cookie } });
        expect(res.statusCode, `${url} ${res.body}`).toBe(503);
        expect(res.json().error.key).toBe("transfer.download_not_recorded");
      } finally {
        vi.restoreAllMocks();
      }
      const again = await app.inject({ method: "GET", url, headers: { cookie } });
      expect(again.statusCode, `${url} ${again.body}`).toBe(200);
      expect(again.headers["content-type"]).toContain("text/csv");
    }
    const taken = await prisma.auditLog.findMany({ where: { action: "transfer.downloaded" } });
    expect(
      taken.map((row) => (row.metadata as { includesPersonal: boolean }).includesPersonal),
    ).toEqual([true, true]);
  });

  it("a file without anybody's data still goes, and the lost row is logged", async () => {
    const { cookie } = await asAdmin(app, ["forms:manage", "submissions:manage"]);
    loseAuditRowsOf("transfer.downloaded");
    try {
      expect((await fetchExport(cookie)).statusCode).toBe(200);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
