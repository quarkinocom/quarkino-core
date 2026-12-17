import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "../../../src/services/authz/capabilities.js";
import { isDeclaredPermission } from "../../../src/services/authz/catalog.js";
import { AuditAction } from "../../../src/services/audit/audit.service.js";

/**
 * Every authorisation string stored outside the catalogue resolves (W2.8).
 *
 * ## The shape this exists for
 *
 * The system has two authorisation vocabularies. Routes declare fine-grained
 * PERMISSIONS (`orders.process`); roles hold coarse CAPABILITIES
 * (`orders:manage`); `expandAlias` converts one into the other. A route's
 * declaration is checked at boot by `assertDeclaredPermissions` — but a route
 * is not the only place a gate is written down. Four registries hold one in a
 * plain object, and nothing checked any of them:
 *
 * | where | holds | checked before this |
 * | --- | --- | --- |
 * | `OrderTransition.requiredCapability` | a capability | ✅ at the admin write |
 * | `ClaimTransition.requiredCapability` | a capability | ❌ — **#1028** |
 * | `TIMELINE_TARGETS[].confirmPermission` | a permission | ❌ — **#1047** |
 * | sale panels' `requiredCapability` | a capability | ✅ at registration |
 *
 * Both failures were silent and both were total. #1028 seeded a PERMISSION into
 * a column the runner compares against the capability SET, so every admin move
 * on the return queue was 403 — for everybody, the install tier included.
 * #1047 named `content_types.publish`, which the catalogue does not declare, so
 * `permissionGranted` could never return true and nobody could confirm an entry
 * timeline node.
 *
 * Neither is expressible as a type: `Capability` would have caught #1028 (and
 * now does, in the seed), but a permission is a string by construction — the
 * catalogue is built at runtime from the content types. So the check has to be
 * a check.
 *
 * ## Why it reads the source rather than importing the registries
 *
 * Importing each one would test the four that exist. Reading the source finds
 * the FIFTH — the next registry somebody writes, which is the one this rule is
 * for. A gate written into an object literal is invisible to every mechanism
 * that looks at routes.
 */

// `src` alone since M71 T71.11: the shipped workflows left the seed for the
// reference data in T71.4, and the seed goes in T71.12.
const ROOTS = ["src"];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (path.includes("generated")) continue;
      walk(path, out);
    } else if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/**
 * The keys that name a gate, and what kind of string each one holds.
 *
 * `capability` and `requiredCapability` are compared against an actor's
 * capability SET — literal membership, no expansion — so only a capability can
 * ever match. The rest go through `permissionGranted`, which expands the set
 * first, so they must be permissions the catalogue declares.
 */
const GATE_KEYS: Readonly<Record<string, "capability" | "permission">> = {
  capability: "capability",
  requiredCapability: "capability",
  permission: "permission",
  confirmPermission: "permission",
  recordPermission: "permission",
};

/** A value that is not a gate, with the reason. Keyed `file:line`. */
const NOT_A_GATE: Readonly<Record<string, string>> = {
  "src/services/order/workflow/workflow-admin.service.ts:351":
    'a VALIDATION-ERROR field map, not a gate: `{ requiredCapability: "order_workflow.' +
    'unknown_capability" }` names the field that is wrong and the i18n key explaining why. It is ' +
    "the code that REJECTS an unknown capability, which is the check this rule generalises.",
  "src/services/history/registry.ts:211":
    'a COLUMN NAME in a field-redaction map — `fields: { roleId: "values", capability: ' +
    '"values" }` says how each column of `RoleCapability` is recorded, and "values" is the ' +
    "redaction mode. The key is the same word by coincidence; the entry's real gate is the " +
    '`capability: "users:manage"` six lines above, which this rule does check.',
};

interface Gate {
  where: string;
  key: string;
  value: string;
}

function gates(): Gate[] {
  const pattern = new RegExp(`\\b(${Object.keys(GATE_KEYS).join("|")})\\s*:\\s*"([^"$]+)"`, "g");
  const found: Gate[] = [];
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(pattern)) {
        found.push({
          where: `${file}:${source.slice(0, match.index).split("\n").length}`,
          key: match[1]!,
          value: match[2]!,
        });
      }
    }
  }
  return found.filter((gate) => !(gate.where in NOT_A_GATE));
}

const CAPABILITY_SET = new Set<string>(CAPABILITIES);

describe("a gate written into a registry resolves against the vocabulary (#1028, #1047)", () => {
  it("finds gates at all — the rule is worthless if the scan is empty", () => {
    // The check `measurement-cross-check` is about: a green assertion over an
    // empty population is indistinguishable from a passing one. The four known
    // registries alone put this well past fifty.
    expect(gates().length).toBeGreaterThan(50);
  });

  it("every stored capability is one the vocabulary declares", () => {
    const wrong = gates()
      .filter((gate) => GATE_KEYS[gate.key] === "capability")
      .filter((gate) => !CAPABILITY_SET.has(gate.value))
      .map((gate) => `${gate.where} → ${gate.key}: "${gate.value}"`);

    expect(
      wrong,
      "These are compared against an actor's capability SET by literal membership. A permission " +
        "string here matches nobody — not even the install tier — and the surface simply refuses " +
        "everybody, which is #1028.",
    ).toEqual([]);
  });

  it("every stored permission is one the catalog declares", () => {
    const wrong = gates()
      .filter((gate) => GATE_KEYS[gate.key] === "permission")
      .filter((gate) => !isDeclaredPermission(gate.value))
      .map((gate) => `${gate.where} → ${gate.key}: "${gate.value}"`);

    expect(
      wrong,
      "A permission the catalog does not declare cannot be reached by any expansion, so " +
        "`permissionGranted` is false for every actor forever. That is #1047, and it is " +
        "indistinguishable at runtime from a gate that works until somebody needs to pass it.",
    ).toEqual([]);
  });

  it("both shipped workflows gate on capabilities, and both are covered", () => {
    // Named explicitly because they are the two that were wrong in opposite
    // ways — the order workflow validated at its admin write and the claim
    // workflow had no write surface to validate at. A scan that quietly stopped
    // reading the files that declare them would still pass everything above.
    // They left the seed for `src/` in M71 T71.4, as reference data.
    const SHIPPED = [
      "src/services/order/claim/default-process.ts",
      "src/services/order/workflow/default-workflow.ts",
    ];
    const shipped = gates().filter((gate) => SHIPPED.some((file) => gate.where.startsWith(file)));
    expect(shipped.some((g) => g.where.startsWith(SHIPPED[0]!))).toBe(true);
    expect(shipped.some((g) => g.where.startsWith(SHIPPED[1]!))).toBe(true);
    const wrong = shipped.filter((gate) => !CAPABILITY_SET.has(gate.value)).map((g) => g.where);
    expect(wrong).toEqual([]);
  });

  it("every exemption still points at the line it describes", () => {
    // Line-keyed and therefore brittle, deliberately: a moved line is a line
    // worth looking at again. Keying by function name is what let three call
    // sites share one exemption in the tenancy registry.
    const expected: Readonly<Record<string, string>> = {
      // The KEY and the value, not the value alone: `messageKey:` two lines
      // down carries the same string, and matched it after the line moved.
      "src/services/order/workflow/workflow-admin.service.ts:351":
        'requiredCapability: "order_workflow.unknown_capability"',
      "src/services/history/registry.ts:211": 'capability: "values"',
    };
    for (const [where, fragment] of Object.entries(expected)) {
      const [file, line] = [where.slice(0, where.lastIndexOf(":")), Number(where.split(":").pop())];
      expect
        .soft(readFileSync(file, "utf8").split("\n")[line - 1] ?? "", where)
        .toContain(fragment);
    }
    expect(Object.keys(expected).sort()).toEqual(Object.keys(NOT_A_GATE).sort());
  });
});

// ---------------------------------------------------------------------------

/** The argument list of the call whose `(` sits at `open`, balance-scanned. */
function argumentsOf(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

/**
 * Every audit action a call site writes is one the registry declares (#1071).
 *
 * `AuditAction` reads as the definitive list of what this system records — 230+
 * entries, each commented with the milestone that added it. `RecordAuditEntry.
 * action` was typed `string`, so it was a **convention**, and 27 actions were
 * being written that it never declared: roughly one call site in six. Three of
 * them gate a customer's own security feed, which filters on the action names,
 * so an entry the registry does not know about is an entry the person it
 * happened to cannot see.
 *
 * The field is typed now, which makes the next one a compile error. This rule
 * is the second half, and it covers the two doors the type cannot:
 *
 * 1. a literal assembled or cast at the call site, and
 * 2. a call site that reaches `prisma.auditLog.create` directly, going around
 *    the typed entry point altogether.
 *
 * Arguments are **balance-scanned** to the call's own closing parenthesis. A
 * fixed window, or one running to the next landmark, attributes the NEXT call's
 * `action:` to this one — which is how a sibling sweep reported fifteen where
 * there were twenty-two.
 */
interface AuditSite {
  where: string;
  /** The action written as a string literal, or null when it is an expression. */
  literal: string | null;
}

function auditSites(): AuditSite[] {
  const found: AuditSite[] = [];
  for (const file of walk("src")) {
    // The registry's own module names every symbol it declares.
    if (file.endsWith("audit.service.ts")) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\b(?:recordAudit|createAuditLog)\s*\(/g)) {
      const body = argumentsOf(source, match.index + match[0].length - 1);
      const literal = /\baction:\s*"([^"]+)"/.exec(body);
      found.push({
        where: `${file}:${lineOf(source, match.index)}`,
        literal: literal ? literal[1]! : null,
      });
    }
  }
  return found;
}

/**
 * Files that may reach `prisma.auditLog.create`, with the reason.
 *
 * Keyed by path rather than by directory: `!file.includes("services/audit/")`
 * was the first spelling, and it exempted an entire subtree in order to excuse
 * one file that does not even live in it.
 */
const MAY_WRITE_DIRECTLY: Readonly<Record<string, string>> = {
  "src/repositories/audit/audit-log.repository.ts":
    "this IS the writer. `recordAudit` delegates to `createAuditLog` here, and this is the " +
    "single place the row is built — which is what makes the rule below enforceable at all.",
};

describe("an audit action is declared before it is written (#1071)", () => {
  it("finds call sites at all — the rule is worthless if the scan is empty", () => {
    // A green assertion over an empty population is indistinguishable from a
    // passing one, and this scan is a regex over a directory walk: a rename of
    // `recordAudit` would empty it silently. The sweep counted 174.
    expect(auditSites().length).toBeGreaterThan(100);
  });

  it("no call site writes an action the registry does not declare", () => {
    const declared = new Set<string>(Object.values(AuditAction));
    const offenders = auditSites()
      .filter((site) => site.literal !== null)
      // The type admits `bulk.<resource>.<action>` as well as the registry's own
      // symbols, because a bulk action is composed from the resource being acted
      // on. This mirrors that arm; it does not widen it.
      .filter((site) => !declared.has(site.literal!) && !/^bulk\.[^.]+\.[^.]+$/.test(site.literal!))
      .map((site) => `${site.where} → "${site.literal}"`);

    expect(
      offenders,
      "an action the registry does not declare is a row nobody can query for, and " +
        "`/me/security/log` filters on these names — so it is also a row the person it " +
        "happened to cannot see. Add it to `AuditAction` with its milestone.",
    ).toEqual([]);
  });

  it("nothing writes an audit row around the service", () => {
    // The type constrains `recordAudit`. It cannot constrain a direct write,
    // and a direct write is how the next 27 would arrive.
    // `walk` already skips `src/generated/`, where the model's own client does
    // exactly this and means nothing by it.
    const offenders = walk("src")
      .filter((file) => !(file in MAY_WRITE_DIRECTLY))
      .filter((file) => /\bprisma\.auditLog\.create\b/.test(readFileSync(file, "utf8")));

    expect(offenders, "write audit rows through `recordAudit`, which is typed").toEqual([]);
  });

  it("every exemption still writes the row it claims to write", () => {
    // An exemption that stops being true is an exemption that has become a
    // hole: the file no longer writes, so nothing would have flagged it, and
    // the name stays on the list excusing whatever is written there next.
    for (const file of Object.keys(MAY_WRITE_DIRECTLY)) {
      expect.soft(/\bprisma\.auditLog\.create\b/.test(readFileSync(file, "utf8")), file).toBe(true);
    }
  });
});
