import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { deleteCarrier } = await import("../../../src/repositories/shipping/carrier.repository.js");
const { deleteMethodUnlessBooked } =
  await import("../../../src/repositories/shipping/slot.repository.js");

/**
 * Admin shipping carriers and methods, through the API (M30 T30.42, #611).
 *
 * A carrier is an account with a courier; a method is a way to deliver. Between them they decide what
 * the storefront offers and who actually moves the parcel. The zones and rates that price them are
 * T30.41's; the windows and slots that schedule them were done earlier.
 *
 * Four structural facts shape the scenarios:
 *
 * - **Both models are `global_`** in `scoped-tables.ts` — instance-wide by ruling — so there is no
 *   cross-organisation refusal to assert, and no `ownership` class on any of the nine.
 * - **All five shipping permissions expand from one `shipping:manage` capability**, so every
 *   `forbidden` scenario denies all five together; an operator who may read methods but not write
 *   them is not expressible.
 * - **A carrier has a DTO and a method does not.** `toCarrierDTO` is what masks credentials; a method
 *   is returned raw from the repository, so its Fastify response schema is the whole contract.
 * - **Only one provider is registered** (`manual`), which is what makes the `providers` array and the
 *   422 on an unknown `providerKey` testable at all.
 *
 * Five findings are pinned here:
 *
 * - 🔴 **#911** a method whose form is deleted silently stops asking its required checkout questions.
 *   The same function refuses loudly when a *slot* calendar is missing.
 * - 🔴 **#904** an unknown `taxClassKey` is accepted, then silently taxed under another class.
 * - 🔴 **#905** a carrier credential can never be removed — the merge only ever adds.
 * - ✅ **#906** `settings` is stored and returned in plaintext beside an encrypted `credentials`.
 *   Fixed in W8.2: the blob is still plaintext — that is its job — but a key whose NAME reads as a
 *   credential is refused, on all three models that hold the pair, with every offender named.
 * - **#914** the method writes returned 409 and 422 while declaring neither. Fixed in W7.6; S9 is
 *   now the positive assertion, and the rate and zone writes beside them already matched.
 *
 * plus 🔴 **#842**, opened by the previous bundle: the loser of a concurrent delete gets a 500.
 */

let app: FastifyInstance;
let cookie: string;
let seq = 0;
const unique = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  cookie = (await asAdmin(app, ["shipping:manage"])).cookie;
  // 🔴 A shop that HAS tax classes (#904). Without them "unknown" would be
  // satisfied by a shop that has none, and every refusal scenario below would
  // pass against a check that refuses every key.
  await prisma.taxClass.createMany({
    data: [
      { key: "standard", name: "Standard", isDefault: true },
      { key: "reduced", name: "Reduced" },
    ],
  });
});

// --- request helpers -------------------------------------------------------
// `GUEST` is a sentinel rather than `undefined`, because a default parameter value applies when the
// argument IS undefined — so `req(verb, url, body, undefined)` would silently send the admin cookie
// and every unauth scenario would pass while proving nothing.
const GUEST = Symbol("guest");
type Actor = string | typeof GUEST;

function request(method: string, url: string, payload?: unknown, actor: Actor | "" = "") {
  return app.inject({
    method: method as "GET",
    url,
    ...(actor === GUEST ? {} : { headers: { cookie: actor === "" ? cookie : (actor as string) } }),
    ...(payload !== undefined ? { payload } : {}),
  } as never);
}
const get = (url: string, actor: Actor | "" = "") => request("GET", url, undefined, actor);
const post = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("POST", url, body, actor);
const patch = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("PATCH", url, body, actor);
const del = (url: string, actor: Actor | "" = "") => request("DELETE", url, undefined, actor);

/** What a fixture hands back: a real id and key, not an index into a Record. */
interface Fixture {
  id: string;
  key: string;
}

async function makeCarrier(body: Record<string, unknown> = {}) {
  const res = await post("/admin/shipping/carriers", {
    key: `c${unique()}`,
    name: "Poste Italiane",
    ...body,
  });
  expect(res.statusCode, `carrier fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().carrier as Fixture;
}

async function makeMethod(body: Record<string, unknown> = {}) {
  const res = await post("/admin/shipping/methods", {
    key: `m${unique()}`,
    title: "Home delivery",
    ...body,
  });
  expect(res.statusCode, `method fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().method as Fixture;
}

/** The three refusals every one of the nine endpoints owes, asserted together. */
async function expectGuarded(method: string, url: string, payload?: unknown) {
  const noCapability = (await asAdminWithout(app, "shipping:manage")).cookie;
  const customer = (await asUser(app)).cookie;
  expectError(await request(method, url, payload, GUEST), 401, "UNAUTHORIZED");
  expectError(await request(method, url, payload, noCapability), 403, "FORBIDDEN");
  expectError(await request(method, url, payload, customer), 403, "FORBIDDEN");
}

/**
 * Assert no credential escaped into a serialised response.
 *
 * 🔴 NOT by searching the body for the plaintext. `ShippingCarrier.credentials` is secret-boxed at
 * rest, so the plaintext exists nowhere the API could return it — `expect(body).not.toContain(secret)`
 * on this surface is an assertion that CANNOT fail, and it reads exactly like one that is working.
 * A mapper copying the whole bag through leaks `v1:…` blobs, which share no characters with the
 * secret being searched for.
 *
 * The two checks below can both fail, and the sabotage in the report shows they do:
 *
 *  - the `credentials` KEY is absent anywhere in the object tree — format-independent, so it still
 *    holds the day the secret-box prefix changes;
 *  - no string value has the shape of a stored blob, matched as `v<digits>:` rather than the literal
 *    `v1:`, for the same reason.
 */
function expectNoCredentialLeak(body: string): void {
  const seen: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      expect(
        /^v\d+:/.test(node),
        `a stored credential blob reached the response at ${path}: ${node.slice(0, 24)}…`,
      ).toBe(false);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "credentials") seen.push(`${path}.${key}`);
        walk(value, `${path}.${key}`);
      }
    }
  };
  walk(JSON.parse(body), "$");
  expect(seen, `a "credentials" key reached the response at ${seen.join(", ")}`).toEqual([]);
}

/** The one audit row a write owes, with the shape this whole surface uses. */
async function expectAuditRow(action: string, resource: "carrier" | "method") {
  const rows = await prisma.auditLog.findMany({ where: { action } });
  expect(rows, `expected exactly one "${action}" audit row, found ${rows.length}`).toHaveLength(1);
  expect(rows[0]).toMatchObject({ action, targetType: "shipping" });
  expect(rows[0]!.metadata).toMatchObject({ resource });
}

// ---------------------------------------------------------------------------
describe("GET /admin/shipping/carriers — who can ship, and what is installed", () => {
  it("S1 lists carriers ordered by sortOrder then name, with pagination meta", async () => {
    await makeCarrier({ name: "Zeta", sortOrder: 1 });
    await makeCarrier({ name: "Alpha", sortOrder: 1 });
    await makeCarrier({ name: "First", sortOrder: 0 });

    const res = await get("/admin/shipping/carriers");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.carriers.map((c: { name: string }) => c.name)).toEqual(["First", "Alpha", "Zeta"]);
    expect(body).toMatchObject({ total: 3, page: 1, pageSize: 20 });
  });

  it("S2 returns the installed providers even when no carrier exists yet", async () => {
    const res = await get("/admin/shipping/carriers");
    expect(res.statusCode).toBe(200);
    // The create form's provider picker has to be populated before the first carrier exists,
    // so the empty shop is the case this array is FOR.
    expect(res.json()).toMatchObject({ carriers: [], total: 0, providers: ["manual"] });
  });

  it("S3 never returns a credential value, only the field names", async () => {
    await makeCarrier({ credentials: { token: "s3cret-token", account: "acct-9" } });

    const res = await get("/admin/shipping/carriers");
    const raw = res.body;
    // Asserted over the whole serialised body: a leak would most likely arrive as a NEW field
    // somebody added to the DTO, not as a change to the one being watched.
    expectNoCredentialLeak(raw);
    expect(res.json().carriers[0].credentialFields.sort()).toEqual(["account", "token"]);
  });

  it("S4 ✅ returns settings in plaintext beside the masked credentials (#906)", async () => {
    await makeCarrier({ credentials: { token: "hidden" }, settings: { region: "eu" } });

    const res = await get("/admin/shipping/carriers");
    // `settings` is plaintext on purpose — the admin form has to render it — and that is exactly
    // why a credential may no longer be stored there. The distinction is enforced at the write
    // now (S7b); this pins the read side of it, which is unchanged and must stay so.
    expect(res.json().carriers[0].settings).toEqual({ region: "eu" });
    expect(res.body).not.toContain("hidden");
  });

  it("S5 sorts by the allow-list and refuses anything outside it", async () => {
    await makeCarrier({ name: "Beta" });
    await makeCarrier({ name: "Alpha" });

    const desc = await get("/admin/shipping/carriers?sort=-name");
    expect(desc.json().carriers.map((c: { name: string }) => c.name)).toEqual(["Beta", "Alpha"]);
    expect((await get("/admin/shipping/carriers?sort=createdAt")).statusCode).toBe(200);
    // `sort` is an enum in the querystring schema, so an unlisted column never reaches the service.
    expectValidationError(await get("/admin/shipping/carriers?sort=credentials"), "sort");
  });

  it("S6 pages, and refuses a page size outside 1..100", async () => {
    await makeCarrier();
    await makeCarrier();

    const page2 = await get("/admin/shipping/carriers?pageSize=1&page=2");
    expect(page2.json().carriers).toHaveLength(1);
    expect(page2.json()).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expectValidationError(await get("/admin/shipping/carriers?pageSize=0"), "pageSize");
    expectValidationError(await get("/admin/shipping/carriers?pageSize=101"), "pageSize");
  });

  it("S7 refuses a guest, a capability-less admin and a customer", async () => {
    await expectGuarded("GET", "/admin/shipping/carriers");
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/shipping/carriers/{id} — one carrier, credentials withheld", () => {
  it("S1 returns the full DTO", async () => {
    const created = await makeCarrier({
      providerKey: "manual",
      credentials: { token: "t", account: "a" },
      sortOrder: 3,
    });

    const res = await get(`/admin/shipping/carriers/${created.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().carrier).toMatchObject({
      id: created.id,
      key: created.key,
      name: "Poste Italiane",
      providerKey: "manual",
      enabled: true,
      sortOrder: 3,
    });
    expect(res.json().carrier.credentialFields.sort()).toEqual(["account", "token"]);
  });

  it("S2 leaks neither the plaintext nor the stored blob", async () => {
    const created = await makeCarrier({ credentials: { token: "s3cret-token" } });

    const res = await get(`/admin/shipping/carriers/${created.id}`);
    expectNoCredentialLeak(res.body);
  });

  it("S3 answers 404 for a fabricated id and for a deleted one", async () => {
    expectError(await get("/admin/shipping/carriers/not-a-real-id"), 404, "NOT_FOUND");

    const created = await makeCarrier();
    expect((await del(`/admin/shipping/carriers/${created.id}`)).statusCode).toBe(204);
    // No soft delete on this model, so a deleted carrier and a fabricated id are one case.
    expectError(await get(`/admin/shipping/carriers/${created.id}`), 404, "NOT_FOUND");
  });

  it("S4 ✅ returns settings verbatim (#906)", async () => {
    const created = await makeCarrier({
      settings: { region: "eu", endpoint: "https://x.example" },
    });

    const res = await get(`/admin/shipping/carriers/${created.id}`);
    expect(res.json().carrier.settings).toEqual({ region: "eu", endpoint: "https://x.example" });
  });

  it("S5 reads identically through the list and through the id", async () => {
    const created = await makeCarrier({ credentials: { token: "t" }, settings: { a: 1 } });

    const one = (await get(`/admin/shipping/carriers/${created.id}`)).json().carrier;
    const fromList = (await get("/admin/shipping/carriers")).json().carriers[0];
    // One mapper serves both, so this asserts the masking CANNOT drift between them — the
    // alternative, testing the masking twice, is two tests of one rule.
    expect(one).toEqual(fromList);
  });

  it("S6 refuses a guest, a capability-less admin and a customer", async () => {
    const created = await makeCarrier();
    await expectGuarded("GET", `/admin/shipping/carriers/${created.id}`);
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/shipping/carriers — installing a courier account", () => {
  it("S1 creates, and returns the credential field names without their values", async () => {
    const key = `c${unique()}`;
    const res = await post("/admin/shipping/carriers", {
      key,
      name: "Poste Italiane",
      providerKey: "manual",
      credentials: { token: "s3cret-token" },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().carrier).toMatchObject({ key, name: "Poste Italiane", enabled: true });
    expect(res.json().carrier.credentialFields).toEqual(["token"]);
    expectNoCredentialLeak(res.body);
    await expectPersisted("shippingCarrier", { key }, { name: "Poste Italiane" });
  });

  // S2 — the credential is encrypted at rest: covered by `test/integration/shipping-carriers.test.ts`
  // ("AC7 — credentials are encrypted at rest and never returned"), which asserts the `v1:` blob and
  // that `resolveCarrier` decrypts it back. Not repeated here; the scenarios above assert the part
  // that test cannot reach — the masking at the HTTP boundary, where a response schema sits between
  // the mapper and the client.

  it("S3 defaults providerKey to a REGISTERED provider, plus the rest", async () => {
    const key = `c${unique()}`;
    const res = await post("/admin/shipping/carriers", { key, name: "Bare" });

    expect(res.statusCode).toBe(201);
    // `providerKey` is optional in the schema, so the column default is what a bare create gets.
    // If it ever drifted to an unregistered value, every such carrier would be permanently
    // unusable and nothing would say so — `resolveCarrier` returns null rather than throwing.
    expect(res.json().carrier).toMatchObject({
      providerKey: "manual",
      enabled: true,
      sortOrder: 0,
    });
    const providers = (await get("/admin/shipping/carriers")).json().providers;
    expect(providers, "the default provider must be one of the registered ones").toContain(
      "manual",
    );
    await expectPersisted("shippingCarrier", { key }, { providerKey: "manual", enabled: true });
  });

  it("S4 refuses an unregistered providerKey with 422 naming the field", async () => {
    const key = `c${unique()}`;
    const res = await post("/admin/shipping/carriers", {
      key,
      name: "DHL",
      providerKey: "dhl-express",
    });

    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    // The panel renders `details.fields` inline, so "it 422s" would not prove the form is usable.
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("providerKey");
    await expectRowCount("shippingCarrier", { key }, 0);
  });

  it("S5 refuses a duplicate key with 409, and writes exactly one row", async () => {
    const key = `c${unique()}`;
    expect((await post("/admin/shipping/carriers", { key, name: "First" })).statusCode).toBe(201);

    const second = await post("/admin/shipping/carriers", { key, name: "Second" });
    expectError(second, 409, "CONFLICT");
    // The count is the part that matters: a 409 returned while a second row was written would be
    // worse than a 500, because nothing downstream would ever question it.
    await expectRowCount("shippingCarrier", { key }, 1);
    await expectPersisted("shippingCarrier", { key }, { name: "First" });
  });

  it("S6 refuses malformed bodies with 400, naming the field", async () => {
    expectValidationError(await post("/admin/shipping/carriers", { name: "No key" }), "key");
    expectValidationError(
      await post("/admin/shipping/carriers", { key: "Bad Key", name: "n" }),
      "key",
    );
    expectValidationError(
      await post("/admin/shipping/carriers", { key: `c${unique()}`, name: "x".repeat(121) }),
      "name",
    );
    expectValidationError(
      await post("/admin/shipping/carriers", { key: `c${unique()}`, name: "n", stray: 1 }),
      "stray",
    );
    await expectRowCount("shippingCarrier", {}, 0);
  });

  it("S7 ✅ stores settings in plaintext beside the encrypted credentials (#906)", async () => {
    const key = `c${unique()}`;
    await post("/admin/shipping/carriers", {
      key,
      name: "C",
      credentials: { token: "encrypted-please" },
      settings: { region: "eu" },
    });

    const row = await prisma.shippingCarrier.findUniqueOrThrow({ where: { key } });
    // The same write takes two configuration bags and treats them oppositely, which is correct —
    // what was missing is anything saying which bag a given key belongs in. S7b is that.
    expect(row.settings).toEqual({ region: "eu" });
    expect((row.credentials as Record<string, string>).token).toMatch(/^v1:/);
  });

  it("S7b ✅ refuses a credential-shaped settings key, naming every one (#906)", async () => {
    const key = `c${unique()}`;
    const res = await post("/admin/shipping/carriers", {
      key,
      name: "C",
      settings: { apiKey: "stored-in-the-clear", region: "eu", auth: { token: "nested" } },
    });

    const envelope = expectFieldValidationError(res, "settings.apiKey");
    // Every offender at once, and it descends: an operator copying a vendor's config across has
    // all of them in front of them, and a nested one is the same secret one level down.
    expect(Object.keys(envelope.details?.fields as Record<string, string>).sort()).toEqual([
      "settings.apiKey",
      "settings.auth.token",
    ]);
    // Nothing was written: a refusal that stored the row would be worse than the leak.
    await expectRowCount("shippingCarrier", { key }, 0);
  });

  it("S8 writes one audit row naming the resource", async () => {
    await makeCarrier();
    await expectAuditRow("shipping.create", "carrier");
  });

  it("S9 refuses a guest, a capability-less admin and a customer, writing nothing", async () => {
    await expectGuarded("POST", "/admin/shipping/carriers", { key: `c${unique()}`, name: "N" });
    await expectRowCount("shippingCarrier", {}, 0);
  });
});

// ---------------------------------------------------------------------------
describe("PATCH /admin/shipping/carriers/{id} — rotating a key without ever seeing it", () => {
  it("S0 🔴 EIGHT concurrent edits against a delete never 500 (#842)", async () => {
    // 🔴 THIS EXISTS BECAUSE THE SABOTAGE PASS FOUND NOTHING. W3.14 gave this
    // update a vanished-row arm and deleting the arm left every carrier
    // scenario green.
    //
    // Unlike the zone, rate and method updates beside it, this one KEEPS its
    // read: `existing.credentials` is merged into the write, so the read is
    // load-bearing rather than a pre-check and cannot be folded away. That is
    // also why the arm is reachable only by an interleaving — the read answers
    // every sequential case — and why there is no deterministic twin for this.
    //
    // The property is that every answer is one the route documents. A 500 here
    // would mean an operator rotating a credential sees "the system is broken"
    // when a colleague simply removed the carrier.
    const created = await makeCarrier({ providerKey: "manual", credentials: { token: "t" } });

    const work = [
      del(`/admin/shipping/carriers/${created.id}`),
      ...Array.from({ length: 8 }, (_, i) =>
        patch(`/admin/shipping/carriers/${created.id}`, { name: `Renamed ${i}` }),
      ),
    ];
    const codes = (await Promise.all(work)).map((r) => r.statusCode);
    expect(
      codes.filter((c) => ![200, 204, 404].includes(c)),
      `an undocumented answer: ${codes.join(", ")}`,
    ).toEqual([]);
  });

  it("S1 changes only what it is given", async () => {
    const created = await makeCarrier({
      providerKey: "manual",
      credentials: { token: "t" },
      settings: { region: "eu" },
      sortOrder: 5,
    });

    const res = await patch(`/admin/shipping/carriers/${created.id}`, { name: "Renamed" });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "shippingCarrier",
      { id: created.id },
      { name: "Renamed", key: created.key, providerKey: "manual", enabled: true, sortOrder: 5 },
    );
    const row = await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.settings).toEqual({ region: "eu" });
    expect(Object.keys(row.credentials as object)).toEqual(["token"]);
  });

  it("S2 🔴 merges credentials three ways in one write: replace, omit, empty string", async () => {
    const created = await makeCarrier({
      credentials: { token: "old-token", other: "other-secret" },
    });
    const before = (await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: created.id } }))
      .credentials as Record<string, string>;

    const res = await patch(`/admin/shipping/carriers/${created.id}`, {
      credentials: { token: "new-token", other: "" },
    });
    expect(res.statusCode).toBe(200);

    const after = (await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: created.id } }))
      .credentials as Record<string, string>;
    // Three branches of one loop, asserted together because testing them apart would not prove
    // they compose. An empty string is how the panel submits an untouched masked box.
    expect(after.token, "a supplied value must re-encrypt").not.toBe(before.token);
    expect(after.token).toMatch(/^v1:/);
    expect(after.other, "an empty string means keep, not clear").toBe(before.other);
    expect(res.json().carrier.credentialFields.sort()).toEqual(["other", "token"]);
    expectNoCredentialLeak(res.body);
  });

  it("S3 🔒 a credential is removed by `null`, ciphertext and all (#905)", async () => {
    /*
     * `mergeCredentials` started from `{ ...existing }` and only ever assigned,
     * so no value an operator could send deleted a field: a string replaced it,
     * `""` kept it, omission kept it, and `null` was refused by the schema. At
     * revocation time the secret could not be taken out — of a field the
     * operator cannot even read, because a credential is write-only.
     *
     * `null` is the spelling now (§6.8). The assertion is on the ROW: the DTO
     * derives `credentialFields` from the keys, so a response that looked right
     * would look exactly as right with the ciphertext still in the column.
     */
    const created = await makeCarrier({ credentials: { token: "leaked", other: "kept" } });

    const res = await patch(`/admin/shipping/carriers/${created.id}`, {
      credentials: { token: null },
    });
    expect(res.statusCode).toBe(200);

    const row = await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: created.id } });
    expect(Object.keys(row.credentials as object)).toEqual(["other"]);
    expect(JSON.stringify(row.credentials), "the ciphertext is still in the row").not.toContain(
      "token",
    );
    expect(res.json().carrier.credentialFields).toEqual(["other"]);
    // AC4: the removal path is not a read path. The answer still carries names.
    expectNoCredentialLeak(res.body);
  });

  it("S3b 🔒 the removal is audited by FIELD, and the value is nowhere in the row (#905)", async () => {
    // Withdrawing a secret is a security event, and "which credentials did this
    // instance stop holding, and who said so" is asked on its own — so it has
    // its own action rather than being a shape of `shipping.update` that a
    // filter would have to read metadata to find.
    const created = await makeCarrier({ credentials: { token: "leaked", other: "kept" } });
    await patch(`/admin/shipping/carriers/${created.id}`, {
      credentials: { token: null, other: "" },
    });

    const rows = await prisma.auditLog.findMany({
      where: { targetId: created.id, action: "shipping.credential_remove" },
    });
    expect(rows).toHaveLength(1);
    const metadata = JSON.stringify(rows[0]?.metadata);
    expect(metadata).toContain("token");
    // The field that was KEPT is not named — an audit row that listed every
    // field in the request would say nothing about what actually happened.
    expect(metadata).not.toContain("other");
    expect(metadata, "a credential VALUE reached the audit row").not.toContain("leaked");
  });

  it("S3c removing a field that was never set is not an error, and audits nothing (#905)", async () => {
    // A panel that posts its whole form sends `null` for every box the operator
    // never filled in. Answering 404 would make the ordinary save fail on the
    // absence it is asking for (AC5).
    const created = await makeCarrier({ credentials: { token: "kept" } });

    const res = await patch(`/admin/shipping/carriers/${created.id}`, {
      credentials: { neverSet: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().carrier.credentialFields).toEqual(["token"]);

    const rows = await prisma.auditLog.findMany({
      where: { targetId: created.id, action: "shipping.credential_remove" },
    });
    expect(rows, "nothing was withdrawn, so nothing is recorded as withdrawn").toHaveLength(0);
  });

  it("S3d 🔒 `null` on a CREATE leaves the field unset rather than storing one (#905)", async () => {
    // The create has nothing to remove from, and the spelling must still not
    // mean "store the string null".
    const created = await makeCarrier({ credentials: { token: "real", blank: null } });
    const row = await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: created.id } });
    expect(Object.keys(row.credentials as object)).toEqual(["token"]);
  });

  it("S4 refuses an unregistered providerKey with 422, leaving the stored one alone", async () => {
    const created = await makeCarrier({ providerKey: "manual" });

    const res = await patch(`/admin/shipping/carriers/${created.id}`, {
      providerKey: "dhl-express",
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("providerKey");
    await expectPersisted("shippingCarrier", { id: created.id }, { providerKey: "manual" });
  });

  it("S4b ✅ refuses a credential-shaped settings key, leaving the stored blob alone (#906)", async () => {
    // The create having a guard says nothing about the update — #954's lesson, one model over.
    const created = await makeCarrier({ settings: { region: "eu" } });

    const res = await patch(`/admin/shipping/carriers/${created.id}`, {
      settings: { region: "uk", clientSecret: "s" },
    });

    expectFieldValidationError(res, "settings.clientSecret");
    const row = await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.settings).toEqual({ region: "eu" });
  });

  it("S5 renames to a free key, and refuses a taken one with 409", async () => {
    const first = await makeCarrier();
    const second = await makeCarrier();

    const freeKey = `c${unique()}`;
    expect(
      (await patch(`/admin/shipping/carriers/${second.id}`, { key: freeKey })).statusCode,
    ).toBe(200);
    await expectPersisted("shippingCarrier", { id: second.id }, { key: freeKey });

    // No pre-check on update — this 409 comes from the database's unique constraint via P2002.
    expectError(
      await patch(`/admin/shipping/carriers/${second.id}`, { key: first.key }),
      409,
      "CONFLICT",
    );
    await expectPersisted("shippingCarrier", { id: second.id }, { key: freeKey });
  });

  it("S6 answers 404 for a fabricated id with a valid body", async () => {
    expectError(
      await patch("/admin/shipping/carriers/not-a-real-id", { name: "X" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S7 answers 400, not 404, when the body is schema-invalid and the id is missing too", async () => {
    // Fastify validates the body BEFORE the handler runs, so the id is never looked up. "404 wins"
    // is the natural assumption and it holds only for the service's own checks.
    expectValidationError(
      await patch("/admin/shipping/carriers/not-a-real-id", { name: 123 }),
      "name",
    );
  });

  it("S8 writes one audit row naming the resource", async () => {
    const created = await makeCarrier();
    await patch(`/admin/shipping/carriers/${created.id}`, { name: "Renamed" });
    await expectAuditRow("shipping.update", "carrier");
  });

  it("S9 refuses a guest, a capability-less admin and a customer, changing nothing", async () => {
    const created = await makeCarrier();
    await expectGuarded("PATCH", `/admin/shipping/carriers/${created.id}`, { name: "Hijacked" });
    await expectPersisted("shippingCarrier", { id: created.id }, { name: "Poste Italiane" });
  });
});

// ---------------------------------------------------------------------------
describe("DELETE /admin/shipping/carriers/{id} — uninstalling without erasing history", () => {
  it("S1 deletes and answers 204 with an empty body", async () => {
    const created = await makeCarrier();

    const res = await del(`/admin/shipping/carriers/${created.id}`);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expectGone("shippingCarrier", { id: created.id });
  });

  // S2 — a deleted carrier leaves its shipments intact (`carrierId` null, `carrierKey` kept):
  // covered by `test/integration/shipping-carriers.test.ts` ("AC9 — deleting a carrier leaves its
  // shipments intact and readable"). The controller is a pass-through, so asserting it again through
  // the route would be two tests of one rule.

  it("S3 answers 404 for a fabricated id and for a second delete", async () => {
    expectError(await del("/admin/shipping/carriers/not-a-real-id"), 404, "NOT_FOUND");

    const created = await makeCarrier();
    expect((await del(`/admin/shipping/carriers/${created.id}`)).statusCode).toBe(204);
    // No tombstone on this model, so the second delete is a refusal rather than a no-op.
    expectError(await del(`/admin/shipping/carriers/${created.id}`), 404, "NOT_FOUND");
  });

  it("S4 🔴 EIGHT concurrent deletes: one 204 and seven 404s, never a 500 (#842)", async () => {
    // Was `it.skip`. `deleteCarrierAdmin` was find-then-delete with nothing
    // between them, so the loser's P2025 escaped unhandled; it is one
    // conditional statement now. Eight rather than two, so the interleaving is
    // the normal case and not the lucky one.
    const created = await makeCarrier();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => del(`/admin/shipping/carriers/${created.id}`)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(1);
    expect(codes.filter((c) => c === 404)).toHaveLength(7);
  });

  it("S5 the repository ANSWERS on a vanished row rather than rejecting (#842)", async () => {
    const created = await makeCarrier();
    expect((await del(`/admin/shipping/carriers/${created.id}`)).statusCode).toBe(204);

    // The deterministic sibling of S4, inverted. It asserted the raw P2025 that
    // escaped as a 500; a conditional delete has nothing to throw.
    expect(await deleteCarrier(created.id)).toBe(false);
  });

  it("S6 writes one audit row naming the resource", async () => {
    const created = await makeCarrier();
    await del(`/admin/shipping/carriers/${created.id}`);
    await expectAuditRow("shipping.delete", "carrier");
  });

  it("S7 refuses a guest, a capability-less admin and a customer, deleting nothing", async () => {
    const created = await makeCarrier();
    await expectGuarded("DELETE", `/admin/shipping/carriers/${created.id}`);
    await expectPersisted("shippingCarrier", { id: created.id }, { key: created.key });
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/shipping/methods — the shipping options the shop offers", () => {
  it("S1 lists methods ordered by sortOrder then title, with every behaviour flag", async () => {
    await makeMethod({ title: "Zeta", sortOrder: 1 });
    await makeMethod({ title: "Alpha", sortOrder: 1 });
    await makeMethod({
      title: "Pickup",
      sortOrder: 0,
      requiresAddress: false,
      requiresPickupLocation: true,
      producesShipment: false,
      chargesRate: false,
    });

    const res = await get("/admin/shipping/methods");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.methods.map((m: { title: string }) => m.title)).toEqual([
      "Pickup",
      "Alpha",
      "Zeta",
    ]);
    // These five are what the storefront branches on since T29.21 stopped branching on
    // `deliveryType`, so all five are asserted rather than two spot-checked.
    expect(body.methods[0]).toMatchObject({
      requiresAddress: false,
      requiresPickupLocation: true,
      requiresSlot: false,
      producesShipment: false,
      chargesRate: false,
    });
    expect(body).toMatchObject({ total: 3, page: 1, pageSize: 20 });
  });

  it("S2 returns an empty list rather than an error when nothing is configured", async () => {
    const res = await get("/admin/shipping/methods");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ methods: [], total: 0 });
  });

  it("S3 sorts by the allow-list and refuses anything outside it", async () => {
    await makeMethod({ title: "Beta" });
    await makeMethod({ title: "Alpha" });

    const desc = await get("/admin/shipping/methods?sort=-title");
    expect(desc.json().methods.map((m: { title: string }) => m.title)).toEqual(["Beta", "Alpha"]);
    expect((await get("/admin/shipping/methods?sort=createdAt")).statusCode).toBe(200);
    expectValidationError(await get("/admin/shipping/methods?sort=rules"), "sort");
  });

  it("S4 🔴 a method stored with an unresolvable tax class SAYS so; the other two still do not (#904, #911)", async () => {
    // Written straight to the row, because the write door refuses this now
    // (#904 S6) — which is exactly the population §6.5 is about: the methods a
    // shop stored BEFORE the check existed.
    const method = await makeMethod();
    await prisma.shippingMethod.update({
      where: { id: method.id },
      // 🔴 All THREE written straight to the row now. The two references used
      // to go in through the API because nothing checked them — #911 closed
      // that door, so this fixture has to reach past it exactly as it already
      // did for the tax class. Which is the population §6.5 and §6.9 are both
      // about: the rows a shop stored before the checks existed.
      data: {
        taxClassKey: "class-that-never-existed",
        formId: "form-that-never-existed",
        mediaAssetId: "asset-that-never-existed",
      },
    });

    const res = await get("/admin/shipping/methods");
    const listed = res.json().methods[0];
    // 🔴 The list is where an operator would look for the problem, and is where
    // it used to be invisible: the only signal reaching anybody was a fee taxed
    // under the wrong class. The key is still shown — an operator reconciling a
    // method needs to see the wrong value in order to correct it — and the row
    // now says it does not resolve.
    expect(listed).toMatchObject({
      id: method.id,
      taxClassKey: "class-that-never-existed",
      taxClassResolved: false,
    });

    // 🔴 This used to assert the OPPOSITE — that #911's two references were
    // still silent, with `not.toHaveProperty`. They are reported now, on the
    // same list and in the same shape (§6.9), and the pin had to be rewritten
    // rather than un-skipped: a guard whose own scenario asserts its absence is
    // a guard that goes green by not existing.
    expect(listed).toMatchObject({
      formId: "form-that-never-existed",
      mediaAssetId: "asset-that-never-existed",
      formResolved: false,
      mediaAssetResolved: false,
    });
  });

  it("S4b a method whose class resolves, and one with no class at all, both read as resolved (#904)", async () => {
    // The control, and it carries a product decision: no key is not a broken
    // key. A method with `taxClassKey: null` falls back to the order's default
    // by design, so reporting it as unresolved would be a false alarm on every
    // shop that never pinned one.
    const pinned = await makeMethod({ taxClassKey: "reduced" });
    const unpinned = await makeMethod({ taxClassKey: null });

    const rows = (await get("/admin/shipping/methods")).json().methods as {
      id: string;
      taxClassResolved: boolean;
    }[];
    expect(rows.find((m) => m.id === pinned.id)!.taxClassResolved).toBe(true);
    expect(rows.find((m) => m.id === unpinned.id)!.taxClassResolved).toBe(true);
  });

  it("S5 pages, and refuses a page size outside 1..100", async () => {
    await makeMethod();
    await makeMethod();

    const page2 = await get("/admin/shipping/methods?pageSize=1&page=2");
    expect(page2.json().methods).toHaveLength(1);
    expect(page2.json()).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expectValidationError(await get("/admin/shipping/methods?pageSize=0"), "pageSize");
    expectValidationError(await get("/admin/shipping/methods?pageSize=101"), "pageSize");
  });

  it("S6 refuses a guest, a capability-less admin and a customer", async () => {
    await expectGuarded("GET", "/admin/shipping/methods");
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/shipping/methods — declaring a way to deliver", () => {
  it("S1 creates a fully specified method and persists every field", async () => {
    const key = `m${unique()}`;
    const res = await post("/admin/shipping/methods", {
      key,
      title: "Express",
      courier: "DHL",
      description: "Next day",
      deliveryType: "HOME_DELIVERY",
      requiresSlot: true,
      chargesRate: false,
      maxOffers: 3,
      sortOrder: -2,
    });

    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "shippingMethod",
      { key },
      {
        title: "Express",
        courier: "DHL",
        description: "Next day",
        requiresSlot: true,
        chargesRate: false,
        maxOffers: 3,
        sortOrder: -2,
      },
    );
  });

  it("S2 gives a bare create the documented defaults", async () => {
    const key = `m${unique()}`;
    const res = await post("/admin/shipping/methods", { key, title: "Bare" });

    expect(res.statusCode).toBe(201);
    // A plain home delivery. Every one of these is read on the storefront, so a drifted default
    // would change every future method silently.
    await expectPersisted(
      "shippingMethod",
      { key },
      {
        deliveryType: "HOME_DELIVERY",
        requiresAddress: true,
        requiresPickupLocation: false,
        requiresSlot: false,
        producesShipment: true,
        chargesRate: true,
        enabled: true,
        rules: [],
      },
    );
  });

  it("S3 refuses malformed bodies with 400, naming the field", async () => {
    expectValidationError(await post("/admin/shipping/methods", { title: "No key" }), "key");
    expectValidationError(
      await post("/admin/shipping/methods", { key: "Bad Key", title: "t" }),
      "key",
    );
    expectValidationError(
      await post("/admin/shipping/methods", { key: `m${unique()}`, title: "x".repeat(121) }),
      "title",
    );
    expectValidationError(
      await post("/admin/shipping/methods", { key: `m${unique()}`, title: "t", maxOffers: 0 }),
      "maxOffers",
    );
    expectValidationError(
      await post("/admin/shipping/methods", { key: `m${unique()}`, title: "t", maxOffers: 51 }),
      "maxOffers",
    );
    await expectRowCount("shippingMethod", {}, 0);
  });

  it("S4 refuses an invalid rule with 422, naming the offending index", async () => {
    const unknownType = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "R",
      rules: [{ type: "no_such_rule", config: {} }],
    });
    const envelope = expectError(unknownType, 422, "VALIDATION_FAILED");
    // The index is the point: a method can carry several rules and "rules are invalid" would not
    // tell the panel which row to mark.
    expect(String(envelope.details?.fields?.rules)).toContain("rules[0]");
    // 🔴 #96: and as a key with its values, for a panel in another language.
    expect(unknownType.json().error.details).toMatchObject({
      fieldKeys: { rules: "shipping.rule_type_unknown" },
      fieldParams: { rules: { index: 0, type: "no_such_rule" } },
    });

    const wrongShape = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "R",
      rules: [{ nope: 1 }],
    });
    expectError(wrongShape, 422, "VALIDATION_FAILED");
    await expectRowCount("shippingMethod", {}, 0);
  });

  it("S5 refuses a duplicate key with 409, and writes exactly one row", async () => {
    const key = `m${unique()}`;
    expect((await post("/admin/shipping/methods", { key, title: "First" })).statusCode).toBe(201);

    expectError(await post("/admin/shipping/methods", { key, title: "Second" }), 409, "CONFLICT");
    await expectRowCount("shippingMethod", { key }, 1);
    await expectPersisted("shippingMethod", { key }, { title: "First" });
  });

  it("S6 🔴 an unknown taxClassKey is refused, naming the field (#904)", async () => {
    // issue #904
    // Was accepted, and the fee was then charged under whatever class
    // `componentsFor` fell back to — measured at 300 vs 660 vs 0 minor units on
    // the same order. A mistyped key was indistinguishable from an OMITTED one,
    // and an omitted one is a documented choice.
    //
    // 🔴 The shop HAS tax classes here (the `beforeEach` creates `standard` and
    // `reduced`). Without that, "unknown" would be satisfied by a shop that has
    // none, and the scenario would pass against a check that refuses every key.
    expect(await prisma.taxClass.count()).toBeGreaterThan(0);

    const res = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "T",
      taxClassKey: "no-such-class",
    });
    // 422 rather than 400: the body is schema-valid and the VALUE is wrong,
    // which is the same distinction the tax-rate writer one subsystem over makes.
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.details.fields.taxClassKey).toBeTruthy();
    await expectRowCount("shippingMethod", { title: "T" }, 0);
  });

  it("S6b a KNOWN taxClassKey is accepted and stored unchanged (#904)", async () => {
    // The control. Without it S6 is satisfied by a check that refuses every key,
    // which is the shape that turns a misconfiguration into an outage.
    const key = `m${unique()}`;
    const res = await post("/admin/shipping/methods", {
      key,
      title: "Known",
      taxClassKey: "reduced",
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    await expectPersisted("shippingMethod", { key }, { taxClassKey: "reduced" });
  });

  it("S6d 🔴 the write's own answer carries the flag, so one method has one shape (#904)", async () => {
    // The three method surfaces answer with the same object. A client should not
    // have to know which door a method came through to know whether its tax
    // class resolves — and the create's answer can only ever say `true`, which
    // is why the UPDATE is the one that has to be computed rather than assumed.
    const created = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "Shaped",
      taxClassKey: "reduced",
    });
    expect(created.json().method.taxClassResolved).toBe(true);

    // An update that does not MENTION the key leaves an unresolvable stored one
    // where it was, so the flag is about the row and not about this request.
    const id = created.json().method.id as string;
    await prisma.shippingMethod.update({
      where: { id },
      data: { taxClassKey: "class-that-never-existed" },
    });
    const patched = await patch(`/admin/shipping/methods/${id}`, { title: "Renamed" });
    expect([patched.statusCode, patched.body]).toEqual([200, patched.body]);
    expect(patched.json().method.taxClassResolved).toBe(false);
  });

  it("S6c an OMITTED taxClassKey keeps its documented meaning (#904)", async () => {
    // Null is not a key and is not checked: it is the fallback to the order's
    // default, which is a choice rather than an omission. Validating it would
    // turn that choice into an error.
    const key = `m${unique()}`;
    const res = await post("/admin/shipping/methods", { key, title: "Default", taxClassKey: null });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    await expectPersisted("shippingMethod", { key }, { taxClassKey: null });
  });

  it("S7 422 — an unknown formId is refused, naming the field (#911)", async () => {
    // `resolveDeliverySelection` used to treat an unresolvable form as "no
    // questions", so a required checkout field was silently dropped from every
    // order. The write door is the first of the two halves; the checkout
    // refusal is the other, in the delivery-window integration suite.
    const res = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "F",
      formId: "no-such-form",
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("formId");
    await expectRowCount("shippingMethod", { title: "F" }, 0);
  });

  it("S8 422 — an unknown mediaAssetId is refused, and BOTH bad references are named at once (#911)", async () => {
    // The third instance of the same shape, and the least harmful — a broken
    // image rather than a dropped requirement. Both fields are reported in one
    // answer: an operator fixing one should not have to submit again to be told
    // about the other.
    const res = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "M",
      mediaAssetId: "no-such-asset",
      formId: "no-such-form",
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {}).sort()).toEqual(["formId", "mediaAssetId"]);
  });

  it("S8b 201 — a real form and a real asset are accepted, and the answer says they resolve (#911)", async () => {
    // The control. A guard that refused every reference would satisfy S7 and S8
    // and make the feature unusable, and the flags would be `false` on a method
    // that is perfectly configured.
    const form = await prisma.form.create({
      data: { slug: `f-${unique()}`, title: "Delivery questions" },
    });
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: `media/${unique()}.png`,
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "x.png",
        checksum: `sum-${unique()}`,
      },
    });
    const res = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "Configured",
      formId: form.id,
      mediaAssetId: asset.id,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json().method).toMatchObject({ formResolved: true, mediaAssetResolved: true });
  });

  it("S8b 422 — a form belonging to a COMPANY is refused, like one that does not exist (#1093)", async () => {
    // 🔴 `Form` and `Asset` carry `organizationId`; a shipping method does not.
    // Shipping is instance-wide here by decision — the reclassification that
    // deleted seventeen offenders from the org-scope sweep — so #911's
    // existence check read both references unscoped, and the reference crossed
    // the boundary by construction: an operator could attach another company's
    // form to a method the whole instance offers, and `formResolved` said it
    // resolved.
    //
    // A reference may not point from a wider scope into a narrower one. The two
    // rejected alternatives are named on `instance-references.ts`.
    const other = await prisma.organization.create({
      data: { key: `co-${unique()}`, name: "Another company" },
    });
    const theirForm = await prisma.form.create({
      data: { slug: `f-${unique()}`, title: "Their questions", organizationId: other.id },
    });
    const theirAsset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: `media/${unique()}.png`,
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "x.png",
        checksum: `sum-${unique()}`,
        organizationId: other.id,
      },
    });

    const res = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "Borrowed",
      formId: theirForm.id,
      mediaAssetId: theirAsset.id,
    });

    // The SAME refusal a dangling id gets, deliberately: the message says the
    // instance cannot use it, which is true either way and confirms nothing
    // about whether the id exists somewhere else.
    expectFieldValidationError(res, "formId");
    const envelope = res.json().error;
    expect(Object.keys(envelope.details?.fields ?? {}).sort()).toEqual(["formId", "mediaAssetId"]);
    expect(await prisma.shippingMethod.count({ where: { title: "Borrowed" } })).toBe(0);
  });

  it("S8c — a method already pointing across reads as UNRESOLVED, not as fine (#1093)", async () => {
    // The write refuses new ones; this is the row that is already there — an
    // instance that ran the old code, or a column written by hand. It must
    // behave exactly like the dangling reference #911 taught this surface to
    // report, because from the instance's side that is what it is: a form it
    // may not read.
    const other = await prisma.organization.create({
      data: { key: `co-${unique()}`, name: "Another company" },
    });
    const theirForm = await prisma.form.create({
      data: { slug: `f-${unique()}`, title: "Their questions", organizationId: other.id },
    });
    const created = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "Legacy",
    });
    const methodId = created.json().method.id as string;
    await prisma.shippingMethod.update({
      where: { id: methodId },
      data: { formId: theirForm.id },
    });

    const list = await get("/admin/shipping/methods");
    const row = (list.json().methods as { id: string; formResolved: boolean }[]).find(
      (m) => m.id === methodId,
    );
    expect(row?.formResolved).toBe(false);

    // …and the WRITE's own answer agrees. Two readers, one predicate, and they
    // are different code: the list resolves once per distinct id for the whole
    // page, `referencesResolvedFor` resolves one behind a write. An unrelated
    // edit is used deliberately — a PATCH that does not touch `formId` must not
    // be refused for a reference it did not write, and must still report it.
    const patched = await patch(`/admin/shipping/methods/${methodId}`, {
      title: "Legacy, renamed",
    });
    expect(patched.statusCode, patched.body.slice(0, 200)).toBe(200);
    expect(patched.json().method).toMatchObject({ formId: theirForm.id, formResolved: false });
  });

  it("S8d — the instance's OWN form is still accepted (#1093)", async () => {
    // The control for the control. Every row on a single-organisation instance
    // defaults to `org_root`, so this narrowing must be invisible there — a
    // guard that refused the instance's own forms would pass S8b and break
    // every shop that has one.
    const ourForm = await prisma.form.create({
      data: { slug: `f-${unique()}`, title: "Our questions", organizationId: "org_root" },
    });

    const res = await post("/admin/shipping/methods", {
      key: `m${unique()}`,
      title: "Ours",
      formId: ourForm.id,
    });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json().method).toMatchObject({ formResolved: true });
  });

  it("S9 declares the 409 and the 422 it really returns, in the shared envelope (#914)", async () => {
    // 🔴 This scenario used to assert the OPPOSITE — that neither status was
    // declared — with a note saying to delete it when #914 was fixed. Rewritten
    // rather than deleted: a scenario that asserts a defect goes green by the
    // fix not existing, and the thing worth keeping is the pair. The statuses
    // are proved behaviourally by S7/S8 (422) and by the key-collision scenario
    // (409); this is the half that says the DOCUMENT agrees with them.
    const spec = (
      app as unknown as {
        swagger: () => {
          paths: Record<
            string,
            Record<string, { responses: Record<string, { content?: Record<string, unknown> }> }>
          >;
        };
      }
    ).swagger();
    for (const operation of [
      spec.paths["/admin/shipping/methods"]!.post!,
      spec.paths["/admin/shipping/methods/{id}"]!.patch!,
    ]) {
      const declared = Object.keys(operation.responses);
      expect(declared).toEqual(expect.arrayContaining(["400", "409", "422"]));
      // And in the shared envelope, not a locally re-declared shape — a copy
      // silently drops every `details` key it does not name, which is the one
      // thing the 422 here exists to carry.
      for (const code of ["409", "422"]) {
        const schema = (
          operation.responses[code]!.content?.["application/json"] as
            { schema?: { $ref?: string } } | undefined
        )?.schema;
        expect(schema?.$ref, `${code} must use ErrorResponse`).toContain("ErrorResponse");
      }
    }
  });

  it("S10 writes one audit row naming the resource", async () => {
    await makeMethod();
    await expectAuditRow("shipping.create", "method");
  });

  it("S11 refuses a guest, a capability-less admin and a customer, writing nothing", async () => {
    await expectGuarded("POST", "/admin/shipping/methods", { key: `m${unique()}`, title: "N" });
    await expectRowCount("shippingMethod", {}, 0);
  });
});

// ---------------------------------------------------------------------------
describe("PATCH /admin/shipping/methods/{id} — retiring an option without rewriting history", () => {
  it("S1 changes only what it is given", async () => {
    const method = await makeMethod({
      courier: "DHL",
      description: "Next day",
      requiresSlot: true,
      maxOffers: 3,
      sortOrder: 4,
    });

    const res = await patch(`/admin/shipping/methods/${method.id}`, { title: "Renamed" });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "shippingMethod",
      { id: method.id },
      {
        title: "Renamed",
        key: method.key,
        courier: "DHL",
        description: "Next day",
        requiresSlot: true,
        maxOffers: 3,
        sortOrder: 4,
      },
    );
  });

  it("🔴 S1b an unknown taxClassKey is refused here too, and the stored one is untouched (#904)", async () => {
    // Both write doors, because a validation on the create alone is a door an
    // operator walks around by saving once and editing afterwards.
    const method = await makeMethod({ taxClassKey: "reduced" });

    const res = await patch(`/admin/shipping/methods/${method.id}`, {
      taxClassKey: "no-such-class",
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.details.fields.taxClassKey).toBeTruthy();
    await expectPersisted("shippingMethod", { id: method.id }, { taxClassKey: "reduced" });
  });

  it("S1c a known key and an omitted one are both accepted here (#904)", async () => {
    // The two controls that keep S1b from being satisfied by a door that refuses
    // every write. `null` is the documented fallback and must stay writable —
    // clearing a tax class is how an operator goes back to the order's default.
    const method = await makeMethod({ taxClassKey: "reduced" });

    const known = await patch(`/admin/shipping/methods/${method.id}`, { taxClassKey: "standard" });
    expect([known.statusCode, known.body]).toEqual([200, known.body]);
    await expectPersisted("shippingMethod", { id: method.id }, { taxClassKey: "standard" });

    const cleared = await patch(`/admin/shipping/methods/${method.id}`, { taxClassKey: null });
    expect([cleared.statusCode, cleared.body]).toEqual([200, cleared.body]);
    await expectPersisted("shippingMethod", { id: method.id }, { taxClassKey: null });
  });

  it("S2 treats null as clear and absence as keep, on all four nullable columns", async () => {
    // The form is REAL, because #911 refuses a reference that names nothing —
    // and this scenario is about the null-clears-it convention, not about the
    // reference check. A fixture that carried a fake id would fail here for a
    // reason this row is not measuring.
    const form = await prisma.form.create({
      data: { slug: `f-${unique()}`, title: "Some form" },
    });
    const method = await makeMethod({
      courier: "DHL",
      description: "Next day",
      taxClassKey: "reduced",
      maxOffers: 3,
      formId: form.id,
    });

    const res = await patch(`/admin/shipping/methods/${method.id}`, {
      courier: null,
      taxClassKey: null,
      maxOffers: null,
      formId: null,
    });
    expect(res.statusCode).toBe(200);
    // One JSON-patch convention across six nullable columns; the risk is that one of them is
    // wired differently from the others, which is why they are asserted in a single write.
    await expectPersisted(
      "shippingMethod",
      { id: method.id },
      {
        courier: null,
        taxClassKey: null,
        maxOffers: null,
        formId: null,
        description: "Next day", // not mentioned, so preserved
      },
    );
  });

  it("S3 replaces the rules array wholesale, and preserves it when omitted", async () => {
    const method = await makeMethod({
      rules: [
        { type: "free_over_threshold", config: { thresholdMinor: 5000 } },
        { type: "flat", config: { amountMinor: 500 } },
      ],
    });

    const replaced = await patch(`/admin/shipping/methods/${method.id}`, {
      rules: [{ type: "flat", config: { amountMinor: 900 } }],
    });
    expect(replaced.statusCode).toBe(200);
    // No per-rule addressing — the right call for an ordered list, but it means a client that
    // wants to change one rule must read, edit and write the whole array back.
    expect(replaced.json().method.rules).toHaveLength(1);

    await patch(`/admin/shipping/methods/${method.id}`, { title: "Untouched rules" });
    const row = await prisma.shippingMethod.findUniqueOrThrow({ where: { id: method.id } });
    expect(row.rules).toHaveLength(1);
  });

  it("S4 refuses an invalid rule with 422, leaving the stored rules alone", async () => {
    const method = await makeMethod({ rules: [{ type: "flat", config: { amountMinor: 500 } }] });

    const res = await patch(`/admin/shipping/methods/${method.id}`, {
      rules: [{ type: "no_such_rule", config: {} }],
    });
    expectError(res, 422, "VALIDATION_FAILED");
    const row = await prisma.shippingMethod.findUniqueOrThrow({ where: { id: method.id } });
    expect(row.rules).toEqual([{ type: "flat", config: { amountMinor: 500 } }]);
  });

  it("S5 renames to a free key, and refuses a taken one with 409", async () => {
    const first = await makeMethod();
    const second = await makeMethod();

    const freeKey = `m${unique()}`;
    expect((await patch(`/admin/shipping/methods/${second.id}`, { key: freeKey })).statusCode).toBe(
      200,
    );
    await expectPersisted("shippingMethod", { id: second.id }, { key: freeKey });

    expectError(
      await patch(`/admin/shipping/methods/${second.id}`, { key: first.key }),
      409,
      "CONFLICT",
    );
    await expectPersisted("shippingMethod", { id: second.id }, { key: freeKey });
  });

  it("S6 422 — pointing a live method at a missing form is refused (#911)", async () => {
    // The case that exists only on update: a working method, already asking a
    // required question, repointed at a form that does not exist — and it used
    // to stop asking silently.
    const method = await makeMethod();
    const envelope = expectError(
      await patch(`/admin/shipping/methods/${method.id}`, { formId: "no-such-form" }),
      422,
      "VALIDATION_FAILED",
    );
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("formId");
    await expectPersisted("shippingMethod", { id: method.id }, { formId: null });
  });

  it("S6b 200 — an edit that does not MENTION the form still reports the stored one (#911, §6.9)", async () => {
    // The flag is about the ROW, not the request. A method whose form was
    // deleted afterwards must stay editable — the operator has to be able to
    // repoint it — and the answer has to keep saying the reference is broken.
    const form = await prisma.form.create({
      data: { slug: `f-${unique()}`, title: "Doomed" },
    });
    const method = await makeMethod({ formId: form.id });
    await prisma.form.delete({ where: { id: form.id } });

    const res = await patch(`/admin/shipping/methods/${method.id}`, { title: "Renamed" });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().method).toMatchObject({ title: "Renamed", formResolved: false });
  });

  it("S7 answers 404 for a missing id, but 400 when the body is schema-invalid too", async () => {
    expectError(
      await patch("/admin/shipping/methods/not-a-real-id", { title: "X" }),
      404,
      "NOT_FOUND",
    );
    // Fastify judges the body before the handler looks the id up, so the id is never read.
    expectValidationError(
      await patch("/admin/shipping/methods/not-a-real-id", { title: 123 }),
      "title",
    );
  });

  it("S8 🔴 disabling removes it from the public offers and leaves a placed order alone", async () => {
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    const method = await makeMethod({ title: "Standard", courier: "DHL" });
    const zone = await prisma.shippingZone.create({
      data: { name: "Italy", countryCodes: ["IT"] },
    });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 500 },
    });

    // An order placed while the method is live. It snapshots the title and courier as plain
    // strings — `Order` has no relation to `ShippingMethod` at all.
    const order = await prisma.order.create({
      data: {
        orderNumber: `ORD-${unique()}`,
        email: "buyer@example.com",
        subtotalCents: 1000,
        discountCents: 0,
        shippingCents: 500,
        totalCents: 1500,
        netCents: 1500,
        vatCents: 0,
        shippingMethodTitle: "Standard",
        shippingCourier: "DHL",
        shippingMethodId: method.id,
      },
    });

    const before = await get("/shipping/offers?country=IT", GUEST);
    expect(before.statusCode).toBe(200);
    expect(
      before.json().offers.some((o: { title: string }) => o.title === "Standard"),
      "the fixture must be offered before it is disabled, or the assertion below proves nothing",
    ).toBe(true);

    expect(
      (await patch(`/admin/shipping/methods/${method.id}`, { enabled: false })).statusCode,
    ).toBe(200);

    const after = await get("/shipping/offers?country=IT", GUEST);
    expect(after.json().offers.some((o: { title: string }) => o.title === "Standard")).toBe(false);
    // The second half of AC3. Immune by construction today — which is exactly the kind of property
    // a later `include` would quietly break, so it is asserted rather than assumed.
    await expectPersisted(
      "order",
      { id: order.id },
      { shippingMethodTitle: "Standard", shippingCourier: "DHL" },
    );
  });

  it("S9 audits an update, and refuses a guest, a capability-less admin and a customer", async () => {
    const method = await makeMethod();
    await patch(`/admin/shipping/methods/${method.id}`, { title: "Renamed" });
    await expectAuditRow("shipping.update", "method");

    await expectGuarded("PATCH", `/admin/shipping/methods/${method.id}`, { title: "Hijacked" });
    await expectPersisted("shippingMethod", { id: method.id }, { title: "Renamed" });
  });
});

// ---------------------------------------------------------------------------
describe("DELETE /admin/shipping/methods/{id} — one 204, four tables", () => {
  it("S1 deletes and answers 204 with an empty body", async () => {
    const method = await makeMethod();

    const res = await del(`/admin/shipping/methods/${method.id}`);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expectGone("shippingMethod", { id: method.id });
  });

  it("S2 🔴 silently cascades to rates, the calendar and every slot", async () => {
    const method = await makeMethod();
    const zone = await prisma.shippingZone.create({ data: { name: "Z", countryCodes: ["IT"] } });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 500 },
    });
    await prisma.shippingWindowConfig.create({
      data: { methodId: method.id, leadDays: 1, maxAdvanceDays: 14, timezone: "Europe/Rome" },
    });
    await prisma.shippingSlot.createMany({
      data: [
        { methodId: method.id, startTime: "09:00", endTime: "12:00", capacity: 5 },
        { methodId: method.id, startTime: "14:00", endTime: "18:00", capacity: 5 },
      ],
    });

    const res = await del(`/admin/shipping/methods/${method.id}`);
    expect(res.statusCode).toBe(204);

    // Measured rather than described. The endpoint is not wrong to cascade — a rate for a method
    // that no longer exists is meaningless — but this is a destructive admin action reachable from
    // one button, and the 204 says nothing about the three other tables it emptied.
    await expectRowCount("shippingRate", { methodId: method.id }, 0);
    await expectRowCount("shippingWindowConfig", { methodId: method.id }, 0);
    await expectRowCount("shippingSlot", { methodId: method.id }, 0);
    // The zone is a peer, not a child, and must survive.
    await expectPersisted("shippingZone", { id: zone.id }, { name: "Z" });
  });

  it("S3 leaves a placed order its snapshotted shipping description", async () => {
    const method = await makeMethod({ title: "Standard", courier: "DHL" });
    const order = await prisma.order.create({
      data: {
        orderNumber: `ORD-${unique()}`,
        email: "buyer@example.com",
        subtotalCents: 1000,
        discountCents: 0,
        shippingCents: 500,
        totalCents: 1500,
        netCents: 1500,
        vatCents: 0,
        shippingMethodTitle: "Standard",
        shippingCourier: "DHL",
      },
    });

    expect((await del(`/admin/shipping/methods/${method.id}`)).statusCode).toBe(204);

    // Same snapshot discipline as `Shipment.carrierKey`, and the opposite of the slot delete,
    // where bookings cascade and the order's `deliverySlotId` is left dangling.
    await expectPersisted(
      "order",
      { id: order.id },
      { shippingMethodTitle: "Standard", shippingCourier: "DHL" },
    );
  });

  it("S4 answers 404 for a fabricated id and for a second delete", async () => {
    expectError(await del("/admin/shipping/methods/not-a-real-id"), 404, "NOT_FOUND");

    const method = await makeMethod();
    expect((await del(`/admin/shipping/methods/${method.id}`)).statusCode).toBe(204);
    expectError(await del(`/admin/shipping/methods/${method.id}`), 404, "NOT_FOUND");
  });

  it("S5 🔴 EIGHT concurrent deletes: one 204 and seven 404s, never a 500 (#842)", async () => {
    // Was `it.skip`, and its comment counted "one of twelve call sites of that
    // shape". Six of them are repaired here and the rest are enumerated by
    // `test/endpoint/_meta/conditional-deletes.test.ts`, so the number is a
    // list now rather than a sentence.
    const method = await makeMethod();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => del(`/admin/shipping/methods/${method.id}`)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(1);
    expect(codes.filter((c) => c === 404)).toHaveLength(7);
  });

  it("S6 the repository ANSWERS on a vanished row rather than rejecting (#842)", async () => {
    const method = await makeMethod();
    expect((await del(`/admin/shipping/methods/${method.id}`)).statusCode).toBe(204);

    // The deterministic sibling of S5, inverted.
    expect(await deleteMethodUnlessBooked(method.id, "2026-01-01")).toBe("missing");
  });

  it("🔴 S9 409 while a delivery is still to come on one of its slots (F-147)", async () => {
    const method = await makeMethod();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: method.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    const { id: orderId } = await prisma.order.create({
      data: {
        orderNumber: "ORD-S9",
        email: "a@x.com",
        organizationId: ROOT_ORGANIZATION_ID,
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
        currency: "EUR",
        consentDocVersion: "1.0",
        consentAcceptedAt: new Date(),
      },
    });
    await prisma.slotBooking.create({
      data: { slotId: slot.id, slotDate: "2999-01-01", orderId },
    });

    expectError(await del(`/admin/shipping/methods/${method.id}`), 409, "CONFLICT");
    expect(await prisma.slotBooking.count({ where: { orderId } })).toBe(1);
    expect(await prisma.shippingMethod.count({ where: { id: method.id } })).toBe(1);
  });

  it("S7 writes one audit row naming the resource", async () => {
    const method = await makeMethod();
    await del(`/admin/shipping/methods/${method.id}`);
    await expectAuditRow("shipping.delete", "method");
  });

  it("S8 refuses a guest, a capability-less admin and a customer, deleting nothing", async () => {
    const method = await makeMethod();
    await expectGuarded("DELETE", `/admin/shipping/methods/${method.id}`);
    await expectPersisted("shippingMethod", { id: method.id }, { key: method.key });
  });
});
