import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";

/**
 * The membership plan catalogue at the wire (M48 T48.1a, T30.120).
 *
 * ## What was already proved, and where
 *
 * `test/integration/membership-plans.test.ts` drives all eight acceptance
 * criteria against the SERVICES — the three volume models and the columns each
 * forbids, the database's own check constraint, the integer allowance, the
 * closed entitlement set, the absence of a price column, the invite-only split
 * and the category that cannot be deleted. It contains no `app.inject` at all.
 *
 * ## So nothing had ever serialised one of these responses, and four of them
 * could not
 *
 * 🔴 **#1042, repaired in W7.9.** `POST /`, `PATCH /{id}`, `GET /{id}` and
 * `POST /categories` declared the bare entity as their response schema while
 * their controllers send an envelope, so every success was a 500 — and the two
 * creates and the patch had already written by the time it happened. The list
 * endpoints declare their envelopes and always worked, which is the contrast
 * that proved the diagnosis. `planEnvelopeSchema` and
 * `planCategoryEnvelopeSchema` are the missing piece; the entity schema is
 * untouched, because the lists use it in the position it fits.
 *
 * Every write scenario below still asserts the PERSISTED plan, read back
 * through `GET /admin/membership-plans/`, as well as the response body. The
 * round-trip is what the contract asks for and it held throughout the defect;
 * keeping it is what makes the four repaired scenarios assert two independent
 * things rather than one thing twice.
 *
 * The one test that reached these routes before —
 * `test/integration/permission-gate-reachability.test.ts` — asserts its passing
 * side as "not 403", deliberately, and a 500 is not 403. That is the second
 * critical defect that weakening has hidden on the two route files it covers;
 * the first is #1028. **The general repair is
 * `src/plugins/responseShapeProbe.plugin.ts`**: under `RESPONSE_SHAPE_PROBE=1`
 * every 2xx payload is checked against its own route's declared `required` list
 * before serialisation, so the next one of these fails the test that provoked
 * it rather than waiting for an operator.
 *
 * The two DELETEs still answer `{}` where the service returns
 * `{ deleted: true }` — the same root cause, quieter, and one decision rather
 * than a defect: what a DELETE answers is settled once, in W7.12 (#895).
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser, capabilitiesOfSystemRole, roleGranting } =
  await import("../../helpers/actors.js");
const { ENTITLEMENTS } = await import("../../../src/services/membership/entitlement-registry.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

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

const BASE = "/admin/membership-plans";
const NEVER_ISSUED = "clnever00000000000000000";
const GARBAGE = "access_token=not-a-real-token";

let sequence = 0;
const next = () => (sequence += 1);

/** The operator who configures what is sold. */
const operatorActor = () => asAdmin(app, ["settings:manage"]);

/**
 * An operator who may run the content side and not the shop's configuration.
 *
 * A seeded role rather than a minted one, so the 403 says something about the
 * separation the catalogue draws rather than about an actor holding nothing.
 */
const editorActor = () => asAdmin(app, ["content:manage"]);

function request(
  cookie: string | undefined,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload === undefined ? {} : { payload }),
  });
}

async function makeCategory(key = `cat-${next()}`, organizationId = ROOT_ORGANIZATION_ID) {
  return prisma.membershipPlanCategory.create({
    data: { organizationId, key, name: `Category ${key}` },
  });
}

interface PlanSeed {
  key?: string;
  categoryId: string;
  organizationId?: string;
  volumeType?: "TIME" | "QUOTA" | "BOTH";
  visibility?: "PUBLIC" | "INVITE_ONLY";
  active?: boolean;
  entitlements?: string[];
}

async function makePlan(seed: PlanSeed) {
  const volumeType = seed.volumeType ?? "TIME";
  return prisma.membershipPlan.create({
    data: {
      organizationId: seed.organizationId ?? ROOT_ORGANIZATION_ID,
      key: seed.key ?? `plan-${next()}`,
      name: "A plan",
      categoryId: seed.categoryId,
      volumeType,
      ...(volumeType === "QUOTA"
        ? { quotaAmount: 10, quotaUnit: "downloads" }
        : volumeType === "BOTH"
          ? { termUnit: "MONTH" as const, termCount: 1, quotaAmount: 10, quotaUnit: "downloads" }
          : { termUnit: "MONTH" as const, termCount: 12 }),
      ...(seed.visibility ? { visibility: seed.visibility } : {}),
      ...(seed.active !== undefined ? { active: seed.active } : {}),
      ...(seed.entitlements ? { entitlements: seed.entitlements } : {}),
    },
  });
}

/** A second organisation, with a category and a plan of its own. */
async function elsewhere() {
  const organization = await prisma.organization.create({
    data: { key: `beta-${next()}`, name: "Beta" },
  });
  const category = await makeCategory(`beta-cat-${next()}`, organization.id);
  const plan = await makePlan({ categoryId: category.id, organizationId: organization.id });
  return { organization, category, plan };
}

/** The whole catalogue as the list endpoint serves it — the working read path. */
async function plansByKey(cookie: string) {
  const res = await request(cookie, "GET", `${BASE}/?pageSize=100`);
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  return new Map(
    (res.json().plans as Record<string, unknown>[]).map((plan) => [plan.key as string, plan]),
  );
}

/** A valid create body, with whatever the scenario needs on top. */
function planBody(categoryId: string, overrides: Record<string, unknown> = {}) {
  return {
    key: `plan-${next()}`,
    name: "A plan",
    categoryId,
    volumeType: "TIME",
    termUnit: "MONTH",
    termCount: 12,
    ...overrides,
  };
}

describe("GET /admin/membership-plans/ — the catalogue an operator offers", () => {
  it("serves the catalogue by key, against a corpus whose insert order is not its key order", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    for (const key of ["middle", "aaa-first", "zzz-last"]) {
      await makePlan({ key, categoryId: category.id });
    }

    const res = await request(operator.cookie, "GET", `${BASE}/`);

    expect(res.statusCode).toBe(200);
    expect((res.json().plans as { key: string }[]).map((plan) => plan.key)).toEqual([
      "aaa-first",
      "middle",
      "zzz-last",
    ]);
  });

  it("🔴 carries each mode's own columns and nulls in the ones its mode forbids", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    await makePlan({ key: "by-time", categoryId: category.id, volumeType: "TIME" });
    await makePlan({ key: "by-quota", categoryId: category.id, volumeType: "QUOTA" });
    await makePlan({ key: "by-both", categoryId: category.id, volumeType: "BOTH" });

    const plans = await plansByKey(operator.cookie);

    // The FORBIDDEN columns as well as the required ones. Asserting only what
    // each mode carries would pass against a row that carried everything, which
    // is the state the mode exists to make unrepresentable.
    expect(plans.get("by-time")).toMatchObject({
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
      quotaAmount: null,
      quotaUnit: null,
    });
    expect(plans.get("by-quota")).toMatchObject({
      volumeType: "QUOTA",
      termUnit: null,
      termCount: null,
      quotaAmount: 10,
      quotaUnit: "downloads",
    });
    expect(plans.get("by-both")).toMatchObject({
      volumeType: "BOTH",
      termUnit: "MONTH",
      termCount: 1,
      quotaAmount: 10,
      quotaUnit: "downloads",
    });
  });

  it("filters by category and by active, and the two subsets are not the same subset", async () => {
    const operator = await operatorActor();
    const one = await makeCategory("one");
    const two = await makeCategory("two");
    await makePlan({ key: "in-one", categoryId: one.id });
    await makePlan({ key: "in-two", categoryId: two.id });
    await makePlan({ key: "withdrawn", categoryId: two.id, active: false });

    const byCategory = await request(operator.cookie, "GET", `${BASE}/?categoryId=${one.id}`);
    const byActive = await request(operator.cookie, "GET", `${BASE}/?active=false`);

    expect((byCategory.json().plans as { key: string }[]).map((p) => p.key)).toEqual(["in-one"]);
    expect((byActive.json().plans as { key: string }[]).map((p) => p.key)).toEqual(["withdrawn"]);
  });

  it("🔴 pages a filtered set whose two pages tile it, with a total describing that set", async () => {
    const operator = await operatorActor();
    const mine = await makeCategory("mine");
    const other = await makeCategory("other");
    const keys = ["a-one", "b-two", "c-three"];
    for (const key of keys) await makePlan({ key, categoryId: mine.id });
    // A fourth plan the filter EXCLUDES, so a total counted over the wrong
    // `where` is a different number rather than accidentally the right one.
    await makePlan({ key: "d-four", categoryId: other.id });

    const url = `${BASE}/?categoryId=${mine.id}&pageSize=2&page=`;
    const first = await request(operator.cookie, "GET", `${url}1`);
    const second = await request(operator.cookie, "GET", `${url}2`);

    const union = [
      ...(first.json().plans as { key: string }[]).map((p) => p.key),
      ...(second.json().plans as { key: string }[]).map((p) => p.key),
    ];
    expect(union.sort()).toEqual([...keys].sort());
    expect(new Set(union).size).toBe(union.length);
    expect(first.json().total).toBe(union.length);
    expect(second.json().total).toBe(first.json().total);
  });

  it("answers an empty result with an empty page, never a 404", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    await makePlan({ categoryId: category.id });

    const res = await request(operator.cookie, "GET", `${BASE}/?active=false`);

    expect(res.statusCode).toBe(200);
    expect(res.json().plans).toEqual([]);
    expect(res.json().total).toBe(0);
  });

  it("refuses a sort outside the allow-list, a page size outside its bounds, and an unknown parameter", async () => {
    const operator = await operatorActor();

    const badSort = await request(operator.cookie, "GET", `${BASE}/?sort=name_desc`);
    expectValidationError(badSort, "sort");
    expect(String(badSort.json().error.details.fields.sort)).toContain("key");
    expectValidationError(await request(operator.cookie, "GET", `${BASE}/?pageSize=0`), "pageSize");
    expectValidationError(await request(operator.cookie, "GET", `${BASE}/?cheap=true`), "cheap");
  });

  it("shows the operator the invite-only and the withdrawn plans alike", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    await makePlan({ key: "on-the-shelf", categoryId: category.id });
    await makePlan({ key: "by-invitation", categoryId: category.id, visibility: "INVITE_ONLY" });
    await makePlan({ key: "withdrawn", categoryId: category.id, active: false });

    const plans = await plansByKey(operator.cookie);

    // The operator's catalogue is what is OFFERED, not what is on the shelf.
    // The customer-facing half of AC6 has no endpoint at all — `listPublicPlans`
    // has no caller in src/ (#1043) — so it cannot be asserted here.
    expect([...plans.keys()].sort()).toEqual(["by-invitation", "on-the-shelf", "withdrawn"]);
    expect(plans.get("by-invitation")).toMatchObject({ visibility: "INVITE_ONLY", active: true });
    expect(plans.get("withdrawn")).toMatchObject({ visibility: "PUBLIC", active: false });
  });

  it("answers 401 with no session and with a token that parses as nothing", async () => {
    expectError(await request(undefined, "GET", `${BASE}/`), 401);
    expectError(await request(GARBAGE, "GET", `${BASE}/`), 401);
  });

  it("🔴 carries no price, currency or discount key anywhere in the serialised body", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    await makePlan({ categoryId: category.id, entitlements: ["content.read"] });

    const res = await request(operator.cookie, "GET", `${BASE}/`);

    // Over the SERIALISED body, because that is where a future "just for
    // display" field would surface. The table-level statement is the
    // integration suite's and is not restated here.
    const body = res.body.toLowerCase();
    for (const forbidden of ["price", "currency", "discount", "amountminor", "cents"]) {
      expect(body, `the plan DTO must carry no ${forbidden}`).not.toContain(forbidden);
    }
    expectNoPii(res.json());
  });

  it("refuses an operator who runs content and not the shop's configuration", async () => {
    const editor = await editorActor();

    const held = capabilitiesOfSystemRole(roleGranting(["content:manage"]));
    expect(held).toContain("content:manage");
    expect(held).not.toContain("settings:manage");

    expectError(await request(editor.cookie, "GET", `${BASE}/`), 403, "FORBIDDEN");
  });

  it("leaves another organisation's plan out of a list that is otherwise not empty", async () => {
    const operator = await operatorActor();
    const mine = await makeCategory();
    await makePlan({ key: "mine", categoryId: mine.id });
    const theirs = await elsewhere();

    const plans = await plansByKey(operator.cookie);

    // Asserted as an omission from a NON-EMPTY list: an empty list would
    // satisfy "theirs is absent" while proving nothing.
    expect([...plans.keys()]).toEqual(["mine"]);
    expect(plans.has(theirs.plan.key)).toBe(false);
  });
});

describe("POST /admin/membership-plans/ — writing a plan", () => {
  /** A catalogue entry of the given kind, for the pricing-product scenarios. */
  async function productEntry(kind: string) {
    const contentType = await prisma.contentType.create({
      data: { key: `ct-${next()}`, name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: contentType.id,
        title: "A product",
        slug: `product-${next()}`,
        status: "PUBLISHED",
        data: { product_kind: kind },
      },
    });
  }

  it("answers 201 with the plan it created, and the second attempt conflicts", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const body = planBody(category.id, { key: "gold" });

    const created = await request(operator.cookie, "POST", `${BASE}/`, body);
    const again = await request(operator.cookie, "POST", `${BASE}/`, body);

    // 🔴 This asserted 500 until W7.9 (#1042), with the 409 beside it: the
    // route declared the bare entity and the controller sent `{ plan }`, so
    // fast-json-stringify raised AFTER the handler returned and the write was
    // already committed. The operator was told it failed and then told the key
    // was taken.
    expect(created.statusCode).toBe(201);
    // On the SERIALISED body, which is the whole of the defect — the handler's
    // return value was always right.
    expect(created.json()).toMatchObject({ plan: { key: "gold", categoryId: category.id } });
    expect(await prisma.membershipPlan.count({ where: { key: "gold" } })).toBe(1);
    // The second attempt still conflicts, and that is the half worth keeping:
    // the repair must not have turned a duplicate into a second row.
    expectError(again, 409, "CONFLICT");
    expect(await prisma.membershipPlan.count({ where: { key: "gold" } })).toBe(1);
  });

  it("expresses a TIME plan, with the allowance columns left null", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { key: "by-time", termUnit: "YEAR", termCount: 1 }),
    );

    // Read back through the list. Written when the create could not serialise
    // (#1042) and kept deliberately: the list is a second, independent reader of
    // the same row, and the create's own body is asserted once, above.
    expect((await plansByKey(operator.cookie)).get("by-time")).toMatchObject({
      volumeType: "TIME",
      termUnit: "YEAR",
      termCount: 1,
      quotaAmount: null,
      quotaUnit: null,
    });
  });

  it("expresses a QUOTA plan, with the term columns left null", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    await request(operator.cookie, "POST", `${BASE}/`, {
      key: "by-quota",
      name: "Ten downloads",
      categoryId: category.id,
      volumeType: "QUOTA",
      quotaAmount: 10,
      quotaUnit: "downloads",
    });

    expect((await plansByKey(operator.cookie)).get("by-quota")).toMatchObject({
      volumeType: "QUOTA",
      termUnit: null,
      termCount: null,
      quotaAmount: 10,
      quotaUnit: "downloads",
    });
  });

  it("expresses a BOTH plan carrying both limits, which is what makes “whichever first” answerable", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    await request(operator.cookie, "POST", `${BASE}/`, {
      key: "by-both",
      name: "A year or ten downloads",
      categoryId: category.id,
      volumeType: "BOTH",
      termUnit: "YEAR",
      termCount: 1,
      quotaAmount: 10,
      quotaUnit: "downloads",
    });

    expect((await plansByKey(operator.cookie)).get("by-both")).toMatchObject({
      volumeType: "BOTH",
      termUnit: "YEAR",
      termCount: 1,
      quotaAmount: 10,
      quotaUnit: "downloads",
    });
  });

  it("🔴 refuses an allowance on a TIME plan and a term on a QUOTA plan, writing neither", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    const quotaOnTime = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { key: "mixed-a", quotaAmount: 5, quotaUnit: "downloads" }),
    );
    const termOnQuota = await request(operator.cookie, "POST", `${BASE}/`, {
      key: "mixed-b",
      name: "Mixed",
      categoryId: category.id,
      volumeType: "QUOTA",
      quotaAmount: 5,
      quotaUnit: "downloads",
      termUnit: "MONTH",
      termCount: 1,
    });

    // Refused rather than ignored. A quota plan carrying a term is a plan whose
    // author believed it would expire, and silently dropping the column is how
    // they find out otherwise from a customer (AC1).
    expectError(quotaOnTime, 422, "VALIDATION_FAILED");
    expect(Object.keys(quotaOnTime.json().error.details.fields)).toContain("quotaAmount");
    expectError(termOnQuota, 422, "VALIDATION_FAILED");
    expect(Object.keys(termOnQuota.json().error.details.fields)).toContain("termUnit");
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("🔴 refuses a fractional allowance and a zero one at the SCHEMA, and a missing unit at the service", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const quota = (extra: Record<string, unknown>) => ({
      key: `q-${next()}`,
      name: "Q",
      categoryId: category.id,
      volumeType: "QUOTA",
      ...extra,
    });

    const fractional = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      quota({ quotaAmount: 1.5, quotaUnit: "downloads" }),
    );
    const zero = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      quota({ quotaAmount: 0, quotaUnit: "downloads" }),
    );
    const unitless = await request(operator.cookie, "POST", `${BASE}/`, quota({ quotaAmount: 10 }));

    // Three refusals from TWO layers, and which layer answers is worth pinning:
    // the service's own `Number.isInteger` and `<= 0` checks are unreachable
    // from this endpoint because the schema refuses first. They still matter for
    // the seed, the import and the fixture — which is what the check constraint
    // and the integration suite cover (AC3).
    expectValidationError(fractional, "quotaAmount");
    expectValidationError(zero, "quotaAmount");
    expectError(unitless, 422, "VALIDATION_FAILED");
    expect(Object.keys(unitless.json().error.details.fields)).toContain("quotaUnit");
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("🔴 refuses an unknown entitlement and NAMES the offenders, keeping the known one out of the message", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    const res = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, {
        entitlements: ["content.read", "teleportation", "free_lunch"],
      }),
    );

    // Somebody who pasted five keys and mistyped one needs to be told which one
    // — so both offenders, and not the key that was fine (AC4).
    expectError(res, 422, "VALIDATION_FAILED");
    const message = String(res.json().error.message);
    expect(message).toContain("teleportation");
    expect(message).toContain("free_lunch");
    expect(message).not.toContain("content.read");
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("stores entitlements de-duplicated and sorted", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, {
        key: "tidied",
        entitlements: ["media.download", "content.read", "media.download"],
      }),
    );

    expect((await plansByKey(operator.cookie)).get("tidied")).toMatchObject({
      entitlements: ["content.read", "media.download"],
    });
  });

  it("refuses a key already in use, leaving the existing plan alone", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const first = await makePlan({ key: "gold", categoryId: category.id });

    const res = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { key: "gold", name: "A different gold" }),
    );

    expectError(res, 409, "CONFLICT");
    const row = await prisma.membershipPlan.findUniqueOrThrow({ where: { id: first.id } });
    expect(row.name).toBe("A plan");
    expect(await prisma.membershipPlan.count()).toBe(1);
  });

  it("🔴 answers another organisation's category exactly as it answers one that never existed", async () => {
    const operator = await operatorActor();
    const theirs = await elsewhere();

    const foreign = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(theirs.category.id),
    );
    const nobodys = await request(operator.cookie, "POST", `${BASE}/`, planBody(NEVER_ISSUED));

    // Never a 403: a plan pointing at another tenant's category would put two
    // organisations' subscriptions under one exclusivity rule, and a refusal
    // that distinguished the two would confirm the category exists (AC8).
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(nobodys.body);
  });

  it("🔴 refuses a price in the body, so the write surface cannot introduce one by accident", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    const res = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { priceCents: 1000 }),
    );

    // A plan's price is its product's price, resolved for the reader by the
    // ordinary machinery. The precedent's parallel payment path began with one
    // number copied onto the subscription (AC5).
    expectValidationError(res, "priceCents");
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("refuses a pricing product that is not a service, and one that does not exist", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const physical = await productEntry("PHYSICAL");

    const wrongKind = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { productEntryId: physical.id }),
    );
    const missing = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { productEntryId: NEVER_ISSUED }),
    );

    // A PHYSICAL product takes a stock reservation and resolves a shipping
    // method at checkout, so pricing a membership with one puts a subscription
    // behind a parcel that never ships.
    expectError(wrongKind, 422, "VALIDATION_FAILED");
    expect(Object.keys(wrongKind.json().error.details.fields)).toContain("productEntryId");
    expectError(missing, 422, "VALIDATION_FAILED");
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("accepts a SERVICE product as the thing that prices the plan", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const service = await productEntry("SERVICE");

    await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { key: "priced", productEntryId: service.id }),
    );

    expect((await plansByKey(operator.cookie)).get("priced")).toMatchObject({
      productEntryId: service.id,
    });
  });

  it("answers 401 with no session and with a garbage token, and writes nothing", async () => {
    const category = await makeCategory();
    const body = planBody(category.id);

    expectError(await request(undefined, "POST", `${BASE}/`, body), 401);
    expectError(await request(GARBAGE, "POST", `${BASE}/`, body), 401);
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("refuses the editor, and writes nothing", async () => {
    const editor = await editorActor();
    const category = await makeCategory();

    const res = await request(editor.cookie, "POST", `${BASE}/`, planBody(category.id));

    expectError(res, 403, "FORBIDDEN");
    expect(await prisma.membershipPlan.count()).toBe(0);
  });
});

describe("GET /admin/membership-plans/{id} — one plan", () => {
  it("answers 200 with the plan, which it had never done before (#1042)", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    const res = await request(operator.cookie, "GET", `${BASE}/${plan.id}`);

    // 🔴 This endpoint had NEVER returned a plan — every success was a 500, and
    // its refusals were the only answers it could give. The schema described the
    // bare entity where `getPlanById` sends `{ plan }`.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ plan: { id: plan.id } });
    // Every property the schema calls required, present on the wire. A schema
    // and a payload that agree on the envelope and disagree on its contents is
    // the same 500 one level down.
    for (const key of ["id", "key", "name", "categoryId", "volumeType", "visibility", "active"]) {
      expect(res.json().plan[key], key).toBeDefined();
    }
  });

  it("names its category and its product, a product kept from the reader excepted (#222)", async () => {
    const operator = await operatorActor();
    const category = await makeCategory("reading");
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const role = await prisma.role.create({ data: { key: `vault-${next()}`, name: "Vault" } });
    const product = (title: string, visibleToRoleIds: string[] = []) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title,
          slug: title.toLowerCase().replace(" ", "-"),
          data: {},
          visibleToRoleIds,
        },
      });
    const plans = {
      shown: await makePlan({ categoryId: category.id }),
      kept: await makePlan({ categoryId: category.id }),
      bare: await makePlan({ categoryId: category.id }),
    };
    const link = async (planId: string, productEntryId: string) =>
      prisma.membershipPlan.update({ where: { id: planId }, data: { productEntryId } });
    await link(plans.shown.id, (await product("A year")).id);
    await link(plans.kept.id, (await product("Secret year", [role.id])).id);

    const read = async (id: string) =>
      (await request(operator.cookie, "GET", `${BASE}/${id}`)).json().plan;
    expect(await read(plans.shown.id)).toMatchObject({
      categoryName: "Category reading",
      productTitle: "A year",
    });
    expect((await read(plans.kept.id)).productTitle).toBeNull();
    expect((await read(plans.bare.id)).productTitle).toBeNull();
    // The list says the same.
    const listed = (await request(operator.cookie, "GET", `${BASE}/`)).json().plans as {
      id: string;
      productTitle: string | null;
      categoryName: string;
    }[];
    expect(listed.find((one) => one.id === plans.shown.id)).toMatchObject({
      categoryName: "Category reading",
      productTitle: "A year",
    });
  });

  it("answers 404 for an id that was never issued, in the standard envelope", async () => {
    const operator = await operatorActor();

    expectError(await request(operator.cookie, "GET", `${BASE}/${NEVER_ISSUED}`), 404, "NOT_FOUND");
  });

  it("🔴 answers another organisation's plan exactly as it answers one that never existed", async () => {
    const operator = await operatorActor();
    const theirs = await elsewhere();

    const foreign = await request(operator.cookie, "GET", `${BASE}/${theirs.plan.id}`);
    const nobodys = await request(operator.cookie, "GET", `${BASE}/${NEVER_ISSUED}`);

    // `planOrThrow` puts the narrowing in the `where` rather than fetching and
    // comparing. A 403 would confirm the plan, its id, and that somebody else
    // has it.
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(nobodys.body);
  });

  it("refuses an id longer than the schema's bound before any lookup", async () => {
    const operator = await operatorActor();

    expectValidationError(await request(operator.cookie, "GET", `${BASE}/${"x".repeat(80)}`), "id");
  });

  it("answers 401 with no session and with a garbage token", async () => {
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    expectError(await request(undefined, "GET", `${BASE}/${plan.id}`), 401);
    expectError(await request(GARBAGE, "GET", `${BASE}/${plan.id}`), 401);
  });

  it("refuses the editor", async () => {
    const editor = await editorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    expectError(await request(editor.cookie, "GET", `${BASE}/${plan.id}`), 403, "FORBIDDEN");
  });

  it("🔴 cannot be told apart from the list by capability: one grant carries every action here", async () => {
    const { permissionsForCapabilities } =
      await import("../../../src/services/authz/permission-resolver.js");
    const { CAPABILITIES } = await import("../../../src/services/authz/capabilities.js");

    // The route gates `list`, `view`, `create`, `edit` and `destroy` separately,
    // which reads as five powers an owner could hand out separately. They are
    // granted by exactly one capability, so no actor can hold any of them
    // without the rest — a `forbidden` scenario per action is not expressible,
    // and this is the assertion that says so rather than a comment claiming it.
    const actions = ["list", "view", "create", "edit", "destroy"];
    const granters = actions.map((action) => ({
      action,
      by: CAPABILITIES.filter((capability) =>
        permissionsForCapabilities([capability]).includes(`membership_plans.${action}`),
      ),
    }));
    expect(granters.map((row) => row.by)).toEqual(actions.map(() => ["settings:manage"]));
  });
});

describe("PATCH /admin/membership-plans/{id} — changing a plan", () => {
  it("answers 200 with the changed plan, and the change is in the row", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ key: "gold", categoryId: category.id });

    const res = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {
      name: "Gold Plus",
    });

    // 🔴 Asserted 500 until W7.9 (#1042) — a 500 that changed everything, which
    // is a different bug from a 500 that changed nothing and the worse of the
    // two. Both halves are kept: the answer AND the row.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ plan: { id: plan.id, name: "Gold Plus" } });
    expect((await plansByKey(operator.cookie)).get("gold")).toMatchObject({ name: "Gold Plus" });
  });

  it("refuses a key already in use, leaving the plan on its old key", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    await makePlan({ key: "gold", categoryId: category.id });
    const silver = await makePlan({ key: "silver", categoryId: category.id });

    const res = await request(operator.cookie, "PATCH", `${BASE}/${silver.id}`, { key: "gold" });

    expectError(res, 409, "CONFLICT");
    expect((await prisma.membershipPlan.findUniqueOrThrow({ where: { id: silver.id } })).key).toBe(
      "silver",
    );
  });

  it("refuses an empty patch at the schema rather than answering it as a no-op", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    const res = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {});

    // A no-op success on a write endpoint is an audit entry saying somebody
    // changed something they did not.
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  it("🔴 refuses BOTH → TIME by naming the allowance the request never mentioned", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ key: "both", categoryId: category.id, volumeType: "BOTH" });

    const res = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {
      volumeType: "TIME",
    });

    // The merged row is what is validated, not the patch. Field by field this
    // request is legal; the row it would produce is one the check constraint
    // refuses with a message nobody can act on.
    expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(res.json().error.details.fields)).toContain("quotaAmount");
    expect(
      (await prisma.membershipPlan.findUniqueOrThrow({ where: { id: plan.id } })).volumeType,
    ).toBe("BOTH");
  });

  it("🔴 refuses TIME → BOTH for the allowance the plan does not have", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ key: "time", categoryId: category.id, volumeType: "TIME" });

    const res = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {
      volumeType: "BOTH",
    });

    expectError(res, 422, "VALIDATION_FAILED");
    const fields = Object.keys(res.json().error.details.fields);
    expect(fields).toContain("quotaAmount");
    expect(fields).toContain("quotaUnit");
    expect(
      (await prisma.membershipPlan.findUniqueOrThrow({ where: { id: plan.id } })).volumeType,
    ).toBe("TIME");
  });

  it("refuses an unknown entitlement on update as well as on create", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({
      categoryId: category.id,
      entitlements: ["content.read"],
    });

    const res = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {
      entitlements: ["content.read", "teleportation"],
    });

    expectError(res, 422, "VALIDATION_FAILED");
    expect(String(res.json().error.message)).toContain("teleportation");
    expect(
      (await prisma.membershipPlan.findUniqueOrThrow({ where: { id: plan.id } })).entitlements,
    ).toEqual(["content.read"]);
  });

  it("answers a move into another organisation's category exactly as one that never existed", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });
    const theirs = await elsewhere();

    const foreign = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {
      categoryId: theirs.category.id,
    });
    const nobodys = await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, {
      categoryId: NEVER_ISSUED,
    });

    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(nobodys.body);
    expect(
      (await prisma.membershipPlan.findUniqueOrThrow({ where: { id: plan.id } })).categoryId,
    ).toBe(category.id);
  });

  it("refuses an unknown field in the body", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    expectValidationError(
      await request(operator.cookie, "PATCH", `${BASE}/${plan.id}`, { priceCents: 100 }),
      "priceCents",
    );
  });

  it("answers 404 for an id that was never issued", async () => {
    const operator = await operatorActor();

    expectError(
      await request(operator.cookie, "PATCH", `${BASE}/${NEVER_ISSUED}`, { name: "x" }),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 401 with no session and with a garbage token, and writes nothing", async () => {
    const category = await makeCategory();
    const plan = await makePlan({ key: "gold", categoryId: category.id });

    expectError(await request(undefined, "PATCH", `${BASE}/${plan.id}`, { name: "x" }), 401);
    expectError(await request(GARBAGE, "PATCH", `${BASE}/${plan.id}`, { name: "x" }), 401);
    expect((await prisma.membershipPlan.findUniqueOrThrow({ where: { id: plan.id } })).name).toBe(
      "A plan",
    );
  });

  it("refuses the editor, and writes nothing", async () => {
    const editor = await editorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    const res = await request(editor.cookie, "PATCH", `${BASE}/${plan.id}`, { name: "x" });

    expectError(res, 403, "FORBIDDEN");
    expect((await prisma.membershipPlan.findUniqueOrThrow({ where: { id: plan.id } })).name).toBe(
      "A plan",
    );
  });
});

describe("DELETE /admin/membership-plans/{id} — removing one nobody holds", () => {
  /** Somebody holding this plan, which is what makes it undeletable. */
  async function subscriberOn(planId: string, planCategoryId: string) {
    const customer = await asUser(app);
    return prisma.subscription.create({
      data: {
        userId: customer.id,
        planId,
        planCategoryId,
        status: "ACTIVE",
        startsAt: new Date(),
        source: "PURCHASED",
      },
    });
  }

  it("removes the plan and answers with the plan it removed (#895)", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    const res = await request(operator.cookie, "DELETE", `${BASE}/${plan.id}`);

    // §6.5: the entity, which for a hard delete is its last state. It used to
    // send `{ deleted: true }` into `{ type: "object" }` — a schema with no
    // properties serialises none — so the caller received `{}` and could not
    // tell "deleted" from "the body was empty".
    expect(res.statusCode).toBe(200);
    const body = res.json() as { plan: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(["plan"]);
    expect(body.plan).toMatchObject({ id: plan.id, key: plan.key, categoryId: category.id });
    // The same shape the reads serve, so a client renders the confirmation
    // from this body rather than from the list it just invalidated.
    expect(body.plan).toHaveProperty("entitlements");
    expect(await prisma.membershipPlan.count({ where: { id: plan.id } })).toBe(0);
  });

  it("🔴 refuses to remove a plan somebody holds, and the plan is still there", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });
    await subscriberOn(plan.id, category.id);

    const res = await request(operator.cookie, "DELETE", `${BASE}/${plan.id}`);

    // A subscription is the evidence behind an invoice and has to keep naming
    // what was bought; a plan somebody holds is withdrawn by clearing `active`.
    // The row assertion is the half that matters: a refusal that deleted it
    // anyway would satisfy a status-only test.
    expectError(res, 409, "CONFLICT");
    expect(await prisma.membershipPlan.count({ where: { id: plan.id } })).toBe(1);
  });

  it("answers the second delete of one id as an ordinary not-found", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    expect((await request(operator.cookie, "DELETE", `${BASE}/${plan.id}`)).statusCode).toBe(200);
    expectError(await request(operator.cookie, "DELETE", `${BASE}/${plan.id}`), 404, "NOT_FOUND");
  });

  it("answers another organisation's plan exactly as one that never existed, and theirs survives", async () => {
    const operator = await operatorActor();
    const theirs = await elsewhere();

    const foreign = await request(operator.cookie, "DELETE", `${BASE}/${theirs.plan.id}`);
    const nobodys = await request(operator.cookie, "DELETE", `${BASE}/${NEVER_ISSUED}`);

    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(nobodys.body);
    expect(await prisma.membershipPlan.count({ where: { id: theirs.plan.id } })).toBe(1);
  });

  it("refuses an id longer than the schema's bound", async () => {
    const operator = await operatorActor();

    expectValidationError(
      await request(operator.cookie, "DELETE", `${BASE}/${"x".repeat(80)}`),
      "id",
    );
  });

  it("answers 401 with no session and with a garbage token, and the plan survives", async () => {
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    expectError(await request(undefined, "DELETE", `${BASE}/${plan.id}`), 401);
    expectError(await request(GARBAGE, "DELETE", `${BASE}/${plan.id}`), 401);
    expect(await prisma.membershipPlan.count({ where: { id: plan.id } })).toBe(1);
  });

  it("refuses the editor, and the plan survives", async () => {
    const editor = await editorActor();
    const category = await makeCategory();
    const plan = await makePlan({ categoryId: category.id });

    expectError(await request(editor.cookie, "DELETE", `${BASE}/${plan.id}`), 403, "FORBIDDEN");
    expect(await prisma.membershipPlan.count({ where: { id: plan.id } })).toBe(1);
  });
});

describe("GET /admin/membership-plans/categories — the exclusivity groups", () => {
  it("serves the categories by key, against a corpus whose insert order is not its key order", async () => {
    const operator = await operatorActor();
    await makeCategory("middle");
    await makeCategory("aaa-first");
    await makeCategory("zzz-last");

    const res = await request(operator.cookie, "GET", `${BASE}/categories`);

    expect(res.statusCode).toBe(200);
    expect((res.json().categories as { key: string }[]).map((row) => row.key)).toEqual([
      "aaa-first",
      "middle",
      "zzz-last",
    ]);
  });

  it("answers an empty shop with an empty list", async () => {
    const operator = await operatorActor();

    const res = await request(operator.cookie, "GET", `${BASE}/categories`);

    expect(res.statusCode).toBe(200);
    expect(res.json().categories).toEqual([]);
  });

  it("leaves another organisation's category out of a list that is otherwise not empty", async () => {
    const operator = await operatorActor();
    await makeCategory("mine");
    const theirs = await elsewhere();

    const keys = (
      (await request(operator.cookie, "GET", `${BASE}/categories`)).json().categories as {
        key: string;
      }[]
    ).map((row) => row.key);

    expect(keys).toEqual(["mine"]);
    expect(keys).not.toContain(theirs.category.key);
  });

  it("carries no credential material in the serialised body", async () => {
    const operator = await operatorActor();
    await makeCategory();

    expectNoPii((await request(operator.cookie, "GET", `${BASE}/categories`)).json());
  });

  it("answers 401 with no session and with a garbage token", async () => {
    expectError(await request(undefined, "GET", `${BASE}/categories`), 401);
    expectError(await request(GARBAGE, "GET", `${BASE}/categories`), 401);
  });

  it("refuses the editor", async () => {
    const editor = await editorActor();

    expectError(await request(editor.cookie, "GET", `${BASE}/categories`), 403, "FORBIDDEN");
  });
});

describe("POST /admin/membership-plans/categories — creating one", () => {
  const categoryKeys = async (cookie: string) =>
    (
      (await request(cookie, "GET", `${BASE}/categories`)).json().categories as { key: string }[]
    ).map((row) => row.key);

  it("answers 201 with the category it created — the first request on this surface", async () => {
    const operator = await operatorActor();

    const res = await request(operator.cookie, "POST", `${BASE}/categories`, {
      key: "tier",
      name: "Tier",
    });

    // 🔴 A category is the first thing an operator makes here, so this was the
    // first request anyone sent to the membership feature — and it answered 500
    // while writing the row, so the second one told them the thing that had not
    // happened already existed (#1042).
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ category: { key: "tier", name: "Tier" } });
    expect(await categoryKeys(operator.cookie)).toEqual(["tier"]);
  });

  it("stores the key trimmed and lower-cased", async () => {
    const operator = await operatorActor();

    await request(operator.cookie, "POST", `${BASE}/categories`, {
      key: "  Gold_Tier  ",
      name: "Gold tier",
    });

    expect(await categoryKeys(operator.cookie)).toEqual(["gold_tier"]);
  });

  it("refuses a key already in use, leaving exactly one row", async () => {
    const operator = await operatorActor();
    await makeCategory("tier");

    const res = await request(operator.cookie, "POST", `${BASE}/categories`, {
      key: "tier",
      name: "Again",
    });

    expectError(res, 409, "CONFLICT");
    expect(await prisma.membershipPlanCategory.count({ where: { key: "tier" } })).toBe(1);
  });

  it("🔴 normalises before it checks for a clash, so one category cannot become two", async () => {
    const operator = await operatorActor();
    await makeCategory("tier");

    const res = await request(operator.cookie, "POST", `${BASE}/categories`, {
      key: "  TIER  ",
      name: "Again",
    });

    // A uniqueness check that ran before normalisation would let both in, and
    // the one-active-membership-per-category rule would then have two
    // categories where the operator sees one.
    expectError(res, 409, "CONFLICT");
    expect(await prisma.membershipPlanCategory.count()).toBe(1);
  });

  it("refuses a malformed key with the field named", async () => {
    const operator = await operatorActor();

    const spaced = await request(operator.cookie, "POST", `${BASE}/categories`, {
      key: "two words",
      name: "X",
    });
    const leading = await request(operator.cookie, "POST", `${BASE}/categories`, {
      key: "-leading",
      name: "X",
    });

    // The schema only bounds the length; the pattern is the service's.
    expectError(spaced, 422, "VALIDATION_FAILED");
    expect(Object.keys(spaced.json().error.details.fields)).toContain("key");
    expectError(leading, 422, "VALIDATION_FAILED");
    expect(await prisma.membershipPlanCategory.count()).toBe(0);
  });

  it("refuses a missing name and an unknown field at the schema", async () => {
    const operator = await operatorActor();

    expectValidationError(
      await request(operator.cookie, "POST", `${BASE}/categories`, { key: "tier" }),
      "name",
    );
    expectValidationError(
      await request(operator.cookie, "POST", `${BASE}/categories`, {
        key: "tier",
        name: "Tier",
        exclusive: true,
      }),
      "exclusive",
    );
  });

  it("answers 401 with no session and with a garbage token, and writes nothing", async () => {
    const body = { key: "tier", name: "Tier" };

    expectError(await request(undefined, "POST", `${BASE}/categories`, body), 401);
    expectError(await request(GARBAGE, "POST", `${BASE}/categories`, body), 401);
    expect(await prisma.membershipPlanCategory.count()).toBe(0);
  });

  it("refuses the editor, and writes nothing", async () => {
    const editor = await editorActor();

    const res = await request(editor.cookie, "POST", `${BASE}/categories`, {
      key: "tier",
      name: "Tier",
    });

    expectError(res, 403, "FORBIDDEN");
    expect(await prisma.membershipPlanCategory.count()).toBe(0);
  });
});

describe("DELETE /admin/membership-plans/categories/{id} — removing an empty one", () => {
  it("removes an empty category and answers with the category it removed (#895)", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();

    const res = await request(operator.cookie, "DELETE", `${BASE}/categories/${category.id}`);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { category: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(["category"]);
    expect(body.category).toMatchObject({ id: category.id, key: category.key });
    expect(await prisma.membershipPlanCategory.count({ where: { id: category.id } })).toBe(0);
  });

  it("🔴 refuses a category with plans on it, and the category and both plans survive", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    await makePlan({ key: "one", categoryId: category.id });
    await makePlan({ key: "two", categoryId: category.id });

    const res = await request(operator.cookie, "DELETE", `${BASE}/categories/${category.id}`);

    // The one-active-membership-per-category rule is checked against this row,
    // so removing it would silently let a customer hold two memberships that
    // were meant to exclude each other (AC7).
    expectError(res, 409, "CONFLICT");
    expect(await prisma.membershipPlanCategory.count({ where: { id: category.id } })).toBe(1);
    expect(await prisma.membershipPlan.count({ where: { categoryId: category.id } })).toBe(2);
  });

  it("answers 404 for an id that was never issued", async () => {
    const operator = await operatorActor();

    expectError(
      await request(operator.cookie, "DELETE", `${BASE}/categories/${NEVER_ISSUED}`),
      404,
      "NOT_FOUND",
    );
  });

  it("🔴 never says whether a category the caller cannot see is in use", async () => {
    const operator = await operatorActor();
    const theirs = await elsewhere();

    // Their category HAS a plan on it, so if the plan count ran before the
    // organisation check this would be a 409 and an id that never existed a 404
    // — a one-bit read of another tenant's catalogue, one probe at a time.
    const foreign = await request(
      operator.cookie,
      "DELETE",
      `${BASE}/categories/${theirs.category.id}`,
    );
    const nobodys = await request(operator.cookie, "DELETE", `${BASE}/categories/${NEVER_ISSUED}`);

    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(nobodys.body);
    expect(await prisma.membershipPlanCategory.count({ where: { id: theirs.category.id } })).toBe(
      1,
    );
  });

  it("refuses an id longer than the schema's bound", async () => {
    const operator = await operatorActor();

    expectValidationError(
      await request(operator.cookie, "DELETE", `${BASE}/categories/${"x".repeat(80)}`),
      "id",
    );
  });

  it("answers 401 with no session and with a garbage token, and the category survives", async () => {
    const category = await makeCategory();

    expectError(await request(undefined, "DELETE", `${BASE}/categories/${category.id}`), 401);
    expectError(await request(GARBAGE, "DELETE", `${BASE}/categories/${category.id}`), 401);
    expect(await prisma.membershipPlanCategory.count({ where: { id: category.id } })).toBe(1);
  });

  it("refuses the editor, and the category survives", async () => {
    const editor = await editorActor();
    const category = await makeCategory();

    expectError(
      await request(editor.cookie, "DELETE", `${BASE}/categories/${category.id}`),
      403,
      "FORBIDDEN",
    );
    expect(await prisma.membershipPlanCategory.count({ where: { id: category.id } })).toBe(1);
  });
});

describe("GET /admin/membership-plans/entitlements — what a plan may confer", () => {
  it("offers a non-empty set, every row carrying a key, a surface and a description", async () => {
    const operator = await operatorActor();

    const res = await request(operator.cookie, "GET", `${BASE}/entitlements`);

    expect(res.statusCode).toBe(200);
    const rows = res.json().entitlements as { key: string; surface: string; description: string }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // A picker whose entries have no description is one an operator chooses
      // from by guessing.
      expect(row.key.length, `${row.key} needs a key`).toBeGreaterThan(0);
      expect(row.surface.length, `${row.key} needs a surface`).toBeGreaterThan(0);
      expect(row.description.length, `${row.key} needs a description`).toBeGreaterThan(0);
    }
  });

  it("🔴 offers only keys the create endpoint accepts — the picker and the validator agree", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const offered = (
      (await request(operator.cookie, "GET", `${BASE}/entitlements`)).json().entitlements as {
        key: string;
      }[]
    ).map((row) => row.key);
    expect(offered.length).toBeGreaterThan(0);

    await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { key: "everything", entitlements: offered }),
    );

    // Driven through both real endpoints rather than compared against an import:
    // a list read out of the registry and asserted against the registry would
    // pass whatever the create endpoint did with it.
    expect((await plansByKey(operator.cookie)).get("everything")).toMatchObject({
      entitlements: [...offered].sort(),
    });
  });

  it("🔴 a key it does not offer is refused by the create, which is the other half of the loop", async () => {
    const operator = await operatorActor();
    const category = await makeCategory();
    const offered = new Set(
      (
        (await request(operator.cookie, "GET", `${BASE}/entitlements`)).json().entitlements as {
          key: string;
        }[]
      ).map((row) => row.key),
    );
    const invented = "content.read_everything";
    expect(offered.has(invented)).toBe(false);

    const res = await request(
      operator.cookie,
      "POST",
      `${BASE}/`,
      planBody(category.id, { entitlements: [invented] }),
    );

    expectError(res, 422, "VALIDATION_FAILED");
    expect(String(res.json().error.message)).toContain(invented);
    expect(await prisma.membershipPlan.count()).toBe(0);
  });

  it("declares exactly the registry's keys, and no key the registry does not", async () => {
    const operator = await operatorActor();

    const rows = (await request(operator.cookie, "GET", `${BASE}/entitlements`)).json()
      .entitlements as { key: string }[];

    expect(rows.map((row) => row.key).sort()).toEqual(
      Object.values(ENTITLEMENTS)
        .map((definition) => definition.key)
        .sort(),
    );
    expectNoPii(rows);
  });

  it("answers 401 with no session and with a garbage token", async () => {
    expectError(await request(undefined, "GET", `${BASE}/entitlements`), 401);
    expectError(await request(GARBAGE, "GET", `${BASE}/entitlements`), 401);
  });

  it("refuses the editor", async () => {
    const editor = await editorActor();

    expectError(await request(editor.cookie, "GET", `${BASE}/entitlements`), 403, "FORBIDDEN");
  });
});
