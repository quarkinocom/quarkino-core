import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CAPABILITIES } from "../../../src/services/authz/capabilities.js";
import { permissionGranted } from "../../../src/services/authz/catalog.js";
import { expandAlias } from "../../../src/services/authz/legacy-aliases.js";

/**
 * The permission census, pinned (#956 · W2.19).
 *
 * ## What #956 measured, and why it needed a test rather than a note
 *
 * Routes declare fine-grained PERMISSIONS. Roles hold coarse CAPABILITIES. The
 * alias layer expands one into the other, and for almost every resource it
 * expanded to everything — so a resource's several route declarations resolved
 * to one grant and **no actor could tell them apart**.
 *
 * The cost is not usually access. It is that the declarations read as a control
 * and are documentation, and that nothing actor-driven can test them: T30.44
 * swept the guard across ten tax endpoints, then sabotaged one route to declare
 * the READ permission instead of the write one, and both suites stayed green.
 * The general form the lane wrote down is the reason this file exists:
 *
 * > **A permission test can only distinguish permissions that some actor
 * > distinguishes.** Adding endpoints does not help; the limit is in the
 * > capability model, not in the coverage.
 *
 * #956 asks for the census as a committed check "so that a new alias or a new
 * route permission that silently widens the graph shows up as a diff", and says
 * it must not be added mid-round. Wave 2 is the round.
 *
 * ## How the census is taken — the same way the route gate asks
 *
 * Expand every member of `CAPABILITIES` through `expandAlias`; read the
 * declared permissions out of `docs/endpoints/INVENTORY.md`'s `Permission`
 * column, which is generated from `x-permission` and is therefore the routes'
 * own word; and for each permission ask `permissionGranted(expansion,
 * permission)` — the function `auth.plugin.ts` itself calls. Nothing here
 * re-implements the matcher, because the question is what the gate does.
 *
 * A resource is **collapsed** when every one of its declared permissions has an
 * identical holder set, and **separable** when at least one pair differs.
 *
 * ## What moved in wave 2
 *
 * | | at the start | now |
 * | --- | --- | --- |
 * | capabilities | 42 | 57 |
 * | multi-permission resources | 35 | 36 |
 * | …collapsed | 31 | 22 |
 * | …separable | 4 | 14 |
 *
 * And every one of the original four was separable **by accident of
 * `readOnlyResources`**, which exists to let one alias borrow another resource
 * — not to split a resource's own verbs. `order_workflow` and `profile_fields`
 * below are still of that kind. The other twelve are deliberate.
 *
 * ## Which direction is fail-closed, and which is news
 *
 * A resource leaving `SEPARABLE` is a **widening**: a split that existed stopped
 * existing, which is the thing no other test in the repository can see. A
 * resource leaving `COLLAPSED` is good news that still has to be written down,
 * because the whole value of the census is that its shape is legible in a diff.
 * Both fail, and the message says which is which.
 */

const INVENTORY = join(import.meta.dirname, "../../../docs/endpoints/INVENTORY.md");

/** Every permission a route declares, from the generated inventory. */
function declaredPermissions(): string[] {
  const out = new Set<string>();
  for (const line of readFileSync(INVENTORY, "utf8").split("\n")) {
    if (!line.startsWith("| ") || line.startsWith("| ID") || line.startsWith("| ---")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells[6]) out.add(cells[6]);
  }
  return [...out].sort();
}

const EXPANSIONS = new Map(CAPABILITIES.map((c) => [c, expandAlias(c)] as const));

/** The capabilities that reach this permission — the census's unit. */
function holdersOf(permission: string): string[] {
  return CAPABILITIES.filter((c) => permissionGranted(EXPANSIONS.get(c)!, permission));
}

const resourceOf = (permission: string) => permission.slice(0, permission.lastIndexOf("."));

interface Census {
  /** Resources with more than one declared permission, and their verdict. */
  collapsed: string[];
  separable: string[];
  unreachable: string[];
  permissions: number;
}

function census(): Census {
  const byResource = new Map<string, string[]>();
  const unreachable: string[] = [];
  const holders = new Map<string, string[]>();

  const permissions = declaredPermissions();
  for (const permission of permissions) {
    const held = holdersOf(permission);
    holders.set(permission, held);
    if (held.length === 0) unreachable.push(permission);
    const resource = resourceOf(permission);
    byResource.set(resource, [...(byResource.get(resource) ?? []), permission]);
  }

  const collapsed: string[] = [];
  const separable: string[] = [];
  for (const [resource, own] of byResource) {
    if (own.length < 2) continue;
    const distinct = new Set(own.map((p) => holders.get(p)!.join(",")));
    (distinct.size === 1 ? collapsed : separable).push(resource);
  }
  return {
    collapsed: collapsed.sort(),
    separable: separable.sort(),
    unreachable,
    permissions: permissions.length,
  };
}

/**
 * Resources whose route permissions NO actor can tell apart.
 *
 * Not a list of defects. Most of these are resources where one grant is the
 * honest answer — `roles`, `organizations`, `settings` — and #956's option 1 is
 * to say so once rather than split everything. What the list buys is that the
 * decision is visible: each name here is a separation the routes describe and
 * the vocabulary does not deliver, and an issue asking for one of them is
 * asking to move a name from this list to the one below.
 */
const COLLAPSED: readonly string[] = [
  "audit",
  // M81 T81.17: five verbs, all carried by `broadcasts:manage` and by nothing
  // else. What separates sending from drafting is not a grant but the fresh
  // step-up a send asks for. A role that may draft and not send is the split
  // an issue would ask for.
  "broadcasts",
  "coupons",
  "currencies",
  "customer_groups",
  // #181: five verbs, all carried by `departments:manage`. A role that may see
  // the teams and not change them is the split an issue would ask for.
  "departments",
  // Division packs: a new resource, reached by `settings:manage` alone as the tree is. Its
  // install and uninstall are separate verbs a role may be given apart; no system role does yet.
  "division_packs",
  "divisions",
  "export_destinations",
  "features",
  "forms",
  // #182 C5b and #183 D9: `list` (the bans), `edit` (redact, spam) and `block`
  // (ban, lift), all carried by `helpdesk:moderate` and by nothing else. A role
  // that may see who is banned and ban nobody is the split an issue would ask for.
  "helpdesk_moderation",
  // #182 C8: six verbs, all carried by `helpdesk:configure` and by nothing else.
  // A role that may read a team's routing and not set it is the split an issue
  // would ask for.
  "helpdesk_settings",
  "membership_plans",
  "memberships",
  "menus",
  "organizations",
  "payment_methods",
  "roles",
  "security",
  // M81 T81.13: four verbs, all carried by `service_clients:manage` and by
  // nothing else. What separates the reads from the writes is not a grant but
  // the fresh step-up every write asks for. A role that may see the clients
  // and issue no key is the split an issue would ask for.
  "service_clients",
  "settings",
  "shipping",
  "specs",
  "submissions",
  // #1279: `subscriptions.list` and `.process` are both `subscriptions:manage`.
  // A role that reads a customer's memberships and may not grant one is the
  // split an issue would ask for.
  "subscriptions",
  "tax",
  "taxonomy",
  // M80 T80.15: four verbs, all carried by `settings:manage` and by nothing else.
  "terms_documents",
  "ugc",
  // M81 T81.10: `list` and `view`, the list and one row of it. Every grant
  // that reaches one reaches the other (`wallet_deposits:view`, `users:manage`,
  // `users:read`), and a role that may list deposits and not open one is not a
  // role anybody has asked for.
  "wallet_deposits",
  // M80 T80.5: four verbs, all carried by `settings:manage` and by nothing else.
  "wallet_top_up_products",
  // #1246: five verbs, all carried by `webhooks:manage` and by nothing else.
  // What separates the reads from the writes is the fresh step-up every write
  // asks for, as for service clients.
  "webhooks",
];

/**
 * Resources at least one pair of whose permissions can be held apart, each with
 * the witness that separates it.
 *
 * The witness is what makes a name here mean something. "Separable" on its own
 * is satisfied by an accident — and four of these are accidents, in the precise
 * sense that `readOnlyResources` exists to let an alias borrow ANOTHER
 * resource, not to split one resource's own verbs.
 */
const SEPARABLE: readonly string[] = [
  "cases", // cases.edit without cases.process — cases:author (#1048)
  "claims", // claims.create without claims.config — claims:manage (D6 of #1470)
  "collections", // collections.create without collections.destroy — content:author (#1017)
  "content.*", // content.*.create without content.*.destroy — content:author (#981, #1017)
  "content_types", // content_types.create without .destroy — content:author (#981)
  "helpdesk_conversations", // .list without .create — helpdesk:oversee (#182 C5b; C5a declared only reads)
  "inventory", // inventory.config without inventory.view — inventory_config:manage (#1033)
  "layout_templates", // …create without …destroy — content:author (#981)
  "links", // links.create without links.destroy — content:author (#981)
  "media", // media.create without media.config — media:author (#1024)
  "newsletter", // newsletter.list without newsletter.export — newsletter:view (F-061)
  "notifications", // notifications.create without …process — notifications:author (#925)
  "order_desk", // order_desk.create without …process — order_desk:author (#1073)
  "order_workflow", // view without config — the readOnlyResources split, by accident
  "orders", // orders.create without orders.process — orders:author (#1048, #1069)
  "profile_fields", // list without create — users:manage/users:read, by accident
  "stocktake", // stocktake.create without stocktake.process — stocktake:manage (M67 T67.4)
  "storage", // storage.view without storage.config — storage:status (#158)
  "users", // users.export without users.block — users:read (#690)
];

describe("the permission census is what it says it is (#956)", () => {
  it("reads a real graph — the rule is worthless if either side is empty", () => {
    // Both halves, because either one alone can be empty for a different
    // reason: a moved column in the inventory empties the permissions, and a
    // renamed export empties the capabilities. A census over nothing reports
    // perfect separation.
    const { permissions } = census();
    expect(
      permissions,
      "no permissions read — is the Permission column still cell 7?",
    ).toBeGreaterThan(150);
    expect(CAPABILITIES.length).toBeGreaterThan(50);
  });

  it("every declared permission is reachable by somebody", () => {
    // #691's shape, asked of the whole graph at once: a permission no
    // capability expands to is a gate nobody can pass, indistinguishable at
    // runtime from one that works until somebody needs to pass it. It has
    // shipped twice — `claims.*` for four months, `content_types.publish` in a
    // registry (#1047).
    expect(
      census().unreachable,
      "a route declares this and no capability can grant it, so it answers 403 to everybody " +
        "including the install tier",
    ).toEqual([]);
  });

  it("the resources no actor can tell apart are exactly these", () => {
    expect(
      census().collapsed,
      "a resource LEAVING this list is good news that still has to be written down — move its " +
        "name to SEPARABLE with the witness. A resource JOINING it is a widening: a split that " +
        "existed has stopped existing, and nothing else in this repository can see that.",
    ).toEqual([...COLLAPSED]);
  });

  it("the resources with a real split are exactly these", () => {
    expect(
      census().separable,
      "a resource leaving this list is a WIDENING — some capability now reaches every one of " +
        "its permissions, so a gate that could refuse can no longer refuse anybody.",
    ).toEqual([...SEPARABLE]);
  });

  it("every separable resource still has a witness, and the witness is a capability", () => {
    // The assertion that keeps the list above from decaying into a name-check.
    // A resource stays in `SEPARABLE` only while some capability actually holds
    // one of its permissions without another — which is the property, as
    // opposed to the membership.
    const witnessless: string[] = [];
    for (const resource of SEPARABLE) {
      const own = declaredPermissions().filter((p) => resourceOf(p) === resource);
      const found = own.some((a) =>
        own.some((b) => a !== b && holdersOf(a).some((c) => !holdersOf(b).includes(c))),
      );
      if (!found) witnessless.push(resource);
    }
    expect(witnessless, "listed as separable and no capability separates it").toEqual([]);
  });

  it("the two lists partition the multi-permission resources — there is no third state", () => {
    // Without this, a resource that stopped being declared by any route would
    // vanish from both lists and both assertions above would still pass.
    const { collapsed, separable } = census();
    expect([...collapsed, ...separable].sort()).toEqual([...COLLAPSED, ...SEPARABLE].sort());
    expect(new Set([...COLLAPSED, ...SEPARABLE]).size).toBe(COLLAPSED.length + SEPARABLE.length);
  });
});
