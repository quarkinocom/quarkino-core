import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { registeredComposition } from "../../../src/modules/first-party-units.js";
import type { CapabilityDeclaration } from "../../../src/services/authz/capability-registry.js";
import { CAPABILITIES } from "../../../src/services/authz/capabilities.js";
import {
  outsideTheProject,
  PROJECT_ENTRIES_FILE,
  projectGuardEntries,
} from "../../helpers/project-entries.js";

/**
 * A capability a test grants is one the product declares (#1069).
 *
 * ## The shape this exists for
 *
 * `RoleCapability.capability` is a free-text column. `resolveCapabilities`
 * filters every row through `CAPABILITIES` and silently drops what it does not
 * recognise, which is the correct runtime behaviour and a terrible testing
 * substrate: a grant of a capability that does not exist writes the row, passes
 * every constraint, and hands the actor **nothing**.
 *
 * Two least-privilege tests on the orders surface were doing exactly that:
 *
 * | file | granted | holds |
 * | --- | --- | --- |
 * | `order-handover.test.ts` | `orders:view` | nothing — no such capability |
 * | `order-close.test.ts` | `reports:manage` | nothing — no such capability |
 *
 * Both passed. `order-handover`'s test is named *"refuses an operator who does
 * not hold `orders.process`"* and its actor held no rights at all, so the 403 it
 * collected was the one any stranger collects — it proved the gate, which nobody
 * doubted, and said nothing about the split, which is what it is named after.
 *
 * Three more were `orders.view` — a PERMISSION written into the capability
 * column. Same outcome, different mistake: the two vocabularies look alike and
 * only one of them belongs in a grant.
 *
 * ## Why this rule, when the type already exists
 *
 * `test/helpers/actors.ts` takes `readonly Capability[]` and always has. The
 * three order suites carry their own copy of the helper and all three typed it
 * `string[]` — so the fix for those five sites was to restore the type, and the
 * compiler found two of them itself.
 *
 * This rule is the door the type cannot reach: a capability written straight
 * into `capabilities: { create: [{ capability }] }`, or into a `where`, without
 * passing through any typed function. That is how all five arrived, and it is
 * how the next one would.
 *
 * ## The predicate, and what it deliberately over-matches
 *
 * A colon-form string in a capability POSITION — an argument to one of the grant
 * helpers, or the value of a `capability:` / `capabilities:` key. It is not a
 * scan for colon-form strings generally: the test tree holds ninety-two of
 * those and most are locale keys, `node:` imports, field ids and settings names.
 *
 * It does match a `where: { capability: … }`, which is a query rather than a
 * grant. That is left in on purpose — naming a capability that does not exist in
 * a query is worth seeing too — and the one legitimate instance is exempted
 * below with the reason, which is that the assertion is precisely that no row
 * grants it.
 */

const ROOT = join(import.meta.dirname, "../../..");
const TEST_ROOT = join(ROOT, "test");
/** A project's tests may sit beside its modules (#1380); its sources are not read. */
const PROJECT_SOURCE = join(ROOT, "src/projects");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

/** The helpers whose arguments are capabilities. */
const GRANT_CALLS =
  /\b(actorGranting|roleGranting|asAdminWithCapability|asAdminWithout|roleWithout|capabilitiesOfSystemRole)\s*\(/g;

/** The object keys whose value is a capability, or a list of them. */
const GRANT_KEYS = /\bcapabilit(?:y|ies)\s*:\s*/g;

/** The balanced region starting at `open`, `open` included and its match excluded. */
function balanced(source: string, open: number): string {
  const closer = { "(": ")", "[": "]", "{": "}" }[source[open] as "(" | "[" | "{"];
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === source[open]) depth += 1;
    else if (source[i] === closer) {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

interface Grant {
  file: string;
  value: string;
}

function grants(): Grant[] {
  const found: Grant[] = [];
  const files = [
    ...walk(TEST_ROOT),
    ...walk(PROJECT_SOURCE).filter((path) => path.endsWith(".test.ts")),
  ];
  for (const path of files) {
    const file = relative(ROOT, path);
    const source = readFileSync(path, "utf8");
    const regions: string[] = [];

    for (const match of source.matchAll(GRANT_CALLS)) {
      regions.push(balanced(source, match.index + match[0].length - 1));
    }
    for (const match of source.matchAll(GRANT_KEYS)) {
      let i = match.index + match[0].length;
      while (i < source.length && " \n\t".includes(source[i]!)) i += 1;
      if ("[{".includes(source[i]!)) regions.push(balanced(source, i));
      else if (source.startsWith("new ", i)) regions.push(balanced(source, source.indexOf("(", i)));
      // `capability,` — a shorthand or a variable. Nothing literal to read.
      else regions.push(source.slice(i, source.indexOf("\n", i)));
    }

    for (const region of regions) {
      for (const literal of region.matchAll(/"([^"\n]*)"/g)) {
        if (literal[1]!.includes(":")) found.push({ file, value: literal[1]! });
      }
    }
  }
  return found;
}

/**
 * Strings in a capability position that are deliberately NOT capabilities.
 *
 * Keyed `file → value`, not by line. Every one of these is a test **about** what
 * happens to a string the vocabulary does not know, so the file is the stable
 * fact and the line is not — these suites are edited by every lane that touches
 * their surface, and a line-keyed exemption here would fail far from anything
 * that had gone wrong.
 */
const CORE_NOT_A_GRANT: Readonly<Record<string, string>> = {
  "test/endpoint/roles/role-module-capabilities.test.ts|ghosts:manage":
    "sent in a role body that the schema must REFUSE: the capability nobody composes, beside the " +
    "project module's one that it must now accept (F-233).",
  "test/fixtures/modules/metered-lookup/metered-lookup.test.ts|orphans:manage":
    "not granted to anybody: the capability a sidebar item names that NO composed unit " +
    "declares, and the composition is asserted to refuse the item for it (M80 T80.14).",
  "test/endpoint/_meta/crud-kit.test.ts|not:a:capability":
    "`roleGranting` is asserted to THROW on it — the kit refuses a capability no role grants " +
    "rather than quietly answering with something over-privileged.",
  "test/endpoint/roles/role-endpoints.test.ts|not:a:capability":
    "sent to `PUT /admin/roles/{id}/capabilities` alongside a valid one and asserted 400, so the " +
    "partial-apply question has an answer: neither is written.",
  "test/endpoint/roles/roles.test.ts|orders:destroy_everything":
    "the invented capability the route's enum rejects with a 400 and the service rejects " +
    "independently — the test is that both doors are shut, not that this is a grant.",
  "test/integration/capability-resolver.test.ts|orders:destroy_everything":
    "written straight into `RoleCapability` with Prisma to prove the resolver drops it: " +
    "`resolveCapabilities` answers `[]`. This is the behaviour that makes the rule necessary.",
  "test/unit/admin-bulk-registry.test.ts|nope:manage":
    "`@ts-expect-error` on the line above it: `defineBulkAction` is asserted to throw " +
    "`unknown capability` at registry-build time, which is boot.",
  "test/unit/feature-registry.test.ts|nope:manage": "the same boot-time refusal, for a feature.",
  "test/unit/admin-search-registry.test.ts|nope:manage":
    "the same boot-time refusal, for a search provider.",
  "test/unit/admin-nav-registry.test.ts|probes:manage":
    "not a grant: the capability of a module no unit declares, named on a nav item to assert " +
    "that the composition refuses the item for it and accepts it once it is declared (M80 T80.14).",
  "test/unit/assist-registry.test.ts|content:manages":
    "`content:manage` with a typo, cast `as never` — the near-miss is the point, because a " +
    "registry that accepted it would gate an assist action on nothing.",
  "test/contract/translatable-slots.test.ts|ghost:haunt":
    "a probe module's translatable surface gated on it, asserted to be REFUSED when it is " +
    "composed: the slot's own rule that a surface names a capability some composed unit " +
    "declares (M76 T76.2, #1318).",
};

/**
 * A project's strings of the same kind, from its own file (#1380): this list is
 * a core file in a fork. Held to the project's own test files below.
 */
const PROJECT = await projectGuardEntries();
const NOT_A_GRANT: Readonly<Record<string, string>> = { ...CORE_NOT_A_GRANT, ...PROJECT.notAGrant };

/**
 * The core's capabilities and every registered unit's (#1380): a project's
 * module declares its own (the `capabilities` slot), and its tests grant them.
 * In the core every unit's is one of the core's, so this is `CAPABILITIES`.
 */
const DECLARED = new Set<string>([
  ...CAPABILITIES,
  ...registeredComposition()
    .slot<CapabilityDeclaration>("capabilities")
    .entries.map((declaration) => declaration.key),
]);

/**
 * A grant a test writes, with any scope stripped (#989).
 *
 * `users:manage@own` is a real grant since `role_capabilities.scope` exists:
 * the capability is `users:manage` and the scope is a separate column the
 * fixtures split off. Only the two scopes the column's CHECK accepts are
 * stripped — `users:manage@all` or `users:manage@whatever` stays whole and
 * fails below, because the database would refuse it and the resolver would not
 * know it.
 */
const bare = (value: string): string => value.replace(/@(own|all_orgs)$/, "");

describe("a capability a test grants is one the product declares (#1069)", () => {
  it("finds grants at all — the rule is worthless if the scan is empty", () => {
    // `measurement-cross-check`. This is a regex over a directory walk and the
    // helper names are literals in it; a rename would empty the population in
    // silence. There were 599 when this was written.
    expect(grants().length).toBeGreaterThan(400);
  });

  it("every granted capability is declared", () => {
    const undeclared = grants()
      .filter((grant) => !DECLARED.has(bare(grant.value)))
      .filter((grant) => !(`${grant.file}|${grant.value}` in NOT_A_GRANT))
      .map((grant) => `${grant.file} → "${grant.value}"`);

    expect(
      undeclared,
      "`RoleCapability.capability` is free text and `resolveCapabilities` drops what it does not " +
        "recognise, so this grants NOTHING and the actor holds nothing. A dot-form string here is " +
        "the other half of the same mistake: a permission in a capability column. Grant a real " +
        "capability, or — if the string is meant to be unknown — say so in `NOT_A_GRANT` (a " +
        `project's test, in ${PROJECT_ENTRIES_FILE} under notAGrant).`,
    ).toEqual([]);
  });

  it("a project's entries name the project's test files alone (#1380)", () => {
    expect(
      outsideTheProject(PROJECT.notAGrant),
      `${PROJECT_ENTRIES_FILE} excuses a string in a core file. A project decides about its own.`,
    ).toEqual([]);
  });

  it("every exemption is still reached", () => {
    // An exemption whose site is gone is a hole carrying a name: nothing fails,
    // and the next string written in that file under that spelling is excused
    // by a reason that was about something else.
    const seen = new Set(grants().map((grant) => `${grant.file}|${grant.value}`));
    const dead = Object.keys(NOT_A_GRANT).filter((key) => !seen.has(key));
    expect(dead, "these no longer appear in a capability position — delete them").toEqual([]);
  });
});
