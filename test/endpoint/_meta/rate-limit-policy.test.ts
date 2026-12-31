import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  extractEndpoints,
  enumerates,
  type EndpointRow,
  type OpenApiSpec,
} from "../../../scripts/endpoint-inventory/lib.js";
import {
  METERED_ENDPOINTS,
  RATE_LIMIT_TIERS,
  TIER_NAMES,
  meteredReasonFor,
  type RateLimitTierName,
} from "../../../src/config/rate-limit-tiers.js";
import { misderivedTiers, untieredEndpoints } from "../../helpers/rate-limit-walk.js";

/**
 * Every endpoint is in a tier, and the tier it is in is the one it derives
 * (#26 AC2/AC3/AC4/AC5/AC6/AC9, M49 T49.8).
 *
 * The whole point of #26 is that limits were added where somebody thought of
 * them, so the fix cannot be another thing somebody has to think of. This walks
 * the live surface: add an endpoint, and it either lands in a tier by
 * derivation or this fails naming it, on the commit that added it.
 *
 * It is deliberately a comparison rather than an existence check. Asserting
 * only that `x-rate-limit-tier` is present would pass against a hook that
 * stamped every route `public-unauthenticated`, which is both the easiest bug
 * to write here and the one that would matter most.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");

/**
 * Endpoints deliberately outside the tiering, each with a reason.
 *
 * Empty, and that is the honest state: the tier is DERIVED, so there is no way
 * for an endpoint to arrive without one. The list exists because #26 AC5 asks
 * for the escape hatch to be explicit rather than absent — and because the day
 * somebody needs one, the reason should be in the same file as the rule.
 *
 * An entry naming an endpoint that no longer exists fails below (#26 AC9): an
 * allow-list nobody prunes stops being a list of decisions and becomes a list
 * of excuses.
 */
const UNTIERED_ALLOWLIST: Readonly<Record<string, string>> = {};

function isTierName(name: string): name is RateLimitTierName {
  return (TIER_NAMES as string[]).includes(name);
}

/** What a stamped tier counts against, or `undefined` for an unknown name. */
function keyByOf(name: string): string | undefined {
  return isTierName(name) ? RATE_LIMIT_TIERS[name].keyBy : undefined;
}

describe("every endpoint is in a rate-limit tier", () => {
  let app: FastifyInstance;
  let rows: EndpointRow[];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    rows = extractEndpoints(app.swagger() as unknown as OpenApiSpec);
  });

  afterAll(async () => {
    await app?.close();
  });

  it("🔒 AC5 — an endpoint with no tier fails, naming itself", () => {
    const missing = untieredEndpoints(rows, UNTIERED_ALLOWLIST);
    expect(
      missing,
      `these endpoints carry no rate-limit tier. The tier is derived in the \`onRoute\` hook in\n` +
        `src/plugins/rateLimit.plugin.ts, so this normally means the route was registered before\n` +
        `that plugin and the hook never saw it:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("🔒 AC6 — the tier is the one the endpoint derives, not merely some tier", () => {
    // The same walk runs over an app with a module from outside `src/`
    // composed in (`test/contract/modules.test.ts`, M70 T70.8 AC4).
    const wrong = misderivedTiers(rows);
    expect(wrong, `tier mismatches:\n  ${wrong.join("\n  ")}`).toEqual([]);
  });

  it("every stamped tier is one of the five", () => {
    const unknown = rows.filter((r) => r.rateLimitTier && !isTierName(r.rateLimitTier));
    expect(unknown.map((r) => `${r.id}: ${r.rateLimitTier}`)).toEqual([]);
  });

  it("🔒 AC3 — every endpoint that spends money or a quota is metered", () => {
    const unmetered = rows
      .filter((r) => meteredReasonFor(r.id) && r.rateLimitTier !== "metered")
      .map((r) => r.id);
    expect(
      unmetered,
      `declared in METERED_ENDPOINTS but not in the metered tier:\n  ${unmetered.join("\n  ")}`,
    ).toEqual([]);
    // Every declared entry actually REACHES an endpoint. Five of the nineteen
    // did not, until the ids were normalised — the list looked right and a
    // fifth of it was inert.
    expect(rows.filter((r) => r.rateLimitTier === "metered").length).toBe(
      Object.keys(METERED_ENDPOINTS).length,
    );

    // 📌 PINNED COUNT. Deliberately a literal and not `Object.keys(...).length`:
    // compared against the list, the assertion moves with it, and deleting an
    // entry passes. That is not hypothetical — it is what this test did, and
    // removing the refund declaration sabotaged nothing at all.
    //
    // Changing this number is a decision about money and about which endpoints
    // may be called without limit. Report it, with the old and new value, per
    // the parallel-lane registry protocol.
    //
    // 19 → 20. M61 T61.6 adds `POST /admin/i18n/bulk-translate/` — the bulk
    // START, which spends for up to fifty entries in one act. Its estimate
    // sibling is deliberately unmetered: it calls no provider, and throttling
    // it would push operators into starting blind.
    //
    // 20 → 21. M60 T60.3 adds `POST /admin/media/uploads`, which mints the
    // right to write an object the instance then pays to store every month. It
    // is the first metered endpoint whose spend is not a provider call: nothing
    // is billed at the moment of the request, which is exactly why it needed
    // declaring — an endpoint that costs nothing today and a storage bill for
    // years is the one a reader would not think to look for here.
    // 20 → 21. M62b T62.8 adds `POST /me/downloads/{id}/link` — the first entry
    // that neither spends nor sends. It MINTS: one call returns an unforgeable
    // token that opens a purchased file and outlives the request, which is the
    // property the tier is for. `GET /me/downloads` beside it reads rows the
    // caller already owns and is deliberately unmetered.
    // 23 → 24. #79 adds `POST /admin/orders/{id}/payments/excess-refund`, which
    // sends money back as the refund beside it does.
    // 24 → 25. `POST /me/profile/phone/code` sends an SMS to the account's own number.
    expect(Object.keys(METERED_ENDPOINTS).length, "the metered list changed size").toBe(25);
  });

  it("🔒 the endpoints that move money are metered, by name", () => {
    // The count above makes a deletion visible; it does not say WHICH. A list
    // that loses the refund and gains an export still has nineteen entries.
    //
    // These are the ones where being unmetered is a money-losing defect rather
    // than a slow page, so they are named in a second place on purpose: taking
    // one out has to be two deliberate edits, not one.
    // The three PUBLIC checkout endpoints are deliberately absent (D49.6): they
    // spend, and metering them would key a guest by address at 30/hour, which
    // behind carrier-grade NAT refuses real customers at the checkout. They
    // carry chosen bespoke limits instead, asserted separately below.
    const movesMoney = [
      "POST /admin/orders/{id}/payments",
      "POST /admin/orders/{id}/refund",
      "POST /admin/orders/{id}/payments/excess-refund",
      "POST /admin/orders/{id}/payment-links",
      "POST /admin/payments/transactions/{id}/confirm",
    ];
    const notMetered = movesMoney.filter((id) => !METERED_ENDPOINTS[id]);
    expect(
      notMetered,
      `these move money and are no longer declared metered:\n  ${notMetered.join("\n  ")}`,
    ).toEqual([]);
    // And each still exists — so this list cannot rot into a set of names that
    // pass because nothing matches them (#26 AC9).
    const live = new Set(rows.map((r) => r.id));
    expect(movesMoney.filter((id) => !live.has(id))).toEqual([]);
  });

  it("🔒 D49.6 — the public checkout endpoints are limited by a chosen number", () => {
    // The other half of moving them out of `metered`. Without this, "not
    // metered" would be indistinguishable from "nobody thought about it", and
    // the ceiling would let one address make 6,000 payment attempts an hour.
    //
    // The numbers are the authors': 20/minute for the two guest flows, and the
    // 30/10-minutes `pay-link` already carried — chosen against shared addresses
    // for a token that is 256 bits and cannot usefully be guessed at any rate.
    const expected: Record<string, { max: number; timeWindow: string }> = {
      "POST /checkout/": { max: 20, timeWindow: "1 minute" },
      "POST /checkout/{orderId}/pay": { max: 20, timeWindow: "1 minute" },
      "POST /checkout/pay-link": { max: 30, timeWindow: "10 minutes" },
    };
    for (const [id, limit] of Object.entries(expected)) {
      const row = rows.find((r) => r.id === id);
      expect.soft(row, `${id} no longer exists`).toBeDefined();
      expect.soft(row?.rateLimitTier, id).toBe("public-unauthenticated");
      expect.soft(row?.rateLimitBespoke, `${id} fell back to the ceiling`).toEqual(limit);
    }
  });

  it("🔒 AC9 — a metered declaration naming an endpoint that no longer exists fails", () => {
    const live = new Set(rows.map((r) => r.id));
    const stale = Object.keys(METERED_ENDPOINTS).filter((id) => !live.has(id));
    expect(
      stale,
      `METERED_ENDPOINTS names endpoints that do not exist. Remove them, or fix the id — the\n` +
        `document spells a plugin's root route with a trailing slash:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("🔒 AC9 — an allow-list entry naming an endpoint that no longer exists fails", () => {
    const live = new Set(rows.map((r) => r.id));
    const stale = Object.keys(UNTIERED_ALLOWLIST).filter((id) => !live.has(id));
    expect(stale, `stale allow-list entries:\n  ${stale.join("\n  ")}`).toEqual([]);
    for (const [id, reason] of Object.entries(UNTIERED_ALLOWLIST)) {
      expect
        .soft(reason.length, `${id} needs a real reason, not a placeholder`)
        .toBeGreaterThan(20);
    }
  });

  it("🔒 AC4 — every unauthenticated endpoint is keyed by the address", () => {
    // Four public endpoints are ALSO metered — `POST /checkout/`,
    // `POST /checkout/{orderId}/pay`, `POST /checkout/pay-link` and
    // `POST /auth/otp/request` — and metered keys by actor. That is not a hole:
    // `keyGeneratorFor("actor")` falls back to the address whenever nobody has
    // identified themselves, so an unauthenticated caller is keyed by address on
    // every one of them, and a signed-in one is correctly keyed to their account.
    //
    // Asserted as "the tier is one of these" rather than "keyBy is ip",
    // because the second is false and passing it would have meant weakening the
    // metered tier on the four endpoints that spend the most.
    // The fallback itself is asserted directly in `test/unit/rate-limit-tiers.test.ts`.
    const allowed = new Set(["public-unauthenticated", "public-file", "metered"]);
    const wrong = rows
      .filter((r) => r.auth === "public")
      .filter((r) => !allowed.has(r.rateLimitTier ?? ""))
      .map((r) => `${r.id}: ${r.rateLimitTier}`);
    expect(wrong, `public endpoints in an authenticated tier:\n  ${wrong.join("\n  ")}`).toEqual(
      [],
    );
  });

  it("🔒 AC2 — every endpoint that enumerates carries a limit", () => {
    const naked = rows
      .filter((r) => enumerates(r))
      .filter((r) => !r.rateLimitTier && !r.rateLimitRouteManaged)
      .map((r) => r.id);
    expect(naked, `enumerating endpoints with no limit:\n  ${naked.join("\n  ")}`).toEqual([]);
    // The premise: there ARE enumerating endpoints. Without this, a change that
    // broke `enumerates()` would make the assertion above vacuously true.
    expect(rows.filter((r) => enumerates(r)).length).toBeGreaterThan(150);
  });

  it("🔒 a route that runs its own limiter keeps it", () => {
    // Found the hard way: the hook replaced `config.rateLimit` wholesale, which
    // took away a settings-driven `max` and a per-account key from
    // `POST /content/{typeKey}/{slug}/react` (M44 T44.2b AC5) without a word.
    // The count is pinned because the failure is INVISIBLE — the route goes on
    // working, at the wrong limit, keyed the wrong way.
    //
    // 📌 PINNED LIST. One entry, then three when M42's importer merged, then
    // four when M51's notifications did — and that is the pin working at a
    // merge boundary, not a nuisance: each time it made a lane read a limiter
    // somebody else had thought about before assuming its own hook could own
    // it. Adding an entry is a decision that a route knows better than its
    // tier; report it, with the old and new value, per the parallel-lane
    // registry protocol.
    const managed = rows
      .filter((r) => r.rateLimitRouteManaged)
      .map((r) => r.id)
      .sort();
    expect(managed).toEqual([
      // 30/minute for a person, keyed by the person; 10/minute for nobody
      // signed in, keyed by the address (M81 T81.4). Two numbers on one route
      // are a function, and a tier has one: a guest has no account to be
      // counted by and no ceiling of connections of their own, so their door
      // is the narrower. Was a bespoke 30 (T81.3).
      "GET /realtime/sse",
      // 12/minute per operator: writes production data a row at a time.
      "POST /admin/imports/jobs/{id}/apply",
      // 6/minute per operator: the one endpoint that takes a file from a human
      // and writes production data (M42 T42.2f).
      "POST /admin/imports/{key}",
      // 5/minute per operator: one real message through a real gateway, and
      // the author had already priced it (M51 #343 AC5). It is `metered` on
      // paper and keeps its own number, which is stricter than the tier's.
      "POST /admin/notifications/events/{key}/templates/{channelKind}/test-send",
      // 🔒 60/minute per visitor key (M66 T66.1 AC 7). Its own number, not the
      // public tier's, and the reason is the shape of the caller: a reaction is
      // a deliberate act, and this is sent by the page itself several times as
      // somebody reads, so the tier's figure would refuse honest traffic. It
      // keeps a limit at all because it is UNAUTHENTICATED and it WRITES, and
      // an unbounded one of those is a denial-of-service surface for whoever
      // finds it. Keyed by account when there is one, address otherwise —
      // the same key the visit itself is deduplicated by.
      "POST /content/{typeKey}/{slug}/depth",
      // A settings-driven max and a per-account key (M44 T44.2b AC5).
      "POST /content/{typeKey}/{slug}/react",
    ]);
  });

  it("no endpoint is left keyed only by address once it is authenticated", () => {
    // The substance of #26: per-IP-only was the defect. An authenticated
    // endpoint keyed by address puts an office behind one NAT in one bucket.
    const wrong = rows
      .filter((r) => r.auth === "user" || r.auth === "admin")
      .filter((r) => !r.rateLimitRouteManaged)
      .filter((r) => keyByOf(r.rateLimitTier) !== "actor")
      .map((r) => `${r.id}: ${r.rateLimitTier}`);
    expect(
      wrong,
      `authenticated endpoints still keyed by address:\n  ${wrong.join("\n  ")}`,
    ).toEqual([]);
  });
});
