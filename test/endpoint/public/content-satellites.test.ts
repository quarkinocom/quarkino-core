import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * The read surfaces that hang off a published entry (T30.11) — the spec sheet
 * and its comparison matrix, reverse relations, the case and UGC form
 * descriptors, and the two gated-album endpoints.
 *
 * ## Six read-only descriptors and one security boundary
 *
 * Five of these endpoints answer "what does the storefront render next to the
 * entry". The album pair is different in kind: `POST .../lead` mints a
 * credential and `GET .../download` spends it, and between them they are the
 * only place in the public content surface where a stranger's email buys them
 * bytes. So the album blocks are written as a gate — every refusal named, every
 * refusal separated from the others — and the descriptor blocks are written as
 * a contract: the shape, the cache directive, and what is NOT in the body.
 *
 * ## Why the fixtures mint a fresh spec-form key every time
 *
 * 🔴 `loadFormStructure` caches a form's assembled skeleton in Redis for an
 * hour, keyed by the form's KEY, and `resetDatabase` does not clear it — the
 * flush list covers currency, feature flags, sale rules, locale and
 * translations, not this one. A file that reused one key would seed fresh rows
 * with fresh cuids and then read a cached skeleton naming the PREVIOUS test's
 * key ids, so every value would resolve to `null` and the sheet would look
 * empty for a reason nothing in the test names. `formKeys()` makes the key
 * unique per seed, which also keeps this file from colliding with
 * `test/integration/spec-compare.test.ts`, which uses `phone-specs`.
 *
 * ## Why every test gets its own client address
 *
 * Public content reads sit in the `public-unauthenticated` tier: 100 a minute
 * keyed by IP, in an in-memory store that lives as long as the app — which this
 * file builds once. A file of this size would exhaust one address's bucket
 * partway through and start reporting 429s as endpoint behaviour. `ip()` hands
 * each test its own address, which is also what makes the lead grant's IP
 * binding testable at all.
 *
 * ## Coverage that deliberately lives elsewhere
 *
 * Two tests of one rule disagree the day the rule changes. These are referenced
 * from the scenario documents rather than repeated here:
 *
 * - the authoring → publish → compare flow end to end, and the spec form's
 *   cache-busting on an admin edit: `test/integration/specs-e2e.test.ts` and
 *   `test/integration/spec-public.test.ts`;
 * - a `members` album's 200 for an actually entitled member, which needs the
 *   whole membership fixture: `test/integration/content-gating.test.ts`;
 * - the per-locale spec labels: `test/integration/spec-i18n.test.ts`.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// The album download streams real bytes, so storage has to answer. Same
// in-memory S3 the media suites use.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string | undefined,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = store.get(key);
        if (!object) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
      }
      return {};
    }
  }
  const cmd = (type: string) =>
    class {
      __type = type;
      constructor(public input: Record<string, unknown>) {}
    };
  return {
    S3Client,
    PutObjectCommand: cmd("put"),
    GetObjectCommand: cmd("get"),
    DeleteObjectCommand: cmd("delete"),
  };
});

/**
 * The lead gate emails the ONLY copy of the raw token — the row keeps a SHA-256
 * of it — so there is no way to exercise the download half without reading the
 * notification. This double is the seam, and it is also how the ops alert can
 * be checked for the link it must not carry.
 */
const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: notifyMock }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

let app: FastifyInstance;
let addresses = 0;

/** A client address nobody else in this file has used. */
const ip = () => `10.30.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;

const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, opts: { cookie?: string; headers?: Record<string, string> } = {}) =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: currentIp,
    headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
  });

const post = (url: string, payload: unknown) =>
  app.inject({ method: "POST", url, remoteAddress: currentIp, payload: payload as object });

let currentIp = "10.30.0.1";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  notifyMock.mockClear();
  currentIp = ip();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

interface MadeForm {
  id: string;
  key: string;
  /** The form's own name — the sheet serves it, localized, since #886. */
  name: string;
  keys: { id: string; key: string }[];
}

/** A spec form with one group and the named NUMBER keys. Unique key per call. */
async function makeSpecForm(name: string, keys: string[]): Promise<MadeForm> {
  const form = await prisma.specForm.create({ data: { key: `${name}-${uid()}`, name } });
  const group = await prisma.specGroup.create({
    data: { formId: form.id, name: `${name} group`, sortOrder: 0 },
  });
  const made: { id: string; key: string }[] = [];
  for (const [index, key] of keys.entries()) {
    const row = await prisma.specKey.create({
      data: {
        groupId: group.id,
        formId: form.id,
        key,
        label: key.toUpperCase(),
        type: "NUMBER",
        unit: "GB",
        sortOrder: index,
      },
    });
    made.push({ id: row.id, key: row.key });
  }
  return { id: form.id, key: form.key, name: form.name, keys: made };
}

async function makeType(key: string, config: Prisma.InputJsonObject = {}) {
  return prisma.contentType.create({
    data: { key, name: key, kind: "COLLECTION", isRoutable: true, config },
  });
}

async function makeEntry(
  contentTypeId: string,
  slug: string,
  opts: { published?: boolean; data?: Prisma.InputJsonObject; locale?: string } = {},
) {
  const published = opts.published ?? true;
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: slug,
      slug,
      locale: opts.locale ?? "en",
      data: opts.data ?? {},
      status: published ? "PUBLISHED" : "DRAFT",
      publishedAt: published ? new Date() : null,
    },
  });
}

/** A content type whose entries take their specs from `form`, plus two entries. */
async function seedSpecs() {
  const form = await makeSpecForm("phone", ["ram", "storage"]);
  const type = await makeType("phone", { specFormKey: form.key });
  const x = await makeEntry(type.id, "x100");
  const y = await makeEntry(type.id, "y200");
  const draft = await makeEntry(type.id, "z300", { published: false });
  await prisma.specValue.createMany({
    data: [
      { entryId: x.id, specKeyId: form.keys[0]!.id, value: 8 },
      { entryId: x.id, specKeyId: form.keys[1]!.id, value: 128 },
      { entryId: y.id, specKeyId: form.keys[0]!.id, value: 8 },
      { entryId: y.id, specKeyId: form.keys[1]!.id, value: 256 },
      { entryId: draft.id, specKeyId: form.keys[0]!.id, value: 999 },
    ],
  });
  return { form, type, x, y, draft };
}

/**
 * A second entry of the SAME type sitting on a DIFFERENT spec form, which is
 * what AC 2's sparse matrix is about. The form is chosen per entry by its
 * first term carrying a `specFormId`, falling back to the type default — so a
 * taxonomy term is the only way to give two entries of one type two forms.
 */
async function onAnotherForm(typeId: string, slug: string, value: number) {
  const other = await makeSpecForm("weight", ["weight"]);
  const taxonomy = await prisma.taxonomy.create({ data: { key: `tx-${uid()}`, name: "Tx" } });
  const term = await prisma.term.create({
    data: { taxonomyId: taxonomy.id, name: "Heavy", slug: `heavy-${uid()}`, specFormId: other.id },
  });
  const entry = await makeEntry(typeId, slug);
  await prisma.entryTerm.create({ data: { entryId: entry.id, termId: term.id } });
  await prisma.specValue.create({
    data: { entryId: entry.id, specKeyId: other.keys[0]!.id, value },
  });
  return { entry, form: other };
}

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----qa" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

/** A guide entry carrying a public, a members and a two-item lead album. */
async function seedAlbums() {
  const admin = await asAdmin(app);
  const file = multipart("manual.pdf", "application/pdf", Buffer.from("%PDF-1.4 manual"));
  const upload = await app.inject({
    method: "POST",
    url: "/admin/media",
    headers: { cookie: admin.cookie, ...file.headers },
    payload: file.payload,
  });
  expect(upload.statusCode, `media upload failed: ${upload.body.slice(0, 200)}`).toBe(201);
  const assetId = upload.json().asset.id as string;

  const field = (key: string, access: string) =>
    prisma.contentFieldDefinition.create({
      data: { key, label: key, type: "ALBUM", config: { assetKind: "RAW", access } },
    });
  const open = await field("open_docs", "public");
  const members = await field("member_docs", "members");
  const lead = await field("lead_docs", "lead");
  const type = await prisma.contentType.create({
    data: {
      key: "guide",
      name: "Guide",
      kind: "COLLECTION",
      isRoutable: true,
      fields: {
        create: [
          { fieldId: open.id, sortOrder: 0 },
          { fieldId: members.id, sortOrder: 1 },
          { fieldId: lead.id, sortOrder: 2 },
        ],
      },
    },
  });
  const albums = {
    open_docs: [{ assetId, title: "Open" }],
    member_docs: [{ assetId, title: "Members" }],
    lead_docs: [
      { assetId, title: "Lead one" },
      { assetId, title: "Lead two" },
    ],
  };
  const entry = await makeEntry(type.id, "setup", { data: albums });
  const draft = await makeEntry(type.id, "unpublished", { published: false, data: albums });
  return { assetId, type, entry, draft };
}

/** The tokenized path the user's notification carried, relative to the host. */
function emailedPath(): string {
  const call = notifyMock.mock.calls.find((c) => c[0] === "content.gated_download");
  expect(call, "the user notification never fired, so there is no link to follow").toBeTruthy();
  const url = (call![1] as { downloadUrl: string }).downloadUrl;
  return url.replace(/^https?:\/\/[^/]+/, "");
}

const submitLead = (field = "lead_docs", body: Record<string, unknown> = {}) =>
  post(`/content/guide/setup/albums/${field}/lead`, {
    email: "reader@example.com",
    consent: true,
    ...body,
  });

async function disableAlbums() {
  await prisma.featureFlag.upsert({
    where: { key: "albums" },
    update: { enabled: false },
    create: { key: "albums", enabled: false },
  });
  // 🔴 The flag map is cached and only the service's own write path busts it, so
  // a raw upsert lands underneath the cache and the endpoint stays reachable.
  await bustFeatureStatesCache();
}

// ---------------------------------------------------------------------------

describe("GET /content/{typeKey}/{slug}/specs — the sheet a buyer compares against", () => {
  it("S1 happy — two different entries each answer with their own values", async () => {
    const { form } = await seedSpecs();

    const first = await get("/content/phone/x100/specs");
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({
      formKey: form.key,
      // The form's own name, in the requested locale — untranslated here, so the
      // base column (#886). It was absent from this shape entirely until the
      // spec sheet gained a reader for the `specForm` translations.
      name: form.name,
      description: null,
      groups: [
        {
          name: "phone group",
          keys: [
            { key: "ram", label: "RAM", type: "NUMBER", unit: "GB", value: 8 },
            { key: "storage", label: "STORAGE", type: "NUMBER", unit: "GB", value: 128 },
          ],
        },
      ],
    });

    // A second, genuinely different input — one golden case proves the fixture,
    // not the endpoint.
    const second = await get("/content/phone/y200/specs");
    expect(second.statusCode).toBe(200);
    expect(second.json().groups[0].keys.map((k: { value: unknown }) => k.value)).toEqual([8, 256]);
  });

  it("S2 happy — an entry whose type declares no form gets an empty sheet, not a 404", async () => {
    const type = await makeType("blank");
    await makeEntry(type.id, "nothing");

    const res = await get("/content/blank/nothing/specs");
    expect(res.statusCode).toBe(200);
    // `name`/`description` are null for the same reason `formKey` is: no form
    // resolved. Required-and-nullable rather than absent, so a client writes one
    // reader for the sheet instead of two (#886).
    expect(res.json()).toEqual({ formKey: null, name: null, description: null, groups: [] });
  });

  it("🔴 S3 AC1 — the ETag revalidates, and editing a VALUE moves it", async () => {
    // AC 1, both halves in one test on purpose. A 304 that never stops matching
    // is a cache that serves an edited sheet for an hour, and an ETag that
    // changes on every request is a 304 that never fires — each half is the
    // other's falsification.
    const { form, x } = await seedSpecs();

    const first = await get("/content/phone/x100/specs");
    const etag = String(first.headers.etag);
    expect(etag, "the sheet must carry an ETag to revalidate against").toMatch(/^"[0-9a-f]{32}"$/);

    const revalidated = await get("/content/phone/x100/specs", {
      headers: { "if-none-match": etag },
    });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.rawPayload.length, "a 304 must carry no body").toBe(0);

    await prisma.specValue.updateMany({
      where: { entryId: x.id, specKeyId: form.keys[0]!.id },
      data: { value: 16 },
    });

    const afterEdit = await get("/content/phone/x100/specs");
    expect(afterEdit.statusCode).toBe(200);
    expect(afterEdit.json().groups[0].keys[0].value).toBe(16);
    expect(String(afterEdit.headers.etag), "the edited sheet must not keep its old ETag").not.toBe(
      etag,
    );

    // …and the stale validator no longer matches, which is the half a client
    // actually feels.
    const stale = await get("/content/phone/x100/specs", { headers: { "if-none-match": etag } });
    expect(stale.statusCode).toBe(200);
  });

  it("S4 notfound — a draft entry, an unknown slug and an unknown type are one 404", async () => {
    await seedSpecs();
    for (const url of [
      "/content/phone/z300/specs", // published: false, and it HAS spec values
      "/content/phone/never/specs",
      "/content/ghost/x100/specs",
    ]) {
      expectError(await get(url), 404, "NOT_FOUND");
    }
  });

  it("S5 validation — an unknown query field and a malformed locale are 400s that name the field", async () => {
    await seedSpecs();
    expectValidationError(await get("/content/phone/x100/specs?nope=1"), "nope");
    expectValidationError(await get("/content/phone/x100/specs?locale=z"), "locale");
  });

  it("S6 locale — an unknown locale is a 404, never a 500 and never another locale's sheet", async () => {
    const { form, type } = await seedSpecs();
    // The same slug published in fa, with its own value.
    const fa = await makeEntry(type.id, "x100", { locale: "fa" });
    await prisma.specValue.create({
      data: { entryId: fa.id, specKeyId: form.keys[0]!.id, value: 4 },
    });

    expect((await get("/content/phone/x100/specs?locale=fa")).json().groups[0].keys[0].value).toBe(
      4,
    );
    // `findEntryBySlug` scopes on the locale column and does not fall back, so a
    // locale nothing is published in is a miss rather than the en sheet.
    expectError(await get("/content/phone/x100/specs?locale=zz"), 404, "NOT_FOUND");
  });

  it("🔴 S7 pii — the sheet describes keys by their machine key, never by their row id", async () => {
    // Written as a claim about the SHAPE. Searching the body for a specific id
    // would pass the day a mapper starts emitting a different one, and the id
    // that matters here is the one an author would use to address the admin
    // spec API.
    const { form } = await seedSpecs();
    const body = (await get("/content/phone/x100/specs")).json();

    const group = body.groups[0];
    expect(Object.keys(group).sort()).toEqual(["keys", "name"]);
    for (const key of group.keys) {
      expect(Object.keys(key).sort()).toEqual(["key", "label", "type", "unit", "value"]);
    }
    expect(JSON.stringify(body)).not.toContain(form.keys[0]!.id);
    expect(JSON.stringify(body)).not.toContain(form.id);
    expectNoPii(body);
  });

  it("S8 — a disabled group or key is ABSENT from the sheet, not present as null", async () => {
    // Absence and null say different things: null says "this entry has no value
    // for a key it has", absence says "this entry does not have that key".
    const { form, x } = await seedSpecs();
    await prisma.entrySpec.create({
      data: { entryId: x.id, disabledKeyIds: [form.keys[1]!.id] },
    });

    const keys = (await get("/content/phone/x100/specs")).json().groups[0].keys;
    expect(keys.map((k: { key: string }) => k.key)).toEqual(["ram"]);
  });

  it("S9 — a public sheet is shared-cacheable and sets its content language", async () => {
    await seedSpecs();
    const res = await get("/content/phone/x100/specs");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(res.headers["content-language"]).toBe("en");
  });
});

// ---------------------------------------------------------------------------

describe("GET /content/{typeKey}/specs/compare — five columns, and a bound that runs before the query", () => {
  it("S1 happy — a matrix over two entries, and the same matrix with diff flags", async () => {
    await seedSpecs();

    const plain = await get("/content/phone/specs/compare?slugs=x100,y200");
    expect(plain.statusCode).toBe(200);
    const body = plain.json();
    expect(body.entries).toEqual([
      { slug: "x100", title: "x100" },
      { slug: "y200", title: "y200" },
    ]);
    const rows = body.groups[0].keys;
    expect(rows.map((r: { key: string; values: unknown[] }) => [r.key, r.values])).toEqual([
      ["ram", [8, 8]],
      ["storage", [128, 256]],
    ]);
    expect(rows[0].differs, "differs is opt-in — a plain matrix must not carry it").toBeUndefined();

    const flagged = (await get("/content/phone/specs/compare?slugs=x100,y200&diff=true")).json();
    expect(flagged.groups[0].keys.map((r: { differs: boolean }) => r.differs)).toEqual([
      false,
      true,
    ]);
  });

  it("🔴 S2 AC2 — six ids are refused at the bound, and refused BEFORE anything is looked up", async () => {
    // AC 2's first half. "Rejected at the documented bound rather than fanning
    // out an unbounded query" is a claim about ORDER, not about a status code:
    // a 400 raised after the type and five entries had been read would satisfy
    // the status and miss the point.
    //
    // The order is observable. Asking an UNKNOWN type for six slugs returns the
    // bound's 400 and not the type's 404 — so the count is checked before the
    // first database read, and no amount of slugs reaches the entry loop.
    await seedSpecs();

    const six = await get("/content/phone/specs/compare?slugs=a,b,c,d,e,f");
    expectError(six, 400, "BAD_REQUEST");

    const sixOnAGhost = await get("/content/ghost/specs/compare?slugs=a,b,c,d,e,f");
    expectError(sixOnAGhost, 400, "BAD_REQUEST");
    expect(
      sixOnAGhost.json().error.message,
      "an unknown type answering 404 here would mean the type was read first",
    ).toBe(six.json().error.message);

    // Five is the documented maximum and it is inclusive.
    const five = await get("/content/phone/specs/compare?slugs=x100,y200,a,b,c");
    expect(five.statusCode).toBe(200);
  });

  it("S3 AC2 — the bound counts DISTINCT ids, which is the set that would actually fan out", async () => {
    // Twelve ids, one distinct: the query the bound exists to stop is over the
    // deduplicated set, so counting the raw list would refuse a request that
    // costs one lookup.
    await seedSpecs();
    const repeated = await get(
      "/content/phone/specs/compare?slugs=x100,x100,x100,x100,x100,x100,x100,x100,x100,x100,x100,x100",
    );
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json().entries).toEqual([{ slug: "x100", title: "x100" }]);
  });

  it("🔴 S4 AC2 — entries on different spec forms give a sparse matrix, and the FIRST slug picks the form", async () => {
    // AC 2's second half. The matrix is built inside the primary entry's form,
    // so a column whose entry answers to another form is present and empty
    // rather than absent or fatal — and reversing the slug order changes which
    // form the whole table is drawn from. That is a real, surprising, documented
    // property of the endpoint and the only way to see it is to ask twice.
    const { type, form } = await seedSpecs();
    const other = await onAnotherForm(type.id, "kilo", 200);

    const primaryIsPhone = await get("/content/phone/specs/compare?slugs=x100,kilo&diff=true");
    expect(primaryIsPhone.statusCode).toBe(200);
    const a = primaryIsPhone.json();
    expect(a.formKey).toBe(form.key);
    expect(
      a.groups[0].keys.map((r: { key: string; values: unknown[] }) => [r.key, r.values]),
    ).toEqual([
      ["ram", [8, null]],
      ["storage", [128, null]],
    ]);
    expect(
      a.groups[0].keys.map((r: { differs: boolean }) => r.differs),
      "a value against a blank column is a difference",
    ).toEqual([true, true]);

    const primaryIsKilo = await get("/content/phone/specs/compare?slugs=kilo,x100");
    expect(primaryIsKilo.statusCode).toBe(200);
    const b = primaryIsKilo.json();
    expect(b.formKey).toBe(other.form.key);
    expect(
      b.groups[0].keys.map((r: { key: string; values: unknown[] }) => [r.key, r.values]),
    ).toEqual([["weight", [200, null]]]);
  });

  it("S5 validation — a missing slug list and an unknown query field each name their field", async () => {
    await seedSpecs();
    expectValidationError(await get("/content/phone/specs/compare"), "slugs");
    expectValidationError(await get("/content/phone/specs/compare?slugs=x100&nope=1"), "nope");
    // An EMPTY list passes the schema and is refused by the service, so it is a
    // different code from the one above and worth its own assertion.
    expectError(await get("/content/phone/specs/compare?slugs="), 400, "BAD_REQUEST");
  });

  it("S6 notfound — a draft or unknown slug is dropped silently; all of them is a 404", async () => {
    await seedSpecs();
    const partial = await get("/content/phone/specs/compare?slugs=x100,z300,ghost");
    expect(partial.statusCode).toBe(200);
    expect(
      partial.json().entries,
      "a draft column would publish an unpublished entry's specs",
    ).toEqual([{ slug: "x100", title: "x100" }]);

    expectError(await get("/content/phone/specs/compare?slugs=z300,ghost"), 404, "NOT_FOUND");
  });

  it("S7 locale — a well-formed unknown locale 404s; a malformed one is a 400 here as everywhere", async () => {
    await seedSpecs();
    // Two characters is a locale shape, so the schema passes it and nothing
    // resolves — a 404, which is what the other satellites answer too.
    expectError(await get("/content/phone/specs/compare?slugs=x100&locale=zz"), 404, "NOT_FOUND");

    // 🔴 One character is not a locale, and this route used to answer 404 where
    // its six siblings answered 400 (#929): it spelled its querystring out
    // inline and its copy of `locale` carried no bounds. It now spreads
    // `publicEntryQuerySchema.properties`, so the same parameter gets the same
    // answer everywhere on this surface.
    expectValidationError(await get("/content/phone/specs/compare?slugs=x100&locale=z"), "locale");
    expectValidationError(
      await get(`/content/phone/specs/compare?slugs=x100&locale=${"z".repeat(11)}`),
      "locale",
    );

    // The control: the bound did not eat the route's own parameters.
    expect((await get("/content/phone/specs/compare?slugs=x100&locale=en")).statusCode).toBe(200);
  });

  it("S8 — the matrix revalidates, and diff=true is a different representation", async () => {
    await seedSpecs();
    const plain = await get("/content/phone/specs/compare?slugs=x100,y200");
    const etag = String(plain.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(
      (
        await get("/content/phone/specs/compare?slugs=x100,y200", {
          headers: { "if-none-match": etag },
        })
      ).statusCode,
    ).toBe(304);

    const flagged = await get("/content/phone/specs/compare?slugs=x100,y200&diff=true");
    expect(
      String(flagged.headers.etag),
      "the diff view carries extra fields, so it cannot share a validator",
    ).not.toBe(etag);
  });

  it("🔴 S9 pii — the matrix names rows by key and columns by slug, and carries no ids", async () => {
    const { form, x } = await seedSpecs();
    const body = (await get("/content/phone/specs/compare?slugs=x100,y200")).json();

    expect(Object.keys(body).sort()).toEqual(["diff", "entries", "formKey", "groups"]);
    for (const column of body.entries)
      expect(Object.keys(column).sort()).toEqual(["slug", "title"]);
    for (const row of body.groups[0].keys) {
      expect(Object.keys(row).sort()).toEqual(["key", "label", "type", "unit", "values"]);
    }
    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain(x.id);
    expect(serialised).not.toContain(form.keys[0]!.id);
    expectNoPii(body);
  });
});

// ---------------------------------------------------------------------------

/** author ← blog-post, plus a second relation nothing points at. */
async function seedReverse() {
  const authorType = await makeType("author", {
    reverseRelations: [
      { key: "articles", fromTypeKey: "blog-post", fromFieldKey: "author" },
      { key: "reviews", fromTypeKey: "review", fromFieldKey: "author" },
    ],
  });
  const postType = await makeType("blog-post");
  const author = await makeEntry(authorType.id, "jane");
  const other = await makeEntry(authorType.id, "john");

  const article = async (slug: string, published: boolean, to = author.id) => {
    const entry = await makeEntry(postType.id, slug, { published, data: { author: to } });
    await prisma.entryReference.create({
      data: { fromEntryId: entry.id, toEntryId: to, fieldKey: "author", sortOrder: 0 },
    });
    return entry;
  };
  await article("a1", true);
  await article("a2", true);
  await article("a3", true);
  await article("hidden", false);
  await article("someone-elses", true, other.id);
  return { author, other };
}

describe("GET /content/{typeKey}/{slug}/reverse/{relationKey} — who points at this entry", () => {
  it("S1 happy — the declared relation lists its published referrers, and a second one is empty", async () => {
    await seedReverse();

    const articles = await get("/content/author/jane/reverse/articles");
    expect(articles.statusCode).toBe(200);
    const body = articles.json();
    expect(body.relationKey).toBe("articles");
    expect(body.total).toBe(3);
    expect(body.entries.map((e: { slug: string }) => e.slug).sort()).toEqual(["a1", "a2", "a3"]);

    // A different relation on the same entry, declared and unused — a second
    // input rather than a second assertion about the first.
    const reviews = await get("/content/author/jane/reverse/reviews");
    expect(reviews.statusCode).toBe(200);
    expect(reviews.json()).toMatchObject({ relationKey: "reviews", entries: [], total: 0 });
  });

  it("S2 — a draft referrer and another entry's referrer are both invisible", async () => {
    await seedReverse();
    const slugs = (await get("/content/author/jane/reverse/articles"))
      .json()
      .entries.map((e: { slug: string }) => e.slug);
    expect(slugs, "a draft referrer would publish an unpublished entry").not.toContain("hidden");
    expect(slugs, "the relation is scoped to THIS target").not.toContain("someone-elses");
  });

  it("S3 list — the page bounds, and a page past the end is empty against the true total", async () => {
    await seedReverse();

    const page1 = (await get("/content/author/jane/reverse/articles?page=1&pageSize=2")).json();
    expect(page1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(page1.entries).toHaveLength(2);

    const page2 = (await get("/content/author/jane/reverse/articles?page=2&pageSize=2")).json();
    expect(page2.entries).toHaveLength(1);
    expect(
      [...page1.entries, ...page2.entries].map((e: { slug: string }) => e.slug).sort(),
      "the two pages must partition the set — no repeat, nothing dropped",
    ).toEqual(["a1", "a2", "a3"]);

    // The empty set, which is the case a list contract most often gets wrong:
    // the total still describes the SET, not the page.
    const past = (await get("/content/author/jane/reverse/articles?page=9&pageSize=2")).json();
    expect(past.entries).toEqual([]);
    expect(past.total).toBe(3);
  });

  it("S4 validation — the pagination bounds are refused by name", async () => {
    await seedReverse();
    expectValidationError(await get("/content/author/jane/reverse/articles?page=0"), "page");
    expectValidationError(
      await get("/content/author/jane/reverse/articles?pageSize=101"),
      "pageSize",
    );
    expectValidationError(await get("/content/author/jane/reverse/articles?nope=1"), "nope");
  });

  it("S5 notfound — an undeclared relation, a draft target and an unknown type are all 404", async () => {
    const { author } = await seedReverse();
    expectError(await get("/content/author/jane/reverse/ghost"), 404, "NOT_FOUND");
    expectError(await get("/content/author/nobody/reverse/articles"), 404, "NOT_FOUND");
    expectError(await get("/content/ghost/jane/reverse/articles"), 404, "NOT_FOUND");

    await prisma.entry.update({ where: { id: author.id }, data: { status: "DRAFT" } });
    expectError(await get("/content/author/jane/reverse/articles"), 404, "NOT_FOUND");
  });

  it("S6 locale — an unknown locale is a 404 for the TARGET, never a 500", async () => {
    await seedReverse();
    expectError(await get("/content/author/jane/reverse/articles?locale=zz"), 404, "NOT_FOUND");
    expectValidationError(await get("/content/author/jane/reverse/articles?locale=z"), "locale");
  });

  it("🔴 S7 pii — a referrer is exactly four fields, whatever the entry actually holds", async () => {
    // The entry rows behind these summaries carry `data`, `status`,
    // `publishedAt` and an author id. The response schema is what keeps them
    // out, so the assertion is over the KEY SET: a check for one named field
    // would go green the day a different one starts leaking.
    await seedReverse();
    const body = (await get("/content/author/jane/reverse/articles")).json();
    expect(Object.keys(body).sort()).toEqual([
      "entries",
      "page",
      "pageSize",
      "relationKey",
      "total",
    ]);
    for (const entry of body.entries) {
      expect(Object.keys(entry).sort()).toEqual(["id", "slug", "title", "type"]);
    }
    expectNoPii(body);
  });

  it("S8 — the list is shared-cacheable and, unlike its siblings, offers no validator", async () => {
    // Recorded rather than asserted as a defect: the four descriptor reads that
    // ETag are the ones that are expensive to rebuild. This one is a page of a
    // list and revalidating it would cost the same query. The line exists so a
    // future reader knows the absence was a decision.
    await seedReverse();
    const res = await get("/content/author/jane/reverse/articles");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(res.headers.etag).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------

/** A published dynamic form with one required field, plus the case type using it. */
async function seedCaseForm(formStatus: "PUBLISHED" | "DRAFT" | "DISABLED" = "PUBLISHED") {
  const definition = await prisma.formFieldDefinition.create({
    data: {
      key: `passport_no-${uid()}`,
      label: "Passport number",
      type: "TEXT",
      helpText: "As printed on page one",
    },
  });
  const form = await prisma.form.create({
    data: { slug: `visa-intake-${uid()}`, title: "Visa intake", status: formStatus },
  });
  await prisma.formField.create({
    data: { formId: form.id, fieldId: definition.id, required: true, sortOrder: 0 },
  });
  const type = await makeType("program", {
    case: {
      enabled: true,
      label: "Apply for a visa",
      formSlug: form.slug,
      statuses: ["NEW", "REVIEW", "DONE"],
      initialStatus: "NEW",
      guestTracking: true,
      requiredDocTypes: [
        { key: "passport", label: "Passport scan", required: true },
        { key: "photo", label: "Photo", required: false },
      ],
    },
  });
  await makeEntry(type.id, "student-visa");
  await makeEntry(type.id, "work-visa");
  await makeEntry(type.id, "retired-route", { published: false });
  return { form, definition, type };
}

describe("GET /content/{typeKey}/{slug}/case-form — what starting a case will ask for", () => {
  it("S1 happy — the whole descriptor, and a second entry of the same type answers too", async () => {
    const { definition } = await seedCaseForm();

    const res = await get("/content/program/student-visa/case-form");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      type: "program",
      slug: "student-visa",
      label: "Apply for a visa",
      statuses: ["NEW", "REVIEW", "DONE"],
      initialStatus: "NEW",
      guestTracking: true,
      requiredDocTypes: [
        { key: "passport", label: "Passport scan", required: true },
        { key: "photo", label: "Photo", required: false },
      ],
      fields: [
        {
          key: definition.key,
          label: "Passport number",
          type: "TEXT",
          required: true,
          placeholder: null,
          helpText: "As printed on page one",
          options: null,
          minLength: null,
          maxLength: null,
          sortOrder: 0,
          visibleWhen: null,
        },
      ],
    });

    const second = await get("/content/program/work-visa/case-form");
    expect(second.statusCode).toBe(200);
    expect(second.json().slug).toBe("work-visa");
    expect(second.json().fields[0].key).toBe(definition.key);
  });

  it("S2 happy — a case type with no form attached answers with an empty field list", async () => {
    const type = await makeType("simple-case", {
      case: { enabled: true, statuses: ["NEW"], initialStatus: "NEW" },
    });
    await makeEntry(type.id, "walk-in");

    const res = await get("/content/simple-case/walk-in/case-form");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ fields: [], label: null, guestTracking: false });
  });

  it("S3 — an UNPUBLISHED form is refused here exactly as /forms/{slug} refuses it", async () => {
    /*
     * 🔴 This asserted the defect until #926. `getPublishedForm` refuses a
     * non-PUBLISHED form; this endpoint reached the SAME repository function
     * and never asked about `status`, so the field set of a draft was public
     * through any case type it was attached to. One endpoint stated the rule
     * and its sibling did not know there was one.
     *
     * Both halves are still asserted together, because the claim is that the
     * two surfaces AGREE — and only a comparison can see a disagreement.
     */
    const { form } = await seedCaseForm("DRAFT");

    const viaCaseForm = await get("/content/program/student-visa/case-form");
    expectError(viaCaseForm, 404, "NOT_FOUND");
    expectError(await get(`/forms/${form.slug}`), 404, "NOT_FOUND");
  });

  it("S4 notfound — a non-case type, a draft entry and an unknown slug are 404", async () => {
    await seedCaseForm();
    await seedReverse(); // gives us a type with no `case` config at all
    expectError(await get("/content/author/jane/case-form"), 404, "NOT_FOUND");
    expectError(await get("/content/program/retired-route/case-form"), 404, "NOT_FOUND");
    expectError(await get("/content/program/never/case-form"), 404, "NOT_FOUND");
    expectError(await get("/content/ghost/student-visa/case-form"), 404, "NOT_FOUND");
  });

  it("S5 validation — an unknown query field and a malformed locale name themselves", async () => {
    await seedCaseForm();
    expectValidationError(await get("/content/program/student-visa/case-form?nope=1"), "nope");
    expectValidationError(await get("/content/program/student-visa/case-form?locale=z"), "locale");
  });

  it("S6 locale — a locale nothing is published in is a 404, never a 500", async () => {
    await seedCaseForm();
    expectError(await get("/content/program/student-visa/case-form?locale=zz"), 404, "NOT_FOUND");
  });

  it("S7 — the descriptor revalidates and is shared-cacheable", async () => {
    await seedCaseForm();
    const first = await get("/content/program/student-visa/case-form");
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(first.headers["cache-control"]).toBe("public, max-age=60");
    expect(
      (
        await get("/content/program/student-visa/case-form", {
          headers: { "if-none-match": etag },
        })
      ).statusCode,
    ).toBe(304);
  });

  it("🔴 S8 pii — the descriptor carries no row ids and no operator-only annotations", async () => {
    const { form, definition, type } = await seedCaseForm();
    const body = (await get("/content/program/student-visa/case-form")).json();
    const serialised = JSON.stringify(body);
    for (const id of [form.id, definition.id, type.id]) expect(serialised).not.toContain(id);
    expectNoPii(body);
  });
});

// ---------------------------------------------------------------------------

async function seedUgc(overrides: Record<string, unknown> = {}) {
  const type = await makeType("review-host", {
    ugc: {
      enabled: true,
      displayActive: true,
      submitActive: true,
      allowGuests: true,
      fields: {
        name: "required",
        email: "required",
        mobile: "optional",
        title: "off",
        text: "required",
      },
      ...overrides,
    },
  });
  await makeEntry(type.id, "the-hotel");
  await makeEntry(type.id, "the-hostel");
  await makeEntry(type.id, "not-yet", { published: false });
  return { type };
}

describe("GET /content/{typeKey}/{slug}/ugc-form — the form, and who the viewer is", () => {
  it("S1 happy — a guest gets the matrix for two different entries, with nothing filled in", async () => {
    await seedUgc();

    const hotel = await get("/content/review-host/the-hotel/ugc-form");
    expect(hotel.statusCode).toBe(200);
    const body = hotel.json();
    expect(body).toMatchObject({ type: "review-host", slug: "the-hotel", displayActive: true });
    expect(
      body.plan.fields.map((f: { key: string; requirement: string }) => [f.key, f.requirement]),
    ).toEqual([
      ["name", "required"],
      ["text", "required"],
      ["email", "required"],
      ["mobile", "optional"],
    ]);
    expect(
      body.plan.fields.every((f: { prefilled: boolean }) => f.prefilled === false),
      "a guest has no identity to prefill from",
    ).toBe(true);
    expect(body.plan).toMatchObject({ canPost: true });

    const hostel = await get("/content/review-host/the-hostel/ugc-form");
    expect(hostel.statusCode).toBe(200);
    expect(hostel.json().slug).toBe("the-hostel");
  });

  it("S2 happy — a signed-in viewer's own identity comes back marked as prefill", async () => {
    await seedUgc();
    const viewer = await asUser(app, {
      firstName: "Ann",
      lastName: "Lee",
      phone: "+491700000000",
    });

    const res = await get("/content/review-host/the-hotel/ugc-form", { cookie: viewer.cookie });
    expect(res.statusCode).toBe(200);
    const filled = Object.fromEntries(
      res
        .json()
        .plan.fields.filter((f: { prefilled: boolean }) => f.prefilled)
        .map((f: { key: string; value: string }) => [f.key, f.value]),
    );
    expect(filled).toEqual({
      name: "Ann Lee",
      email: viewer.email,
      mobile: "+491700000000",
    });
  });

  it("🔴 S3 — the body that names the viewer and the directive that stops it being shared move together", async () => {
    // The sharp one. This endpoint answers TWO different bodies at one URL and
    // the difference is somebody's email address. Two halves, and each is the
    // other's falsification: a guest body with a value in it is a disclosure,
    // and a personalised body that a shared cache may keep is the same
    // disclosure one hop further away.
    await seedUgc();
    const viewer = await asUser(app, { firstName: "Ann", lastName: "Lee" });

    const guest = await get("/content/review-host/the-hotel/ugc-form");
    expect(guest.headers["cache-control"]).toBe("public, max-age=60");
    expect(
      JSON.stringify(guest.json()),
      "a guest's copy must not carry a single stored value",
    ).not.toContain(viewer.email);
    for (const field of guest.json().plan.fields) {
      expect(Object.keys(field).sort()).toEqual(["key", "prefilled", "requirement"]);
    }

    const known = await get("/content/review-host/the-hotel/ugc-form", { cookie: viewer.cookie });
    expect(JSON.stringify(known.json())).toContain(viewer.email);
    expect(
      known.headers["cache-control"],
      "the personalised copy must never be storable by a shared cache",
    ).toBe("private, max-age=0, no-store");

    // 🔴 The MATCHING half (#928). The directive above closes the STORING half
    // — a personalised body is `no-store`, so it can never be the entry served
    // to somebody else. What was open is the reverse: a shared cache holding
    // the GUEST copy, keyed on the URL alone, answering a request that carries
    // a session cookie. That leaks nothing, but it hands a signed-in viewer a
    // form that has forgotten who they are.
    //
    // 🔴 The assertion that matters is on the GUEST response, and it is the one
    // an obvious fix gets wrong. `Vary` governs matching through the STORED
    // response, and the stored one is the guest copy — putting the header only
    // on the personalised branch, the branch that is never stored, would change
    // nothing at all while looking exactly like a repair.
    const guestVary = String(guest.headers.vary).toLowerCase();
    expect(guestVary, "the stored copy is the one whose Vary decides matching").toContain("cookie");
    expect(guestVary).toContain("authorization");

    // The personalised branch carries it too, and both keep what the CORS and
    // locale layers put there — appending, never setting. Losing
    // `Accept-Language` would be a worse bug than the one being fixed.
    const knownVary = String(known.headers.vary).toLowerCase();
    expect(knownVary).toContain("cookie");
    for (const inherited of ["accept-language"]) {
      expect(guestVary, `guest kept ${inherited}`).toContain(inherited);
      expect(knownVary, `signed-in kept ${inherited}`).toContain(inherited);
    }
  });

  it("🔴 S4 ownership — one viewer's form never carries the other's identity", async () => {
    // Two REAL actors, because the failure this guards against is a cached or
    // memoised plan, and a single actor cannot see it.
    await seedUgc();
    const ann = await asUser(app, { firstName: "Ann", lastName: "Lee" });
    const bob = await asUser(app, { firstName: "Bob", lastName: "Ross" });

    const annsForm = await get("/content/review-host/the-hotel/ugc-form", { cookie: ann.cookie });
    const bobsForm = await get("/content/review-host/the-hotel/ugc-form", { cookie: bob.cookie });

    expect(JSON.stringify(annsForm.json())).toContain(ann.email);
    expect(JSON.stringify(annsForm.json())).not.toContain(bob.email);
    expect(JSON.stringify(bobsForm.json())).toContain(bob.email);
    expect(JSON.stringify(bobsForm.json())).not.toContain(ann.email);
    expect(
      String(annsForm.headers.etag),
      "two different bodies cannot share one validator",
    ).not.toBe(String(bobsForm.headers.etag));
  });

  it("S5 — posting rights carry the reason they were refused", async () => {
    // A second, genuinely different configuration rather than another assertion
    // about the first: `canPost: false` is useless to a UI that cannot say why.
    await seedUgc({ allowGuests: false, requireLogin: true });
    const guest = await get("/content/review-host/the-hotel/ugc-form");
    expect(guest.statusCode).toBe(200);
    expect(guest.json().plan).toMatchObject({ canPost: false, denyReason: "login_required" });

    const viewer = await asUser(app);
    const known = await get("/content/review-host/the-hotel/ugc-form", { cookie: viewer.cookie });
    expect(known.json().plan.canPost).toBe(true);
    expect(known.json().plan.denyReason).toBeUndefined();
  });

  it("S6 notfound — a type that accepts no UGC, a draft entry and an unknown slug are 404", async () => {
    await seedUgc();
    await seedReverse();
    expectError(await get("/content/author/jane/ugc-form"), 404, "NOT_FOUND");
    expectError(await get("/content/review-host/not-yet/ugc-form"), 404, "NOT_FOUND");
    expectError(await get("/content/review-host/never/ugc-form"), 404, "NOT_FOUND");
    expectError(await get("/content/ghost/the-hotel/ugc-form"), 404, "NOT_FOUND");
  });

  it("S7 validation and locale — the query contract, and an unknown locale that is not a 500", async () => {
    await seedUgc();
    expectValidationError(await get("/content/review-host/the-hotel/ugc-form?nope=1"), "nope");
    expectValidationError(await get("/content/review-host/the-hotel/ugc-form?locale=z"), "locale");
    expectError(await get("/content/review-host/the-hotel/ugc-form?locale=zz"), 404, "NOT_FOUND");
  });

  it("S8 pii — neither body carries credential material", async () => {
    await seedUgc();
    const viewer = await asUser(app, { firstName: "Ann" });
    expectNoPii((await get("/content/review-host/the-hotel/ugc-form")).json());
    expectNoPii(
      (await get("/content/review-host/the-hotel/ugc-form", { cookie: viewer.cookie })).json(),
    );
  });
});

// ---------------------------------------------------------------------------

const OPEN = "/content/guide/setup/albums/open_docs/0/download";
const MEMBERS = "/content/guide/setup/albums/member_docs/0/download";
const LEAD = "/content/guide/setup/albums/lead_docs/0/download";

describe("GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download — the gate IS the endpoint", () => {
  it("S1 happy — a public item streams to a guest, forced-attachment and never cacheable", async () => {
    await seedAlbums();
    const res = await get(OPEN);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="manual.pdf"');
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.rawPayload.toString()).toBe("%PDF-1.4 manual");
  });

  it("S2 happy — a lead item streams to whoever holds the minted token", async () => {
    await seedAlbums();
    await submitLead();
    const res = await get(emailedPath());
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="manual.pdf"');
    expect(res.rawPayload.toString()).toBe("%PDF-1.4 manual");
  });

  it("🔴 S3 AC3 — an EXPIRED grant is refused, and the refusal does not spend it", async () => {
    const { entry } = await seedAlbums();
    const raw = `expired-${uid()}`;
    await prisma.downloadGrant.create({
      data: {
        entryId: entry.id,
        fieldKey: "lead_docs",
        itemIndex: 0,
        email: "reader@example.com",
        tokenHash: createHash("sha256").update(raw).digest("hex"),
        requestIp: currentIp,
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    expectError(await get(`${LEAD}?token=${raw}`), 403, "FORBIDDEN");
    const grant = await prisma.downloadGrant.findFirstOrThrow();
    expect(grant.usedCount, "an expiry check must run before the spend").toBe(0);
  });

  it("🔴 S4 AC3 — a grant works exactly once; the second use is 410, not 403 and not 200", async () => {
    await seedAlbums();
    await submitLead();
    const path = emailedPath();

    expect((await get(path)).statusCode).toBe(200);
    expectError(await get(path), 410, "GONE");

    const grant = await prisma.downloadGrant.findFirstOrThrow();
    expect(grant.usedCount).toBe(1);
    expect(grant.usedAt, "the spend that exhausts the grant stamps it").not.toBeNull();
    expect(grant.usedIp).toBe(currentIp);
  });

  it("🔴 S5 AC3 — a grant is bound to the address that asked for it", async () => {
    await seedAlbums();
    await submitLead();
    const path = emailedPath();

    const elsewhere = await app.inject({
      method: "GET",
      url: path,
      remoteAddress: "203.0.113.9",
    });
    expectError(elsewhere, 403, "FORBIDDEN");

    // …and the refusal left the link intact for the person it belongs to.
    expect((await get(path)).statusCode).toBe(200);
  });

  it("S6 — a forged token, and a token minted for a DIFFERENT item, are both 403", async () => {
    await seedAlbums();
    await submitLead("lead_docs", { itemIndex: 0 });
    const raw = new URL(`http://x${emailedPath()}`).searchParams.get("token");

    expectError(await get(`${LEAD}?token=not-a-real-token`), 403, "FORBIDDEN");
    // The same, valid, unspent token pointed at item 1 of the same album.
    expectError(
      await get(`/content/guide/setup/albums/lead_docs/1/download?token=${raw}`),
      403,
      "FORBIDDEN",
    );
  });

  it("S7 unauth — a members album is 401 for a guest and 404 for a signed-in non-member", async () => {
    // The asymmetry is deliberate and worth pinning: "sign in" is actionable and
    // the album's existence is already public, but a 403 to somebody already
    // signed in would confirm the file is there and tell them what to buy.
    const customer = await asUser(app);
    await seedAlbums();

    expectError(await get(MEMBERS), 401, "UNAUTHORIZED");
    const refused = await get(MEMBERS, { cookie: customer.cookie });
    expectError(refused, 404, "NOT_FOUND");
    expect(
      refused.headers["content-disposition"],
      "a refusal must not leak the filename it is refusing",
    ).toBeUndefined();

    // A lead album with no token at all is the same 401 — "you need a link".
    expectError(await get(LEAD), 401, "UNAUTHORIZED");
    expectError(await get(LEAD, { cookie: customer.cookie }), 401, "UNAUTHORIZED");
  });

  it("S8 notfound — unknown field, out-of-range index, draft entry, unknown type, wrong slug", async () => {
    await seedAlbums();
    for (const url of [
      "/content/guide/setup/albums/ghost_docs/0/download",
      "/content/guide/setup/albums/open_docs/9/download",
      "/content/guide/unpublished/albums/open_docs/0/download",
      "/content/ghost/setup/albums/open_docs/0/download",
      "/content/guide/never/albums/open_docs/0/download",
    ]) {
      expectError(await get(url), 404, "NOT_FOUND");
    }
    // A number far past any array is still a miss, not a crash.
    expectError(
      await get("/content/guide/setup/albums/open_docs/99999999999999999999/download"),
      404,
      "NOT_FOUND",
    );
  });

  it("S9 validation — the index is a digit string, and a non-numeric one names itself", async () => {
    await seedAlbums();
    expectValidationError(await get("/content/guide/setup/albums/open_docs/abc/download"), "index");
    expectValidationError(await get("/content/guide/setup/albums/open_docs/-1/download"), "index");
  });

  it("S10 — a stray token on a PUBLIC album is ignored, not a reason to refuse", async () => {
    // A query parameter a link-shortener or an analytics tag left behind must
    // not turn an open download into a 403. The purchase-grant probe returns
    // "this is not the credential I handle" rather than a refusal, and this is
    // the assertion that keeps it that way.
    await seedAlbums();
    const res = await get(`${OPEN}?token=leftover-from-somewhere-else`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.toString()).toBe("%PDF-1.4 manual");
  });

  it("🔴 S11 AC3 — the public entry read hands out no assetId and no media URL for a GATED album", async () => {
    // AC 3's first half, asserted where it matters: this endpoint's whole
    // no-IDOR claim is that a caller can only ever name (type, slug, field,
    // index). That claim is only worth anything if the public read does not
    // hand out the asset id that would let them address `/media` directly.
    //
    // Written as a claim about the SHAPE of each item — the same two keys are
    // present on the open album, so a test that merely searched the body for an
    // id would pass on a response where the gated album carried one too.
    const { assetId } = await seedAlbums();
    const body = (await get("/content/guide/setup")).json();

    const open = body.fields.open_docs;
    const members = body.fields.member_docs;
    const lead = body.fields.lead_docs;

    expect(open.gated).toBe(false);
    expect(Object.keys(open.items[0])).toContain("assetId");
    expect(Object.keys(open.items[0])).toContain("previewUrl");

    for (const album of [members, lead]) {
      expect(album.gated).toBe(true);
      for (const item of album.items) {
        expect(Object.keys(item)).not.toContain("assetId");
        expect(Object.keys(item)).not.toContain("previewUrl");
        expect(item.downloadUrl, "the gated item still says WHERE to ask").toContain("/download");
      }
    }
    expect(JSON.stringify(members) + JSON.stringify(lead)).not.toContain(assetId);
  });

  it("S12 — a grant survives a file that turns out to be unservable (#927)", async () => {
    // This scenario used to record the opposite, with the note "when #927 is
    // fixed, `usedCount` becomes 0 and the retry becomes 404". W8.30 fixed it:
    // the destructive step moved to AFTER the bytes are known to be obtainable,
    // so a reader whose file was quarantined between filling in the form and
    // clicking the link keeps the link instead of losing it to a refusal.
    const { assetId } = await seedAlbums();
    await submitLead();
    const path = emailedPath();
    await prisma.asset.update({ where: { id: assetId }, data: { scanStatus: "INFECTED" } });

    expectError(await get(path), 404, "NOT_FOUND");
    const grant = await prisma.downloadGrant.findFirstOrThrow();
    expect(grant.usedCount, "a refused read must not burn the single use").toBe(0);
    // The same refusal, not a 410: the link is still the link.
    expectError(await get(path), 404, "NOT_FOUND");

    // 🔴 And it is still USABLE, which is the claim `usedCount` only stands in
    // for: repair the file and the reader gets their one download.
    await prisma.asset.update({ where: { id: assetId }, data: { scanStatus: "CLEAN" } });
    expect((await get(path)).statusCode).toBe(200);
    expectError(await get(path), 410, "GONE");
  });

  it("S13 feature-gate — with `albums` off the endpoint is a 404, not a 403", async () => {
    await seedAlbums();
    await disableAlbums();
    const res = await get(OPEN);
    expectError(res, 404, "NOT_FOUND");
    expect(
      res.headers["content-disposition"],
      "a disabled feature must not answer with the file it is hiding",
    ).toBeUndefined();
  });

  it("S14 ratelimit — the route runs its own, stricter budget than the public tier", async () => {
    // Asserted through the budget the response reports rather than by sending
    // sixty requests: the limiter's own behaviour at the threshold is
    // `test/endpoint/_meta/rate-limit-policy.test.ts`'s subject, and repeating
    // it here would be a second test of one rule. What belongs to THIS endpoint
    // is that it does not sit at the public default.
    await seedAlbums();
    const res = await get(OPEN);
    expect(res.headers["x-ratelimit-limit"]).toBe("60");
    expect(Number(res.headers["x-ratelimit-remaining"])).toBeLessThan(60);
  });
});

// ---------------------------------------------------------------------------

describe("POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead — an email for a one-time link", () => {
  it("🔴 S1 happy + round-trip — the minimal submission mints a hashed, single-use, IP-bound grant", async () => {
    await seedAlbums();
    const res = await submitLead("lead_docs", { email: "Reader@Example.COM" });
    expect(res.statusCode).toBe(200);
    expect(
      res.json(),
      "the response must be uniform — it is also the answer to a bad email",
    ).toEqual({ ok: true });
    expect(res.body, "the token reaches the reader by email and nowhere else").not.toContain(
      "token",
    );

    const grant = await prisma.downloadGrant.findFirstOrThrow();
    expect(grant.email, "the address is normalised before it becomes a lead").toBe(
      "reader@example.com",
    );
    expect(grant.fieldKey).toBe("lead_docs");
    expect(grant.itemIndex).toBe(0);
    expect(grant.maxUses).toBe(1);
    expect(grant.usedCount).toBe(0);
    expect(grant.usedAt).toBeNull();
    expect(grant.orderId, "a lead grant is not a purchase").toBeNull();
    expect(grant.requestIp).toBe(currentIp);
    expect(grant.expiresAt.getTime()).toBeGreaterThan(Date.now());

    // The stored secret is a digest of the emailed one, not the secret itself.
    const raw = new URL(`http://x${emailedPath()}`).searchParams.get("token")!;
    expect(grant.tokenHash).toHaveLength(64);
    expect(grant.tokenHash).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(grant.tokenHash).not.toBe(raw);
  });

  it("🔴 S2 happy + round-trip — a full submission persists the name, the chosen item and the form answers", async () => {
    // A genuinely different payload, and every part of it read back: an
    // `itemIndex` that is not the default is the one a link for the wrong file
    // would silently get wrong.
    await seedAlbums();
    const res = await submitLead("lead_docs", {
      email: "second@example.com",
      name: "  Dana Scully  ",
      itemIndex: 1,
      formData: { company: "Acme", size: "50-200" },
    });
    expect(res.statusCode).toBe(200);

    const grant = await prisma.downloadGrant.findFirstOrThrow();
    expect(grant.name, "a name is trimmed before it is stored").toBe("Dana Scully");
    expect(grant.itemIndex).toBe(1);
    expect(grant.formData).toEqual({ company: "Acme", size: "50-200" });

    // …and the link that came back opens the item that was asked for.
    const path = emailedPath();
    expect(path).toContain("/albums/lead_docs/1/download");
    expect((await get(path)).statusCode).toBe(200);
  });

  it("🔴 S3 — the ops alert names the lead and does NOT carry the link", async () => {
    // Two events rather than one, so that whoever is watching the inbox cannot
    // consume the reader's single-use download. Asserted over the whole ops
    // payload, because a link that arrives under a different key is the same
    // failure.
    await seedAlbums();
    await submitLead();

    const events = notifyMock.mock.calls.map((c) => c[0]);
    expect(events).toContain("content.gated_download");
    expect(events).toContain("content.gated_download_ops");

    const ops = notifyMock.mock.calls.find((c) => c[0] === "content.gated_download_ops")!;
    expect(JSON.stringify(ops[1])).not.toContain("token=");
    expect(JSON.stringify(ops[1])).not.toContain("/download");
    expect(ops[1]).toMatchObject({ email: "reader@example.com" });
    expect(
      ops[2],
      "the ops alert goes to the configured operators, not to the lead",
    ).toBeUndefined();
  });

  it("🔴 S4 AC4 — a repeated submission mints a SECOND grant, and both links work", async () => {
    // 🔴 ASSERTED AS IT BEHAVES. AC 4 asks that a repeated submission "does not
    // mint a second usable grant"; it does, and the scenario document records
    // why that is the right behaviour rather than a defect — resubmitting is
    // the only recovery a reader has for an email that never arrived, and one
    // grant per address would make the lost-email case unrecoverable.
    //
    // What bounds it is the route's own 10-per-10-minutes budget, asserted in
    // S9, and the IP binding, which means a link mailed to somebody else's
    // address is useless to them.
    await seedAlbums();
    await submitLead();
    const first = emailedPath();
    notifyMock.mockClear();
    await submitLead();
    const second = emailedPath();

    expect(first, "a second submission must not re-send the first token").not.toBe(second);
    const grants = await prisma.downloadGrant.findMany({ orderBy: { createdAt: "asc" } });
    expect(grants).toHaveLength(2);
    expect(grants.every((g) => g.maxUses === 1 && g.usedAt === null)).toBe(true);

    expect((await get(first)).statusCode).toBe(200);
    expect((await get(second)).statusCode).toBe(200);
    const after = await prisma.downloadGrant.findMany();
    expect(
      after.every((g) => g.usedCount === 1),
      "each grant is spent by its own link and by no other",
    ).toBe(true);
  });

  it("S5 validation — a missing address, a malformed one, and a withheld consent each name their field", async () => {
    await seedAlbums();
    const url = "/content/guide/setup/albums/lead_docs/lead";
    expectValidationError(await post(url, { consent: true }), "email");
    expectValidationError(await post(url, { email: "not-an-address", consent: true }), "email");
    expectValidationError(await post(url, { email: "a@b.com", consent: false }), "consent");
    expectValidationError(await post(url, { email: "a@b.com" }), "consent");

    expect(
      await prisma.downloadGrant.count(),
      "a refused submission must not leave a credential behind",
    ).toBe(0);
  });

  it("S6 notfound — an unknown field, an out-of-range item and a draft entry are 404", async () => {
    await seedAlbums();
    expectError(await submitLead("ghost_docs"), 404, "NOT_FOUND");
    expectError(await submitLead("lead_docs", { itemIndex: 9 }), 404, "NOT_FOUND");
    expectError(
      await post("/content/guide/unpublished/albums/lead_docs/lead", {
        email: "a@b.com",
        consent: true,
      }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await post("/content/ghost/setup/albums/lead_docs/lead", {
        email: "a@b.com",
        consent: true,
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.downloadGrant.count()).toBe(0);
  });

  it("S7 — an album that is not lead-gated refuses the form rather than minting a bypass", async () => {
    // The interesting one. A `members` album accepting a form submission would
    // be a way to buy past the membership with an email address, so this refusal
    // is a security boundary wearing a 400.
    await seedAlbums();
    expectError(await submitLead("open_docs"), 400, "BAD_REQUEST");
    expectError(await submitLead("member_docs"), 400, "BAD_REQUEST");
    expect(await prisma.downloadGrant.count()).toBe(0);
  });

  it("S8 feature-gate — with `albums` off the form is a 404 and no grant is minted", async () => {
    await seedAlbums();
    await disableAlbums();
    expectError(await submitLead(), 404, "NOT_FOUND");
    expect(await prisma.downloadGrant.count()).toBe(0);
  });

  it("S9 ratelimit — the eleventh submission from one address is refused in the standard envelope", async () => {
    // The budget is what stops one address minting an unbounded number of live
    // grants (S4), so it is asserted at the threshold rather than through a
    // header.
    await seedAlbums();
    for (let i = 0; i < 10; i += 1) {
      expect((await submitLead()).statusCode, `submission ${i + 1} of 10 should pass`).toBe(200);
    }
    const refused = await submitLead();
    expectError(refused, 429, "RATE_LIMITED");
    expect(refused.headers["retry-after"], "a 429 must say when to come back").toBeTruthy();
    expect(
      await prisma.downloadGrant.count(),
      "the refused submission must not have minted an eleventh",
    ).toBe(10);
  });
});
