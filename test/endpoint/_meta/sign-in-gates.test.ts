import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";

/**
 * Every path that issues a session declares the gate that let it (W4.1).
 *
 * ## The sentence this file exists for
 *
 * > A session is issued to an account that was never asked whether it may have
 * > one, or was asked a different question from the door next to it.
 *
 * That is #834 and #835 together. `issueTokenPair` is the only way a session
 * comes into existence, so the population is its call sites, and what each row
 * claims is which function asked the two questions before it:
 *
 *  - **eligibility** — `accountMaySignIn`: not deleted, `ACTIVE`, and on the
 *    admin surface an `ADMIN`. Measured before this wave: written four times,
 *    agreed three times, absent from two of the four doors.
 *  - **the second factor** — `userRequiresSecondFactor`, which is the composition
 *    the password and OTP doors do and the Google door does not.
 *
 * ## 🔴 Anchored on the call site, and delegation-aware in its first commit
 *
 * Two of the five sites do not run either gate themselves and are not defects:
 * `postPasswordLogin` and `loginAdmin` both hand the decision to
 * `signInWithPassword` and mint the pair from the outcome it returns. A registry
 * that inspected only the enclosing function would call both offenders, and the
 * tempting repair — moving sign-in policy into a controller to satisfy a test —
 * is worse than the thing it fixes.
 *
 * Wave 1 learned this the expensive way: an exemption registry whose every
 * instrument inspects a NODE cannot see a delegation living in an EDGE. So
 * `DELEGATES_TO` is here from the start rather than after a false positive, and
 * the test reads the function that actually asks.
 *
 * Keys are `file::function`, never `file:line` (#1084) — a line number is a
 * property of everything above a site rather than of the site.
 */

/** What a sign-in site has to have asked before a session exists. */
interface Gate {
  /** The function that asks, when it is not the site's own. */
  delegatesTo?: string;
  /** Why this site is entitled to a session. Required. */
  why: string;
  /** A gate this site does NOT run, with the issue that owns the repair. */
  missing?: { eligibility?: number; secondFactor?: number };
  /**
   * This row is a DELEGATE rather than an issuing site — it is here because two
   * other rows point at it, and it mints no pair of its own.
   *
   * 🔴 An explicit field, because the first version of the staleness check below
   * recognised it by matching prose in `why`. A check keyed on a sentence is the
   * #972 shape: the sentence is free to be rewritten and the check silently
   * stops describing anything.
   */
  isDelegateOnly?: true;
}

const SIGN_IN_SITES: Readonly<Record<string, Gate>> = {
  "src/services/auth/password-login.ts::signInWithPassword": {
    why: "The reference door. `accountMaySignIn` decides eligibility and `userRequiresSecondFactor` composes the second step; every other path here is measured against this one. It mints no pair itself — its two callers do, and both declare it as their delegate.",
    isDelegateOnly: true,
  },
  "src/controllers/auth/auth.controller.ts::postPasswordLogin": {
    delegatesTo: "signInWithPassword",
    why: "Mints the pair from the outcome the service returned. The decision happened in the service, which is why this is a delegation and not an offender.",
  },
  "src/services/auth/admin-auth.service.ts::loginAdmin": {
    delegatesTo: "signInWithPassword",
    why: "The admin surface of the same door, passing `context: 'admin'` so the eligibility rule adds the ADMIN clause. What stays here is the success notification and the profile this surface answers with.",
  },
  "src/services/security/two-factor-login.service.ts::completeTwoFactorLogin": {
    why: "The redemption. `accountMaySignIn(user, surface)` runs against the surface the CHALLENGE carries, so an account demoted or disabled between minting and redemption is refused. The second factor is not re-asked because presenting it is what this function is.",
  },
  "src/services/auth/auth.service.ts::verifyOtpAndLogin": {
    why: "Composes the second factor, and asks `accountMaySignIn` AFTER the code is consumed (#835) — a refusal must not leave a live code behind, and it answers with the same `InvalidOtpError` a wrong code gives so it is not an oracle for which accounts are banned.",
  },
  "src/services/identity/handoff.ts::exchangeSessionHandoff": {
    why: "The exchange of a hand-off code (M81 T81.11). Asks `accountMaySignIn` AFTER the code is spent by one conditional write, as `verifyOtpAndLogin` does and for its reason: a refusal leaves no live code, and it is answered `auth.handoff_invalid` as a wrong code is. Composes the second factor with `isTrustedDevice` honoured: the code is a module's word and nothing the person knows.",
  },
  "src/services/auth/google-auth.service.ts::loginWithGoogle": {
    why: "Asks `accountMaySignIn` before `recordGoogleLogin` writes anything (#835), and composes the second factor with `isTrustedDevice` honoured, as `verifyOtpAndLogin` does (#834). Records a `LoginAttempt` so the door is visible to the soft lockout and to the security feed. Since M81 T81.22 the account is found and linked through the identity service (provider `google`), which refuses a deactivated account on its own for a known subject; BOTH gates are still asked here, in this function, whichever way the account was found, because the service composes no second factor and a session is issued by this door and not by it.",
  },
};

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\n")
    .filter((f) => f.endsWith(".ts") && !f.includes(".test.") && !f.startsWith("src/generated/"));
}

/** Function blocks with exact offsets — see `role-lookups.test.ts` for why not `indexOf`. */
function spansOf(source: string) {
  const blocks = functionBlocks(source);
  let at = source.length - blocks.reduce((n, b) => n + b.source.length, 0);
  return blocks.map((b) => {
    const start = at;
    at += b.source.length;
    return { name: b.name, start, end: at, source: b.source };
  });
}

/** Every function that calls `issueTokenPair`, keyed `file::function`. */
function issuingSites(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    if (file.endsWith("token.service.ts")) continue; // where it is defined
    const source = readFileSync(file, "utf8");
    const spans = spansOf(source);
    for (const match of source.matchAll(/\bissueTokenPair\s*\(/g)) {
      const owner = spans.find((s) => match.index >= s.start && match.index < s.end);
      if (owner) found.push(`${file}::${owner.name}`);
    }
  }
  return [...new Set(found)].sort();
}

/** The body of the function a row's gate actually lives in. */
function guardingSource(key: string): string | undefined {
  const [file, fn] = key.split("::");
  const blocks = functionBlocks(readFileSync(file!, "utf8"));
  const delegate = SIGN_IN_SITES[key]?.delegatesTo;
  if (!delegate) return blocks.find((b) => b.name === fn)?.source;
  // A delegate is resolved in the file it is declared in, which is not always
  // the caller's — `signInWithPassword` is imported by both of its callers.
  for (const candidate of sourceFiles()) {
    const block = functionBlocks(readFileSync(candidate, "utf8")).find((b) => b.name === delegate);
    if (block) return block.source;
  }
  return undefined;
}

describe("every path that issues a session declares its gate (W4.1)", () => {
  it("no issuing site is undeclared", () => {
    const undeclared = issuingSites().filter((key) => !(key in SIGN_IN_SITES));
    expect(
      undeclared,
      "A function that calls `issueTokenPair` and does not say which gate let it. A session is the " +
        "thing this registry exists to account for, so a new one has to arrive with an answer to " +
        "both questions — or a declared `missing` naming the issue that owns it:\n\n" +
        `${undeclared.map((u) => `  ${u}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("no declaration describes a site that no longer issues a session", () => {
    const live = issuingSites();
    const stale = Object.keys(SIGN_IN_SITES).filter(
      (key) => !live.includes(key) && !SIGN_IN_SITES[key]!.isDelegateOnly,
    );
    expect(
      stale,
      `These rows describe a site the census no longer finds:\n\n${stale.map((s) => `  ${s}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("every site that does not declare a gap runs the eligibility rule", () => {
    const offenders: string[] = [];
    for (const [key, gate] of Object.entries(SIGN_IN_SITES)) {
      if (gate.missing?.eligibility) continue;
      const source = guardingSource(key);
      if (!source?.includes("accountMaySignIn("))
        offenders.push(`${key}${gate.delegatesTo ? ` (via ${gate.delegatesTo})` : ""}`);
    }
    expect(
      offenders,
      "This site issues a session without asking whether the account may have one. The rule is " +
        "`accountMaySignIn` in `src/services/auth/sign-in-gate.ts` — one function, because it was " +
        "four and two of the four were silent:\n\n" +
        `${offenders.map((o) => `  ${o}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("every site that does not declare a gap composes the second factor", () => {
    const offenders: string[] = [];
    for (const [key, gate] of Object.entries(SIGN_IN_SITES)) {
      if (gate.missing?.secondFactor) continue;
      // The redemption IS the second factor; asking it to compose one again
      // would be asking for a third.
      if (key.includes("completeTwoFactorLogin")) continue;
      const source = guardingSource(key);
      if (!source?.includes("userRequiresSecondFactor(")) {
        offenders.push(`${key}${gate.delegatesTo ? ` (via ${gate.delegatesTo})` : ""}`);
      }
    }
    expect(
      offenders,
      "This site issues a session without composing the second factor a door next to it composes. " +
        "A second factor exists to survive compromise of the first one, so the account is only as " +
        `protected as the weakest enabled method:\n\n${offenders.map((o) => `  ${o}`).join("\n")}\n`,
    ).toEqual([]);
  });

  it("every delegate names a function some site actually delegates to", () => {
    // 🔴 The `isDelegateOnly` escape hatch, kept honest. A row exempt from the
    // staleness check because it mints nothing has to be pointed at by a row
    // that does — otherwise the flag is a way to keep a declaration about code
    // nobody reaches, which is the thing the staleness check exists to stop.
    const pointedAt = new Set(
      Object.values(SIGN_IN_SITES)
        .map((g) => g.delegatesTo)
        .filter(Boolean),
    );
    const orphaned = Object.entries(SIGN_IN_SITES)
      .filter(([key, g]) => g.isDelegateOnly && !pointedAt.has(key.split("::")[1]))
      .map(([key]) => key);
    expect(
      orphaned,
      `A delegate-only row nothing delegates to:\n\n  ${orphaned.join("\n  ")}\n`,
    ).toEqual([]);
  });

  it("every declared gap names the issue that owns it", () => {
    const unowned = Object.entries(SIGN_IN_SITES)
      .filter(([, g]) => g.missing && !g.missing.eligibility && !g.missing.secondFactor)
      .map(([key]) => key);
    expect(unowned, "a declared gap with no issue behind it").toEqual([]);
  });

  it("every declaration gives a reason", () => {
    const bare = Object.entries(SIGN_IN_SITES)
      .filter(([, g]) => g.why.trim().length < 40)
      .map(([key]) => key);
    expect(
      bare,
      `a declaration without a reason excuses the wrong thing:\n${bare.join("\n")}`,
    ).toEqual([]);
  });

  it("the census still finds the sites — the rules are not green by an empty list", () => {
    // 🔴 Non-vacuity. Every clause above is satisfied by a census that returns
    // nothing, which is the one way to pass them that hides the whole problem.
    expect(
      issuingSites().length,
      "The census found (almost) no sign-in sites. Before lowering this floor, check that " +
        "`functionBlocks` still splits these files — a splitter returning an empty list reports " +
        "zero offenders with total confidence.",
    ).toBeGreaterThanOrEqual(4);
  });
});
