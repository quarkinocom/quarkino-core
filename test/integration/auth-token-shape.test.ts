import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

/**
 * No authorisation data enters a token (M33 T33.4d).
 *
 * The precedent platform packed roles into its JWT payload until the token
 * could no longer be parsed. The failure is not really about size: a token that
 * carries what a caller MAY DO is a token that keeps saying so after the answer
 * changes, so revoking a role means waiting out an expiry. T33.4b resolves
 * capabilities and memberships from rows on every request precisely so that a
 * suspension lands on the next one — and that property is only true while the
 * token stays a name.
 *
 * So this file asserts two different things, because either alone is weak.
 *
 * **What the tokens ARE.** Minted for real, decoded, and checked against an
 * allow-list — not a denylist, which misses the claim nobody thought of. Proved
 * against a user in twenty organisations, so a payload that grew with
 * memberships would be caught by the shape AND by the size.
 *
 * **Where tokens are MADE.** A runtime test covers the five `jwt.sign` calls
 * that exist today and says nothing about the sixth. The source guard below
 * reads every call site out of `src/` and fails on a claim outside the
 * declared set, which is what makes this permanent rather than a snapshot.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../../test/helpers/db.js");
const { issueTokenPair } = await import("../../src/services/auth/token.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

/**
 * Every claim any token in this system may carry.
 *
 * `userId` is a NAME — the one thing a token is allowed to be. `purpose`,
 * `ctx` and `challenge` belong to the short-lived challenge tokens (2FA login,
 * WebAuthn registration and authentication, step-up), and none of them says
 * what the holder may do. `iat` and `exp` are the JWT's own.
 *
 * Adding a name here is the deliberate act. Adding one to a payload without
 * adding it here fails the source guard at the bottom of this file.
 */
const ALLOWED_CLAIMS = [
  "userId",
  "purpose",
  "ctx",
  "challenge",
  /**
   * M34 T34.1a — the operator acting as `userId`.
   *
   * Added deliberately, and it belongs here for the same reason `userId` does:
   * it is a NAME. It says who is answerable for the request, never what they
   * may do — the operator's own rights are still resolved from rows on every
   * request, so revoking or expiring them ends the session on the next one.
   *
   * The test against the rule is the one below it: a claim called
   * `impersonatorCapabilities` would be the same idea gone wrong, and the
   * allow-list is what makes adding it an act rather than an accident.
   */
  "impersonatorId",
  /**
   * M64 T64.1 — that this visit is the READ-ONLY kind.
   *
   * The claim that most looks like it breaks the rule, so the argument is
   * written out. It is a RESTRICTION, not a grant, and the two fail in opposite
   * directions: a stale or wrong `readOnly` refuses writes the holder could
   * have made, and its ABSENCE is only the pre-M64 default that every writing
   * visit already had. There is no value of this claim that lets somebody do
   * more than the token they hold already allowed.
   *
   * And the right it depends on is still resolved from rows on every request:
   * `assertImpersonationStillLive` asks for `impersonation.readonly.create` or
   * `impersonation.create` according to this claim, so revoking either ends the
   * session on the next request exactly as before. The claim says WHICH VISIT
   * THIS IS. It does not say what the holder may do.
   */
  /**
   * M64 T64.5 — this 2FA challenge was raised by suspicion rather than by
   * policy.
   *
   * On the same argument as `readOnly` directly above, and it is the second
   * claim here that only ever RESTRICTS: it decides whether an emailed code may
   * satisfy the challenge and whether the soft lockout applies. Its absence is
   * the ordinary policy challenge every token before M64 already was. Nothing
   * about what the holder may DO is in it — a challenge token is not a session
   * and the auth guards refuse any token carrying a purpose.
   */
  "risk",
  "readOnly",
  /**
   * M64 T64.2 — which visit this is.
   *
   * A NAME, like `userId` and `impersonatorId`, and the most inert of the
   * three: it identifies the session for the audit trail and is read by nothing
   * that makes a decision. A visit has no row, so this is the only place the
   * identity of one can live.
   */
  "visitId",
  /**
   * #838 — the CHALLENGE's own identity, so it can be spent once.
   *
   * A name, and the narrowest kind: it identifies one login attempt and says
   * nothing about the account or what it may do. It cannot grant — a `jti`
   * nobody has spent is worth exactly what the challenge was worth, and a `jti`
   * that has been spent is worth less. Its absence is the pre-#838 default, in
   * which a challenge was redeemable for its whole five minutes, so an omitted
   * claim cannot buy more than the old token already gave.
   */
  "jti",
  /**
   * #864 — which SESSION this token belongs to.
   *
   * A name, in the same sense `userId` is one: it says which `RefreshToken` row
   * this token was minted beside, never what the holder may do. Every right is
   * still resolved from rows on the request.
   *
   * 🔴 And it fails in the RESTRICTING direction, which is the test this rule
   * actually applies. A wrong or stale `sid` refuses a session that might have
   * been live; it cannot make a revoked one live, because the guard reads the
   * row and the row says `revokedAt`. Its absence is the pre-#864 default —
   * honoured until the token expires — so a stripped claim buys exactly the
   * fifteen minutes the defect already gave, and nothing mints one without it.
   */
  "sid",
  "iat",
  "exp",
] as const;

/**
 * The claims a plain ACCESS token carries. Narrower still: a session is a name,
 * a lifetime — and, since #864, WHICH session it is.
 *
 * 🔴 `sid` was added deliberately and this pin is where the deliberation had to
 * happen, which is the pin working rather than the pin being in the way. The
 * rule it defends is "a token carries a name, never an answer about access", and
 * `sid` is a name in exactly the sense `userId` is: it says which `RefreshToken`
 * row this token was minted beside. Every right is still resolved from rows on
 * every request.
 *
 * It also fails in the RESTRICTING direction, which is the test M34 T34.1a's
 * `readOnly` entry sets out. A wrong or stale `sid` refuses a session that might
 * have been live; nothing about it can make a revoked session live, because the
 * guard reads the row and the row is what says `revokedAt`.
 */
const ACCESS_TOKEN_CLAIMS = ["userId", "sid", "iat", "exp"] as const;

/**
 * Words that would mean the token had started answering "what may you do".
 * A denylist is useless as the RULE — the allow-list above is the rule — but it
 * is a good second reading of a real payload, because it names the specific
 * mistake this task exists to prevent.
 */
const FORBIDDEN_SUBSTRINGS = [
  "role",
  "capabilit",
  "permission",
  "organization",
  "organisation",
  "membership",
  "scope",
  "grant",
  "admin",
];

function claimsOf(token: string): string[] {
  const decoded = app.jwt.decode(token) as Record<string, unknown> | null;
  expect(decoded, "the token did not decode").not.toBeNull();
  return Object.keys(decoded!).sort();
}

/** A user who belongs to `count` organisations, each with a role that grants something. */
async function userInOrganizations(count: number): Promise<{ id: string; email: string }> {
  const user = await prisma.user.create({
    data: {
      email: `tok-${Date.now()}-${Math.random().toString(36).slice(2)}@x.com`,
      role: "ADMIN",
    },
  });
  for (let i = 0; i < count; i += 1) {
    const role = await prisma.role.create({
      data: {
        key: `tok_role_${i}_${Math.random().toString(36).slice(2)}`,
        name: `R${i}`,
        level: 10,
      },
    });
    await prisma.roleCapability.create({ data: { roleId: role.id, capability: "content:manage" } });
    const org = await prisma.organization.create({
      data: { key: `tok-org-${i}-${Math.random().toString(36).slice(2)}`, name: `Org ${i}` },
    });
    await prisma.membership.create({
      data: { userId: user.id, organizationId: org.id, roleId: role.id },
    });
  }
  return { id: user.id, email: user.email! };
}

describe("no authorisation data enters a token (M33 T33.4d)", () => {
  describe("the access token", () => {
    it("carries a name and a lifetime, and nothing else (AC2)", async () => {
      const user = await userInOrganizations(0);
      const { accessToken } = await issueTokenPair(app, user.id, {});

      // The ALLOW-LIST, asserted exactly. A claim added to the payload — any
      // claim, including one nobody has thought of — fails here.
      expect(claimsOf(accessToken)).toEqual([...ACCESS_TOKEN_CLAIMS].sort());
    });

    it("says nothing about roles or organisations, with the user in twenty (AC1)", async () => {
      const user = await userInOrganizations(20);
      expect(await prisma.membership.count({ where: { userId: user.id } })).toBe(21); // +root

      const { accessToken } = await issueTokenPair(app, user.id, {});
      expect(claimsOf(accessToken)).toEqual([...ACCESS_TOKEN_CLAIMS].sort());

      // And the payload's own text mentions none of it — the second reading,
      // over the decoded body rather than over the key names.
      const body = JSON.stringify(app.jwt.decode(accessToken)).toLowerCase();
      for (const word of FORBIDDEN_SUBSTRINGS) {
        expect(body, `the token payload mentions "${word}"`).not.toContain(word);
      }
    });

    it("is the SAME SIZE whether the user is in one organisation or twenty (AC3)", async () => {
      const [lonely, joined] = [await userInOrganizations(0), await userInOrganizations(20)];
      const small = (await issueTokenPair(app, lonely.id, {})).accessToken;
      const large = (await issueTokenPair(app, joined.id, {})).accessToken;

      // The assertion that matters: identical, because neither the id nor the
      // claim set varies with membership. A payload that grew even slightly
      // with organisations would fail here long before it grew enough to break
      // a header limit — which is how the precedent platform found out.
      expect(large.length).toBe(small.length);
    });

    it("stays well inside a header, in absolute terms (AC3)", async () => {
      const user = await userInOrganizations(20);
      const { accessToken } = await issueTokenPair(app, user.id, {});
      // Headroom over the ~230 bytes a `{userId, iat, exp}` HS256 token needs,
      // and far below the 4KB a proxy typically allows per header. The bound is
      // absolute so it still means something if the relative test above is ever
      // weakened.
      expect(accessToken.length).toBeLessThan(400);
    });

    it("differs between two users, so the size test above is not comparing a constant", async () => {
      const [a, b] = [await userInOrganizations(0), await userInOrganizations(0)];
      expect((await issueTokenPair(app, a.id, {})).accessToken).not.toBe(
        (await issueTokenPair(app, b.id, {})).accessToken,
      );
    });
  });

  describe("the refresh token", () => {
    it("is opaque — not a JWT, and therefore carries nothing at all", async () => {
      const user = await userInOrganizations(20);
      const { refreshToken } = await issueTokenPair(app, user.id, {});

      // A refresh token is a random string whose meaning lives in a row. There
      // is no payload to leak into, and this pins that: the day it becomes a
      // JWT is the day it needs the same audit as the access token.
      expect(refreshToken).not.toContain(".");
      // `decode` THROWS on a non-JWT rather than returning null, so the refusal
      // is what proves the token is opaque.
      expect(() => app.jwt.decode(refreshToken)).toThrow(/malformed/i);
    });
  });

  describe("the challenge tokens", () => {
    it("carry a purpose and a challenge — never an answer about access", async () => {
      const user = await userInOrganizations(20);
      const { mintTwoFactorChallenge } =
        await import("../../src/services/security/two-factor-login.service.js");
      // It returns the token itself. The earlier `typeof … === "string"` guard
      // here narrowed the else branch to `never` — written against a union the
      // function does not have, and invisible until `test/` entered the gate.
      const challengeToken = mintTwoFactorChallenge(app, user.id, "admin");

      const claims = claimsOf(challengeToken);
      expect(claims.every((c) => (ALLOWED_CLAIMS as readonly string[]).includes(c))).toBe(true);
      expect(claims).toContain("purpose");
      // The point: a 2FA challenge names the surface it is for, not the powers
      // the holder would have once through it.
      expect(claims).not.toContain("capabilities");
    });
  });

  // -------------------------------------------------------------------------
  // Where tokens are MADE. The five call sites that exist, and the sixth.
  // -------------------------------------------------------------------------

  describe("no call site can introduce a new claim", () => {
    const REPO_ROOT = join(import.meta.dirname, "../..");
    /** Every file that mints a token, and the object literal each one signs. */
    const SIGN_SITES = [
      "src/services/auth/token.service.ts",
      "src/services/security/two-factor-login.service.ts",
      "src/services/security/step-up.service.ts",
      "src/services/security/webauthn.service.ts",
      // M34 T34.1a. Found by the guard below the moment it was written, which
      // is the whole reason the guard reads the tree rather than a list.
      "src/services/auth/impersonation.service.ts",
    ];

    /** The claim names a `jwt.sign({ … })` literal sets, read out of the source. */
    function claimsSignedIn(source: string): string[] {
      const names = new Set<string>();
      for (const match of source.matchAll(/jwt\.sign\(\s*\{([^}]*)\}/g)) {
        // Both forms, because the claim that matters most is written in the one
        // a `(\w+)\s*:` pattern misses: `{ userId }` is shorthand and has no
        // colon, so a keyed-only regex reports that the access token signs
        // nothing at all.
        for (const part of match[1]!.split(",")) {
          const name = /^\s*(\w+)/.exec(part)?.[1];
          if (name) names.add(name);
        }
      }
      return [...names];
    }

    it("finds every sign site, so the rule below is not vacuous", () => {
      const all = SIGN_SITES.flatMap((f) =>
        claimsSignedIn(readFileSync(join(REPO_ROOT, f), "utf8")),
      );
      expect(all.length).toBeGreaterThan(0);
      expect(all).toContain("userId");
    });

    it("every claim any call site signs is on the allow-list", () => {
      const offenders: string[] = [];
      for (const file of SIGN_SITES) {
        for (const claim of claimsSignedIn(readFileSync(join(REPO_ROOT, file), "utf8"))) {
          if (!(ALLOWED_CLAIMS as readonly string[]).includes(claim)) {
            offenders.push(`${file} → "${claim}"`);
          }
        }
      }
      expect(
        offenders,
        `these put a claim into a token that ALLOWED_CLAIMS does not list. A token ` +
          `is a name, not an answer about access: anything role-, capability- or ` +
          `organisation-shaped belongs in a row that is read per request, so a ` +
          `revocation takes effect on the next one rather than at the next expiry:\n  ` +
          offenders.join("\n  "),
      ).toEqual([]);
    });

    it("flags a claim that is not on the list", () => {
      // The rule proved against a payload nobody wrote — otherwise this file
      // would pass by checking nothing.
      const fixture = `const t = fastify.jwt.sign({ userId, capabilities: [...held] }, opts);`;
      const claims = claimsSignedIn(fixture);
      expect(claims).toContain("capabilities");
      expect(claims.every((c) => (ALLOWED_CLAIMS as readonly string[]).includes(c))).toBe(false);
    });

    it("no sign site was missed — every `jwt.sign` in src/ is listed above", () => {
      // A call site added in a NEW file would otherwise never be read. This
      // walks the tree rather than trusting the list.
      const found = walkForSignCalls(join(REPO_ROOT, "src"));
      const listed = new Set(SIGN_SITES);
      const missing = found.filter((f) => !listed.has(f));
      expect(
        missing,
        `these mint tokens and are not in SIGN_SITES, so their claims are never ` +
          `checked:\n  ${missing.join("\n  ")}`,
      ).toEqual([]);
    });

    function walkForSignCalls(dir: string): string[] {
      const out: string[] = [];
      for (const name of readdirSync(dir)) {
        if (name === "generated" || name === "node_modules") continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) out.push(...walkForSignCalls(full));
        else if (name.endsWith(".ts") && readFileSync(full, "utf8").includes("jwt.sign(")) {
          out.push(full.slice(REPO_ROOT.length + 1));
        }
      }
      return out;
    }
  });
});
