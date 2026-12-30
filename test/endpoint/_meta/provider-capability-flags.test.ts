import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Every capability declared on the payment port is READ somewhere (#736).
 *
 * ## The sentence this file exists for
 *
 * > A capability flag with no caller is the defect, not the fix.
 *
 * That is T62.4's own finding, and it is why #736 exists as an issue rather
 * than as a one-line commit: `supportsCurrency` had been on `PaymentProvider`
 * since M29 and was consulted by **nothing anywhere in `src/`** — a control
 * indistinguishable from a working one right up until a provider answered
 * `false`, at which point a shop would have taken a payment in a currency its
 * gateway cannot settle.
 *
 * T62.4 refused to add `supportsRefund` for exactly that reason: adding a
 * second unread flag in the milestone that diagnosed the first would have been
 * committing the defect while writing it up. So the flag arrives with its
 * caller — and this rule is what stops the *third* one arriving without.
 *
 * ## What counts as a caller, and what does not
 *
 * A read **outside** the port and outside the provider adapters. An adapter
 * writing `supportsRefund: false` is a DECLARATION; it is the thing being
 * declared, and counting it would make every flag self-justifying — which is
 * precisely the state `supportsCurrency` was in.
 *
 * ## What this cannot see
 *
 * A textual scan, like its siblings here. A flag read through a computed
 * property (`provider[key]`) is invisible, and so is one read in a file this
 * rule excludes. Nothing does either today; it is a known blind spot rather
 * than a claim.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const PORT = "src/services/payments/providers/types.ts";

/** Files that DECLARE rather than consult: the port and the adapters. */
// The `chat_bots` module's in-chat invoice is an adapter contributed from
// outside the payments module (M81 T81.16): it declares, and consults nothing.
const DECLARERS = /^src\/services\/(?:payments\/providers\/|chat-bots\/invoice\.ts$)/;

const FILES = execFileSync("git", ["ls-files", "src/**/*.ts"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => f.endsWith(".ts") && !f.startsWith("src/generated/"));

/** The `supports*` members declared on `PaymentProvider`. */
function declaredFlags(): string[] {
  const source = readFileSync(`${REPO}/${PORT}`, "utf8");
  const port = source.slice(source.indexOf("export interface PaymentProvider"));
  return [...new Set([...port.matchAll(/^\s{2}(supports\w+)\??[?(:]/gm)].map((m) => m[1]!))];
}

/** Files outside the port and the adapters that mention the flag at all. */
function consumersOf(flag: string): string[] {
  const pattern = new RegExp(`\\b${flag}\\b`);
  return FILES.filter((file) => {
    if (DECLARERS.test(file)) return false;
    return pattern.test(readFileSync(`${REPO}/${file}`, "utf8"));
  });
}

describe("a payment-port capability has a caller (#736)", () => {
  const flags = declaredFlags();

  it("finds the flags it is meant to find", () => {
    // The M62b lesson: a pinned count must record its MEMBERS, and a scanner
    // that silently matched nothing would pass for ever. These four are the
    // port's capabilities today; a fifth must appear here and in the rule below.
    expect(flags.sort()).toEqual([
      "supportsCurrency",
      "supportsMandates",
      "supportsRefund",
      "supportsReturn",
    ]);
  });

  it("🔒 every one of them is read somewhere outside the providers themselves", () => {
    const unread = flags.filter((flag) => consumersOf(flag).length === 0);
    expect(
      unread,
      "a capability flag with no caller is indistinguishable from a working control until a " +
        "provider answers `false`. Name the caller — the surface that ASKS before it offers — " +
        "or do not declare the flag. `providerSupportsRefund` and `providerSupportsMandates` " +
        "are the shape.",
    ).toEqual([]);
  });

  it("records WHO reads each, so a caller cannot quietly disappear", () => {
    // The direction a "does it have at least one" rule cannot see: a flag whose
    // only reader is deleted still has a reader on the day of the deletion if
    // the reader is replaced by something else that merely mentions the name.
    // Pinning the files makes the swap visible.
    const byFlag = Object.fromEntries(flags.map((f) => [f, consumersOf(f)]));
    expect(byFlag).toEqual({
      // M81 T81.8: the start of a payment for any kind asks before the gateway
      // is called, and the list of methods a payer is offered asks too; the
      // order's own start still asks first, to answer with its own error.
      supportsCurrency: [
        "src/services/checkout/payment.service.ts",
        "src/services/payments/my-payments.service.ts",
        "src/services/payments/payment-start.service.ts",
      ],
      supportsMandates: ["src/services/membership/mandate.service.ts"],
      // The panel's list of providers says it of each, from the same predicate.
      supportsRefund: [
        "src/controllers/payments/payment-method.controller.ts",
        "src/models/payments/payment-method.schemas.ts",
        "src/services/payments/payment-provider.service.ts",
      ],
      // M81 T81.8: both return routes call the one function, which asks.
      supportsReturn: ["src/services/payments/payment-return.service.ts"],
    });
  });

  /**
   * 🔴 The half the rule above cannot see.
   *
   * Two of the four flags are read only inside a `providerSupports*` helper,
   * which is the shape this codebase wants — one read, asked before the action
   * is offered. But a helper is a reader the way a private function is a
   * caller: if nothing calls the HELPER, the flag is still effectively unread
   * and the rule above still passes. That is `supportsCurrency`'s original
   * failure one level further out, and it would be invisible.
   *
   * So each helper must be called from outside its own module.
   */
  it("🔒 and every `providerSupports*` helper is itself called from elsewhere", () => {
    const helpers = new Map<string, string>();
    for (const file of FILES) {
      const source = readFileSync(`${REPO}/${file}`, "utf8");
      for (const m of source.matchAll(/^export function (providerSupports\w+)\(/gm)) {
        helpers.set(m[1]!, file);
      }
    }
    expect([...helpers.keys()].sort(), "the helper scan found nothing to check").toEqual([
      "providerSupportsMandates",
      "providerSupportsRefund",
    ]);

    const uncalled = [...helpers].filter(([name, declaredIn]) => {
      const pattern = new RegExp(`\\b${name}\\s*\\(`);
      return !FILES.some(
        (file) => file !== declaredIn && pattern.test(readFileSync(`${REPO}/${file}`, "utf8")),
      );
    });
    expect(
      uncalled.map(([name]) => name),
      "a capability helper nobody calls leaves the flag it reads exactly as unread as one " +
        "nothing reads at all — the `supportsCurrency` failure, one level further out.",
    ).toEqual([]);
  });
});
