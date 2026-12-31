import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import {
  METERED_ENDPOINTS,
  RATE_LIMIT_TIERS,
  TIER_NAMES,
  authClassOf,
  effectiveLimit,
  meteredReasonFor,
  perMinute,
  stricter,
  tierFor,
} from "../../src/config/rate-limit-tiers.js";
import { keyGeneratorFor } from "../../src/plugins/rateLimit.plugin.js";

/**
 * The tier vocabulary itself (#26, M49 T49.8).
 *
 * The structural sweep over the real inventory lives in
 * `test/endpoint/_meta/rate-limit-policy.test.ts`, and the 429s live in
 * `test/integration/rate-limit-tiers.test.ts`. These are the arithmetic and the
 * derivation, which are the parts that are wrong in a way nobody notices: a
 * window comparison that gets `5 per 10 minutes` and `10 per minute` the wrong
 * way round silently REPLACES the strictest limits in the codebase with looser
 * ones.
 */
describe("the tiers", () => {
  // M81 T81.13 (D81.11): `service` is the sixth, for a caller that is not a
  // person and proves a key of its own.
  it("is exactly these seven, and every one declares a key and a reason", () => {
    expect(TIER_NAMES).toEqual([
      "public-unauthenticated",
      "public-file",
      "authenticated-read",
      "authenticated-write",
      "metered",
      "webhook",
      "service",
    ]);
    for (const name of TIER_NAMES) {
      const tier = RATE_LIMIT_TIERS[name];
      expect(tier.max, name).toBeGreaterThan(0);
      expect(tier.keyBy, name).toBeTruthy();
      // A tier with no stated reason is a number somebody typed.
      expect(tier.reason.length, name).toBeGreaterThan(40);
    }
  });

  it("🔒 keys every authenticated tier by the ACTOR, and the public one by address", () => {
    // The substance of #26: per-IP-only was the defect. If this ever reads
    // `ip` for an authenticated tier, the milestone has been undone.
    expect(RATE_LIMIT_TIERS["public-unauthenticated"].keyBy).toBe("ip");
    expect(RATE_LIMIT_TIERS["authenticated-read"].keyBy).toBe("actor");
    expect(RATE_LIMIT_TIERS["authenticated-write"].keyBy).toBe("actor");
    expect(RATE_LIMIT_TIERS.metered.keyBy).toBe("actor");
    // Webhooks key by ADDRESS, not by signature. The signature would be the
    // better identity and is not verifiable before the body is parsed, and the
    // limiter runs before that on purpose. Asserted as what it IS, so the
    // declaration cannot quietly claim a control nobody implemented.
    expect(RATE_LIMIT_TIERS.webhook.keyBy).toBe("ip");
  });

  it("🔒 metered is the strictest tier by a wide margin", () => {
    const metered = perMinute(RATE_LIMIT_TIERS.metered.max, RATE_LIMIT_TIERS.metered.timeWindow);
    for (const name of TIER_NAMES) {
      if (name === "metered") continue;
      const other = RATE_LIMIT_TIERS[name];
      expect(metered, name).toBeLessThan(perMinute(other.max, other.timeWindow));
    }
    // Stated as an absolute too, so "strictest" cannot be satisfied by every
    // tier drifting up together.
    expect(metered).toBeLessThanOrEqual(1);
  });

  it("AC11 — no tier is looser than the 100/minute ceiling it replaces", () => {
    // The one property that decides whether this milestone can be deployed
    // without a throttling incident. `webhook` is keyed differently, which is
    // its own loosening and a deliberate one, but its RATE does not rise.
    for (const name of TIER_NAMES) {
      // M81 T81.13 (D81.11): `service` replaces no ceiling. No route was ever
      // served to a service client under the 100 a minute, so nothing that
      // was throttled is throttled less; its number is a machine's budget,
      // keyed by the client and set per client by an operator.
      if (name === "service") continue;
      // Deliberate: a page's own pictures are dozens of requests at once, and 100
      // a minute refused a visitor the pictures of the second page.
      if (name === "public-file") continue;
      const tier = RATE_LIMIT_TIERS[name];
      expect(perMinute(tier.max, tier.timeWindow), name).toBeLessThanOrEqual(100);
    }
    expect(RATE_LIMIT_TIERS.service.keyBy).toBe("client");
  });

  it("a page's pictures have a tier of their own, and a private file's link does not", () => {
    const tierOf = (path: string) => tierFor(`GET ${path}`, "public", "GET").tier;
    for (const path of ["", "/{variant}", "/{variant}/{name}"]) {
      expect(tierOf(`/media/{assetId}${path}`)).toBe("public-file");
    }
    expect(tierOf("/media/private/{token}")).toBe("public-unauthenticated");
    expect(RATE_LIMIT_TIERS["public-file"].keyBy).toBe("ip");
    const limitAt = (ceiling: number) =>
      effectiveLimit(RATE_LIMIT_TIERS["public-file"], undefined, ceiling).max;
    expect([limitAt(100), limitAt(5000)]).toEqual([1500, 5000]);
  });
});

describe("deriving a tier (#26 AC6)", () => {
  it("maps each auth class to exactly one tier", () => {
    expect(tierFor("GET /health", "public", "GET").tier).toBe("public-unauthenticated");
    expect(tierFor("POST /webhooks/stripe", "machine", "POST").tier).toBe("webhook");
    expect(tierFor("GET /admin/entries/", "admin", "GET").tier).toBe("authenticated-read");
    expect(tierFor("POST /admin/entries/", "admin", "POST").tier).toBe("authenticated-write");
    expect(tierFor("GET /me/orders", "user", "GET").tier).toBe("authenticated-read");
    expect(tierFor("DELETE /me/addresses/{id}", "user", "DELETE").tier).toBe("authenticated-write");
  });

  it("treats every write method as a write, not just POST", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(tierFor(`${method} /x`, "admin", method).tier, method).toBe("authenticated-write");
    }
    for (const method of ["GET", "HEAD"]) {
      expect(tierFor(`${method} /x`, "admin", method).tier, method).toBe("authenticated-read");
    }
  });

  it("🔒 a declared metered endpoint overrides the derivation, and says it was declared", () => {
    // `POST /admin/orders/{id}/refund` derives to authenticated-write on its
    // shape alone. Nothing about a route's shape says it sends money back,
    // which is exactly why the metered list is declared rather than inferred.
    const refund = tierFor("POST /admin/orders/{id}/refund", "admin", "POST");
    expect(refund.tier).toBe("metered");
    expect(refund.declared).toBe(true);
    // And an ordinary write is not declared, so the report can tell the two
    // apart without re-reading the list.
    expect(tierFor("POST /admin/entries/", "admin", "POST").declared).toBe(false);
  });

  it("every declared metered endpoint carries a reason", () => {
    for (const [id, reason] of Object.entries(METERED_ENDPOINTS)) {
      expect(reason.length, id).toBeGreaterThan(20);
      expect(id, "an endpoint id is `METHOD /path`").toMatch(/^(GET|POST|PUT|PATCH|DELETE) \//);
    }
    expect(Object.keys(METERED_ENDPOINTS).length).toBeGreaterThan(10);
  });
});

describe("comparing limits across windows", () => {
  it("normalises every window to a rate", () => {
    expect(perMinute(60, "1 minute")).toBe(60);
    expect(perMinute(100, "1 minute")).toBe(100);
    expect(perMinute(5, "10 minutes")).toBe(0.5);
    expect(perMinute(30, "1 hour")).toBe(0.5);
    expect(perMinute(120, "1 day")).toBeCloseTo(0.0833, 3);
    expect(perMinute(60, "60 seconds")).toBe(60);
    // The library accepts a bare unit, so this must not become NaN.
    expect(perMinute(10, "minute")).toBe(10);
  });

  it("🔒 throws on a window it does not recognise rather than guessing", () => {
    // A window parsed as NaN compares false against everything, so a silent
    // default would pick the WRONG limit and look like a decision. This is the
    // failure that would replace the OTP endpoint's 5-per-10-minutes with
    // 100-per-minute and leave no trace.
    expect(() => perMinute(5, "1 fortnight")).toThrow(/unrecognised rate-limit window/);
    expect(() => perMinute(5, "")).toThrow();
  });

  it("🔒 keeps a bespoke limit that is stricter than its tier", () => {
    // The OTP request: 5 per 10 minutes, far stricter than any tier. A tier
    // that overwrote it would silently loosen the endpoint somebody had
    // already thought hardest about — and `5 < 100` is NOT why it wins.
    const tier = RATE_LIMIT_TIERS["public-unauthenticated"];
    expect(stricter(tier, { max: 5, timeWindow: "10 minutes" })).toEqual({
      max: 5,
      timeWindow: "10 minutes",
    });
  });

  it("takes the tier when the bespoke number is looser, despite a smaller max", () => {
    // The case a naive `Math.min(max)` gets backwards: 60 per 10 minutes is
    // LOOSER than 30 per hour, even though 60 > 30.
    expect(stricter(RATE_LIMIT_TIERS.metered, { max: 60, timeWindow: "10 minutes" })).toEqual(
      RATE_LIMIT_TIERS.metered,
    );
    expect(
      stricter({ max: 100, timeWindow: "1 minute" }, { max: 60, timeWindow: "1 minute" }),
    ).toEqual({ max: 60, timeWindow: "1 minute" });
  });

  it("uses the tier when a route declares nothing", () => {
    expect(stricter(RATE_LIMIT_TIERS["authenticated-read"], undefined)).toEqual(
      RATE_LIMIT_TIERS["authenticated-read"],
    );
  });
});

describe("the key a request counts against (#26 AC4, AC10)", () => {
  /** Just enough of a request for the key generator; it reads three fields. */
  const request = (over: Partial<{ headers: Record<string, string>; ip: string }> = {}) =>
    ({ headers: {}, ip: "198.51.100.4", ...over }) as unknown as FastifyRequest;

  it("keys a public tier by the address", () => {
    expect(keyGeneratorFor("ip")(request())).toBe("ip:198.51.100.4");
  });

  it("🔒 falls back to the address when nobody has identified themselves", () => {
    // This is what keeps AC4 true for the four endpoints that are PUBLIC and
    // metered at once — `POST /checkout/` and its neighbours. Their tier keys by
    // actor; an unauthenticated caller has no actor, and must not therefore land
    // in a single shared bucket with every other stranger.
    expect(keyGeneratorFor("actor")(request())).toBe("ip:198.51.100.4");
  });

  it("🔒 AC10 — a forged or unsigned token buys nothing", () => {
    // The attack this closes: name somebody else and spend their quota. Every
    // one of these is a caller ASSERTING an identity with no signature to back
    // it, and every one of them must come back as the address.
    const forged: Record<string, string>[] = [
      { authorization: "Bearer not-a-token" },
      { authorization: "Bearer eyJhbGciOiJub25lIn0.eyJ1c2VySWQiOiJ2aWN0aW0ifQ." },
      { cookie: "access_token=nonsense" },
      { "x-user-id": "victim" },
      { authorization: "Bearer " },
    ];
    for (const headers of forged) {
      expect(keyGeneratorFor("actor")(request({ headers })), JSON.stringify(headers)).toBe(
        "ip:198.51.100.4",
      );
    }
  });
});

describe("the deployment ceiling", () => {
  it("🔒 four tiers follow RATE_LIMIT_MAX, and metered and service do not", () => {
    // Applying a tier writes an explicit `max` onto every route, and a per-route
    // number overrides the global ceiling — so without this flag, tiering 623
    // endpoints would have turned `RATE_LIMIT_MAX` into dead configuration and
    // the benchmark and several suites would have gone on setting a value
    // nothing read.
    // M81 T81.13 (D81.11): `service` does not either. `RATE_LIMIT_MAX` is the
    // number for people, and a client's is the one an operator gave it.
    for (const name of TIER_NAMES) {
      expect(RATE_LIMIT_TIERS[name].followsDeploymentCeiling, name).toBe(
        name === "public-file" ? "when-higher" : name !== "metered" && name !== "service",
      );
    }
  });

  it("takes the ceiling for a tier that follows it, and ignores it for metered", () => {
    expect(effectiveLimit(RATE_LIMIT_TIERS["authenticated-read"], undefined, 500)).toEqual({
      max: 500,
      timeWindow: "1 minute",
    });
    expect(effectiveLimit(RATE_LIMIT_TIERS.metered, undefined, 500)).toEqual({
      max: 30,
      timeWindow: "1 hour",
    });
  });

  it("🔒 a lowered ceiling beats a bespoke number", () => {
    // An operator turning the knob down is asking to get UNDER everything. The
    // adjustment happens before the comparison for exactly this case; comparing
    // first would have pinned the route to a bespoke value they were trying to
    // get beneath.
    expect(
      effectiveLimit(
        RATE_LIMIT_TIERS["public-unauthenticated"],
        { max: 60, timeWindow: "1 minute" },
        5,
      ),
    ).toEqual({ max: 5, timeWindow: "1 minute" });
    // And a raised ceiling still does not loosen a stricter bespoke number.
    expect(
      effectiveLimit(
        RATE_LIMIT_TIERS["public-unauthenticated"],
        { max: 5, timeWindow: "10 minutes" },
        1000,
      ),
    ).toEqual({ max: 5, timeWindow: "10 minutes" });
  });
});

describe("naming one endpoint two ways", () => {
  it("🔒 matches a prefix-root route with or without its trailing slash", () => {
    // Fastify calls it `/admin/exports`; the OpenAPI document calls it
    // `/admin/exports/`. The declared list is keyed by the document's spelling,
    // so a lookup from the route side missed precisely the endpoints registered
    // at a prefix root — five of the nineteen were silently not metered, and the
    // tier counts in the generated spec are what found it.
    expect(meteredReasonFor("POST /admin/exports/")).toBeTruthy();
    expect(meteredReasonFor("POST /admin/exports")).toBeTruthy();
  });

  it("treats HEAD as the GET it shadows", () => {
    // `exposeHeadRoutes` gives every GET a HEAD sibling that runs the same
    // handler, so it spends the same money.
    expect(meteredReasonFor("HEAD /admin/users/export")).toBe(
      meteredReasonFor("GET /admin/users/export"),
    );
  });

  it("does not match an endpoint that merely looks similar", () => {
    expect(meteredReasonFor("POST /admin/exports/jobs")).toBeUndefined();
    expect(meteredReasonFor("DELETE /admin/exports/")).toBeUndefined();
    // D49.6 — the public checkout endpoints spend and are deliberately not
    // metered. Asserted, so "not in the list" cannot become "fell out of the
    // list" without a test noticing.
    expect(meteredReasonFor("POST /checkout/")).toBeUndefined();
    expect(meteredReasonFor("POST /checkout/{orderId}/pay")).toBeUndefined();
    expect(meteredReasonFor("POST /checkout/pay-link")).toBeUndefined();
  });
});

describe("classifying an endpoint's audience", () => {
  it("is one definition, shared with the endpoint inventory", () => {
    expect(authClassOf(false, "/webhooks/stripe")).toBe("machine");
    // A webhook is machine-to-machine whether or not it declares a scheme.
    expect(authClassOf(true, "/webhooks/stripe")).toBe("machine");
    expect(authClassOf(false, "/content/x")).toBe("public");
    expect(authClassOf(true, "/admin/entries/")).toBe("admin");
    expect(authClassOf(true, "/me/orders")).toBe("user");
  });
});
