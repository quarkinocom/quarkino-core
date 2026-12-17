import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import sharp from "sharp";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The form-builder's field catalogue (M30 T30.53, #622).
 *
 * These five endpoints are not an ordinary back-office CRUD resource, and the
 * bundle exists because of the difference: a field definition written here
 * becomes a validation rule on `POST /forms/{slug}/submissions`, which is
 * unauthenticated. So the assertions that matter are the ones that follow a
 * configuration out of the admin API and watch the public surface obey it —
 * `happy` and `round-trip` on their own would pass against a catalogue whose
 * rules nothing reads.
 *
 * Two structural facts shape what is written here and what is deliberately not:
 *
 * - `FormFieldDefinition` is declared `global_("the reusable field vocabulary.")`
 *   in `services/authz/scoped-tables.ts`. There is no owner and no organisation
 *   column, so the `ownership` class is not expressible against it — see the
 *   scenario documents for the super-admin lens note that goes with that.
 * - All five routes name a different PERMISSION (`forms.list` … `forms.destroy`)
 *   and all five expand from the single CAPABILITY `forms:manage`. The
 *   granularity in the route file is not granularity anyone can grant, so the
 *   `forbidden` scenarios are written against the capability.
 *
 * Four defects were recorded as skipped scenarios rather than adjusted
 * assertions: #819 (a config that will not clear), #821 (a field's upload policy
 * ignored by the public route), #822 (an unsatisfiable length range) and #823
 * (an unbounded list). Each skip names its issue; nothing here was rewritten to
 * go green.
 *
 * #819, #821, #822 and #823 are now fixed and their scenarios run. 🔴 In both cases a
 * scenario had to be REWRITTEN rather than un-skipped, because a second
 * scenario beside the skip recorded the LIVE, defective behaviour so the defect
 * would be reproducible from the repository — and a scenario that asserts the
 * defect goes green by the fix not existing. #821's was `S4 201 — today the
 * instance-wide form_file policy is what actually judges the bytes`; it is now
 * the accepting half of the pair S3 measures against. Any future skip written
 * with a live-behaviour twin owes the same rewrite on the day it is fixed.
 */

// The media service stores an uploaded file, so the FILE-field scenarios need a
// bucket. In-memory, on the `form-file.test.ts` precedent.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer }>();
  class S3Client {
    send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, { body: command.input.Body as Buffer });
        return Promise.resolve({});
      }
      if (command.__type === "delete") {
        store.delete(key);
        return Promise.resolve({});
      }
      if (command.__type === "get") {
        const object = store.get(key);
        return Promise.resolve({
          Body: Readable.from(object?.body ?? Buffer.alloc(0)),
          ContentLength: object?.body.length ?? 0,
        });
      }
      return Promise.resolve({});
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

// The shared doubles, spread rather than listed: a submission enqueues an
// acknowledgement, and an unmocked export of that module is `undefined` at the
// call site rather than a type error.
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asGuest } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

const BASE = "/admin/form-fields/";
/** Well-formed and matching nothing — the `notfound` class wants a shape the router accepts. */
const MISSING = "cl00000000000000000000000";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Shared actors and request helpers
// ---------------------------------------------------------------------------

const editor = () => asAdmin(app, ["forms:manage"]);
const outsider = () => asAdminWithout(app, "forms:manage");

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string | undefined,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload ? { payload } : {}),
  });

/**
 * The `forms` feature flag, off.
 *
 * 🔴 **Four of the five `feature-gate` scenarios in this file are weaker than
 * they look, and a reader counting green ticks will over-read them.**
 *
 * The flag map is cached for 30 seconds and only the feature service's own
 * write path busts it, so a raw upsert lands underneath the cache. That is why
 * the bust is here. But `resetDatabase()` also calls `bustFeatureStatesCache()`
 * on every test, so a scenario that turns the feature off and immediately reads
 * is reading a COLD cache — it proves the flag is consulted at all, which is
 * worth having, and it says nothing about whether turning the flag off defeats
 * a cache that is already warm.
 *
 * Exactly one scenario proves that: **`GET /admin/form-fields/` S8**. It asserts
 * a 200 while the feature is ON before turning it off, and that read is what
 * warms the cache. Removing the bust below reddens S8 and nothing else — measured,
 * not assumed.
 *
 * So: S8 is the load-bearing one. If it is ever deleted or its pre-check
 * removed, this file stops testing the cache interaction entirely and the four
 * remaining green ticks will not say so.
 */
async function setFeature(key: string, enabled: boolean): Promise<void> {
  await prisma.featureFlag.upsert({
    where: { key },
    update: { enabled },
    create: { key, enabled },
  });
  await bustFeatureStatesCache();
}

let keySequence = 0;
const freshKey = (prefix = "field") => `${prefix}_${(keySequence += 1)}_${process.pid % 100000}`;

/** A field definition straight into the database, for the read-side scenarios. */
function seedField(overrides: Record<string, unknown> = {}) {
  return prisma.formFieldDefinition.create({
    data: { key: freshKey(), label: "Full name", type: "TEXT", ...overrides },
  });
}

/**
 * A published form carrying the field under test, so a public surface exists to
 * observe.
 *
 * An EMAIL field rides along in every one of them, and not for symmetry:
 * `submitForm` refuses a guest submission with no contact address
 * (`form.an_email_address_is_required_to`, a 400 raised after validation has
 * already passed). Without it every public assertion below would fail on a rule
 * that has nothing to do with the field being tested.
 */
async function publishForm(slug: string, fieldId: string, required = true) {
  const email = await prisma.formFieldDefinition.create({
    data: { key: "email", label: "Email", type: "EMAIL", requiredByDefault: true },
  });
  return prisma.form.create({
    data: {
      slug,
      title: "Apply",
      status: "PUBLISHED",
      fields: {
        create: [
          { fieldId, sortOrder: 0, required },
          { fieldId: email.id, sortOrder: 1, required: true },
        ],
      },
    },
  });
}

/** The contact address every public submission below has to carry. */
const CONTACT = { email: "jane@example.test" };

/** One field out of a public form descriptor, by key rather than by position. */
function descriptorField(body: unknown, key: string) {
  return (body as { fields: { key: string }[] }).fields.find((f) => f.key === key);
}

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----qcff" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const pngBytes = () =>
  sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
        '<rect width="10" height="10" fill="#333"/></svg>',
    ),
  )
    .png()
    .toBuffer();

// ---------------------------------------------------------------------------

describe("GET /admin/form-fields/ — the form-builder's field picker", () => {
  it("S1 200 — the empty catalogue is an empty set, not a 404", async () => {
    const admin = await editor();
    const res = await send("GET", BASE, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().fields).toEqual([]);
  });

  it("S2 200 — every type's own configuration survives the read, oldest first", async () => {
    const admin = await editor();
    await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048, allowedKinds: ["RAW"] },
    });
    const text = await seedField({ key: "full_name", label: "Full name", maxLength: 80 });
    const choice = await seedField({
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: [
        { value: "r", label: "Red" },
        { value: "b", label: "Blue" },
      ],
    });
    const file = await seedField({
      key: "passport",
      label: "Passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });

    const body = (await send("GET", BASE, admin.cookie)).json() as {
      fields: { id: string; options: unknown; config: unknown; maxLength: number | null }[];
    };

    // Two different shapes, not one golden row: the JSON columns are where a
    // mapper silently drops a value, and they are what the builder renders.
    expect(body.fields.map((f) => f.id)).toEqual([text.id, choice.id, file.id]);
    expect(body.fields[0]?.maxLength).toBe(80);
    expect(body.fields[1]?.options).toEqual([
      { value: "r", label: "Red" },
      { value: "b", label: "Blue" },
    ]);
    expect(body.fields[2]?.config).toEqual({ uploadPolicyKey: "passports" });
  });

  it("S3 200 — a deactivated field is still in the picker, and says so", async () => {
    // `isActive` is documented as "a retired field disappears from the picker
    // without breaking historical submissions". The catalogue read does NOT
    // filter — the flag travels and the caller decides — so the assertion is
    // that the flag is legible, not that the row is gone.
    const admin = await editor();
    await seedField({ isActive: false });
    const body = (await send("GET", BASE, admin.cookie)).json() as {
      fields: { isActive: boolean }[];
    };
    expect(body.fields).toHaveLength(1);
    expect(body.fields[0]?.isActive).toBe(false);
  });

  it("S4 401 — an anonymous caller is refused, and is told nothing about the body", async () => {
    const res = await send("GET", BASE, asGuest().cookie);
    expectError(res, 401, "UNAUTHORIZED");
    // #78: the guard runs in `onRequest`, ahead of schema validation.
    expect(
      res.json().error.details,
      "an anonymous caller must not see field errors",
    ).toBeUndefined();
  });

  it("S5 401 — a garbage token is refused the same way", async () => {
    expectError(await send("GET", BASE, "access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S6 403 — an authenticated admin without `forms:manage` is refused", async () => {
    const other = await outsider();
    expectError(await send("GET", BASE, other.cookie), 403, "FORBIDDEN");
  });

  it("S7 200 — the picker carries no credential material", async () => {
    const admin = await editor();
    await seedField();
    expectNoPii((await send("GET", BASE, admin.cookie)).json());
  });

  it("S8 404 — with the `forms` feature off the catalogue does not exist", async () => {
    const admin = await editor();
    await setFeature("forms", true);
    expect(
      (await send("GET", BASE, admin.cookie)).statusCode,
      "the feature is off before the scenario starts — the 404 would prove nothing",
    ).toBe(200);

    await setFeature("forms", false);
    expectError(await send("GET", BASE, admin.cookie), 404, "NOT_FOUND");
  });

  // 🔴 S9 used to record the defect: `?page=2&limit=5` came back with all 25
  // rows and a body whose only key was `fields`. #823 is fixed, and a scenario
  // that asserts a defect goes green by the fix not existing — so it is
  // REWRITTEN rather than deleted, into the half of the contract S10 does not
  // cover: the parameter that was silently ignored is now refused by name.
  it("S9 400 — a parameter this list does not have is refused, not ignored (#823)", async () => {
    const admin = await editor();
    await Promise.all(Array.from({ length: 25 }, () => seedField()));

    // `limit` is what a caller reaches for when a list has no documented page
    // parameter. It was accepted and ignored for the whole life of this
    // endpoint, which is the worst of the three possible answers: the caller
    // believes they asked for five.
    expectValidationError(await send("GET", `${BASE}?limit=5`, admin.cookie));
    // And the one it should have reached for works.
    const ok = await send("GET", `${BASE}?pageSize=5`, admin.cookie);
    expect(ok.statusCode, ok.body.slice(0, 160)).toBe(200);
    expect(ok.json().fields).toHaveLength(5);
    expect(ok.json().total).toBe(25);
  });

  it("S10 200 — the catalogue pages, and page two is a DIFFERENT ten (#823)", async () => {
    // 🔴 The first version of this scenario asserted `total`, `page`, `pageSize`
    // and a length of ten — and `skip: 0` in the service passed it. A list that
    // hands back the first page under every page number is #531's silent
    // truncation wearing the metadata that was supposed to end it, so the
    // assertion has to be that the pages are DISJOINT and together the whole set.
    const admin = await editor();
    await Promise.all(Array.from({ length: 25 }, () => seedField()));
    const read = async (page: number) =>
      (await send("GET", `${BASE}?page=${page}&pageSize=10`, admin.cookie)).json() as {
        fields: { id: string }[];
        total: number;
        page: number;
        pageSize: number;
      };

    const [one, two, three] = [await read(1), await read(2), await read(3)];
    expect(two.total).toBe(25);
    expect(two.page).toBe(2);
    expect(two.pageSize).toBe(10);
    expect(two.fields).toHaveLength(10);
    expect(three.fields, "the last page is the remainder, not a full page").toHaveLength(5);

    const ids = [one, two, three].flatMap((p) => p.fields.map((f) => f.id));
    expect(new Set(ids).size, "no row may appear on two pages").toBe(25);
  });

  it("S11 200 — `isActive` filters, and omitting it still returns both (#823)", async () => {
    // The default is deliberately NOT active-only. This is the screen that
    // brings a retired field back, and a filter defaulting to active would hide
    // the rows it exists to show — S3 asserts the flag is legible, this asserts
    // the row is still there when nobody asked.
    const admin = await editor();
    const live = await seedField({ key: freshKey("live") });
    const retired = await seedField({ key: freshKey("retired"), isActive: false });

    const all = (await send("GET", BASE, admin.cookie)).json() as { fields: { id: string }[] };
    expect(all.fields.map((f) => f.id).sort()).toEqual([live.id, retired.id].sort());

    const only = (await send("GET", `${BASE}?isActive=false`, admin.cookie)).json() as {
      fields: { id: string }[];
      total: number;
    };
    expect(only.fields.map((f) => f.id)).toEqual([retired.id]);
    // The `total` must count the FILTERED set. A count taken from a different
    // predicate than the rows is #531's silent truncation one axis over, and it
    // is invisible on a single page — which is why it is asserted here rather
    // than left to the row count.
    expect(only.total).toBe(1);
  });

  it("S12 200 — `type` narrows the picker to one field type (#823)", async () => {
    const admin = await editor();
    await seedField({ key: freshKey("text") });
    const choice = await seedField({
      key: freshKey("choice"),
      type: "SELECT",
      options: [{ value: "r", label: "Red" }],
    });

    const body = (await send("GET", `${BASE}?type=SELECT`, admin.cookie)).json() as {
      fields: { id: string }[];
      total: number;
    };
    expect(body.fields.map((f) => f.id)).toEqual([choice.id]);
    expect(body.total).toBe(1);
    // A type the enum does not know is a 400, not an empty page: an empty page
    // reads as "there are none of those", which is a wrong answer to a typo.
    expectValidationError(await send("GET", `${BASE}?type=TELEPATHY`, admin.cookie));
  });

  it("S13 200 — the caller may reverse the catalogue's order (#823)", async () => {
    // The sweep only ever asked for page metadata, so a list could page and
    // still be frozen in whatever order its repository hard-coded. The
    // ascending baseline contract is what makes the default (oldest first, as
    // S2 pins) a DEFAULT rather than the only answer.
    const admin = await editor();
    const first = await seedField({ key: freshKey("a") });
    const second = await seedField({ key: freshKey("b") });

    const reversed = (await send("GET", `${BASE}?sort=-createdAt`, admin.cookie)).json() as {
      fields: { id: string }[];
    };
    expect(reversed.fields.map((f) => f.id)).toEqual([second.id, first.id]);
    // A column name is not part of the API vocabulary — the alias is.
    expectValidationError(await send("GET", `${BASE}?sort=created_at`, admin.cookie));
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/form-fields/ — declaring a reusable field", () => {
  it("S1 201 — a length-bounded text field persists every column it reported", async () => {
    const admin = await editor();
    const payload = {
      key: "full_name",
      label: "Full name",
      type: "TEXT",
      placeholder: "Jane Doe",
      helpText: "As it appears on your passport",
      requiredByDefault: true,
      minLength: 2,
      maxLength: 80,
    };
    const res = await send("POST", BASE, admin.cookie, payload);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);

    await expectPersisted(
      "formFieldDefinition",
      { id: res.json().field.id },
      {
        key: "full_name",
        label: "Full name",
        type: "TEXT",
        placeholder: "Jane Doe",
        helpText: "As it appears on your passport",
        requiredByDefault: true,
        minLength: 2,
        maxLength: 80,
        isActive: true,
        options: null,
        config: null,
      },
    );
  });

  it("S2 201 — a choice field persists its ordered options as JSON", async () => {
    const admin = await editor();
    const options = [
      { value: "eu", label: "European Union" },
      { value: "row", label: "Rest of world" },
    ];
    const res = await send("POST", BASE, admin.cookie, {
      key: "region",
      label: "Region",
      type: "MULTISELECT",
      options,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const row = await expectPersisted<{ options: unknown }>(
      "formFieldDefinition",
      { key: "region" },
      { type: "MULTISELECT" },
    );
    // Compared with `toEqual`, not through `expectPersisted`'s match: that
    // helper compares JSON columns by `JSON.stringify`, and Postgres `jsonb`
    // does not preserve the key order a value was written with. The ORDER OF
    // THE ARRAY is the thing that matters — the options render in the sequence
    // the author gave — and `toEqual` holds that while ignoring key order.
    expect(row.options).toEqual(options);
  });

  it("S3 400 — a missing required property names itself in details.fields", async () => {
    const admin = await editor();
    expectValidationError(
      await send("POST", BASE, admin.cookie, { key: "orphan", type: "TEXT" }),
      "label",
    );
  });

  it("S4 400 — a key that is not a machine key names `key`", async () => {
    const admin = await editor();
    expectValidationError(
      await send("POST", BASE, admin.cookie, {
        key: "Full Name",
        label: "Full name",
        type: "TEXT",
      }),
      "key",
    );
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S5 422 — a choice field with no options is refused before it can be attached", async () => {
    const admin = await editor();
    const res = await send("POST", BASE, admin.cookie, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: [],
    });
    // 422 naming `options` since #833 — one envelope for every per-type config
    // refusal, on all four field surfaces.
    expectFieldValidationError(res, "options");
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S6 422 — a non-FILE type may not carry upload configuration", async () => {
    const admin = await editor();
    await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048 },
    });
    const res = await send("POST", BASE, admin.cookie, {
      key: "bio",
      label: "Bio",
      type: "TEXT",
      config: { uploadPolicyKey: "passports" },
    });
    expectFieldValidationError(res, "config");
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S7 422 — an unknown upload policy is refused at the moment it is typed (#824)", async () => {
    // Refused HERE rather than at upload time, which is the M36 T36.1b
    // decision: the operator who typed the key is still present. The status is
    // 422 and the route declares only 400/401/403/409 — recorded as #824; the
    // behaviour asserted below is the live one.
    const admin = await editor();
    const res = await send("POST", BASE, admin.cookie, {
      key: "passport",
      label: "Passport",
      type: "FILE",
      config: { uploadPolicyKey: "no_such_policy" },
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("uploadPolicyKey");
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S8 409 — a duplicate key is a conflict and does not create a second row", async () => {
    const admin = await editor();
    const payload = { key: "email", label: "Email", type: "EMAIL" };
    expect((await send("POST", BASE, admin.cookie, payload)).statusCode).toBe(201);

    const again = await send("POST", BASE, admin.cookie, { ...payload, label: "Email address" });
    expectError(again, 409, "CONFLICT");
    await expectRowCount("formFieldDefinition", { key: "email" }, 1);
    // The loser must not have edited the winner on its way out.
    await expectPersisted("formFieldDefinition", { key: "email" }, { label: "Email" });
  });

  it("S9 401 — an anonymous write is refused by the guard, not the validator", async () => {
    const res = await send("POST", BASE, asGuest().cookie, { key: "x", label: "X", type: "TEXT" });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details).toBeUndefined();
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S10 401 — a garbage token cannot write either", async () => {
    const res = await send("POST", BASE, "access_token=not.a.jwt", {
      key: "x",
      label: "X",
      type: "TEXT",
    });
    expectError(res, 401, "UNAUTHORIZED");
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S11 403 — an admin without the capability is refused and writes nothing", async () => {
    const other = await outsider();
    const res = await send("POST", BASE, other.cookie, {
      key: "smuggled",
      label: "Smuggled",
      type: "TEXT",
    });
    expectError(res, 403, "FORBIDDEN");
    await expectRowCount("formFieldDefinition", { key: "smuggled" }, 0);
  });

  it("S12 404 — with the `forms` feature off nothing can be declared", async () => {
    const admin = await editor();
    await setFeature("forms", false);
    expectError(
      await send("POST", BASE, admin.cookie, { key: "x", label: "X", type: "TEXT" }),
      404,
      "NOT_FOUND",
    );
    await expectRowCount("formFieldDefinition", {}, 0);
  });

  it("S13 201 — RTL and unicode survive the round trip byte for byte", async () => {
    const admin = await editor();
    const label = "نام و نام خانوادگی";
    const helpText = "همان‌طور که در گذرنامه آمده — ﷼ 🇮🇷";
    const res = await send("POST", BASE, admin.cookie, {
      key: "full_name_fa",
      label,
      type: "TEXT",
      helpText,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    await expectPersisted("formFieldDefinition", { key: "full_name_fa" }, { label, helpText });
  });

  it("S14 201 — a length range the admin API accepts is the rule the PUBLIC form enforces", async () => {
    // Acceptance criterion 1's second half, and the reason this bundle exists:
    // a configuration accepted here is a rule on an unauthenticated endpoint.
    const admin = await editor();
    const created = await send("POST", BASE, admin.cookie, {
      key: "nickname",
      label: "Nickname",
      type: "TEXT",
      minLength: 3,
      maxLength: 8,
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    await publishForm("nickname-form", created.json().field.id as string);

    const submit = (nickname: string) =>
      app.inject({
        method: "POST",
        url: "/forms/nickname-form/submissions",
        payload: { values: { nickname, ...CONTACT } },
      });

    expect((await submit("ab")).statusCode, "two characters is under the floor").toBe(422);
    expect((await submit("abcdefghij")).statusCode, "ten characters is over the ceiling").toBe(422);

    const accepted = await submit("jane");
    expect(accepted.statusCode, accepted.body.slice(0, 200)).toBe(201);
    // The rule held AND the answer was kept: a validator whose output is
    // discarded would pass both refusals above and store nothing.
    const submission = await expectPersisted<{ valuesJson: { key: string; value: string }[] }>(
      "formSubmission",
      {},
      { contactEmail: CONTACT.email },
    );
    expect(submission.valuesJson).toEqual([
      expect.objectContaining({ key: "nickname", value: "jane" }),
      expect.objectContaining({ key: "email", value: CONTACT.email }),
    ]);
  });

  it("S15 422 — a minLength above maxLength is refused, on create and on edit (#822)", async () => {
    // This was a 201, and the field it created could not be satisfied by any
    // answer: length 3 is "at least 10", length 15 is "at most 5", length 0 is
    // "required". Two refusals that contradict each other, on a PUBLIC form,
    // with no signal to the operator anywhere in the admin surface.
    const admin = await editor();
    const created = expectFieldValidationError(
      await send("POST", BASE, admin.cookie, {
        key: "bio",
        label: "Bio",
        type: "TEXT",
        minLength: 10,
        maxLength: 5,
      }),
    );
    // BOTH bounds, in the message and in the pointer: told only `minLength` is
    // wrong, an operator cannot know whether to raise the ceiling instead.
    expect(created.message).toContain("10");
    expect(created.message).toContain("5");
    expect(Object.keys(created.details?.fields ?? {}).sort()).toEqual(["maxLength", "minLength"]);

    // 🔴 The edit path, over the MERGED result. A PATCH that lowers only
    // `maxLength` under a stored `minLength` is exactly the request a check on
    // the payload alone cannot see — and wave 4's recurring finding is a repair
    // that landed on one of two call sites because the issue named one.
    const ok = await send("POST", BASE, admin.cookie, {
      key: "bio2",
      label: "Bio",
      type: "TEXT",
      minLength: 10,
      maxLength: 50,
    });
    expect(ok.statusCode).toBe(201);
    expectFieldValidationError(
      await send("PATCH", `${BASE}${ok.json().field.id}`, admin.cookie, { maxLength: 5 }),
      "maxLength",
    );

    // And a range that is merely tight is untouched: `min === max` is a
    // configuration somebody wants, not a mistake.
    expect(
      (
        await send("POST", BASE, admin.cookie, {
          key: "pin",
          label: "PIN",
          type: "TEXT",
          minLength: 4,
          maxLength: 4,
        })
      ).statusCode,
    ).toBe(201);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/form-fields/{id} — one definition", () => {
  it("S1 200 — a text field reads back with its validation defaults", async () => {
    const admin = await editor();
    const field = await seedField({ key: "full_name", minLength: 2, maxLength: 80 });
    const res = await send("GET", `${BASE}${field.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().field).toMatchObject({
      id: field.id,
      key: "full_name",
      minLength: 2,
      maxLength: 80,
      options: null,
    });
  });

  it("S2 200 — a FILE field reads back the upload policy it names", async () => {
    const admin = await editor();
    await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048, allowedKinds: ["RAW"] },
    });
    const field = await seedField({
      key: "passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });
    const res = await send("GET", `${BASE}${field.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().field.config).toEqual({ uploadPolicyKey: "passports" });
  });

  it("S3 404 — an id that matches nothing is a clean 404, never a 500", async () => {
    const admin = await editor();
    expectError(await send("GET", `${BASE}${MISSING}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S4 401 — anonymous, and 401 for a garbage token", async () => {
    const field = await seedField();
    expectError(await send("GET", `${BASE}${field.id}`, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await send("GET", `${BASE}${field.id}`, "access_token=not.a.jwt"),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S5 403 — an admin without the capability cannot read one either", async () => {
    const other = await outsider();
    const field = await seedField();
    expectError(await send("GET", `${BASE}${field.id}`, other.cookie), 403, "FORBIDDEN");
  });

  it("S6 404 — the refusal for a missing id and for a forbidden caller do not swap", async () => {
    // An unprivileged caller must not be able to use the 404/403 difference to
    // learn which ids exist.
    const other = await outsider();
    const field = await seedField();
    const existing = await send("GET", `${BASE}${field.id}`, other.cookie);
    const absent = await send("GET", `${BASE}${MISSING}`, other.cookie);
    expect(existing.statusCode, "an existing id must not answer differently").toBe(
      absent.statusCode,
    );
    expect(absent.statusCode).toBe(403);
  });

  it("S7 200 — the detail read carries no credential material", async () => {
    const admin = await editor();
    const field = await seedField();
    expectNoPii((await send("GET", `${BASE}${field.id}`, admin.cookie)).json());
  });

  it("S8 404 — with the `forms` feature off the definition does not exist", async () => {
    const admin = await editor();
    const field = await seedField();
    await setFeature("forms", false);
    expectError(await send("GET", `${BASE}${field.id}`, admin.cookie), 404, "NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/form-fields/{id} — editing a definition in use", () => {
  it("S1 200 — a rename changes the row and leaves every other column alone", async () => {
    const admin = await editor();
    const field = await seedField({
      key: "full_name",
      label: "Full name",
      placeholder: "Jane Doe",
      minLength: 2,
      maxLength: 80,
    });
    const res = await send("PATCH", `${BASE}${field.id}`, admin.cookie, { label: "Legal name" });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    // The untouched columns are the assertion: a partial write that resets what
    // it was not asked about is the failure this catches.
    await expectPersisted(
      "formFieldDefinition",
      { id: field.id },
      {
        label: "Legal name",
        key: "full_name",
        placeholder: "Jane Doe",
        minLength: 2,
        maxLength: 80,
      },
    );
  });

  it("S2 200 — retiring a field is a flag, and the row survives it", async () => {
    const admin = await editor();
    const field = await seedField({ isActive: true });
    const res = await send("PATCH", `${BASE}${field.id}`, admin.cookie, { isActive: false });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    await expectPersisted("formFieldDefinition", { id: field.id }, { isActive: false });
  });

  it("S3 200 — a nullable column can be emptied", async () => {
    // The contrast that makes #819 legible: `placeholder: null` clears, and
    // `config: null` does not, on the same request handler.
    const admin = await editor();
    const field = await seedField({ placeholder: "Jane Doe", helpText: "As on your passport" });
    const res = await send("PATCH", `${BASE}${field.id}`, admin.cookie, { placeholder: null });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    await expectPersisted(
      "formFieldDefinition",
      { id: field.id },
      {
        placeholder: null,
        helpText: "As on your passport",
      },
    );
  });

  it("S4 200 — a FILE field can be re-pointed at a different upload policy", async () => {
    const admin = await editor();
    await prisma.uploadPolicy.createMany({
      data: [
        { key: "passports", name: "Passports", maxBytes: 2048 },
        { key: "visas", name: "Visas", maxBytes: 4096 },
      ],
    });
    const field = await seedField({
      key: "passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });
    const res = await send("PATCH", `${BASE}${field.id}`, admin.cookie, {
      config: { uploadPolicyKey: "visas" },
    });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    await expectPersisted(
      "formFieldDefinition",
      { id: field.id },
      {
        config: { uploadPolicyKey: "visas" },
      },
    );
  });

  it("S5 400 — a key that is not a machine key is refused and the row is untouched", async () => {
    const admin = await editor();
    const field = await seedField({ key: "full_name" });
    expectValidationError(
      await send("PATCH", `${BASE}${field.id}`, admin.cookie, { key: "Full Name" }),
      "key",
    );
    await expectPersisted("formFieldDefinition", { id: field.id }, { key: "full_name" });
  });

  it("S6 409 — renaming onto another field's key is a conflict, and neither row moves", async () => {
    const admin = await editor();
    const taken = await seedField({ key: "email", label: "Email" });
    const field = await seedField({ key: "phone", label: "Phone" });
    expectError(
      await send("PATCH", `${BASE}${field.id}`, admin.cookie, { key: "email" }),
      409,
      "CONFLICT",
    );
    await expectPersisted("formFieldDefinition", { id: field.id }, { key: "phone" });
    await expectPersisted(
      "formFieldDefinition",
      { id: taken.id },
      { key: "email", label: "Email" },
    );
  });

  it("S7 422 — becoming a choice type without options is refused", async () => {
    // The effective type is re-validated, and options are NOT inherited from the
    // stored row the way `config` is. Documented rather than filed: the refusal
    // is loud, and resending the options recovers it.
    const admin = await editor();
    const field = await seedField({ key: "colour", type: "TEXT" });
    expectFieldValidationError(
      await send("PATCH", `${BASE}${field.id}`, admin.cookie, { type: "SELECT" }),
      "options",
    );
    await expectPersisted("formFieldDefinition", { id: field.id }, { type: "TEXT" });
  });

  it("S8 404 — patching an id that matches nothing is a clean 404", async () => {
    const admin = await editor();
    expectError(
      await send("PATCH", `${BASE}${MISSING}`, admin.cookie, { label: "X" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S9 401 — anonymous and garbage-token writes are refused with no field errors", async () => {
    const field = await seedField({ label: "Full name" });
    const anonymous = await send("PATCH", `${BASE}${field.id}`, asGuest().cookie, { label: "X" });
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();
    expectError(
      await send("PATCH", `${BASE}${field.id}`, "access_token=not.a.jwt", { label: "X" }),
      401,
      "UNAUTHORIZED",
    );
    await expectPersisted("formFieldDefinition", { id: field.id }, { label: "Full name" });
  });

  it("S10 403 — the refused write leaves the row exactly as it was", async () => {
    // Acceptance criterion 4. The status alone would pass against a handler that
    // wrote first and checked afterwards.
    const other = await outsider();
    const field = await seedField({ label: "Full name", maxLength: 80 });
    expectError(
      await send("PATCH", `${BASE}${field.id}`, other.cookie, { label: "Owned", maxLength: 1 }),
      403,
      "FORBIDDEN",
    );
    await expectPersisted(
      "formFieldDefinition",
      { id: field.id },
      {
        label: "Full name",
        maxLength: 80,
      },
    );
  });

  it("S11 404 — with the `forms` feature off nothing can be edited", async () => {
    const admin = await editor();
    const field = await seedField({ label: "Full name" });
    await setFeature("forms", false);
    expectError(
      await send("PATCH", `${BASE}${field.id}`, admin.cookie, { label: "X" }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("formFieldDefinition", { id: field.id }, { label: "Full name" });
  });

  it("S12 200 — an edit reaches the PUBLIC form descriptor, not only the admin read", async () => {
    const admin = await editor();
    const field = await seedField({ key: "full_name", label: "Full name" });
    await publishForm("apply", field.id);

    expect(
      (await send("PATCH", `${BASE}${field.id}`, admin.cookie, { helpText: "As on your passport" }))
        .statusCode,
    ).toBe(200);

    const descriptor = await app.inject({ method: "GET", url: "/forms/apply" });
    expect(descriptor.statusCode, descriptor.body.slice(0, 160)).toBe(200);
    expect(descriptorField(descriptor.json(), "full_name")).toMatchObject({
      helpText: "As on your passport",
    });
  });

  it("S13 200 — `config: null` clears a FILE field's upload policy (#819)", async () => {
    // This answered 200 with the stored config unchanged, because
    // `body.config ?? existing.config` read an explicit null as "unspecified".
    const admin = await editor();
    await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048 },
    });
    const field = await seedField({
      key: "passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });
    expect(
      (await send("PATCH", `${BASE}${field.id}`, admin.cookie, { config: null })).statusCode,
    ).toBe(200);
    await expectPersisted("formFieldDefinition", { id: field.id }, { config: null });
  });

  it("S14 200 — a FILE field with a policy can become another type (#819)", async () => {
    // The same root cause, as a dead end: NO payload converted the field,
    // because `config: null` resolved back to the stored policy and the
    // non-FILE guard then refused with 400. Asserted as a sequence, because the
    // dead end is only visible as one: each request was individually plausible.
    const admin = await editor();
    await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048 },
    });
    const field = await seedField({
      key: "passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });
    // The two requests that used to be the whole of the dead end: retyping
    // alone is refused because the stale policy is still attached...
    const kept = await send("PATCH", `${BASE}${field.id}`, admin.cookie, { type: "TEXT" });
    expect(kept.statusCode, kept.body.slice(0, 200)).toBe(422);
    // ...and clearing the policy in the same breath is what now works.
    const res = await send("PATCH", `${BASE}${field.id}`, admin.cookie, {
      type: "TEXT",
      config: null,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted("formFieldDefinition", { id: field.id }, { type: "TEXT", config: null });
  });

  it("S15 200 — clearing the policy makes it deletable, which is the point (#819)", async () => {
    const admin = await editor();
    // The policy surface answers to `media:manage`, not `forms:manage` — this
    // scenario crosses two areas because the consequence does.
    const mediaAdmin = await asAdmin(app, ["forms:manage", "media:manage"]);
    const policy = await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048 },
    });
    const field = await seedField({
      key: "passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });

    // A policy a field names cannot be deleted — that guard is the consequence
    // the issue is really about, and it is why an unclearable config is not
    // merely an ignored write.
    const held = await send("DELETE", `/admin/upload-policies/${policy.id}`, mediaAdmin.cookie);
    expect(held.statusCode, held.body.slice(0, 200)).toBe(409);

    expect(
      (await send("PATCH", `${BASE}${field.id}`, admin.cookie, { config: null })).statusCode,
    ).toBe(200);

    const freed = await send("DELETE", `/admin/upload-policies/${policy.id}`, mediaAdmin.cookie);
    expect(freed.statusCode, freed.body.slice(0, 200)).toBe(204);
  });

  it("S16 200 — an absent `config` still leaves the stored one alone (#819)", async () => {
    // The control the repair could have broken: `undefined` means "unchanged",
    // and only an explicit null clears. A repair that read both as "clear"
    // would pass S13, S14 and S15 and silently empty every partial PATCH.
    const admin = await editor();
    await prisma.uploadPolicy.create({
      data: { key: "passports", name: "Passports", maxBytes: 2048 },
    });
    const field = await seedField({
      key: "passport",
      type: "FILE",
      config: { uploadPolicyKey: "passports" },
    });
    expect(
      (await send("PATCH", `${BASE}${field.id}`, admin.cookie, { label: "Passport scan" }))
        .statusCode,
    ).toBe(200);
    await expectPersisted(
      "formFieldDefinition",
      { id: field.id },
      { label: "Passport scan", config: { uploadPolicyKey: "passports" } },
    );
  });
});

// ---------------------------------------------------------------------------

describe("DELETE /admin/form-fields/{id} — retiring a definition", () => {
  it("S1 204 — an unattached field is removed for good", async () => {
    const admin = await editor();
    const field = await seedField();
    const res = await send("DELETE", `${BASE}${field.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(204);
    await expectGone("formFieldDefinition", { id: field.id });
  });

  it("S2 409 — a field a published form uses cannot be deleted, and the form still renders", async () => {
    // Acceptance criterion 2, both halves. The 409 is the documented rule; the
    // second half is the one worth having, because a delete that half-succeeded
    // would take a published form down with it.
    const admin = await editor();
    const field = await seedField({ key: "full_name", label: "Full name" });
    await publishForm("apply", field.id);

    expectError(await send("DELETE", `${BASE}${field.id}`, admin.cookie), 409, "CONFLICT");
    await expectPersisted("formFieldDefinition", { id: field.id }, { key: "full_name" });

    const descriptor = await app.inject({ method: "GET", url: "/forms/apply" });
    expect(descriptor.statusCode, descriptor.body.slice(0, 160)).toBe(200);
    expect(descriptorField(descriptor.json(), "full_name")).toMatchObject({
      label: "Full name",
    });

    // And the form is still submittable — the refusal changed nothing.
    const submitted = await app.inject({
      method: "POST",
      url: "/forms/apply/submissions",
      payload: { values: { full_name: "Jane Doe", ...CONTACT } },
    });
    expect(submitted.statusCode, submitted.body.slice(0, 200)).toBe(201);
  });

  it("S3 204 — the same field deletes once the form releases it", async () => {
    // The 409 above must be about the assignment, not about the field being
    // undeletable: without this the rule would pass against a handler that
    // refused every delete.
    const admin = await editor();
    const field = await seedField();
    const form = await publishForm("apply", field.id);
    expectError(await send("DELETE", `${BASE}${field.id}`, admin.cookie), 409, "CONFLICT");

    await prisma.formField.deleteMany({ where: { formId: form.id } });
    expect((await send("DELETE", `${BASE}${field.id}`, admin.cookie)).statusCode).toBe(204);
    await expectGone("formFieldDefinition", { id: field.id });
  });

  it("S4 404 — deleting an id that matches nothing is a clean 404", async () => {
    const admin = await editor();
    expectError(await send("DELETE", `${BASE}${MISSING}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S5 404 — a repeated delete is a 404, not a 500", async () => {
    const admin = await editor();
    const field = await seedField();
    expect((await send("DELETE", `${BASE}${field.id}`, admin.cookie)).statusCode).toBe(204);
    expectError(await send("DELETE", `${BASE}${field.id}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S6 401 — anonymous and garbage-token deletes are refused, and the row survives", async () => {
    const field = await seedField();
    expectError(await send("DELETE", `${BASE}${field.id}`, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await send("DELETE", `${BASE}${field.id}`, "access_token=not.a.jwt"),
      401,
      "UNAUTHORIZED",
    );
    await expectPersisted("formFieldDefinition", { id: field.id }, {});
  });

  it("S7 403 — a refused delete leaves the row in place", async () => {
    const other = await outsider();
    const field = await seedField();
    expectError(await send("DELETE", `${BASE}${field.id}`, other.cookie), 403, "FORBIDDEN");
    await expectRowCount("formFieldDefinition", { id: field.id }, 1);
  });

  it("S8 404 — with the `forms` feature off nothing can be deleted", async () => {
    const admin = await editor();
    const field = await seedField();
    await setFeature("forms", false);
    expectError(await send("DELETE", `${BASE}${field.id}`, admin.cookie), 404, "NOT_FOUND");
    await expectRowCount("formFieldDefinition", { id: field.id }, 1);
  });
});

// ---------------------------------------------------------------------------
// Acceptance criterion 3 — a FILE field's policy, from the admin write to the
// public upload route.
// ---------------------------------------------------------------------------

describe("POST /admin/form-fields/ — a FILE field's upload policy, end to end", () => {
  /** A policy that accepts only small PDFs — deliberately unlike `form_file`. */
  const pdfOnly = () =>
    prisma.uploadPolicy.create({
      data: {
        key: "pdf_only",
        name: "PDF only",
        maxBytes: 1024,
        allowedKinds: ["RAW"],
        allowedMimeTypes: ["application/pdf"],
      },
    });

  it("S1 201 — the policy key round-trips through create, read and the list", async () => {
    const admin = await editor();
    await pdfOnly();
    const created = await send("POST", BASE, admin.cookie, {
      key: "scan",
      label: "Scan",
      type: "FILE",
      config: { uploadPolicyKey: "pdf_only" },
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    const id = created.json().field.id as string;

    await expectPersisted(
      "formFieldDefinition",
      { id },
      {
        type: "FILE",
        config: { uploadPolicyKey: "pdf_only" },
      },
    );
    expect((await send("GET", `${BASE}${id}`, admin.cookie)).json().field.config).toEqual({
      uploadPolicyKey: "pdf_only",
    });
    const listed = (await send("GET", BASE, admin.cookie)).json() as {
      fields: { id: string; config: unknown }[];
    };
    expect(listed.fields.find((f) => f.id === id)?.config).toEqual({
      uploadPolicyKey: "pdf_only",
    });
  });

  it("S2 409 — the policy a field names cannot be deleted out from under it", async () => {
    const admin = await editor();
    const policy = await pdfOnly();
    expect(
      (
        await send("POST", BASE, admin.cookie, {
          key: "scan",
          label: "Scan",
          type: "FILE",
          config: { uploadPolicyKey: "pdf_only" },
        })
      ).statusCode,
    ).toBe(201);

    const res = await send("DELETE", `/admin/upload-policies/${policy.id}`, admin.cookie);
    expect([403, 409], `got ${res.statusCode}: ${res.body.slice(0, 160)}`).toContain(
      res.statusCode,
    );
    await expectPersisted("uploadPolicy", { id: policy.id }, { key: "pdf_only" });
  });

  /** A FILE field with the given config, published on `apply` under key `scan`. */
  async function fileFieldOn(config: unknown): Promise<void> {
    const admin = await editor();
    const created = await send("POST", BASE, admin.cookie, {
      key: "scan",
      label: "Scan",
      type: "FILE",
      ...(config === undefined ? {} : { config }),
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    await publishForm("apply", created.json().field.id as string);
  }

  /** The public, unauthenticated upload route — the surface under test. */
  function uploadTo(filename: string, contentType: string, bytes: Buffer) {
    const upload = multipart(filename, contentType, bytes);
    return app.inject({
      method: "POST",
      url: "/forms/apply/upload/scan",
      payload: upload.payload,
      headers: upload.headers,
    });
  }

  const svgBytes = () =>
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4">' +
        '<rect width="4" height="4" fill="#111"/></svg>',
    );

  it("S3 422 — the field's policy governs the public upload (#821)", async () => {
    // The discriminating case: a 100-byte PNG against a field restricted to
    // PDFs under 1 KB. It is the refusing half of a pair — S4 sends the SAME
    // bytes to a field naming no policy and gets a 201. Only the pair proves
    // the key is READ; either half alone is satisfied by a route that ignores
    // it and happens to agree.
    await pdfOnly();
    await fileFieldOn({ uploadPolicyKey: "pdf_only" });

    const res = await uploadTo("x.png", "image/png", await pngBytes());
    expect(res.statusCode, `a PDF-only field accepted ${res.body.slice(0, 160)}`).toBe(422);
    await expectRowCount("asset", {}, 0);
  });

  it("S4 201 — the same bytes are accepted where the field names no policy", async () => {
    // The accepting half. `form_file` admits an image, so the PNG that S3
    // refuses lands here — and the asset is stored under `form_file`, which is
    // the fallback this task had to keep (see S6).
    await pdfOnly();
    await fileFieldOn(undefined);

    const res = await uploadTo("x.png", "image/png", await pngBytes());
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json().kind).toBe("IMAGE");
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({ where: { key: "form_file" } });
    await expectPersisted("asset", { id: res.json().assetId }, { uploadPolicyId: policy.id });
  });

  it("S6 422/201 — the fallback is `form_file`, not the module-wide `default`", async () => {
    // `policyKeyFrom`'s own fallback is `default`, which admits SVG and video
    // and caps an image at 15 MB. Reaching for it here would have widened every
    // unconfigured form field on an unauthenticated route, so the form path
    // passes `form_file` instead. This is the scenario that says so: identical
    // SVG bytes, refused where nothing is named and accepted where `default`
    // is. Without the second half the first passes for a file nothing accepts.
    await fileFieldOn(undefined);
    const refused = await uploadTo("x.svg", "image/svg+xml", svgBytes());
    expect(
      refused.statusCode,
      `an unconfigured field took an SVG: ${refused.body.slice(0, 160)}`,
    ).toBe(422);
    await expectRowCount("asset", {}, 0);

    await resetDatabase();
    await fileFieldOn({ uploadPolicyKey: "default" });
    const accepted = await uploadTo("x.svg", "image/svg+xml", svgBytes());
    expect(accepted.statusCode, accepted.body.slice(0, 200)).toBe(201);
  });

  it("S7 404 — a field naming a policy that has gone is refused, never widened", async () => {
    // `assertPolicyUnreferenced` makes this unreachable through the admin API
    // (S2), so it is reached by deleting the row underneath. The property is
    // the one `policy-resolution.ts` states: a missing policy is a refusal and
    // never a fallback. Under the defect this upload was a 201 — the key was
    // not read, so its disappearance could not be noticed.
    const policy = await pdfOnly();
    await fileFieldOn({ uploadPolicyKey: "pdf_only" });
    await prisma.uploadPolicy.delete({ where: { id: policy.id } });

    const res = await uploadTo("x.png", "image/png", await pngBytes());
    expect(res.statusCode, res.body.slice(0, 200)).toBe(404);
    await expectRowCount("asset", {}, 0);
  });

  it("S8 200 — the public descriptor still carries no configuration at all", async () => {
    // 🔒 The enforcement half was reachable without widening the
    // unauthenticated read, and this asserts it stayed that way: the policy key
    // is resolved server-side from the stored definition, so an anonymous
    // reader learns neither which policy governs the field nor that one does.
    await pdfOnly();
    await fileFieldOn({ uploadPolicyKey: "pdf_only" });

    const res = await app.inject({ method: "GET", url: "/forms/apply" });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const field = descriptorField(res.json(), "scan");
    expect(field, res.body.slice(0, 300)).toBeTruthy();
    expect(Object.keys(field as object).sort()).toEqual([
      "helpText",
      "key",
      "label",
      "maxLength",
      "minLength",
      "options",
      "placeholder",
      "required",
      "sortOrder",
      "type",
      "visibleWhen",
    ]);
    expect(res.body).not.toContain("pdf_only");
  });

  it("S5 400 — an upload to a field the form does not have is refused before any bytes are stored", async () => {
    const _admin = await editor();
    const field = await seedField({ key: "full_name", type: "TEXT" });
    await publishForm("apply", field.id);

    const upload = multipart("x.png", "image/png", await pngBytes());
    const res = await app.inject({
      method: "POST",
      url: "/forms/apply/upload/full_name",
      payload: upload.payload,
      headers: upload.headers,
    });
    expectError(res, 400, "BAD_REQUEST");
    await expectRowCount("asset", {}, 0);
  });
});

describe("POST /admin/form-fields/ — a form question is the instance's to create, change and delete (F-041)", () => {
  // A form question has no organisation: one row serves every organisation of
  // the instance (a form itself is per organisation, the questions it asks are
  // not). Acting in the root organisation, or holding the permission with
  // `:all_orgs`.
  const unique = () => Math.random().toString(36).slice(2, 10);
  async function tenant(scope: "" | "@all_orgs" = "") {
    const { asOperatorIn } = await import("../../helpers/actors.js");
    const organization = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Tenant" },
    });
    return asOperatorIn(app, organization, [`forms:manage${scope}` as "forms:manage"]);
  }

  type Call = (headers: Record<string, string>, id: string) => Promise<LightMyRequestResponse>;
  const ROUTES: ReadonlyArray<readonly [string, Call]> = [
    [
      "POST /admin/form-fields",
      (headers) =>
        app.inject({
          method: "POST",
          url: BASE,
          headers,
          payload: { key: `theirs_${unique()}`, label: "Theirs", type: "TEXT" },
        }),
    ],
    [
      "PATCH /admin/form-fields/{id}",
      (headers, id) =>
        app.inject({
          method: "PATCH",
          url: `${BASE}${id}`,
          headers,
          payload: { label: "Renamed" },
        }),
    ],
    [
      "DELETE /admin/form-fields/{id}",
      (headers, id) => app.inject({ method: "DELETE", url: `${BASE}${id}`, headers }),
    ],
  ];
  const rows = () => prisma.formFieldDefinition.findMany({ orderBy: { key: "asc" } });

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const field = await seedField();
      const before = await rows();
      const operator = await tenant();
      const res = await call(operator.headers, field.id);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("form.questions_are_the_instances");
      expect(await rows()).toEqual(before);
    },
  );

  it.each(ROUTES)(
    "lets the instance's operator on %s: acting in the root",
    async (_route, call) => {
      const admin = await editor();
      const field = await seedField();
      const res = await call({ cookie: admin.cookie }, field.id);
      expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
    },
  );

  it("lets a tenant's operator holding the permission `:all_orgs` rename one", async () => {
    const field = await seedField();
    const supervisor = await tenant("@all_orgs");
    const res = await ROUTES[1]![1](supervisor.headers, field.id);
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    await expectPersisted("formFieldDefinition", { id: field.id }, { label: "Renamed" });
  });
});
