import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Two vocabularies that look alike, and which functions speak which (#989).
 *
 * ## The sentence this file exists for
 *
 * > A CAPABILITY is what a role grants (`users:manage`). A GRANT is a
 * > permission with a reach (`users.view:all_orgs`). They are both strings of
 * > roughly the same shape, they both live on the admin identity, and handing
 * > one to a function that wants the other compiles, runs, and returns a
 * > plausible answer.
 *
 * `adminAccess` was `orgScopeFor(admin.capabilities, permission)`. `parseGrant`
 * reads `manage` off `users:manage` as a suffix and discards it as
 * unrecognised, and `grantCovers("users:manage", "users.view")` is false in any
 * case — so **ten controllers resolved every caller's cross-organisation reach
 * to `own_org`, for every permission, always**, and would have gone on doing so
 * after the scope suffixes became grantable. A third group recomputed
 * `permissionsForCapabilities(admin.capabilities)` locally, which is the right
 * vocabulary derived the wrong way: it drops the scope the plugin already
 * resolved.
 *
 * None of the three produced a leak. All three produced the NARROW answer, and
 * that is precisely why nothing caught them: a guard that always narrows looks
 * exactly like a guard that works.
 *
 * ## What is checked
 *
 * 1. No scope resolver anywhere receives a `.capabilities` argument.
 * 2. Every remaining local expansion of a capability set is declared with a
 *    reason — because the safe use (a yes/no gate, where a scope is irrelevant)
 *    and the dangerous one (deriving a reach) are one refactor apart and read
 *    identically.
 *
 * ## What this cannot see
 *
 * A capability set threaded through a variable and passed later: the match is
 * lexical, on the argument as written. That is a real blind spot and it is
 * narrow on purpose — a whole-program analysis here would be a second type
 * system. `AdminIdentity.grants` is the mitigation that does not depend on
 * this file: the scoped set is now the one already in hand, so reaching for
 * the capability set is extra work rather than the path of least resistance.
 */

const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const SRC = join(REPO, "src");

/** The functions that resolve a REACH. Handing any of them capabilities is the bug. */
const SCOPE_RESOLVERS = ["scopeFor", "orgScopeFor", "scopedQuery", "scopedWhere"];

/** Where the local expansion is still correct, and why. */
const LOCAL_EXPANSION: Record<string, string> = {
  "src/services/timeline/timeline.service.ts":
    "A yes/no gate on `confirmPermission`, from a `reader` that carries a capability set and no " +
    "grants — it is not an `AdminIdentity`. Safe because a scope narrows the ROWS and never the " +
    "right: `permissionGranted` parses a suffix off and matches the permission either way, so the " +
    "scoped and unscoped expansions give the same verdict for this question.",
  "src/services/authz/field-access.ts":
    "Field-level read/write access from a `Viewer`, which is the admin identity reduced to what a " +
    "repository may be handed. The question is which FIELDS are legible, never how many rows — " +
    "`fieldAccessFor` matches permissions and has no scope axis to lose.",
  "src/services/cart/reservation-admin.service.ts":
    "A yes/no gate on `order_desk.discounts.create` before allowing a hold past the shop's bound. " +
    "The actor is an order-desk actor, not an `AdminIdentity`; the answer is a refusal or nothing.",
  "src/services/order/order-pricing-right.ts":
    "A yes/no gate on `order_desk.discounts.create`, asked by the desk and by a line put on a " +
    "placed order (#348) with the actor's capability set alone. Which order it is was decided " +
    "before, by the route's own reach; the answer here is a refusal or nothing.",
  "src/services/order/order-desk.service.ts":
    "Two yes/no gates — `order_desk.discounts.create` and `order_desk.process` — on the same " +
    "order-desk actor shape as the reservation service above, for the same reason.",
  "src/services/authz/denial-explainer.ts":
    "The explainer, and the one place BOTH vocabularies are deliberate. `held` is the SCOPED " +
    "expansion, because it must agree with the gate. The unscoped ones answer different questions: " +
    "which capability WOULD deliver a permission (a suggestion, where reach is not part of it), " +
    "what the subject holds globally, and what they would hold if nothing had expired.",
  "src/services/fields/permission.ts":
    "Expands ONE capability at a time to ask which permissions it covers — a statement about the " +
    "alias table, with no actor in it at all.",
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

interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function scan(pattern: RegExp, skip: readonly string[] = []): Hit[] {
  const out: Hit[] = [];
  for (const full of sourceFiles(SRC)) {
    const file = relative(REPO, full);
    if (skip.includes(file)) continue;
    readFileSync(full, "utf8")
      .split("\n")
      .forEach((text, index) => {
        if (pattern.test(text)) out.push({ file, line: index + 1, text: text.trim() });
      });
  }
  return out;
}

describe("a scope resolver is never handed a capability set (#989)", () => {
  it("🔴 no call site passes `.capabilities` to a function that resolves a reach", () => {
    // The defect itself, as a rule. `scopeFor`/`orgScopeFor` take GRANTS; a
    // capability set silently resolves to the narrowest answer for everything.
    const pattern = new RegExp(`\\b(${SCOPE_RESOLVERS.join("|")})\\(\\s*[\\w.!]*\\.capabilities`);
    const offenders = scan(pattern).map((h) => `${h.file}:${h.line} — ${h.text}`);
    expect(
      offenders,
      "these resolve a reach from capability strings, which can never match a permission — " +
        "pass the identity's `grants` instead",
    ).toEqual([]);
  });

  it("finds the resolvers at all, so an empty census cannot pass", () => {
    // The floor. A renamed resolver would make the rule above vacuously true,
    // and the failure would look like success.
    const used = new RegExp(`\\b(${SCOPE_RESOLVERS.join("|")})\\(`);
    expect(scan(used, ["src/services/authz/scope.ts"]).length).toBeGreaterThan(15);
  });
});

describe("a local expansion of a capability set is declared", () => {
  const hits = scan(/permissionsForCapabilities\(/, ["src/services/authz/permission-resolver.ts"]);

  it("finds them at all", () => {
    expect(
      hits.length,
      "no local expansion found — has the function been renamed?",
    ).toBeGreaterThan(3);
  });

  it("🔴 every file that expands locally says why the dropped scope does not matter", () => {
    const undeclared = [...new Set(hits.map((h) => h.file))].filter((f) => !LOCAL_EXPANSION[f]);
    expect(
      undeclared,
      "`permissionsForCapabilities` drops the scope the plugin already resolved. On an " +
        "`AdminIdentity`, use `.grants`. If this really is a yes/no gate where reach is " +
        "irrelevant, add the file to LOCAL_EXPANSION and say so",
    ).toEqual([]);
  });

  it("every declaration still names a file that expands", () => {
    const expanding = new Set(hits.map((h) => h.file));
    expect(
      Object.keys(LOCAL_EXPANSION).filter((f) => !expanding.has(f)),
      "a row about a call site that is gone is a claim about nothing",
    ).toEqual([]);
  });

  it("every reason is long enough to be one", () => {
    for (const [file, reason] of Object.entries(LOCAL_EXPANSION)) {
      expect
        .soft(reason.length, `${file}'s reason is too short to have said anything`)
        .toBeGreaterThan(100);
    }
  });
});
