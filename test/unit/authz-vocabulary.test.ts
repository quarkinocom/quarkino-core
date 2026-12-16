import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  anyGrantCovers,
  contentResourceKey,
  grantCovers,
  isAction,
  isResourceKey,
  permission,
} from "../../src/services/authz/actions.js";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { LEGACY_ALIASES, expandAlias } from "../../src/services/authz/legacy-aliases.js";

/**
 * The action vocabulary, the resource convention and the alias table
 * (M33 T33.2a).
 *
 * Two of these tests exist because of a specific bug in the precedent this
 * design borrows from, and one because of a specific trap in this repository's
 * own vocabulary. They are written first, before anything generates a catalog
 * from them.
 */

describe("the action vocabulary", () => {
  it("is distinct, lower-case and closed", () => {
    expect(new Set(ACTIONS).size).toBe(ACTIONS.length);
    for (const action of ACTIONS) expect(action).toMatch(/^[a-z]+$/);
    expect(isAction("view")).toBe(true);
    expect(isAction("manage")).toBe(false); // the coarse verb is not an action
    expect(isAction("VIEW")).toBe(false);
  });

  it("keeps the four verbs the guessed set would have dropped", () => {
    // Each earned its place in the precedent over years; `permit` most of all,
    // because without it delegation can only be expressed as "may edit roles".
    for (const verb of ["config", "report", "permit", "process"]) {
      expect(ACTIONS as readonly string[]).toContain(verb);
    }
  });

  it("separates the pairs a reviewer would otherwise conflate", () => {
    // trash is reversible, destroy is not; edit changes a record, config
    // changes how the resource behaves.
    for (const pair of [
      ["trash", "destroy"],
      ["edit", "config"],
      ["view", "list"],
    ] as const) {
      expect(pair[0]).not.toBe(pair[1]);
      expect(ACTIONS as readonly string[]).toContain(pair[0]);
      expect(ACTIONS as readonly string[]).toContain(pair[1]);
    }
  });
});

describe("resource keys are derivable, not looked up", () => {
  it("builds a content type's key from the type key alone", () => {
    expect(contentResourceKey("blog_post")).toBe("content.blog_post");
    expect(isResourceKey(contentResourceKey("blog_post"))).toBe(true);
    expect(permission(contentResourceKey("blog_post"), "publish")).toBe(
      "content.blog_post.publish",
    );
  });

  it("refuses a key that is not lower-snake, dot-segmented", () => {
    for (const bad of ["Content.Blog", "content..blog", "content.", ".content", "content-blog"]) {
      expect(isResourceKey(bad), bad).toBe(false);
    }
  });
});

describe("the wildcard is segment-wise — the Quark bug, as a test", () => {
  it("does not let a grant match by being a PREFIX of a permission", () => {
    // `Str::contains($permits, $permit)` made `content.` cover everything and
    // `orders.vi` satisfied by `orders.view`. Neither is true here.
    expect(grantCovers("content", "content.blog.view")).toBe(false);
    expect(grantCovers("orders.vi", "orders.view")).toBe(false);
    expect(grantCovers("orders.view", "orders.viewer")).toBe(false);
  });

  it("does not let one content type's grant cover another whose key extends it", () => {
    // The collision the breakdown named directly: `blog` must not cover
    // `blog_post`.
    expect(grantCovers("content.blog.view", "content.blog_post.view")).toBe(false);
    expect(anyGrantCovers(["content.blog.view"], "content.blog_post.view")).toBe(false);
  });

  it("a star on the CHECK side asks 'on at least one'", () => {
    // What a route gate asks before the record — and therefore its content type
    // — is known. A per-type grant satisfies it; the record-level check then
    // uses the concrete key.
    expect(grantCovers("content.blog_post.list", "content.*.list")).toBe(true);
    expect(grantCovers("content.blog_post.list", "content.*.publish")).toBe(false);
    expect(grantCovers("orders.list", "content.*.list")).toBe(false);
  });

  it("matches exactly one segment per star", () => {
    expect(grantCovers("content.*.view", "content.blog.view")).toBe(true);
    expect(grantCovers("content.*.view", "content.blog_post.view")).toBe(true);
    // …and never across a dot.
    expect(grantCovers("content.*", "content.blog.view")).toBe(false);
    expect(grantCovers("*", "orders.view")).toBe(false);
    expect(grantCovers("*.*", "orders.view")).toBe(true);
  });

  it("denies by default: an empty or malformed grant covers nothing", () => {
    expect(grantCovers("", "orders.view")).toBe(false);
    expect(anyGrantCovers([], "orders.view")).toBe(false);
    expect(anyGrantCovers(["", "..", "orders"], "orders.view")).toBe(false);
  });
});

describe("the legacy alias table", () => {
  it("gives every one of the twenty capabilities an explicit expansion", () => {
    expect(Object.keys(LEGACY_ALIASES).sort()).toEqual([...CAPABILITIES].sort());
    for (const capability of CAPABILITIES) {
      expect(expandAlias(capability).length, capability).toBeGreaterThan(0);
    }
  });

  it("expands audit:read to READ-SHAPED actions only — the trap", () => {
    // Nineteen of the twenty end in `:manage`; this one does not. A table
    // generated from the suffix would hand every alias holder write access to
    // the audit log, which is the one record whose value is that nobody edits it.
    const audit = LEGACY_ALIASES["audit:read"];
    expect(audit.actions as readonly string[]).toEqual([
      "view",
      "list",
      "search",
      "report",
      "export",
    ]);
    for (const forbidden of ["create", "edit", "destroy", "trash", "permit", "config"]) {
      expect(audit.actions as readonly string[], forbidden).not.toContain(forbidden);
    }
    expect(expandAlias("audit:read")).not.toContain("audit.edit");
  });

  it("expands a :manage alias to what the RESOURCE declares, not the whole vocabulary", () => {
    // "everything on this resource" — and an order cannot be published, so
    // expanding to all fifteen verbs would mint a permission that exists
    // nowhere and that the catalog's boot guard would rightly reject.
    const orders = expandAlias("orders:manage");
    for (const action of ["view", "list", "create", "edit", "process", "report", "export"]) {
      expect(orders).toContain(`orders.${action}`);
    }
    expect(orders).not.toContain("orders.publish");
    expect(orders).not.toContain("orders.config");
  });

  it("expands content:manage across every content type, as a wildcard", () => {
    // Content types are DATA, so the only honest expansion is a wildcard —
    // enumerating them would go stale the moment an operator adds one.
    expect(expandAlias("content:manage")).toContain("content.*.publish");
    expect(anyGrantCovers(expandAlias("content:manage"), "content.blog_post.publish")).toBe(true);
    // …and it still does not reach another resource.
    expect(anyGrantCovers(expandAlias("content:manage"), "orders.view")).toBe(false);
  });

  it("keeps users:manage covering roles, which is where it lands today", () => {
    // T33.1c gated the roles surface on `users:manage`; the alias has to agree
    // until T33.2c moves those routes onto `roles.*`.
    expect(anyGrantCovers(expandAlias("users:manage"), "roles.create")).toBe(true);
  });

  it("never lets one alias reach a resource it does not name", () => {
    for (const capability of CAPABILITIES) {
      const alias = LEGACY_ALIASES[capability];
      // All THREE declaration sites. `configResources` joined them in #691, and
      // this loop is the reason a fourth cannot be added without being wired in
      // here: a resource an alias reaches and does not declare fails.
      const own = new Set([
        ...alias.resources,
        ...(alias.readOnlyResources ?? []),
        ...(alias.configResources ?? []),
      ]);
      for (const grant of expandAlias(capability)) {
        const resource = grant.slice(0, grant.lastIndexOf("."));
        expect(own.has(resource), `${capability} → ${grant}`).toBe(true);
      }
    }
  });

  it("a config-only resource really is config-only, in both directions", () => {
    // The `order_workflow` split, applied where the catalogue left no key to
    // hang it on: `config` is an ACTION on `claims`, so the queue capability
    // takes everything but it and shop configuration takes exactly it (#691).
    const settings = expandAlias("settings:manage");
    const claims = expandAlias("claims:manage");

    expect(settings).toContain("claims.config");
    for (const other of ["view", "list", "search", "create", "edit", "process"]) {
      expect(settings, other).not.toContain(`claims.${other}`);
    }

    // …and the queue may work the queue and may not redraw the process. Both
    // halves, because a split asserted from one side is a split that can drift.
    expect(claims).toContain("claims.process");
    expect(claims).toContain("claims.edit");
    expect(claims).not.toContain("claims.config");
  });

  it("a read-only resource really is read-only", () => {
    // `orders:manage` may READ the workflow graph — an order desk needs to know
    // which transitions exist — but redrawing the process is shop configuration.
    // Collapsing the two would let anyone who may fulfil an order rewrite how
    // fulfilment works.
    const orders = expandAlias("orders:manage");
    expect(orders).toContain("order_workflow.view");
    for (const write of ["edit", "config", "create", "destroy"]) {
      expect(orders, write).not.toContain(`order_workflow.${write}`);
    }
    // …while the capability that OWNS shop configuration may.
    expect(expandAlias("settings:manage")).toContain("order_workflow.config");
  });
});

/**
 * A read-only grant stays read-only (#1054).
 *
 * `LEGACY_ALIASES` records a capability's reach in three lists, and which list a
 * resource name sits in IS the security decision. Nothing asserted it.
 *
 * 🔴 The test above — "never lets one alias reach a resource it does not name" —
 * looks like the guard and is not. It unions all three lists, so a resource moved
 * BETWEEN them stays in the union and the assertion cannot see the move. It
 * answers *which resources* an alias touches; this block answers *with what
 * rights*. The escalation that motivated it adds a resource to `resources` and
 * leaves it in `readOnlyResources`, which the union reads as no change at all.
 *
 * The construction is the one already used for `configResources` one screen up,
 * applied to every alias rather than to a hand-picked pair.
 */
describe("an alias declares the reach it has, not a wider one (#1060)", () => {
  const READ_ONLY_ACTIONS = new Set(["view", "list", "search", "report", "export"]);
  const WRITES = ACTIONS.filter((action) => !READ_ONLY_ACTIONS.has(action));
  const actionOf = (grant: string) => grant.slice(grant.lastIndexOf(".") + 1);

  it("no alias declares write actions and expands to none of them", () => {
    // 🔴 `inventory_cost:manage` declared `MANAGE_NOT_CONFIG` — thirteen
    // actions, `create`, `edit`, `destroy` and `process` among them — and
    // expanded to four reads, because `catalog.ts` declares no write action on
    // `inventory_cost`. So the thing that made it safe lived one file away from
    // the thing that looked dangerous, and **adding a write action to the
    // RESOURCE would have widened a capability nobody edited.**
    //
    // The rule is not "the declaration equals the expansion" — every `:manage`
    // is intersected down by the catalogue, which is the mechanism working. It
    // is the narrower, checkable claim: an alias that asks for writes must get
    // at least one, or the asking was never what kept it read-shaped.
    //
    // Measured across the whole table when this was written:
    // `inventory_cost:manage` was the ONLY member. One entry, not a class —
    // which is also why the guard is cheap.
    const overstating = CAPABILITIES.filter((capability) => {
      const declaresWrite = LEGACY_ALIASES[capability].actions.some((a) => WRITES.includes(a));
      const grantsWrite = expandAlias(capability).some((grant) =>
        WRITES.includes(actionOf(grant) as never),
      );
      return declaresWrite && !grantsWrite;
    });

    expect(
      overstating,
      "this alias asks for write actions and receives none, so what keeps it read-shaped is " +
        "`catalog.ts` rather than the alias. Declare `READ_ONLY` and the dependency is gone; " +
        "leave it and a resource-side change widens a capability nobody edited.",
    ).toEqual([]);
  });

  it("the writes it does declare are writes — a typo cannot satisfy the rule above", () => {
    // Without this, the refusal is satisfied by an `actions` list whose entries
    // are misspelled: nothing is declared, nothing is granted, no overstatement.
    expect(WRITES.length).toBeGreaterThan(3);
    expect(WRITES).toContain("create");
    expect(WRITES).toContain("destroy");
  });
});

describe("a read-only grant stays read-only", () => {
  const READ_ONLY_ACTIONS: readonly string[] = ["view", "list", "search", "report", "export"];
  const resourceOf = (grant: string) => grant.slice(0, grant.lastIndexOf("."));
  const actionOf = (grant: string) => grant.slice(grant.lastIndexOf(".") + 1);

  const declaredPairs = () =>
    CAPABILITIES.flatMap((capability) =>
      (LEGACY_ALIASES[capability].readOnlyResources ?? []).map(
        (resource) => [capability, resource] as const,
      ),
    );

  /**
   * Every read-only grant in the table, by NAME.
   *
   * Members rather than a count, deliberately: the report that asked for this
   * guard counted five aliases correctly and named three of the five wrong. A
   * number cannot catch that; a list does.
   *
   * Fail-closed — a new read-only grant has to be added here, and that is the
   * moment somebody has to state the separation it is making.
   */
  const READ_ONLY_GRANTS: readonly string[] = [
    "claims:manage → orders",
    // The narrow tier inherits its coarse sibling's read-only reach, and that
    // is load-bearing rather than copied (wave 2, #1073): a clerk composing a
    // desk order has to see the customer's existing orders and what is on the
    // shelf. A narrow grant that dropped them would be one nobody could work
    // with, which is a different way of being unreachable.
    "order_desk:author → inventory",
    "order_desk:author → orders",
    "order_desk:manage → inventory",
    "order_desk:manage → orders",
    // `orders:author` inherits both, unchanged and for the same reason: an
    // operator working orders has to see which transitions exist and what is on
    // the shelf (wave 2, #1048).
    "orders:author → inventory",
    "orders:author → order_workflow",
    "orders:manage → inventory",
    "orders:manage → order_workflow",
    "stocktake:manage → inventory",
    "users:manage → profile_fields",
    // M81 T81.10: the deposits of every wallet. Both grants already read a
    // wallet and its entries through `users.view`; the list of deposits across
    // wallets is the same right asked the other way round, and read-only by
    // construction: a deposit is opened by its owner and settled by a payment.
    "users:manage → wallet_deposits",
    // `users:read` keeps it for the reason `users:manage` has it: an operator
    // looking at a customer has to know which questions the instance asks, or
    // the record does not render (wave 2, #690).
    "users:read → profile_fields",
    "users:read → wallet_deposits",
  ];

  it("declares exactly the read-only grants named here, and no others", () => {
    expect(
      declaredPairs()
        .map(([c, r]) => `${c} → ${r}`)
        .sort(),
    ).toEqual([...READ_ONLY_GRANTS].sort());
  });

  it("gives a read-only resource no write action, for every alias that names one", () => {
    for (const [capability, resource] of declaredPairs()) {
      const writes = expandAlias(capability)
        .filter((grant) => resourceOf(grant) === resource)
        .filter((grant) => !READ_ONLY_ACTIONS.includes(actionOf(grant)));
      expect(writes, `${capability} writes on its read-only ${resource}`).toEqual([]);
    }
  });

  it("gives a read-only resource at least one read, so a typo cannot satisfy the rule", () => {
    // Without this the refusal above is satisfied by an empty set: a misspelled
    // resource key grants nothing at all and passes for having no writes.
    for (const [capability, resource] of declaredPairs()) {
      const granted = expandAlias(capability).filter((grant) => resourceOf(grant) === resource);
      expect(granted.length, `${capability} → ${resource} grants nothing`).toBeGreaterThan(0);
    }
  });

  it("never names one resource both writable and read-only", () => {
    // The escalation itself: add the resource to `resources` and leave it in
    // `readOnlyResources`. The union test still sees one membership and reports
    // no change, while the expansion gains every write the alias carries.
    for (const capability of CAPABILITIES) {
      const alias = LEGACY_ALIASES[capability];
      const readOnly = new Set(alias.readOnlyResources ?? []);
      const contradicted = alias.resources.filter((resource) => readOnly.has(resource));
      expect(contradicted, `${capability} declares a resource both ways`).toEqual([]);
    }
  });
});
