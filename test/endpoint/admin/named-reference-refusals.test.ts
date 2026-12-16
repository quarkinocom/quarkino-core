import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A word in a request body is a 422 with the field; the thing the path
 * addresses is a 404 (#932, #859).
 *
 * `docs/api-contract-standards.md` §1 is the rule. This file is the behavioural
 * half of it, and it exists as one file rather than a row in eight suites for
 * the reason the issue gives: #932 measured **one question answered four ways
 * on one surface**, with two of the answers on the same endpoint. Split across
 * eight files, the next divergence is invisible — each suite would go on being
 * right about its own endpoint.
 *
 * 🔴 **Both sides are asserted here, deliberately.** The named side alone is
 * satisfied by an API that answers 422 to everything, which is the same defect
 * pointing the other way: a 404 exists so a caller can tell "you asked about a
 * thing that is not here" from "one of your words is wrong". The `addressed`
 * rows are what stop the repair from over-reaching, and they use the SAME
 * message keys as the named rows above them — `dashboard.unknown_widget`,
 * `geo.not_found`, `content.type_not_found` — which is what makes them a
 * control rather than three unrelated 404s.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { snapshotDatabase, snapshotDiff } = await import("../../helpers/db-snapshot.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // The wallet routes are feature-gated and every address write checks the
  // country against the ISO table, which `resetDatabase()` truncates. Both are
  // fixture, not subject: a 404 from a closed feature gate and a 400 for an
  // unknown country would each hide the refusal this file is about.
  await prisma.featureFlag.upsert({
    where: { key: "wallet" },
    update: { enabled: true },
    create: { key: "wallet", enabled: true },
  });
  await bustFeatureStatesCache();
  await prisma.country.createMany({
    data: [{ code: "IT", name: "Italy", isEu: true }],
    skipDuplicates: true,
  });
});

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";

function send(
  method: "POST" | "PUT" | "PATCH",
  url: string,
  cookie: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method, url, headers: { cookie }, payload });
}

/** The field a refusal must name, asserted through the envelope the panel reads. */
async function expectFieldError(
  res: Awaited<ReturnType<typeof send>>,
  field: string,
  what: string,
) {
  const error = expectError(res, 422, "VALIDATION_FAILED");
  expect(
    error.details?.fields,
    `${what} answered ${res.statusCode} with fields ${JSON.stringify(error.details?.fields)}. ` +
      `A reference NAMED in a request body is a 422 whose \`details.fields\` names it, so the ` +
      `panel has somewhere to put the message (docs/api-contract-standards.md §1).`,
  ).toHaveProperty(field);
}

describe("a reference NAMED in a body is a 422 carrying its field (#932)", () => {
  it("an unknown currency, on all four writes that resolve one", async () => {
    const { cookie } = await asAdmin(app);
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await bustCurrencyCache();
    const customer = await asUser(app);
    // A refusal is a refusal of the WRITE, not only of the status code: a 422
    // that had already stored a wallet or a price list would be the worst form
    // of this defect (#1037). Taken after the fixtures, compared before the
    // control write below, which is meant to store one.
    const before = await snapshotDatabase();

    // 🔴 Four call sites, one helper. `getCurrency` throws `NotFoundError`,
    // which is right for a lookup, and every one of these validators inherited
    // it — so the same wrong word produced a 404 on four different surfaces
    // while the field beside it produced a 422. #859 filed one of them.
    await expectFieldError(
      await send("POST", "/admin/wallets/", cookie, {
        ownerUserId: customer.id,
        currencyCode: "XYZ",
        title: "Gift purse",
      }),
      "currencyCode",
      "POST /admin/wallets/",
    );

    await expectFieldError(
      await send("POST", "/admin/commerce/price-lists", cookie, {
        key: `pl-${unique()}`,
        name: "Trade",
        currencyCode: "XYZ",
      }),
      "currencyCode",
      "POST /admin/commerce/price-lists",
    );

    expect(
      snapshotDiff(before, await snapshotDatabase()),
      "a refused write stored something",
    ).toEqual([]);

    // The control: the same writes accept a currency that exists, so the
    // assertions above are about the WORD and not about the endpoint.
    expect(
      (
        await send("POST", "/admin/commerce/price-lists", cookie, {
          key: `pl-${unique()}`,
          name: "Trade",
          currencyCode: "EUR",
        })
      ).statusCode,
    ).toBe(201);
  });

  it("an unknown content type on a layout template, and an unknown field set on a field", async () => {
    const { cookie } = await asAdmin(app);

    await expectFieldError(
      await send("POST", "/admin/layout-templates/", cookie, {
        key: `t-${unique()}`,
        name: "Template",
        contentTypeId: MISSING,
      }),
      "contentTypeId",
      "POST /admin/layout-templates/",
    );

    await expectFieldError(
      await send("POST", "/admin/content-fields/", cookie, {
        key: `f_${unique()}`,
        label: "Field",
        type: "GROUP",
        fieldSetKey: "no_such_set",
      }),
      "fieldSetKey",
      "POST /admin/content-fields/",
    );
  });

  it("an unknown widget on the dashboard layout", async () => {
    const { cookie } = await asAdmin(app);
    await expectFieldError(
      await send("PUT", "/admin/dashboard/layout", cookie, {
        widgets: [{ widgetKey: "no_such_widget", size: "M" }],
      }),
      "widgets",
      "PUT /admin/dashboard/layout",
    );
  });

  it("an unknown division on a customer's own address, on create and on edit", async () => {
    const customer = await asUser(app);
    const milan = {
      firstName: "A",
      lastName: "B",
      address1: "1 Road",
      city: "Town",
      countryCode: "IT",
      zip: "00100",
    };
    await expectFieldError(
      await send("POST", "/me/addresses/", customer.cookie, { ...milan, divisionId: MISSING }),
      "divisionId",
      "POST /me/addresses/",
    );

    // The edit path shares `assertDivision` and is asserted separately anyway:
    // wave 4's finding was a repair that landed on one of two call sites, and
    // the issue's own scenarios covered only the one it named.
    const created = await send("POST", "/me/addresses/", customer.cookie, milan);
    expect(created.statusCode).toBe(201);
    await expectFieldError(
      await send("PATCH", `/me/addresses/${created.json().address.id}`, customer.cookie, {
        divisionId: MISSING,
      }),
      "divisionId",
      "PATCH /me/addresses/{id}",
    );
  });
});

describe("a per-type config rejection carries the path it failed at (#833)", () => {
  /**
   * 🔴 One envelope, four surfaces, and the reason they are in ONE test.
   *
   * Wave 6 refused to fix this piecemeal and said so in terms — "#833 moves
   * them all together or not at all" — because giving a cross-field bound its
   * own shape while the neighbouring refusals kept theirs would have been a
   * THIRD envelope for one kind of refusal on one endpoint. A per-surface test
   * would pass on the day three of the four moved.
   *
   * The setting surface is the fourth and it needed no change: `validateValue`
   * in `settings.service.ts` already raised a `ValidationError` naming `value`.
   * It is the model the other three were brought to, the way the carrier
   * `providerKey` was for #932.
   */
  it("content, profile and form fields all answer 422 with details.fields", async () => {
    const { cookie } = await asAdmin(app);

    // content — a SELECT with no options, refused by the pure config validator
    await expectFieldError(
      await send("POST", "/admin/content-fields/", cookie, {
        key: `c_${unique()}`,
        label: "Sel",
        type: "SELECT",
        config: { options: [] },
      }),
      "config.options",
      "POST /admin/content-fields/ (content surface)",
    );

    // profile — a config a type cannot describe, refused by the AJV-per-type
    // validator, whose JSON-Pointer becomes the panel's property path
    await expectFieldError(
      await send("POST", "/admin/profile-fields/", cookie, {
        key: `p_${unique()}`,
        label: "Bio",
        type: "text",
        // `maxLength` is declared `integer` by the `text` type's own
        // `configSchema`, so this is the AJV-per-type validator refusing —
        // a different mechanism from the content surface's `switch` and the
        // form surface's hand-written check, which is the point of asserting
        // all three together.
        config: { maxLength: "ten" },
      }),
      "config.maxLength",
      "POST /admin/profile-fields/ (profile surface)",
    );

    // form — a choice field with no options, refused by `normalizeOptions`
    await expectFieldError(
      await send("POST", "/admin/form-fields/", cookie, {
        key: `f_${unique()}`,
        label: "Colour",
        type: "SELECT",
        options: [],
      }),
      "options",
      "POST /admin/form-fields/ (form surface)",
    );
  });
});

describe("the thing a PATH addresses is still a 404 — the control (#932)", () => {
  it("the same three vocabularies answer 404 when the path named them", async () => {
    const { cookie } = await asAdmin(app);
    const headers = { cookie };

    // Each of these throws the SAME message key as one of the 422s above, from
    // the other side of the split. If a later repair collapses the two, this
    // fails and the one above still passes — which is the direction that would
    // otherwise go unnoticed.
    for (const url of [
      `/admin/dashboard/widgets/no_such_widget`, // dashboard.unknown_widget
      `/admin/divisions/${MISSING}`, // geo.not_found
      `/admin/content-types/${MISSING}`, // content.type_not_found
    ]) {
      const res = await app.inject({ method: "GET", url, headers });
      expect(
        res.statusCode,
        `GET ${url} answered ${res.statusCode}. The resource a path ADDRESSES is a 404 — that is ` +
          `the half of the split the 422 rows exist in contrast to.`,
      ).toBe(404);
    }
  });
});
