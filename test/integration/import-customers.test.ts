import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The customer importer (M57 T57.1, #372).
 *
 * **The round trip is the headline, exactly as it is for prices.** It exports
 * through the real export engine and feeds the produced bytes straight back
 * through the real import engine, expecting nothing to change. If coercion, the
 * blank policy or the column pairing were corrupting anything, it shows here as
 * a diff rather than as a theory.
 *
 * **The two security properties are the reason to read the rest.** A file of
 * customers must not be able to reach a back-office account, and it must not be
 * able to write newsletter consent. Both are asserted over the stored rows,
 * because both fail silently: the first looks like an ordinary update and the
 * second looks like a successful import.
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
const { getImporter, allImporters } = await import("../../src/services/import/registry.js");
const { parseImportFile, ImportFileError } =
  await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { withImportAttribution } = await import("../../src/services/import/ledger.js");
const { HistoryTargetType } = await import("../../src/services/history/constants.js");
const { AUTH_SETTINGS_GROUP, AUTH_DEFAULT_CALLING_CODE_KEY, AUTH_REQUIRED_IDENTIFIERS_KEY } =
  await import("../../src/services/settings/auth-settings.js");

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
  const key = `m57_cust_role_${process.pid}_${roleSequence}`;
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

/** An operator who may both take the personal columns and write customers. */
const fullAccess: Capability[] = ["users:manage", "personal_data:export"];

async function customer(
  email: string,
  data: Partial<{ firstName: string; lastName: string; phone: string; locale: string }> = {},
) {
  return prisma.user.create({ data: { email, role: "CUSTOMER", ...data } });
}

/** Export customers through the real engine and hand back the bytes it wrote. */
async function exportCustomers(who: Awaited<ReturnType<typeof operator>>): Promise<Buffer> {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: {
      definitionKey: "people.customers",
      // Required whenever the personal columns are included (D42.4), and they
      // are: this caller holds the second permission, so the default column set
      // is the full one.
      reason: "M57 round-trip fixture",
    },
  });
  expect(created.statusCode).toBe(202);
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
  return objects.get(job.objectKey!) ?? Buffer.alloc(0);
}

/** Run a buffer through the import engine as the given operator. */
async function importCustomers(
  who: Awaited<ReturnType<typeof operator>>,
  bytes: Buffer,
  mode: "all_or_nothing" | "best_effort" = "best_effort",
) {
  const importer = getImporter("people.customers")!;
  const exporter = getExporter("people.customers")!;
  const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
  const parsed = await parseImportFile(bytes, "csv", importer);
  const preview = await previewImport(importer, parsed, context);
  const result = await applyImport(importer, parsed, context, { mode });
  return { parsed, preview, result };
}

/** The header the export writes, so a hand-built file matches it exactly. */
const HEADER =
  "Registered at,Status,Language,Newsletter consent,Consent source,Orders," +
  "Lifetime total (minor units),Currency,Email,First name,Last name,Phone";

/** One hand-built row in the export's own column order. */
function row(fields: {
  status?: string;
  locale?: string;
  consent?: string;
  email: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
}): string {
  return [
    "2026-01-01T00:00:00.000Z",
    fields.status ?? "ACTIVE",
    fields.locale ?? "en",
    fields.consent ?? "none",
    "",
    "0",
    "0",
    "",
    fields.email,
    fields.firstName ?? "",
    fields.lastName ?? "",
    fields.phone ?? "",
  ].join(",");
}

function file(rows: string[]): Buffer {
  return Buffer.from(`\ufeff${HEADER}\r\n${rows.join("\r\n")}\r\n`, "utf8");
}

describe("AC1 — a customer export re-imported UNMODIFIED changes nothing", () => {
  it("round-trips through both real engines with zero writes", async () => {
    const who = await operator(fullAccess);
    await customer("ada@example.test", { firstName: "Ada", lastName: "Lovelace" });
    await customer("grace@example.test", { firstName: "Grace", phone: "+441234567890" });

    const exported = await exportCustomers(who);
    expect(exported.length).toBeGreaterThan(0);

    const { preview, result } = await importCustomers(who, exported);

    // Two customers, and the operator's OWN admin row is not in the file — the
    // export filters `role: CUSTOMER`, so a round trip cannot pick it up.
    expect(preview.counts).toEqual({ create: 0, update: 0, skip: 2, error: 0 });
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 2, failed: 0 });
    // Stronger than "the values match": the ledger is what an operator reads to
    // find out what an import did, and a skip must leave it empty.
    expect(result.touched).toEqual([]);
  });
});

describe("AC2 / AC3 — creating and updating", () => {
  it("creates an account for an address nothing matches", async () => {
    const who = await operator(fullAccess);
    const { preview, result } = await importCustomers(
      who,
      file([row({ email: "new@example.test", firstName: "Nadia", lastName: "Rahimi" })]),
    );

    expect(preview.counts.create).toBe(1);
    expect(result.counts).toEqual({ created: 1, updated: 0, skipped: 0, failed: 0 });

    const created = await prisma.user.findUniqueOrThrow({ where: { email: "new@example.test" } });
    expect(created.role).toBe("CUSTOMER");
    expect(created.firstName).toBe("Nadia");
    expect(result.touched).toEqual([
      { rowNumber: 2, model: "User", recordId: created.id, action: "create" },
    ]);
  });

  it("writes ONLY the columns that differ, and leaves the rest of the row alone", async () => {
    const who = await operator(fullAccess);
    await customer("ada@example.test", {
      firstName: "Ada",
      lastName: "Lovelace",
      phone: "+441111111111",
      locale: "en",
    });

    const { result } = await importCustomers(
      who,
      file([
        row({
          email: "ada@example.test",
          firstName: "Augusta",
          lastName: "Lovelace",
          phone: "+441111111111",
        }),
      ]),
    );
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });

    const after = await prisma.user.findUniqueOrThrow({ where: { email: "ada@example.test" } });
    // Every column read back, not only the one that changed: a full-row
    // overwrite would pass an assertion that checked `firstName` alone.
    expect(after.firstName).toBe("Augusta");
    expect(after.lastName).toBe("Lovelace");
    expect(after.phone).toBe("+441111111111");
    expect(after.locale).toBe("en");
    expect(after.status).toBe("ACTIVE");
    expect(after.role).toBe("CUSTOMER");
  });
});

describe("🔴 #253 — a phone a file changes is no longer verified", () => {
  it("🔴 clears the verified mark in the same write that changes the number", async () => {
    // The mark said the OWNER proved they hold the number. A file that moves
    // it to another number proves nothing about the new one, and a verified
    // number is a way in (a sign-in code goes to it) and a way to step up.
    const who = await operator(fullAccess);
    const held = await customer("ada@example.test", { firstName: "Ada", phone: "+441111111111" });
    await prisma.user.update({ where: { id: held.id }, data: { phoneVerifiedAt: new Date() } });

    const { result } = await importCustomers(
      who,
      file([row({ email: "ada@example.test", firstName: "Ada", phone: "+442222222222" })]),
    );
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: held.id } });
    expect(after.phone).toBe("+442222222222");
    expect(after.phoneVerifiedAt).toBeNull();
  });

  it("keeps the mark when the row changes something else and the number is the same", async () => {
    const who = await operator(fullAccess);
    const held = await customer("ada@example.test", { firstName: "Ada", phone: "+441111111111" });
    const verifiedAt = new Date(Date.now() - 60_000);
    await prisma.user.update({ where: { id: held.id }, data: { phoneVerifiedAt: verifiedAt } });

    await importCustomers(
      who,
      file([row({ email: "ada@example.test", firstName: "Augusta", phone: "+441111111111" })]),
    );

    const after = await prisma.user.findUniqueOrThrow({ where: { id: held.id } });
    expect(after.firstName).toBe("Augusta");
    expect(after.phoneVerifiedAt?.getTime()).toBe(verifiedAt.getTime());
  });
});

describe("🔴 F-076 — the status of an account is not written by a file", () => {
  it("🔴 a file that sets an account DISABLED, or ACTIVE, changes nothing about its status", async () => {
    const who = await operator(fullAccess);
    await customer("active@example.test", { firstName: "Active" });
    const disabled = await customer("blocked@example.test", { firstName: "Blocked" });
    await prisma.user.update({ where: { id: disabled.id }, data: { status: "DISABLED" } });

    const { result } = await importCustomers(
      who,
      file([
        // Tries to block an active account, and to unblock a blocked one; the
        // first name moves on both, so the rows are not skipped as unchanged.
        row({ email: "active@example.test", status: "DISABLED", firstName: "Renamed" }),
        row({ email: "blocked@example.test", status: "ACTIVE", firstName: "Renamed too" }),
      ]),
    );
    expect(result.counts).toEqual({ created: 0, updated: 2, skipped: 0, failed: 0 });

    const active = await prisma.user.findUniqueOrThrow({ where: { email: "active@example.test" } });
    expect(active.status, "a file does not block an account").toBe("ACTIVE");
    expect(active.firstName, "the other columns still apply").toBe("Renamed");
    const blocked = await prisma.user.findUniqueOrThrow({
      where: { email: "blocked@example.test" },
    });
    expect(blocked.status, "and does not unblock one").toBe("DISABLED");
    expect(blocked.firstName).toBe("Renamed too");
  });

  it("🔴 a created account is ACTIVE whatever the file says, and the importer says status is read-only", async () => {
    const who = await operator(fullAccess);
    const { result } = await importCustomers(
      who,
      file([row({ email: "new@example.test", status: "DISABLED", firstName: "New" })]),
    );
    expect(result.counts).toEqual({ created: 1, updated: 0, skipped: 0, failed: 0 });
    const created = await prisma.user.findUniqueOrThrow({ where: { email: "new@example.test" } });
    expect(created.status).toBe("ACTIVE");

    const column = getImporter("people.customers")!.columns.find((one) => one.key === "status");
    expect(column?.readOnly).toBe(true);
  });
});

describe("D57.13 — a blank cell leaves the stored value alone", () => {
  it("does not clear a name the file omitted", async () => {
    const who = await operator(fullAccess);
    await customer("ada@example.test", { firstName: "Ada", lastName: "Lovelace" });

    const { result } = await importCustomers(
      who,
      file([row({ email: "ada@example.test", firstName: "", lastName: "" })]),
    );
    // Nothing was supplied, so nothing differs, so the row is a SKIP — not an
    // update that quietly deletes two names.
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 1, failed: 0 });

    const after = await prisma.user.findUniqueOrThrow({ where: { email: "ada@example.test" } });
    expect(after.firstName).toBe("Ada");
    expect(after.lastName).toBe("Lovelace");
  });
});

describe("🔒 D57.2 — an import can never write newsletter consent", () => {
  /**
   * The row must be one the importer ACTUALLY WRITES, and that is the whole
   * design of this case.
   *
   * Its first version supplied nothing writable, so the row was a SKIP and
   * `apply` returned before its update branch ever ran. A sabotage that wrote
   * the consent column onto the subscriber during an update then passed it 13
   * of 13: the test was asserting "consent is not written when nothing at all
   * is written", which is true of an importer that does not exist.
   *
   * So the file changes a first name AND flips the consent, and the premise is
   * asserted before the property — the name moved, proving the write path ran.
   */
  it("changes the name it was given and leaves the consent it was given alone", async () => {
    const who = await operator(fullAccess);
    const person = await customer("ada@example.test", { firstName: "Ada" });
    await prisma.newsletterSubscriber.create({
      data: {
        email: person.email!,
        userId: person.id,
        consentStatus: "UNSUBSCRIBED",
        source: "FOOTER",
      },
    });

    const { result } = await importCustomers(
      who,
      file([row({ email: "ada@example.test", firstName: "Augusta", consent: "SUBSCRIBED" })]),
    );
    // The premise first. Without it the two expectations below pass against an
    // importer that did nothing at all.
    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });
    const after = await prisma.user.findUniqueOrThrow({ where: { email: person.email! } });
    expect(after.firstName).toBe("Augusta");

    // ...and the recorded refusal is still a refusal.
    const subscriber = await prisma.newsletterSubscriber.findFirstOrThrow({
      where: { email: person.email! },
    });
    expect(subscriber.consentStatus).toBe("UNSUBSCRIBED");
    expect(subscriber.source).toBe("FOOTER");
  });

  it("does not enrol a customer who never subscribed", async () => {
    const who = await operator(fullAccess);
    await customer("grace@example.test", { firstName: "Grace" });

    await importCustomers(
      who,
      file([row({ email: "grace@example.test", firstName: "Hopper", consent: "SUBSCRIBED" })]),
    );

    // The other direction, and the one a "helpful" upsert fails: a file must
    // not be able to sign somebody up who never asked.
    expect(
      await prisma.newsletterSubscriber.count({ where: { email: "grace@example.test" } }),
    ).toBe(0);
  });
});

describe("🔒 AC9 — a file of customers cannot reach a back-office account", () => {
  it("refuses an operator's address as out of scope, changing and creating nothing", async () => {
    const who = await operator(fullAccess);
    const staff = await prisma.user.create({
      data: { email: "staff@example.test", role: "ADMIN", firstName: "Real", lastName: "Name" },
    });

    const { preview, result } = await importCustomers(
      who,
      file([row({ email: "staff@example.test", firstName: "Changed", lastName: "Changed" })]),
    );

    // The DAMAGE is asserted first, deliberately. Removing the guard makes the
    // row an ordinary update, and a leading `counts.error` expectation fails
    // with "expected +0 to be 1" — true, and it names a tally rather than the
    // staff record whose name a spreadsheet just rewrote. This one fails with
    // "expected 'Changed' to be 'Real'".
    const after = await prisma.user.findUniqueOrThrow({ where: { id: staff.id } });
    expect(after.firstName).toBe("Real");
    expect(after.lastName).toBe("Name");
    expect(after.role).toBe("ADMIN");
    // ...and the other wrong answer did not happen either: no second account
    // was created for an address that already exists.
    expect(await prisma.user.count({ where: { email: "staff@example.test" } })).toBe(1);

    // Then WHICH rule refused it. Two rules could reject this row — an invalid
    // address and an out-of-scope match — and a boolean "it was refused" cannot
    // tell them apart, so the key is asserted rather than the count alone.
    expect(preview.samples.error[0]!.errors![0]!.key).toBe("transfer.import.row.out_of_scope");
    expect(preview.counts.error).toBe(1);
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 1 });
  });
});

describe("AC6-AC8 — rows the column types cannot refuse", () => {
  it("names an unknown status, a disabled locale and a phone another account holds", async () => {
    const who = await operator(fullAccess);
    await customer("holder@example.test", { phone: "+449999999999" });

    const { preview } = await importCustomers(
      who,
      file([
        row({ email: "a@example.test", status: "SUSPENDED" }),
        row({ email: "b@example.test", locale: "xx" }),
        row({ email: "c@example.test", phone: "+449999999999" }),
      ]),
    );

    expect(preview.counts.error).toBe(3);
    const keys = preview.samples.error.map((sample) => sample.errors![0]!.key);
    expect(keys).toEqual([
      "transfer.import.customer.unknown_status",
      "transfer.import.customer.locale_not_enabled",
      "transfer.import.customer.phone_taken",
    ]);
    // The operator's own value comes back, so the row can be corrected.
    expect(preview.samples.error[0]!.errors![0]!.value).toBe("SUSPENDED");
  });

  it("refuses a malformed address rather than creating an account nobody can reach", async () => {
    const who = await operator(fullAccess);
    const { preview, result } = await importCustomers(
      who,
      file([row({ email: "not-an-address" })]),
    );

    expect(preview.samples.error[0]!.errors![0]!.key).toBe(
      "transfer.import.customer.invalid_email",
    );
    expect(result.counts.created).toBe(0);
  });
});

describe("AC11 — an imported account cannot authenticate", () => {
  it("has no password and no verified address, and is enrolled exactly once", async () => {
    const who = await operator(fullAccess);
    await importCustomers(who, file([row({ email: "new@example.test", firstName: "Nadia" })]));

    const created = await prisma.user.findUniqueOrThrow({ where: { email: "new@example.test" } });
    expect(created.passwordHash).toBeNull();
    expect(created.emailVerifiedAt).toBeNull();

    // `users_enrol_in_root_organization` fires AFTER INSERT on `users` and
    // writes a membership row that no application code touches. Asserted over
    // THIS user's rows rather than as a global count, because the trigger also
    // fired for the operator created by the fixture.
    expect(await prisma.membership.count({ where: { userId: created.id } })).toBe(1);
  });
});

describe("🔒 AC10 — the write permission, not the exporter's read one", () => {
  /*
   * `content:manage` rather than a customers-READ capability, because no such
   * capability exists: `users.list`, `users.export` and `users.edit` are all
   * reachable only through `users:manage`, so today there is no role that can
   * read the customer list without also being able to import into it. The
   * separation this importer's WRITE permission makes is real in the catalogue
   * and not yet expressible in a role — recorded as IDEA-57.6 rather than
   * papered over with a capability that would not compile.
   */
  it("hides the importer from an operator with no power over customers", async () => {
    const reader = await operator(["content:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: reader.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().importers.map((item: { key: string }) => item.key)).not.toContain(
      "people.customers",
    );
  });

  it("offers it to an operator who may edit them", async () => {
    const writer = await operator(fullAccess);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: writer.cookie },
    });
    expect(response.json().importers.map((item: { key: string }) => item.key)).toContain(
      "people.customers",
    );
  });
});

describe("the file's shape, decided by the engine rather than here", () => {
  it("refuses a file with neither an email nor a phone column, because every row would create an account", async () => {
    const importer = getImporter("people.customers")!;
    const neither = Buffer.from(
      "\ufeffStatus,Language,First name,Last name\r\nACTIVE,en,A,B\r\n",
      "utf8",
    );
    const refusal = await parseImportFile(neither, "csv", importer).catch(
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(ImportFileError);
    // Both are named: either would have done.
    expect(refusal).toMatchObject({
      key: "transfer.import.file.missing_any_match_column",
      detail: "email, phone",
    });
  });

  it("takes a file with no Email column on an instance that asks only a phone (#1383)", async () => {
    await prisma.setting.create({
      data: {
        key: AUTH_REQUIRED_IDENTIFIERS_KEY,
        group: AUTH_SETTINGS_GROUP,
        label: AUTH_REQUIRED_IDENTIFIERS_KEY,
        type: "TEXT",
        value: "phone",
      },
    });
    const who = await operator(fullAccess);
    const bytes = Buffer.from(
      "\ufeffStatus,Language,First name,Last name,Phone\r\nACTIVE,en,Mina,,+989121110001\r\n",
      "utf8",
    );

    const first = await importCustomers(who, bytes);
    expect(first.result.counts).toEqual({ created: 1, updated: 0, skipped: 0, failed: 0 });
    const made = await prisma.user.findUniqueOrThrow({ where: { phone: "+989121110001" } });
    expect([made.email, made.firstName, made.role]).toEqual([null, "Mina", "CUSTOMER"]);

    const second = await importCustomers(who, bytes);
    expect(second.result.counts).toEqual({ created: 0, updated: 0, skipped: 1, failed: 0 });
  });

  it("takes a file with no Phone column, and leaves the phone it does not carry alone", async () => {
    const who = await operator(fullAccess);
    const held = await customer("ada@example.test", { firstName: "Ada", phone: "+441111111111" });
    const bytes = Buffer.from(
      "\ufeffStatus,Language,Email,First name,Last name\r\n" +
        "ACTIVE,en,ada@example.test,Augusta,\r\nACTIVE,en,new@example.test,New,\r\n",
      "utf8",
    );

    const { result } = await importCustomers(who, bytes);
    expect(result.counts).toEqual({ created: 1, updated: 1, skipped: 0, failed: 0 });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: held.id } });
    expect([after.firstName, after.phone]).toEqual(["Augusta", "+441111111111"]);
  });

  it("a definition that declares nothing still owes every match column: a unit is its product and its code", async () => {
    const units = getImporter("catalog.units")!;
    expect(units.match.columns).toEqual(["reference", "code"]);
    const without = (missing: string) =>
      Buffer.from(
        `\ufeff${units.columns
          .map((column) => column.key)
          .filter((key) => key !== missing)
          .join(",")}\r\n`,
        "utf8",
      );
    for (const missing of units.match.columns) {
      const refusal = await parseImportFile(without(missing), "csv", units).catch(
        (error: unknown) => error,
      );
      expect(refusal, missing).toBeInstanceOf(ImportFileError);
      expect((refusal as { detail?: string }).detail, missing).toBe(missing);
    }
    // Only the customers file is its email OR its phone.
    expect(
      allImporters()
        .filter((importer) => importer.match.anyOf)
        .map((i) => i.key),
    ).toEqual(["people.customers"]);
  });

  it("reports a dynamic profile column as extra and never writes it (D57.11)", async () => {
    const who = await operator(fullAccess);
    await prisma.profileFieldDefinition.create({
      data: { key: "vat_number", type: "TEXT", label: "VAT number" },
    });
    await customer("ada@example.test", { firstName: "Ada" });

    const importer = getImporter("people.customers")!;
    const withProfile = Buffer.from(
      `\ufeff${HEADER},VAT number\r\n${row({ email: "ada@example.test", firstName: "Ada" })},IT123\r\n`,
      "utf8",
    );
    const parsed = await parseImportFile(withProfile, "csv", importer);
    // The import side has no dynamic columns today, so a profile field is an
    // extra column: reported so a misspelling is visible, and ignored so it
    // cannot be written into `metadata` as an orphan key.
    expect(parsed.extraColumns).toEqual(["VAT number"]);

    const exporter = getExporter("people.customers")!;
    const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
    await applyImport(importer, parsed, context, { mode: "best_effort" });

    const after = await prisma.user.findUniqueOrThrow({ where: { email: "ada@example.test" } });
    expect(after.metadata).toBeNull();
  });
});

describe("the change history, written by the ENGINE rather than by the definition", () => {
  /**
   * `history-writes.test.ts` names `customers.import.ts` as a module writing a
   * tracked model with no `captureChange` in it, and it is right about the file
   * and wrong about the consequence — `apply.ts:288` captures for every
   * non-skip row of every importer, which is `ledger.ts`'s whole design ("the
   * alternative works until the one that forgets").
   *
   * That is a claim about behaviour, so it is asserted here rather than
   * asserted in the exemption's prose. The exemption points at this test.
   */
  it("records a diff for an imported update, attributed to the operator", async () => {
    const who = await operator(fullAccess);
    const person = await customer("ada@example.test", { firstName: "Ada" });

    const importer = getImporter("people.customers")!;
    const exporter = getExporter("people.customers")!;
    const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
    const parsed = await parseImportFile(
      file([row({ email: "ada@example.test", firstName: "Augusta" })]),
      "csv",
      importer,
    );
    const batchId = randomUUID();
    await withImportAttribution(who.id, batchId, () =>
      applyImport(importer, parsed, context, { mode: "best_effort" }),
    );

    // `HistoryTargetType.User` is `"user"`, not the Prisma model name — read
    // from the constant rather than spelled, because a literal here was wrong
    // on the first run and looked exactly like the engine failing to capture.
    const records = await prisma.changeRecord.findMany({
      where: { targetType: HistoryTargetType.User, targetId: person.id },
    });
    expect(records).toHaveLength(1);
    // The OPERATOR, never the worker: a change record naming the system
    // sentinel because an import ran in a queue names the wrong party.
    expect(records[0]!.actorId).toBe(who.id);
    // ...and correlated to the run, which is what makes "show me the history
    // this import caused" one indexed query.
    expect(records[0]!.batchId).toBe(batchId);
  });

  it("records nothing for a row it skipped", async () => {
    const who = await operator(fullAccess);
    const person = await customer("ada@example.test", { firstName: "Ada" });

    await importCustomers(who, file([row({ email: "ada@example.test", firstName: "Ada" })]));

    expect(
      await prisma.changeRecord.count({
        where: { targetType: HistoryTargetType.User, targetId: person.id },
      }),
    ).toBe(0);
  });
});

describe("M57 T57.9 (#673) — an importer with no effect hook is byte-for-byte unchanged", () => {
  it("serialises the pre-M57 summary exactly, over a corpus it names first", async () => {
    // ## The corpus, BEFORE the verdict
    //
    // A byte comparison over zero importers is byte-identical too, and a green
    // that means "nothing was compared" is indistinguishable from a green that
    // means "nothing changed". So the set is pinned here rather than counted:
    // if the customers importer ever grows a hook, this fails and asks whether
    // the claim below still holds, instead of quietly proving it about nobody.
    const withHook = allImporters()
      .filter((importer) => importer.previewEffect)
      .map((importer) => importer.key)
      .sort();
    const withoutHook = allImporters()
      .filter((importer) => !importer.previewEffect)
      .map((importer) => importer.key)
      .sort();

    expect(withHook, "the only importer that answers the pricing question").toEqual([
      "catalog.prices",
    ]);
    expect(withoutHook).toEqual([
      "catalog.units",
      "content.entries",
      // The places import: a place has no price to resolve.
      "geo.divisions",
      "inventory.stock_movements",
      "people.customers",
      "seo.redirects",
    ]);

    const who = await operator(fullAccess);
    await customer("ada@example.test", { firstName: "Ada" });
    const { preview } = await importCustomers(
      who,
      file([row({ email: "ada@example.test", firstName: "Grace" })]),
    );

    // ## The bytes, not the shape
    //
    // `toEqual` on an object passes an implementation that adds an
    // always-`undefined` key; the serialised form is what a stored
    // `previewSummary` and an API response actually are, and it does not.
    const bytes = JSON.stringify(preview);
    expect(bytes, "an effect leaked into an importer that has none").not.toContain('"effect"');
    expect(Object.keys(JSON.parse(bytes) as object).sort()).toEqual([
      "counts",
      "extraColumns",
      "missingOptional",
      "samples",
      "totalRows",
    ]);
    // Not a tautology over an empty preview: the summary describes a real row.
    expect(preview.counts.update).toBe(1);
  });
});

describe("#1383 — an account with no email is named by its phone", () => {
  async function setAuth(key: string, value: string) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
    });
  }
  /** An instance that asks a phone of an account, and nothing else. */
  const phoneOnly = () => setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");

  /** What a round trip must bring back, in an order that does not depend on ids. */
  const accounts = async () =>
    (
      await prisma.user.findMany({
        where: { role: "CUSTOMER" },
        select: {
          email: true,
          phone: true,
          firstName: true,
          lastName: true,
          status: true,
          locale: true,
        },
      })
    ).sort((a, b) => (a.phone ?? "").localeCompare(b.phone ?? ""));

  it("🔒 AC4 — an export of accounts without an email imports back as no change, and into an empty instance as the same accounts", async () => {
    await phoneOnly();
    const who = await operator(fullAccess);
    await prisma.user.create({
      data: { role: "CUSTOMER", phone: "+989121110001", firstName: "Mina" },
    });
    await prisma.user.create({
      data: { role: "CUSTOMER", phone: "+989121110002", lastName: "Karimi", status: "DISABLED" },
    });
    await customer("both@example.test", { firstName: "Both", phone: "+989121110003" });
    const before = await accounts();
    expect(before.map((account) => account.email)).toEqual([null, null, "both@example.test"]);

    const exported = await exportCustomers(who);

    // Onto itself: nothing to do, and the ledger is empty.
    const onto = await importCustomers(who, exported);
    expect(onto.preview.counts).toEqual({ create: 0, update: 0, skip: 3, error: 0 });
    expect(onto.result.counts).toEqual({ created: 0, updated: 0, skipped: 3, failed: 0 });
    expect(onto.result.touched).toEqual([]);

    // Into an instance that holds none of them: the same three accounts.
    await prisma.user.deleteMany({ where: { role: "CUSTOMER" } });
    const into = await importCustomers(who, exported);
    expect(into.result.counts).toEqual({ created: 3, updated: 0, skipped: 0, failed: 0 });
    // Every column but the status: that is read-only (F-076), so the account
    // the file calls DISABLED comes back ACTIVE, a created account's default.
    const recreated = before.map((account) => ({ ...account, status: "ACTIVE" }));
    expect(await accounts()).toEqual(recreated);

    // And a second run of the same file changes nothing.
    const again = await importCustomers(who, exported);
    expect(again.result.counts).toEqual({ created: 0, updated: 0, skipped: 3, failed: 0 });
    expect(await accounts()).toEqual(recreated);
  });

  it("AC1 — a row with a phone and no email creates an account, once, in the storage form", async () => {
    await phoneOnly();
    await setAuth(AUTH_DEFAULT_CALLING_CODE_KEY, "98");
    const who = await operator(fullAccess);
    // Three ways of writing a number, and one of them national.
    const bytes = file([
      row({ email: "", phone: "0912 111 0001", firstName: "Mina" }),
      row({ email: "", phone: "00989121110002" }),
      row({ email: "", phone: "+98 912 111 0003" }),
    ]);

    const first = await importCustomers(who, bytes);
    expect(first.preview.counts).toEqual({ create: 3, update: 0, skip: 0, error: 0 });
    expect(first.result.counts).toEqual({ created: 3, updated: 0, skipped: 0, failed: 0 });
    expect((await accounts()).map((account) => [account.email, account.phone])).toEqual([
      [null, "+989121110001"],
      [null, "+989121110002"],
      [null, "+989121110003"],
    ]);

    const second = await importCustomers(who, bytes);
    expect(second.result.counts).toEqual({ created: 0, updated: 0, skipped: 3, failed: 0 });
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(3);
  });

  it("a row named by its phone corrects the account that holds it, and never its email", async () => {
    await phoneOnly();
    const who = await operator(fullAccess);
    const held = await customer("held@example.test", { firstName: "Old", phone: "+989121110001" });

    const { result } = await importCustomers(
      who,
      file([row({ email: "", phone: "+989121110001", firstName: "New" })]),
    );

    expect(result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: held.id } });
    expect(after.firstName).toBe("New");
    expect(after.email).toBe("held@example.test");
  });

  it("guesses no country: a national number is refused where the instance names none", async () => {
    await phoneOnly();
    const who = await operator(fullAccess);
    const { preview, result } = await importCustomers(
      who,
      file([row({ email: "", phone: "0912 111 0001" })]),
    );

    expect(preview.samples.error[0]!.errors).toEqual([
      {
        column: "phone",
        key: "transfer.import.customer.invalid_phone",
        value: "0912 111 0001",
      },
    ]);
    expect(result.counts.created).toBe(0);
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(0);
  });

  it("🔒 AC2 — a phone that is one account's beside an email that is another's is refused, and neither is written", async () => {
    await phoneOnly();
    const who = await operator(fullAccess);
    const byPhone = await prisma.user.create({
      data: { role: "CUSTOMER", phone: "+989121110001", firstName: "Phone" },
    });
    const byEmail = await customer("email@example.test", { firstName: "Email" });

    const { preview, result } = await importCustomers(
      who,
      file([
        row({ email: "email@example.test", phone: "+989121110001", firstName: "Changed" }),
        // The same number beside an address nothing holds: not a way to give
        // the phone's account an email it never confirmed.
        row({ email: "nobody@example.test", phone: "+989121110001", firstName: "Changed" }),
      ]),
    );

    expect(preview.samples.error.map((sample) => sample.errors![0]!.key)).toEqual([
      "transfer.import.customer.phone_taken",
      "transfer.import.customer.phone_taken",
    ]);
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 2 });
    for (const account of [byPhone, byEmail]) {
      expect(await prisma.user.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
    }
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(2);
  });

  it("refuses a row with neither, under its own key", async () => {
    await phoneOnly();
    const who = await operator(fullAccess);
    const { preview, result } = await importCustomers(
      who,
      file([row({ email: "", firstName: "Nobody" })]),
    );

    expect(preview.samples.error[0]!.errors!.map((error) => error.key)).toContain(
      "transfer.import.customer.identifier_missing",
    );
    expect(result.counts.created).toBe(0);
  });

  it("a new account is held to what the instance requires, whichever names the row", async () => {
    const who = await operator(fullAccess);
    const phoneRow = file([row({ email: "", phone: "+989121110001" })]);
    const emailRow = file([row({ email: "only@example.test" })]);
    const keysOf = async (bytes: Buffer) =>
      (await importCustomers(who, bytes)).preview.samples.error.flatMap((sample) =>
        sample.errors!.map((error) => `${error.column}:${error.key}`),
      );

    // The default: an account has an email.
    expect(await keysOf(phoneRow)).toEqual(["email:transfer.import.customer.email_required"]);
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(0);

    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "email,phone");
    expect(await keysOf(phoneRow)).toEqual(["email:transfer.import.customer.email_required"]);

    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
    expect(await keysOf(emailRow)).toEqual(["phone:transfer.import.customer.phone_required"]);
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(0);
  });

  it("🔒 a phone that is a back-office account's is out of scope, said on the phone", async () => {
    await phoneOnly();
    const who = await operator(fullAccess);
    const staff = await prisma.user.update({
      where: { id: who.id },
      data: { phone: "+989121119999" },
    });

    const { preview, result } = await importCustomers(
      who,
      file([row({ email: "", phone: "+989121119999", firstName: "Changed" })]),
    );

    expect(preview.samples.error[0]!.errors).toEqual([
      { column: "phone", key: "transfer.import.row.out_of_scope", value: "+989121119999" },
    ]);
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 0, failed: 1 });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: who.id } })).toEqual(staff);
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(0);
  });

  it("a number an earlier import stored as typed still round-trips, and is put right when rewritten", async () => {
    const who = await operator(fullAccess);
    const legacy = await customer("legacy@example.test", { phone: "0912 111 0001" });

    const exported = await exportCustomers(who);
    const unmodified = await importCustomers(who, exported);
    expect(unmodified.result.counts).toEqual({ created: 0, updated: 0, skipped: 1, failed: 0 });

    // The same cell on another account is a number being written, and refused.
    const elsewhere = await importCustomers(
      who,
      file([row({ email: "other@example.test", phone: "0912 111 0001" })]),
    );
    expect(elsewhere.preview.samples.error[0]!.errors![0]!.key).toBe(
      "transfer.import.customer.invalid_phone",
    );

    await setAuth(AUTH_DEFAULT_CALLING_CODE_KEY, "98");
    const completed = await importCustomers(who, exported);
    expect(completed.result.counts).toEqual({ created: 0, updated: 1, skipped: 0, failed: 0 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } })).phone).toBe(
      "+989121110001",
    );
  });
});

describe("#66: the default address in the customers file", () => {
  const ADDRESS_HEADER =
    ",Address first name,Address last name,Address country (code),Address province,Address city," +
    "Address place (id),Address line 1,Address line 2,Address postal code,Address phone," +
    "Address second phone,Address latitude,Address longitude";
  const HOME = {
    firstName: "Sara",
    lastName: "",
    country: "IT",
    province: "",
    city: "Rome",
    place: "",
    line1: "Via Roma 1",
    line2: "",
    zip: "00100",
    phone: "+393401234567",
    secondPhone: "+390688776655",
    latitude: "41.902782",
    longitude: "12.496366",
  };
  const withAddress = (rows: [string, Partial<typeof HOME>][]) =>
    Buffer.from(
      `${HEADER}${ADDRESS_HEADER}\r\n${rows
        .map(([customerRow, address]) =>
          [
            customerRow,
            ...Object.keys(HOME).map((k) => address[k as keyof typeof HOME] ?? ""),
          ].join(","),
        )
        .join("\r\n")}\r\n`,
      "utf8",
    );
  const ada = row({ email: "ada@example.test" });
  /** As a run does it: the changes carry the operator who asked for them. */
  const run = (who: Awaited<ReturnType<typeof operator>>, bytes: Buffer) =>
    withImportAttribution(who.actor.id, randomUUID(), () => importCustomers(who, bytes));
  const book = async (email: string) =>
    prisma.address.findMany({ where: { user: { email } }, orderBy: { createdAt: "asc" } });

  beforeEach(async () => {
    await prisma.country.createMany({ data: [{ code: "IT", name: "Italy", isEu: true }] });
  });

  it("makes it with the account, writes it again as an update of the one it made, and adds no second", async () => {
    const who = await operator(fullAccess);
    const first = await run(who, withAddress([[ada, HOME]]));
    expect(first.result.counts).toMatchObject({ created: 1, failed: 0 });
    const [made, ...others] = await book("ada@example.test");
    expect(others).toEqual([]);
    expect(made).toMatchObject({
      firstName: "Sara",
      lastName: null,
      countryCode: "IT",
      city: "Rome",
      address1: "Via Roma 1",
      zip: "00100",
      phone: "+393401234567",
      secondPhone: "+390688776655",
      latitude: 41.902782,
      longitude: 12.496366,
      isDefault: true,
    });

    expect((await run(who, withAddress([[ada, HOME]]))).result.counts).toMatchObject({
      skipped: 1,
    });
    // A blank cell leaves the stored value; a moved street without a pin drops the pin.
    const moved = await run(who, withAddress([[ada, { line1: "Via Milano 9" }]]));
    expect(moved.preview.counts).toMatchObject({ update: 1 });
    expect(moved.result.counts).toMatchObject({ updated: 1 });
    const after = await book("ada@example.test");
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: made!.id,
      address1: "Via Milano 9",
      city: "Rome",
      phone: "+393401234567",
      latitude: null,
    });
  });

  it("leaves an address its customer changed since, or made, and the row says so", async () => {
    const who = await operator(fullAccess);
    await run(who, withAddress([[ada, HOME]]));
    const [made] = await book("ada@example.test");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "ada@example.test" } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const edited = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${made!.id}`,
      headers: { cookie },
      payload: { label: "Home" },
    });
    expect(edited.statusCode, edited.body).toBe(200);

    const own = await customer("own@example.test");
    await prisma.address.create({
      data: {
        userId: own.id,
        address1: "Own 1",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
        isDefault: true,
      },
    });
    const { result } = await run(
      who,
      withAddress([
        [ada, { ...HOME, line1: "Via Milano 9" }],
        [row({ email: "own@example.test" }), HOME],
      ]),
    );
    expect(result.counts).toMatchObject({ updated: 0, skipped: 2, failed: 0 });
    expect(result.skipCounts).toEqual({ "transfer.import.customer.address_kept": 2 });
    expect(result).toMatchObject({ kept: [], keptCounts: {} });

    // A row that changes something else is an update, and says the same (rc.5 said nothing).
    const both = await run(
      who,
      withAddress([[row({ email: "own@example.test", firstName: "Renamed" }), HOME]]),
    );
    const reason = { key: "transfer.import.customer.address_kept", column: "addressLine1" };
    expect(both.preview.samples.update).toEqual([
      expect.objectContaining({ action: "update", reason }),
    ]);
    expect(both.result.counts).toMatchObject({ updated: 1, skipped: 0 });
    expect(both.result.kept).toEqual([expect.objectContaining({ action: "update", ...reason })]);
    expect(both.result.keptCounts).toEqual({ [reason.key]: 1 });
    expect(both.result.skips).toEqual([]);
    expect((await book("ada@example.test"))[0]!.address1).toBe("Via Roma 1");
    expect((await book("own@example.test")).map((a) => a.address1)).toEqual(["Own 1"]);
  });

  it("refuses a part of an address as the address book does, by the cell, and writes no account", async () => {
    const who = await operator(fullAccess);
    const refusedFor = async (address: Partial<typeof HOME>) => {
      const { preview, result } = await run(who, withAddress([[ada, address]]));
      expect(result.counts).toMatchObject({ created: 0, failed: 1 });
      return preview.samples.error[0]!.errors!.map((e) => `${e.column} ${e.key}`).sort();
    };
    expect(await refusedFor({ city: "Rome" })).toEqual([
      "addressCountry validation.required",
      "addressFirstName validation.required",
      "addressLine1 validation.required",
      "addressZip validation.required",
    ]);
    expect(await refusedFor({ ...HOME, city: "" })).toEqual(["addressCity validation.required"]);
    expect(await refusedFor({ ...HOME, longitude: "" })).toEqual([
      "addressLongitude address.location_incomplete",
    ]);
    expect(await refusedFor({ ...HOME, latitude: "91" })).toEqual([
      "addressLatitude validation.invalid",
    ]);
    expect(await refusedFor({ ...HOME, country: "ZZ" })).toEqual([
      "addressCountry account.country_unknown",
    ]);
    expect(await refusedFor({ ...HOME, secondPhone: "12" })).toEqual([
      "addressSecondPhone transfer.import.customer.invalid_phone",
    ]);
    expect(await refusedFor({ ...HOME, place: "nowhere" })).toEqual(["addressPlace geo.not_found"]);
    expect(await prisma.user.count({ where: { role: "CUSTOMER" } })).toBe(0);
  });

  it("is in the export only with the personal-data right, and an unmodified file changes nothing", async () => {
    const who = await operator(fullAccess);
    await run(who, withAddress([[ada, HOME]]));
    const own = await customer("own@example.test");
    // As an old row may be: no first name, a phone never put in the storage form.
    await prisma.address.create({
      data: {
        userId: own.id,
        address1: "Own 1",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
        phone: "02 1234",
        isDefault: true,
      },
    });
    const bytes = await exportCustomers(who);
    expect(bytes.toString("utf8")).toContain("41.902782");
    expect(bytes.toString("utf8")).toContain("Address second phone");
    const { result } = await run(who, bytes);
    expect(result.counts).toEqual({ created: 0, updated: 0, skipped: 2, failed: 0 });
    expect(result.skipCounts).toEqual({});

    const exporter = getExporter("people.customers")!;
    const { columnIsPersonal } = await import("../../src/services/export/personal-columns.js");
    const address = exporter.columns.filter((column) => column.key.startsWith("address"));
    expect(address).toHaveLength(13);
    expect(address.every((column) => columnIsPersonal(column))).toBe(true);
  });
});
