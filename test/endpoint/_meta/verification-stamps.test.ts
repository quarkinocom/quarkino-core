import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every place this system stamps something VERIFIED, and what proof it consumed (#1086).
 *
 * ## The sentence this file exists for
 *
 * > A verification timestamp is a claim that somebody proved control of
 * > something. If the write that sets it did not consume a proof, the column is
 * > not a fact about the world — it is a fact about the code path, and every
 * > gate downstream is reading it as the first.
 *
 * #1086 is that defect from the other side: `User.phoneVerifiedAt` was READ by
 * the privacy export and the admin mapper, the schema's own note called it the
 * thing that governs the login identifier, and **no flow in the tree ever wrote
 * it**. Meanwhile `PATCH /me/profile` wrote `User.phone` — which
 * `identifiers.ts` resolves and `password-login.ts` signs in with — on nobody's
 * word at all. A column that is always null is the benign half; the dangerous
 * half is the next person making it non-null from a path that proved nothing,
 * and no test would have noticed.
 *
 * ## What the rows record
 *
 * The population is DERIVED: every `…VerifiedAt:` assigned `new Date()`
 * anywhere under `src/`. Each site is attributed to its enclosing exported
 * function, and each function needs a row naming the PROOF its caller had to
 * present. A new stamp with no row fails; a row whose function has stopped
 * stamping fails too, so this list cannot rot quietly in either direction.
 *
 * `proof` is the vocabulary, and the three values are not a severity scale:
 *
 * - `round-trip` — the caller returned a secret sent to the address or number
 *   being stamped. The only kind that proves control of the identifier itself.
 * - `provider` — a third party this instance has chosen to trust asserted it.
 * - `operator` — a human with authority vouched for it. A real answer, and an
 *   audited one, but it is the operator's word and not the holder's.
 *
 * ## What this cannot see
 *
 * A stamp written with something other than a literal `new Date()` — a variable
 * holding one, a value copied from another row, a raw SQL migration. The
 * migration case is real and deliberate: `20260920160000_pending_phone_change`
 * backfills nothing precisely so that no number is marked proved by a file.
 * One migration does write a stamp, and is recorded here because nothing below
 * can see it: `20261013050928_google_identities_into_external_identities` (M81
 * T81.22) sets `external_identities.verified_at` on each row it copies. It
 * proves nothing new and claims nothing new: the value is the old link's own
 * `created_at`, the moment a Google token for that subject was verified
 * (`provider`), copied and not `now()`.
 *
 * It also says nothing about whether a READER of these columns gates on them
 * correctly. `UserPhone.verifiedAt` has no writer at all and is exposed as null
 * by `/me/phones` on purpose (M54 D54.4) — a column with no stamp cannot be a
 * false one, and it appears nowhere below because nothing assigns it.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const SRC = join(REPO, "src");

/** `…VerifiedAt:` given a fresh timestamp. A read or a mapping is not a stamp. */
const STAMP = /\b(\w*[Vv]erifiedAt)\s*:\s*[^,;\n]*new Date\(\)/;
const EXPORTED_FN = /^export (?:async )?function (\w+)/;

interface Row {
  readonly proof: "round-trip" | "provider" | "operator";
  readonly reason: string;
}

const STAMPS: Record<string, Row> = {
  applyPendingPhoneChange: {
    proof: "round-trip",
    reason:
      "🔴 #1086 — the write this file was born for, and until M80 T80.9 the only one that set " +
      "`phoneVerifiedAt`. " +
      "It runs once `confirmPhoneChange` has found the pending row by the peppered hash of a code " +
      "sent by SMS to the number being stamped, inside its window, belonging to this account. " +
      "The number and the stamp land in one statement together with the clearing of the pending " +
      "state, so there is no moment at which a number is committed unproved.",
  },
  stampPhoneVerified: {
    proof: "round-trip",
    reason:
      "The present number, proved by a code `POST /me/profile/phone/code` sent to it. It runs once " +
      "`confirmPhoneChange` has found the caller's row by the hash of that code, inside its window, " +
      "and the number is a condition of the write: one replaced meanwhile is not stamped.",
  },
  attachVerifiedPhoneToUser: {
    proof: "provider",
    reason:
      "M81 T81.11 — a number an identity provider vouches for (`identityApi.attachVerifiedPhone`, " +
      "AC7): a messenger's 'share my number', which the messenger itself verified when the " +
      "person registered there. It is the phone's equivalent of `recordGoogleLogin` stamping an " +
      "email on Google's word. The caller is a module that verified the provider's message, the " +
      "account must hold an identity of that provider, and a number the account already has " +
      "that differs is never replaced. No operator reaches it: there is no route.",
  },
  createUserByPhone: {
    proof: "round-trip",
    reason:
      "M80 T80.9 — the account a first sign-in by phone makes. It is called by " +
      "`verifyOtpAndLogin` only after `verifyOtp` matched the peppered hash of a code that was " +
      "sent by SMS to this very number, and the number and the stamp are one insert. The same " +
      "proof as the change above, at the moment the account begins.",
  },
  recordSuccessfulPhoneLogin: {
    proof: "round-trip",
    reason:
      "M80 T80.9 — an existing account signing in by a code sent to its phone. The code came " +
      "back from the number the row already holds, which is the round trip; a number an operator " +
      "typed in is proved the first time its owner signs in by it. It stamps the PHONE and not " +
      "the email, which is the mistake `recordSuccessfulLogin` would have made here.",
  },
  applyPendingEmailChange: {
    proof: "round-trip",
    reason:
      "The email change's equivalent (M34 T34.6b): the caller followed a link carrying a 32-byte " +
      "token that was mailed to the new address, and the swap plus the stamp are one statement.",
  },
  markEmailVerified: {
    proof: "round-trip",
    reason:
      "The verification link for an address the account already claims. Different question from " +
      "the change above — that one MOVES the address — and the same proof.",
  },
  setUserEmail: {
    proof: "operator",
    reason:
      "An operator moving a customer's address, with `verified` as their explicit answer. Note " +
      "the shape: `verified: false` writes NULL rather than leaving the old stamp in place, so " +
      "an operator who does not vouch actively un-verifies. The old address is notified first " +
      "(`account.email_changed_by_support`, #816) because this is the one stamp whose subject is " +
      "not in the room.",
  },
  createUserByAdmin: {
    proof: "operator",
    reason:
      "Back-office account creation, where `emailVerified` is the admin ticking a box for a " +
      "customer they took the details from. Deliberately opt-IN: omitted means unverified and " +
      "the welcome flow issues a link, so the lazy path is the honest one.",
  },
  recordSuccessfulLogin: {
    proof: "round-trip",
    reason:
      "Completing an OTP sign-in IS a round trip to the address: the code was mailed there and " +
      "came back. Guarded by `alreadyEmailVerified` so it writes once rather than on every " +
      "login, which keeps the timestamp meaning *when it was proved*.",
  },
  recordGoogleLogin: {
    proof: "provider",
    reason:
      "Google asserted the address, and `markEmailVerified` is passed only when the ID token's " +
      "own `email_verified` claim is true — never merely because the sign-in succeeded. This is " +
      "the instance choosing to trust an identity provider, which is a smaller claim than a " +
      "round trip and is recorded as a different kind for that reason.",
  },
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "generated" || entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

interface Site {
  readonly fn: string;
  readonly where: string;
  readonly column: string;
}

function stampSites(): Site[] {
  const out: Site[] = [];
  for (const file of sourceFiles(SRC)) {
    const lines = readFileSync(file, "utf8").split("\n");
    let fn = "(top level)";
    lines.forEach((line, index) => {
      const declared = EXPORTED_FN.exec(line);
      if (declared) fn = declared[1]!;
      const stamp = STAMP.exec(line);
      if (stamp) {
        out.push({
          fn,
          column: stamp[1]!,
          where: `${relative(REPO, file)}:${index + 1}`,
        });
      }
    });
  }
  return out;
}

describe("a verification stamp names the proof it consumed (#1086)", () => {
  const sites = stampSites();

  it("finds the stamps at all, so an empty census cannot pass", () => {
    // The measurement's own floor. A regex that stopped matching would make
    // every assertion below vacuously true, and the failure would look like
    // success — which is the shape this file is otherwise built to catch.
    expect(sites.length, "no verification stamp found anywhere under src/").toBeGreaterThan(5);
    expect(new Set(sites.map((s) => s.column))).toEqual(
      new Set(["emailVerifiedAt", "phoneVerifiedAt"]),
    );
  });

  it("every stamping function is declared, with its proof", () => {
    const undeclared = sites.filter((s) => !STAMPS[s.fn]);
    expect(
      undeclared.map((s) => `${s.fn} (${s.where}) stamps ${s.column} and is not in STAMPS`),
      "a new verification stamp must say what proof its caller presented",
    ).toEqual([]);
  });

  it("every declared function still stamps something", () => {
    const stamping = new Set(sites.map((s) => s.fn));
    const stale = Object.keys(STAMPS).filter((fn) => !stamping.has(fn));
    expect(stale, "a row whose function no longer stamps is a claim about nothing").toEqual([]);
  });

  it("🔴 `phoneVerifiedAt` is written only by a round trip through the number itself", () => {
    // The defect's own shape, pinned separately from the census because it is
    // the specific thing #1086 closed. An admin "mark this number verified"
    // button would be a perfectly reasonable feature request and would reopen
    // the hole: the number would gate an SMS second factor on an operator's
    // guess. If that feature is ever wanted, this assertion is where the
    // argument has to be had.
    //
    // M80 T80.9 added two writers, and both are the same proof at a different
    // moment: a code sent to the number came back. The list is closed and the
    // proof is asserted of each, so the operator's button is still refused here.
    //
    // `stampPhoneVerified` is a code to the number the account already has.
    //
    // M81 T81.11 added ONE writer that is not a round trip, by the milestone's
    // own acceptance criterion (AC7): a number an identity provider vouches
    // for. It is named here, alone, so that the rule for every other writer is
    // unchanged and an operator's button is still refused. Whether a number
    // proved that way may gate what a round-trip number gates is put to the
    // owner in the task's report.
    const writers = sites.filter((s) => s.column === "phoneVerifiedAt").map((s) => s.fn);
    expect([...writers].sort()).toEqual([
      "applyPendingPhoneChange",
      "attachVerifiedPhoneToUser",
      "createUserByPhone",
      "recordSuccessfulPhoneLogin",
      "stampPhoneVerified",
    ]);
    const VOUCHED_BY_A_PROVIDER = ["attachVerifiedPhoneToUser"];
    expect(
      writers.filter(
        (fn) => !VOUCHED_BY_A_PROVIDER.includes(fn) && STAMPS[fn]?.proof !== "round-trip",
      ),
    ).toEqual([]);
    expect(VOUCHED_BY_A_PROVIDER.map((fn) => STAMPS[fn]?.proof)).toEqual(["provider"]);
  });

  it("every row gives a reason long enough to be one", () => {
    for (const [fn, row] of Object.entries(STAMPS)) {
      expect
        .soft(row.reason.length, `${fn}'s reason is too short to have said anything`)
        .toBeGreaterThan(80);
    }
  });
});
