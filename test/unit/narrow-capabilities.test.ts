import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  UNASSIGNED_BY_DEFAULT,
  type Capability,
} from "../../src/services/authz/capabilities.js";
import { LEGACY_ALIASES, expandAlias } from "../../src/services/authz/legacy-aliases.js";
import { SYSTEM_ROLES } from "../../src/services/authz/system-roles.js";

/**
 * The narrow tier proves the splits the routes were already claiming (wave 2).
 *
 * ## What was wrong
 *
 * Route-level permissions are fine (`users.list`, `users.edit`); role grants are
 * coarse capabilities (`users:manage`); `expandAlias` converts one into the
 * other, and it was the ONLY converter. So a surface could declare six
 * permissions and admit exactly one set of actors, because one capability
 * reached all six. Seven issues describe that from seven surfaces — #690, #925,
 * #981, #1017, #1024, #1033, #1073 — and each of them says the same sentence in
 * different words: **a separation nobody can configure is one roles get
 * designed against and nothing enforces.**
 *
 * Worse for testing than for security: the negative actor a least-privilege test
 * needs — someone who may do the lesser thing and not the greater — could not be
 * built, so every such test on those surfaces was really testing the gate, which
 * nobody doubted (#1069).
 *
 * ## What was decided (owner, 2026-09-14 — option 4 of the wave's §5)
 *
 * Mint the narrow capability BESIDE the coarse one, never instead of it. Nobody
 * loses a power, no live role changes, no migration is owed, and the split
 * becomes configurable and therefore testable.
 *
 * ## What this file pins, and why by MEMBERS
 *
 * The expansion of each new capability, listed rather than counted. A count
 * cannot tell you that a set of the right size is the wrong set — and the shape
 * this whole wave is about is a grant that looks right and reaches one permission
 * too many. Every entry below is therefore the exact sorted expansion, and the
 * separation it exists for is asserted twice: the lesser permission IS granted
 * and the greater one is NOT.
 */

const grants = (capability: Capability) => expandAlias(capability).sort();

/** The narrow tier: name, what it expands to, and the split it makes real. */
const NARROW: ReadonlyArray<{
  capability: Capability;
  /** The coarse capability it is a subset of. */
  widens: Capability;
  issue: string;
  /** A permission the narrow grant DOES reach. */
  holds: string;
  /** The permission it must not reach — the whole reason it exists. */
  withholds: readonly string[];
  /** Resources the narrow tier deliberately does NOT reach, and the reason. */
  drops?: Readonly<Record<string, string>>;
}> = [
  {
    capability: "users:read",
    widens: "users:manage",
    issue: "#690",
    holds: "users.list",
    withholds: ["users.create", "users.edit", "users.destroy", "users.block"],
    drops: {
      roles:
        "admin-role assignment lives on the users surface, so `users:manage` covers it. A " +
        "support agent reading customers has no business enumerating the ADMIN roles and who " +
        "holds them — the grant for reviewing colleagues is `supervision:read`.",
    },
  },
  {
    capability: "content:read",
    widens: "content:manage",
    issue: "#981",
    holds: "content.*.view",
    withholds: ["content.*.create", "content.*.edit", "content.*.publish", "content.*.destroy"],
  },
  {
    capability: "content:author",
    widens: "content:manage",
    issue: "#1017",
    holds: "content.*.edit",
    withholds: ["content.*.publish", "content.*.destroy"],
  },
  {
    capability: "media:read",
    widens: "media:manage",
    issue: "#1024",
    holds: "media.list",
    withholds: ["media.create", "media.edit", "media.config"],
  },
  {
    capability: "media:author",
    widens: "media:manage",
    issue: "#1024",
    holds: "media.create",
    withholds: ["media.config"],
  },
  {
    capability: "notifications:author",
    widens: "notifications:manage",
    issue: "#925",
    holds: "notifications.edit",
    withholds: ["notifications.process"],
  },
  {
    capability: "order_desk:author",
    widens: "order_desk:manage",
    issue: "#1073",
    holds: "order_desk.create",
    withholds: ["order_desk.process"],
  },
  {
    capability: "orders:author",
    widens: "orders:manage",
    issue: "#1048",
    holds: "orders.view",
    withholds: ["orders.process"],
  },
  {
    capability: "cases:author",
    widens: "cases:manage",
    issue: "#1048",
    holds: "cases.view",
    withholds: ["cases.process"],
  },
  {
    capability: "orders:report",
    widens: "orders:manage",
    issue: "#1061",
    // The aggregate WITHOUT the records. `READ_ONLY` carries `report` and
    // `view` together, which is why a `:read` grant cannot make this split and
    // a one-verb grant can.
    holds: "orders.report",
    withholds: ["orders.view", "orders.list", "orders.export"],
  },
  {
    capability: "content:report",
    widens: "content:manage",
    issue: "#1061",
    holds: "content_types.report",
    withholds: ["content_types.view", "content.*.view"],
  },
  {
    capability: "subscriptions:report",
    widens: "subscriptions:manage",
    issue: "#1061",
    holds: "subscriptions.report",
    withholds: ["subscriptions.view"],
  },
  {
    capability: "inventory_config:manage",
    widens: "settings:manage",
    issue: "#1033",
    holds: "inventory.config",
    withholds: ["settings.edit", "inventory.create", "inventory.destroy"],
  },
];

describe("the narrow tier makes a stated split configurable", () => {
  it("covers every narrow capability the vocabulary declares", () => {
    // Fail-closed, and the reason is this wave's own subject: a capability
    // minted without an entry here is one whose separation nobody stated. The
    // `:read` / `:author` suffixes are the tell, plus the one single-action
    // grant that does not carry them.
    const suffixed = CAPABILITIES.filter(
      (capability) =>
        capability.endsWith(":read") ||
        capability.endsWith(":author") ||
        capability.endsWith(":report"),
    );
    const listed = new Set(NARROW.map((row) => row.capability));
    const missing = suffixed
      // `audit:read`, `supervision:read` and `history:search` are coarse grants
      // that happen to be read-shaped — they narrow nothing, because no
      // `audit:manage` or `supervision:manage` exists to narrow.
      .filter((capability) => !["audit:read", "supervision:read"].includes(capability))
      .filter((capability) => !listed.has(capability));
    expect(missing, "a narrow capability with no separation stated").toEqual([]);
  });

  for (const row of NARROW) {
    describe(`${row.capability} (${row.issue})`, () => {
      it(`grants ${row.holds}`, () => {
        expect(grants(row.capability)).toContain(row.holds);
      });

      it(`does NOT grant ${row.withholds.join(", ")} — the split itself`, () => {
        const reached = row.withholds.filter((permission) =>
          grants(row.capability).includes(permission),
        );
        expect(reached, `${row.capability} reaches what it exists to withhold`).toEqual([]);
      });

      it(`is a STRICT subset of ${row.widens}`, () => {
        // Additive is the whole decision. A narrow capability that reached one
        // permission its coarse sibling does not would be a widening wearing a
        // narrowing's name, and it would arrive with no migration and no
        // review, because it looks like a subset from its own name.
        const wide = new Set(grants(row.widens));
        const beyond = grants(row.capability).filter((permission) => !wide.has(permission));
        expect(beyond, `${row.capability} reaches past ${row.widens}`).toEqual([]);
        expect(grants(row.capability).length).toBeLessThan(wide.size);
      });

      it("names its sibling's resources, minus the ones it states it drops", () => {
        // The other way a narrow grant goes wrong, and it is invisible to every
        // test above: it names FEWER resources than its sibling, so the tier
        // silently cannot reach a whole surface. `content:manage` speaks for
        // five resources, and a `content:read` naming one would pass every
        // assertion here about what it grants and withholds.
        //
        // Dropping a resource is allowed and sometimes right — it just has to
        // be SAID, with the reason, rather than happening.
        if (row.capability === "inventory_config:manage") return; // one resource by design
        const narrow = LEGACY_ALIASES[row.capability];
        const wide = LEGACY_ALIASES[row.widens];
        const dropped = new Set(Object.keys(row.drops ?? {}));
        expect([...narrow.resources].sort()).toEqual(
          [...wide.resources].filter((resource) => !dropped.has(resource)).sort(),
        );
        // And a reason that is a reason, not a shrug.
        for (const [resource, why] of Object.entries(row.drops ?? {})) {
          expect(
            why.length,
            `${row.capability} drops ${resource} without saying why`,
          ).toBeGreaterThan(40);
        }
      });

      it("is unassigned by default, so it owes no migration", () => {
        // The reason this whole block needs no database change: no seeded role
        // holds these, so there is no `role_capabilities` row to insert.
        // `system-roles.test.ts` asserts the converse — that anything a spec
        // DOES declare is backed by a shipped migration — and a capability that
        // slipped between the two would be reachable on a fresh instance and
        // unreachable on every existing one.
        expect([...UNASSIGNED_BY_DEFAULT]).toContain(row.capability);
      });
    });
  }
});

/**
 * The deposits of every wallet, read (M81 T81.10).
 *
 * Narrow in the tier's sense and outside its table, because it is narrower by
 * RESOURCE: `users:manage` names `wallet_deposits` read-only beside `users`,
 * and this capability names it alone. The table above compares `resources`
 * lists, which would call that a missing surface.
 */
describe("wallet_deposits:view (M81 T81.10)", () => {
  it("grants the list and one deposit, and nothing else", () => {
    expect(grants("wallet_deposits:view")).toEqual([
      "wallet_deposits.list",
      "wallet_deposits.view",
    ]);
  });

  it("is reached by every grant that reads a wallet, read-only", () => {
    for (const capability of ["users:manage", "users:read"] as const) {
      const reached = grants(capability).filter((p) => p.startsWith("wallet_deposits."));
      expect(reached, capability).toEqual(["wallet_deposits.list", "wallet_deposits.view"]);
      // The premise: these are the grants that hold `users.view`.
      expect(grants(capability)).toContain("users.view");
    }
    // And by no other capability: a new reader of deposits is a decision.
    const readers = CAPABILITIES.filter((capability) =>
      grants(capability).includes("wallet_deposits.list"),
    );
    expect([...readers].sort()).toEqual(["users:manage", "users:read", "wallet_deposits:view"]);
  });

  it("does not open the accounts behind the deposits", () => {
    expect(grants("wallet_deposits:view").filter((p) => p.startsWith("users."))).toEqual([]);
  });

  it("is unassigned by default, so it owes no migration", () => {
    expect([...UNASSIGNED_BY_DEFAULT]).toContain("wallet_deposits:view");
  });
});

describe("newsletter:view (F-061)", () => {
  it("grants the subscriber list and lookup, and not the export", () => {
    expect(grants("newsletter:view")).toEqual([
      "newsletter.list",
      "newsletter.search",
      "newsletter.view",
    ]);
    expect(grants("newsletter:view")).not.toContain("newsletter.export");
  });

  it("is a strict subset of newsletter:manage, which keeps the export", () => {
    const manage = grants("newsletter:manage");
    for (const permission of grants("newsletter:view")) expect(manage).toContain(permission);
    expect(manage).toContain("newsletter.export");
  });

  it("is unassigned by default, so it owes no migration", () => {
    expect([...UNASSIGNED_BY_DEFAULT]).toContain("newsletter:view");
  });
});

/**
 * Merging two accounts into one (M81 T81.12).
 *
 * The opposite of the tier above: not a subset of `users:manage` but a power
 * `users:manage` must NOT have. It is its own resource for that reason, since
 * `users.*` is covered by shape.
 */
describe("users:merge (M81 T81.12)", () => {
  it("grants the one verb of its own resource, and nothing else", () => {
    expect(grants("users:merge")).toEqual(["user_merges.create"]);
  });

  it("🔒 is reached by no other capability: not `users:manage`, and not by a wildcard over `users.*`", () => {
    const holders = CAPABILITIES.filter((capability) =>
      grants(capability).includes("user_merges.create"),
    );
    expect([...holders]).toEqual(["users:merge"]);
    // The premise: `users:manage` does reach every action of `users`.
    expect(grants("users:manage")).toContain("users.destroy");
    expect(grants("users:manage").filter((p) => p.startsWith("user_merges."))).toEqual([]);
  });

  it("is unassigned by default, so it owes no migration and no session carries it after an upgrade", () => {
    expect([...UNASSIGNED_BY_DEFAULT]).toContain("users:merge");
  });
});

/**
 * The callers that are not people (M81 T81.13).
 *
 * Granted by default, unlike the two above: the specification gives it to the
 * developer and the super-admin, and those are the two roles derived from
 * "everything granted by default". What must hold is the other half: no
 * operational role has it, and no other capability reaches it.
 */
/**
 * The operator's view of the live connections (M81 T81.4).
 *
 * Granted by default, like the service clients' below. What must hold is that
 * it reads and does nothing else, that configuring the instance does not reach
 * it (the answer names hosts and process ids), and that the two roles the
 * specification names hold it and no operational role does.
 */
describe("realtime:view (M81 T81.4)", () => {
  it("grants the one verb of its own resource, and nothing else", () => {
    expect(grants("realtime:view")).toEqual(["realtime.view"]);
  });

  it("🔒 is reached by no other capability: not `settings:manage`, not `features:manage`, not `audit:read`", () => {
    const holders = CAPABILITIES.filter((capability) =>
      grants(capability).some((permission) => permission.startsWith("realtime.")),
    );
    expect([...holders]).toEqual(["realtime:view"]);
  });

  it("🔒 is held by the developer and the super-admin, and by no other system role", () => {
    const holders = SYSTEM_ROLES.filter((role) => role.capabilities.includes("realtime:view")).map(
      (role) => role.key,
    );
    expect(holders).toEqual(["developer", "super_admin"]);
    expect([...UNASSIGNED_BY_DEFAULT]).not.toContain("realtime:view");
  });
});

/**
 * One message to an audience (M81 T81.17).
 *
 * Granted by default, like the service clients' below and for the same
 * reason. What must hold is that no operational role has it, and that the
 * capabilities that configure notifications and write their copy do not
 * reach it: deciding to address everybody is neither.
 */
describe("broadcasts:manage (M81 T81.17)", () => {
  it("grants the five verbs of its own resource, and nothing else", () => {
    expect(grants("broadcasts:manage")).toEqual([
      "broadcasts.create",
      "broadcasts.edit",
      "broadcasts.list",
      "broadcasts.process",
      "broadcasts.view",
    ]);
  });

  it("🔒 is reached by no other capability: not `notifications:manage`, `notifications:author` or `users:manage`", () => {
    const holders = CAPABILITIES.filter((capability) =>
      grants(capability).some((permission) => permission.startsWith("broadcasts.")),
    );
    expect([...holders]).toEqual(["broadcasts:manage"]);
  });

  it("🔒 is held by the developer and the super-admin, and by no other system role", () => {
    const holders = SYSTEM_ROLES.filter((role) =>
      role.capabilities.includes("broadcasts:manage"),
    ).map((role) => role.key);
    expect(holders).toEqual(["developer", "super_admin"]);
    expect([...UNASSIGNED_BY_DEFAULT]).not.toContain("broadcasts:manage");
  });
});

describe("service_clients:manage (M81 T81.13)", () => {
  it("grants the four verbs of its own resource, and nothing else", () => {
    expect(grants("service_clients:manage")).toEqual([
      "service_clients.create",
      "service_clients.edit",
      "service_clients.list",
      "service_clients.view",
    ]);
  });

  it("🔒 is reached by no other capability: not `settings:manage`, `users:manage` or `instance:manage`", () => {
    const holders = CAPABILITIES.filter((capability) =>
      grants(capability).some((permission) => permission.startsWith("service_clients.")),
    );
    expect([...holders]).toEqual(["service_clients:manage"]);
  });

  it("🔒 is held by the developer and the super-admin, and by no other system role", () => {
    const holders = SYSTEM_ROLES.filter((role) =>
      role.capabilities.includes("service_clients:manage"),
    ).map((role) => role.key);
    expect(holders).toEqual(["developer", "super_admin"]);
    expect([...UNASSIGNED_BY_DEFAULT]).not.toContain("service_clients:manage");
  });
});
