import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DENIED_PREFIXES,
  DENIED_ROUTES,
  isDeniedForImpersonation,
} from "../../../src/plugins/impersonation-denylist.js";

/**
 * A support session cannot reach a credential (M34 T34.1c).
 *
 * The forgotten route IS the vulnerability, which is why this is a rule rather
 * than a review checklist: a route added next year either falls under the
 * denied prefix, or is named, or this fails and says which one.
 *
 * The corpus is the generated endpoint inventory, so it is every route the app
 * actually serves rather than the ones somebody remembered to list.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");

interface Endpoint {
  method: string;
  path: string;
}

/** Every endpoint the app serves, from `npm run gen:inventory`'s artifact. */
function endpoints(): Endpoint[] {
  const yaml = readFileSync(join(REPO_ROOT, "docs/endpoints/endpoints.graph.yaml"), "utf8");
  const out: Endpoint[] = [];
  for (const m of yaml.matchAll(/^ {2}- id: (GET|POST|PATCH|PUT|DELETE) (\S+)$/gm)) {
    out.push({ method: m[1]!, path: m[2]! });
  }
  return out;
}

/**
 * The OpenAPI path shape (`{id}`) as Fastify writes it (`:id`), so a denial
 * declared against the route pattern is comparable with the inventory.
 */
const toRoutePattern = (path: string) =>
  path.replace(/\{(\w+)\}/g, ":$1").replace(/\/$/, "") || "/";

/**
 * Routes whose SHAPE says they touch a credential, a second factor, or the
 * identity a recovery flow depends on.
 *
 * Deliberately generous. A false positive here costs one line — either a denial
 * or an exemption with a reason — and a false negative costs an account.
 */
const CREDENTIAL_SHAPE =
  /(password|credential|2fa|two[-_]?factor|recovery|passkey|webauthn|totp|step-up|trusted-device|session|email|identit(y|ies)|phone|impersonate|logout)/i;

/**
 * The whole `/admin` surface is closed to an impersonated session by
 * `authenticateAdmin`, one layer above this denylist — so a credential-shaped
 * admin route is already unreachable and does not need naming here.
 *
 * That is a structural claim, not an assumption: `impersonation-start-stop.test.ts`
 * proves it against the sharpest case, an admin SUBJECT ranked below the
 * operator. If that refusal is ever relaxed, every route skipped here becomes
 * reachable at once — which is why the plugin still names
 * `POST /admin/users/:id/impersonate` explicitly. Nested impersonation is the
 * escalation, and the one worth covering twice.
 */
const CLOSED_BY_THE_ADMIN_WALL = (path: string) => path.startsWith("/admin/");

/**
 * Credential-shaped routes that an impersonated session may still call, each
 * with the reason. Empty is the goal; an entry is a decision.
 */
const ALLOWED_ANYWAY: Readonly<Record<string, string>> = {
  "POST /auth/otp/request":
    "pre-authentication. Anyone may ask for a code, and a support session is not what makes " +
    "that route reachable.",
  "POST /auth/otp/verify":
    "pre-authentication — it is how a session BEGINS, not something one does.",
  "POST /auth/google": "pre-authentication.",
  "POST /auth/2fa":
    "pre-authentication — the second step of a login that has not produced a session yet.",
  "POST /auth/2fa/webauthn/options": "pre-authentication.",
  "POST /auth/refresh":
    "refused for an impersonated session by its own handler, with a message that says why " +
    "(T34.1a). Denying it here would give the same answer in a less useful shape.",
  "POST /auth/password":
    "pre-authentication (M34 T34.4b). It is how a session BEGINS, and a support session calling " +
    "it proves nothing it did not already have — the credential still has to be the customer's, " +
    "and the result is an ordinary sign-in rather than a change to the account.",
  "POST /orders/lookup/phone":
    "a public read that changes nothing: a guest names an order by its number and the phone on " +
    "its delivery address and is answered its status. It writes no credential and no identity, " +
    "never reads `User.phone`, and a support session gains nothing by calling it that the " +
    "public does not have.",
  "POST /me/phones":
    "contact numbers (M54 T54.1, D54.4), not a sign-in identifier: `user-phone.service.ts` " +
    "never reads or writes `User.phone`, which is what OTP signs in with. Support may help " +
    "with them as with an address. Caught when `phone` joined the shape for F-010.",
  "PATCH /me/phones/:id":
    "contact numbers (M54 T54.1, D54.4), not a sign-in identifier: `user-phone.service.ts` " +
    "never reads or writes `User.phone`, which is what OTP signs in with. Support may help " +
    "with them as with an address. Caught when `phone` joined the shape for F-010.",
  "DELETE /me/phones/:id":
    "contact numbers (M54 T54.1, D54.4), not a sign-in identifier: `user-phone.service.ts` " +
    "never reads or writes `User.phone`, which is what OTP signs in with. Support may help " +
    "with them as with an address. Caught when `phone` joined the shape for F-010.",
  "POST /me/phones/:id/primary":
    "contact numbers (M54 T54.1, D54.4), not a sign-in identifier: `user-phone.service.ts` " +
    "never reads or writes `User.phone`, which is what OTP signs in with. Support may help " +
    "with them as with an address. Caught when `phone` joined the shape for F-010.",
  "POST /auth/impersonate/stop":
    "the way OUT. Denying the exit would trap the operator in the session until its TTL.",
};

describe("what a support session may never do (M34 T34.1c)", () => {
  const ALL = endpoints();

  it("reads the whole endpoint corpus, so the rule below is not vacuous", () => {
    expect(ALL.length).toBeGreaterThan(400);
    expect(ALL.some((e) => e.path.startsWith("/me/security/"))).toBe(true);
  });

  it("denies EVERY mutation under the security surface, with no exemptions", () => {
    const mutations = ALL.filter(
      (e) => e.path.startsWith("/me/security/") && e.method !== "GET",
    ).map((e) => `${e.method} ${toRoutePattern(e.path)}`);

    // The prefix is the point: this list grows on its own.
    expect(mutations.length).toBeGreaterThan(8);
    for (const route of mutations) {
      const [method, url] = route.split(" ") as [string, string];
      expect.soft(isDeniedForImpersonation(method, url), route).toBe(true);
    }
  });

  it("every credential-shaped mutation is denied, or says why it is not", () => {
    const offenders: string[] = [];
    for (const endpoint of ALL) {
      if (endpoint.method === "GET") continue;
      if (!CREDENTIAL_SHAPE.test(endpoint.path)) continue;
      if (CLOSED_BY_THE_ADMIN_WALL(endpoint.path)) continue;
      const url = toRoutePattern(endpoint.path);
      const key = `${endpoint.method} ${url}`;
      if (isDeniedForImpersonation(endpoint.method, url)) continue;
      if (key in ALLOWED_ANYWAY) continue;
      offenders.push(key);
    }
    expect(
      offenders,
      "these routes touch a credential, a second factor or the identity a recovery flow " +
        "depends on, and an impersonated session can still call them. Add the route to " +
        "DENIED_ROUTES in src/plugins/impersonation-denylist.ts, or to ALLOWED_ANYWAY in this " +
        `file WITH the reason it is safe:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("the admin wall it leans on covers real credential routes", () => {
    // If this ever returns nothing, the skip above has quietly stopped
    // excusing anything and the clause should go rather than linger.
    const behindTheWall = ALL.filter(
      (e) =>
        e.method !== "GET" && CREDENTIAL_SHAPE.test(e.path) && CLOSED_BY_THE_ADMIN_WALL(e.path),
    );
    expect(behindTheWall.length).toBeGreaterThan(0);
    expect(behindTheWall.map((e) => `${e.method} ${e.path}`)).toContain(
      "PATCH /admin/users/{id}/email",
    );
  });

  it("every exemption still names a real route — a stale one is a hole", () => {
    const live = new Set(ALL.map((e) => `${e.method} ${toRoutePattern(e.path)}`));
    expect(Object.keys(ALLOWED_ANYWAY).filter((key) => !live.has(key))).toEqual([]);
  });

  it("every NAMED denial still names a real route", () => {
    const live = new Set(ALL.map((e) => `${e.method} ${toRoutePattern(e.path)}`));
    const stale = DENIED_ROUTES.filter((r) => !live.has(`${r.method} ${r.url}`)).map(
      (r) => `${r.method} ${r.url}`,
    );
    expect(stale).toEqual([]);
  });

  it("gives a reason for every named denial, and a prefix that exists", () => {
    for (const route of DENIED_ROUTES) {
      expect.soft(route.reason.length, `${route.method} ${route.url}`).toBeGreaterThan(30);
    }
    for (const prefix of DENIED_PREFIXES) {
      expect
        .soft(
          ALL.some((e) => e.path.startsWith(`${prefix}/`)),
          prefix,
        )
        .toBe(true);
    }
  });

  it("never denies a READ — a support session sees what the customer sees", () => {
    for (const endpoint of ALL.filter((e) => e.method === "GET")) {
      expect.soft(isDeniedForImpersonation("GET", toRoutePattern(endpoint.path))).toBe(false);
    }
  });
});
