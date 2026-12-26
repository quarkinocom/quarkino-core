import type { Capability } from "./capabilities.js";
import { ACTIONS, type Action } from "./actions.js";
import { CONTENT_TYPE_ACTIONS, RESOURCES } from "./catalog.js";

/**
 * What each legacy `<area>:manage` capability means in the new vocabulary
 * (M33 T33.2a).
 *
 * The twenty capabilities are coarse: one grant per area, all-or-nothing. The
 * migration in T33.2c replaces them route by route, and until the last route
 * stops using one, both have to resolve — so the expansion is written down here
 * and asserted by a test, which makes shrinking one a deliberate act rather
 * than a side effect.
 *
 * ## `audit:read` is the one that must not be generated
 *
 * Nineteen of the twenty end in `:manage`; `audit:read` does not. A table
 * derived mechanically from the suffix would hand it a manage expansion, and
 * every alias holder would gain write access to the audit log — the one record
 * whose value is that nobody can edit it. Its expansion is read-shaped, and a
 * test says so directly.
 */

/** Everything a coarse `:manage` grant covers on its resource. */
const MANAGE: readonly Action[] = ACTIONS;

/** Reading, and the aggregate/extract forms of reading. */
const READ_ONLY: readonly Action[] = ["view", "list", "search", "report", "export"];

/**
 * Everything a coarse grant covers EXCEPT configuring the resource.
 *
 * Derived rather than written out, so an action added to `ACTIONS` later is
 * granted by default and only `config` stays behind. A hand-written list would
 * silently withhold the new action, which is how a permission becomes
 * unreachable — the defect this file's `claims` entry exists to end.
 */
const MANAGE_NOT_CONFIG: readonly Action[] = ACTIONS.filter((a) => a !== "config");

/**
 * Everything a coarse grant covers EXCEPT closing what it opened.
 *
 * Derived for the same reason as the one above, and used where a resource's
 * `process` action is the supervisor's half of a two-person control — a
 * stocktake, whose completion writes an adjustment for any quantity.
 */
const MANAGE_NOT_PROCESS: readonly Action[] = ACTIONS.filter((a) => a !== "process");

/**
 * Everything a coarse grant covers EXCEPT the two verbs that cannot be taken
 * back — deciding what the public sees, and removing the row.
 *
 * Derived for the reason the two above are: a verb added to `ACTIONS` later is
 * granted, and only these two stay behind. The content routes drew this line
 * first and argued for it in their own comments — "both verbs decide what the
 * public sees" for `publish`, and a destroy is the one act in the group that
 * repeating the opposite of does not undo — and until wave 2 the vocabulary
 * could not express what they had already decided.
 */
const MANAGE_NOT_PUBLISH_OR_DESTROY: readonly Action[] = ACTIONS.filter(
  (a) => a !== "publish" && a !== "destroy",
);

export interface LegacyAlias {
  /** The resources the alias speaks for. */
  resources: readonly string[];
  /** The actions it grants on each. */
  actions: readonly Action[];
  /**
   * Resources the alias grants only READING on.
   *
   * `orders:manage` is the case: it may read the workflow graph, because an
   * order desk needs to know which transitions exist — but redrawing the
   * process itself is shop configuration, and collapsing the two would let
   * anyone who may fulfil an order rewrite how fulfilment works.
   */
  readOnlyResources?: readonly string[];
  /**
   * Resources the alias grants only `config` on — the other half of the split
   * `readOnlyResources` makes, and added for the same reason (#691).
   *
   * `order_workflow` is a whole RESOURCE, so the split between reading a
   * process and redrawing it is expressed by two aliases naming the same key.
   * `claims.config` is not: `config` is an ACTION on `claims`, and the same
   * split therefore has no key to hang on. The choice was a narrower alias
   * field or restructuring the catalogue so that the return process becomes a
   * sub-resource; the field is reversible and the restructure is not.
   *
   * So `claims:manage` is queue work — everything but `config` — and the
   * reason vocabulary and the return process go to `settings:manage`, which is
   * exactly what the catalogue's own comment beside `claims` already says they
   * are.
   */
  configResources?: readonly string[];
}

/**
 * `content:manage` is the one alias that covers a FAMILY of resources rather
 * than one: content types are data, so `content.*` is the only honest
 * expansion — a wildcard, evaluated segment-wise.
 */
export const LEGACY_ALIASES: Readonly<Record<Capability, LegacyAlias>> = {
  // `layout_templates` (M46 T46.2a) rides on this alias rather than getting a
  // twenty-first coarse capability. The alias layer is the LEGACY vocabulary:
  // it already conflates editing a page with configuring content types, and a
  // role that wants the two apart grants the fine permissions directly, which
  // is what having a separate resource key buys.
  "content:manage": {
    // `collections` (M52 T52.3) rides on this alias for the same reason
    // `layout_templates` does: the alias layer is the LEGACY vocabulary and
    // already conflates editing a page with configuring content types. A role
    // that wants arranging apart from authoring grants `collections.*`
    // directly, which is exactly what the separate resource key buys.
    //
    // Being REACHED is not decoration. A resource declared in the catalogue and
    // expanded to by nothing answers 403 to everybody including a super-admin,
    // and every "an unauthorised actor is refused" test passes — which is #691,
    // and it shipped.
    resources: ["content.*", "content_types", "layout_templates", "links", "collections"],
    actions: MANAGE,
  },
  "media:manage": { resources: ["media"], actions: MANAGE },
  "forms:manage": { resources: ["forms"], actions: MANAGE },
  "submissions:manage": { resources: ["submissions"], actions: MANAGE },
  "orders:manage": {
    resources: ["orders"],
    actions: MANAGE,
    // `inventory` joins the graph here on exactly the same reasoning (M38
    // T38.3a): an order desk has to SEE what is in stock to fulfil anything,
    // and must not be able to write a piece off or rewrite the reason
    // vocabulary every stock report is grouped by.
    readOnlyResources: ["order_workflow", "inventory"],
  },
  // The desk, and its three separable powers, each its own grant (M39). The
  // desk is deliberately NOT part of `orders:manage`: a fulfilment operator who
  // may move an order through its states has no business inventing one.
  "order_desk:manage": {
    resources: ["order_desk"],
    actions: MANAGE,
    // The desk has to SEE what it is selling, and must not be able to edit the
    // catalogue or the stock behind it — the same reasoning that gives
    // `orders:manage` read-only `inventory`.
    readOnlyResources: ["orders", "inventory"],
  },
  // The RETURN queue (M40 T40.1d, #691). Queue work only: `config` is the
  // reason vocabulary and the return process, and it goes to `settings:manage`
  // below — the `order_workflow` split, in the one shape the catalogue left
  // available for it.
  "claims:manage": {
    resources: ["claims"],
    actions: MANAGE_NOT_CONFIG,
    // The desk must SEE what it is deciding about and must not rewrite it —
    // the `order_desk:manage` precedent exactly. A return is an argument about
    // an order, and an operator who cannot read the order cannot settle it.
    readOnlyResources: ["orders"],
  },
  // Declared, and gating nothing today. See the note in `capabilities.ts`.
  "subscriptions:manage": { resources: ["subscriptions"], actions: MANAGE },
  "order_reopen:manage": { resources: ["orders.reopen"], actions: MANAGE },
  // M67 T67.1 (#247). Reading cost — view/list/search/report — and NOT `config`,
  // which is the costing method and goes to its own grant directly below on the
  // `claims:manage` shape. The catalogue states the split where the resource is
  // declared; this is where it becomes true.
  //
  // 🔴 `READ_ONLY`, not `MANAGE_NOT_CONFIG` (#1060). It declared the latter —
  // thirteen actions including `create`, `edit`, `destroy` and `process` — and
  // expanded to four reads ONLY because `catalog.ts` declares no write action
  // on `inventory_cost`. The read-shaped-ness lived one file away from the
  // capability it constrained, and nothing recorded the dependency, so adding a
  // write action to the RESOURCE would have turned this into a write grant
  // without anybody editing the capability. The buying price is the number this
  // repository calls "what a competitor would most like to have", and `edit` on
  // it restates margin history.
  //
  // The expansion is byte-identical before and after. What changes is that the
  // declaration now says what it means, and `MANAGE_NOT_CONFIG`'s documented
  // behaviour — "an action added to `ACTIONS` later is granted by default" — is
  // exactly the behaviour that was wrong here.
  "inventory_cost:manage": { resources: ["inventory_cost"], actions: READ_ONLY },
  // The other half. `config` is an ACTION on `inventory_cost`, not a key — the
  // same shape `configResources` was added for — so the alias names the
  // RESOURCE and narrows the actions, which is what a standalone capability can
  // do and `settings:manage` (many resources, one of them config-only) cannot.
  "costing_policy:manage": { resources: ["inventory_cost"], actions: ["config"] },
  // M67 T67.4 (#249). Opening and counting, but not closing.
  "stocktake:manage": {
    resources: ["stocktake"],
    actions: MANAGE_NOT_PROCESS,
    // A count is a count OF something, and an operator who cannot see the stock
    // cannot enter a discrepancy against it — the `claims:manage` precedent,
    // where the desk must read the order it is deciding about.
    readOnlyResources: ["inventory"],
  },
  // Closing one — `process` narrowed the same way, and for the same reason. It
  // also reads (#97): whoever closes a count must be able to look at it, and to
  // find it in the list (#348).
  "stocktake_review:manage": { resources: ["stocktake"], actions: ["view", "list", "process"] },
  // T61.7: expands to view/list/search/process — the intersection with the
  // resource's declared actions, exactly like the reopen above.
  "translation_review:manage": { resources: ["translation_review"], actions: MANAGE },
  "order_refund_resolve:manage": { resources: ["orders.refund_resolve"], actions: MANAGE },
  "tax_confirm:manage": { resources: ["users.tax_confirm"], actions: MANAGE },
  // F-277: the one verb of its own resource, which `users:manage` cannot reach by shape.
  "second_factor_reset:manage": { resources: ["users.second_factor"], actions: MANAGE },
  // #252: the one verb of its own resource, which `users:manage` cannot reach by shape.
  "phone_override:manage": { resources: ["users.phone_override"], actions: MANAGE },
  "wallet_adjust:manage": { resources: ["users.wallet_adjust"], actions: MANAGE },
  // M81 T81.10: the deposits of every wallet, read. The resource declares
  // `view` and `list`, so READ_ONLY intersects down to them.
  "wallet_deposits:view": { resources: ["wallet_deposits"], actions: READ_ONLY },
  // F-061: the subscribers, looked up and listed. Named actions rather than
  // READ_ONLY, which carries `export`: the export is what this grant withholds.
  "newsletter:view": { resources: ["newsletter"], actions: ["view", "list", "search"] },
  // M81 T81.13: the service clients and their keys. The resource declares
  // `view`, `list`, `create` and `edit`, so MANAGE intersects down to them.
  "service_clients:manage": { resources: ["service_clients"], actions: MANAGE },
  // M81 T81.4: the operator's view of the live connections. The resource
  // declares `view` alone, so READ_ONLY intersects down to it.
  "realtime:view": { resources: ["realtime"], actions: READ_ONLY },
  // #158: the status read, and changing the locations and their credentials.
  "storage:status": { resources: ["storage"], actions: ["view"] },
  "storage:configure": { resources: ["storage"], actions: ["view", "config"] },
  // #158 C: moving the files between locations, and removing the source's copies.
  "storage:migrate": { resources: ["storage"], actions: ["view", "process", "destroy"] },
  // #158 E: minting a link to a private file.
  "media:private_link": { resources: ["private_links"], actions: ["create"] },
  // M81 T81.17: broadcasts. The resource declares `view`, `list`, `create`,
  // `edit` and `process`, so MANAGE intersects down to them.
  "broadcasts:manage": { resources: ["broadcasts"], actions: MANAGE },
  // #1246: outbound webhooks. The resource declares `view`, `list`, `create`,
  // `edit` and `destroy`, so MANAGE intersects down to them.
  "webhooks:manage": { resources: ["webhooks"], actions: MANAGE },
  // #20 D14: the catalogue's sentences. The resource declares `view`, `list`,
  // `edit` and `destroy`, so MANAGE intersects down to them.
  "messages:manage": { resources: ["messages"], actions: MANAGE },
  // M81 T81.12: merging two accounts. The resource declares `create` alone,
  // so MANAGE intersects down to it.
  "users:merge": { resources: ["user_merges"], actions: MANAGE },
  // M81 T81.8: the payments queue for what is not an order's. The resource
  // declares `list` and `process`, so MANAGE intersects down to them.
  "payments:review": { resources: ["payments"], actions: MANAGE },
  "coupon_release:manage": { resources: ["coupons.release"], actions: MANAGE },
  "coupon_publish:manage": { resources: ["coupons.publish"], actions: MANAGE },
  "order_discounts:manage": { resources: ["order_desk.discounts"], actions: MANAGE },
  "order_payments:manage": { resources: ["order_desk.payments"], actions: MANAGE },
  "order_unpublished:manage": { resources: ["order_desk.unpublished"], actions: MANAGE },
  // Read-shaped, like `audit:read` and for the same reason: supervising is
  // seeing, never editing. The resource declares only `list`, so the READ_ONLY
  // set intersects down to it.
  "supervision:read": { resources: ["supervision"], actions: READ_ONLY },
  // Read-shaped for the same reason, and the resource declares only `search`,
  // so READ_ONLY intersects down to it. A searcher never edits a history —
  // a change log somebody can write is not evidence.
  "history:search": { resources: ["history"], actions: READ_ONLY },
  "shipping:manage": { resources: ["shipping"], actions: MANAGE },
  "coupons:manage": { resources: ["coupons"], actions: MANAGE },
  "newsletter:manage": { resources: ["newsletter"], actions: MANAGE },
  "menus:manage": { resources: ["menus"], actions: MANAGE },
  "taxonomy:manage": { resources: ["taxonomy"], actions: MANAGE },
  "specs:manage": { resources: ["specs"], actions: MANAGE },
  "users:manage": {
    resources: ["users", "roles"],
    actions: MANAGE,
    // Reading only, on the `order_workflow` precedent above. An operator editing
    // a customer has to know which questions the instance asks, or the editor
    // cannot render; deciding what it asks is instance configuration, and lives
    // with `settings:manage`.
    //
    // And the deposits of every wallet (M81 T81.10), which this grant could
    // already read one wallet at a time: finding one across wallets is the
    // same right, asked the other way round.
    readOnlyResources: ["profile_fields", "wallet_deposits"],
  },
  "organizations:manage": { resources: ["organizations"], actions: MANAGE },
  "memberships:manage": { resources: ["memberships"], actions: MANAGE },
  // #181: the teams of an organisation and their members.
  "departments:manage": { resources: ["departments"], actions: MANAGE },
  "settings:manage": {
    // One capability, several resources — the shape the coarse grant always had.
    resources: [
      "settings",
      "currencies",
      "tax",
      "payment_methods",
      "saved_views",
      // M57 T57.10 — where a scheduled export delivers. Instance
      // infrastructure, and this is the grant that already carries the rest of
      // it. Named here rather than left out: a permission no capability
      // expands to is a gate nobody can pass, which is indistinguishable from
      // one that works until somebody needs to pass it.
      "export_destinations",
      // M80 T80.15 — the documents people accept. What the instance asks its
      // users to agree to is instance configuration, and this is the grant
      // that carries the rest of it.
      "terms_documents",
      // M80 T80.5 — what a wallet top-up is sold as, and for how much credit.
      // Instance configuration, on the grant that carries the rest of it.
      "wallet_top_up_products",
      // The place tree (M54 T54.4). Named here rather than left out: a resource
      // no capability expands to answers 403 to everybody including a
      // super-admin, and every "an unauthorised actor is refused" test then
      // passes for the wrong reason (#691). This is the grant that already
      // carries the instance's other reference data.
      "divisions",
      // Division packs: the same tree, loaded or removed a country at a time.
      "division_packs",
      "security",
      "customer_groups",
      "order_workflow",
      "profile_fields",
      // M38 T38.3a — the reason vocabulary and the stock figures behind it are
      // shop configuration, and this is the grant that already carries the rest
      // of it (currencies, tax, the workflow graph).
      "inventory",
      // M48 T48.2a, #691 — the membership PRICE LIST. Beside `currencies` and
      // `tax` because it is the same kind of thing: what the shop sells and for
      // how much. Deliberately not beside `subscriptions:manage`, which grants
      // a named customer a membership without payment — the catalogue's own
      // comment says defining what is sold and giving it away are different
      // powers, and nine endpoints answered 403 to everyone while neither
      // existed.
      "membership_plans",
    ],
    actions: MANAGE,
    // The return process and its reason vocabulary — shop configuration, and
    // the half `claims:manage` deliberately does not carry (#691).
    configResources: ["claims"],
  },
  "notifications:manage": { resources: ["notifications"], actions: MANAGE },
  "cases:manage": { resources: ["cases"], actions: MANAGE },
  // The helpdesk's (D-011 §8.1, #182). Which conversations a grant reaches is
  // the module's predicate, not these: a permission says what one may do, the
  // operator's scope where.
  "helpdesk:work": {
    resources: ["helpdesk_conversations"],
    actions: ["view", "list", "search", "create", "edit", "process"],
  },
  "helpdesk:assign": { resources: ["helpdesk_assignments"], actions: ["view", "list", "edit"] },
  "helpdesk:oversee": {
    resources: ["helpdesk_conversations"],
    actions: ["view", "list", "search"],
  },
  "helpdesk:configure": {
    resources: ["helpdesk_settings"],
    actions: ["view", "list", "create", "edit", "destroy", "config"],
  },
  "helpdesk:moderate": {
    resources: ["helpdesk_moderation"],
    actions: ["list", "edit", "block"],
  },
  "helpdesk:reports": { resources: ["helpdesk_reports"], actions: ["report", "export"] },
  "ugc:manage": { resources: ["ugc"], actions: MANAGE },
  // BOTH resources, and that is D64.2a rather than convenience. An operator who
  // may start a writing visit must also be able to start the safe one; a grant
  // that could only start the dangerous kind would make read-only a courtesy
  // the careful operator extends rather than a control the instance holds.
  "impersonation:manage": {
    resources: ["impersonation", "impersonation.readonly"],
    actions: MANAGE,
  },
  // And the narrow grant reaches ONLY the read-only resource. Whoever holds
  // this and nothing else is refused the writing visit at the gate — which is
  // the point of it being a capability rather than a convention.
  "impersonation_readonly:manage": { resources: ["impersonation.readonly"], actions: MANAGE },
  "features:manage": { resources: ["features"], actions: MANAGE },
  // NOT `MANAGE`. See the note above — this is the whole point of the table.
  "audit:read": { resources: ["audit"], actions: READ_ONLY },
  // M42 D42.4 — `export` only, on the `<entity>.personal` sub-resources.
  //
  // NOT `MANAGE` and not `READ_ONLY`, for the reason `audit:read` is not
  // `MANAGE`: a table derived from the suffix would hand this `view`, `list`
  // and `report` on the personal sub-resources, which are permissions nothing
  // declares and which would read as a right to browse identifying data rather
  // than to take one file of it.
  //
  // BOTH resources on one capability because the LEGACY layer has no finer
  // unit. The catalog's permissions are per entity, so a role that grants
  // permissions directly (T33.2c) can hold `submissions.personal.export`
  // without `users.personal.export`; this expansion is the coarse
  // approximation until then, and it is the conservative direction only in the
  // sense that it is explicit — nothing else grants it at all.
  //
  // The list is TWO and not three: `orders.personal` does not exist, because
  // the order exporters carry no personal columns of their own. See the note
  // in `catalog.ts`.
  "personal_data:export": {
    resources: ["users.personal", "submissions.personal"],
    actions: ["export"],
  },
  "instance:manage": { resources: ["instance"], actions: MANAGE },
  "locales:manage": { resources: ["locales"], actions: MANAGE },

  // ---------------------------------------------------------------------------
  // The NARROW TIER (wave 2, option 4). Every entry below expands to a strict
  // SUBSET of a coarse alias above it, and none of them changes one. The
  // argument for each capability is in `capabilities.ts` beside its name; what
  // is here is the arithmetic.
  //
  // 🔴 Read this before adding to it: a narrow alias must name the SAME
  // resources as the coarse one it narrows. Naming fewer is how a resource
  // silently becomes unreachable for the narrow tier, and naming more is a
  // widening wearing a narrowing's name. `_meta` pins the pairs.

  // #690 — the customer list without the importer behind it.
  //
  // It DROPS `roles`, which is the one place the narrow tier is narrower by
  // resource rather than by action, and it is deliberate. `users:manage` covers
  // roles because admin-role assignment lives on that surface; a support agent
  // reading customers has no business enumerating the ADMIN roles and who holds
  // them, and the grant that exists for reviewing colleagues is
  // `supervision:read`.
  //
  // It keeps `profile_fields`, for the reason `users:manage` has it: an
  // operator looking at a customer has to know which questions the instance
  // asks, or the record does not render.
  //
  // And `wallet_deposits`, as `users:manage` has it (M81 T81.10): this grant
  // holds `users.view`, which reads a wallet and its entries.
  "users:read": {
    resources: ["users"],
    actions: READ_ONLY,
    readOnlyResources: ["profile_fields", "wallet_deposits"],
  },

  // #981 — browse everything content, change nothing. The resource list is
  // `content:manage`'s, exactly.
  "content:read": {
    resources: ["content.*", "content_types", "layout_templates", "links", "collections"],
    actions: READ_ONLY,
  },

  // #1017, #981 — the author tier. `content:manage` minus `publish` and minus
  // `destroy`, which is the line `content-entries.routes.ts` already draws
  // between `can_edit` and `can_publish`.
  "content:author": {
    resources: ["content.*", "content_types", "layout_templates", "links", "collections"],
    actions: MANAGE_NOT_PUBLISH_OR_DESTROY,
  },

  // #1024 — the library without the policy. `media` declares `config`, and on
  // this resource `config` is the UPLOAD POLICY: the byte ceiling, the allowed
  // types, what any file is permitted to be. `MANAGE_NOT_CONFIG` is the
  // `claims:manage` / `inventory_cost:manage` shape, applied a third time.
  "media:read": { resources: ["media"], actions: READ_ONLY },
  "media:author": { resources: ["media"], actions: MANAGE_NOT_CONFIG },

  // #925 — configure the channels, do not make the instance send. `process` on
  // `notifications` is delivery.
  "notifications:author": { resources: ["notifications"], actions: MANAGE_NOT_PROCESS },

  // #1073 — build a desk order, do not finalise it. The `stocktake:manage` /
  // `stocktake_review:manage` split exactly: `MANAGE_NOT_PROCESS` for the one
  // who works, and the coarse grant keeps the commit.
  //
  // It carries the same `readOnlyResources` as `order_desk:manage`, and that is
  // load-bearing rather than copied: a clerk composing an order has to see the
  // customer's existing orders and what is on the shelf, and a narrow tier that
  // dropped them would be a grant nobody could actually work with.
  "order_desk:author": {
    resources: ["order_desk"],
    actions: MANAGE_NOT_PROCESS,
    readOnlyResources: ["orders", "inventory"],
  },

  // #1033 — the stock reason vocabulary, grantable on its own at last. One
  // resource, one verb, on the `costing_policy:manage` shape.
  "inventory_config:manage": { resources: ["inventory"], actions: ["config"] },

  // #1048 — read an order's or a case's timeline without attesting to it.
  // `process` is the confirm permission on both targets, so withholding it is
  // what gives the confirm gate a refusal set at all.
  //
  // The `readOnlyResources` are `orders:manage`'s, unchanged and load-bearing
  // for the same reason: an operator working orders has to see which
  // transitions exist and what is on the shelf.
  "orders:author": {
    resources: ["orders"],
    actions: MANAGE_NOT_PROCESS,
    readOnlyResources: ["order_workflow", "inventory"],
  },
  "cases:author": { resources: ["cases"], actions: MANAGE_NOT_PROCESS },

  // #1061 — the aggregate WITHOUT the records. One verb each, deliberately:
  // `READ_ONLY` contains `report` and `view` together, so a read-shaped grant
  // hands over exactly what the drill-through gate exists to withhold.
  "orders:report": { resources: ["orders"], actions: ["report"] },
  "content:report": {
    resources: ["content.*", "content_types", "layout_templates", "links", "collections"],
    actions: ["report"],
  },
  "subscriptions:report": { resources: ["subscriptions"], actions: ["report"] },
};

/**
 * Every permission string a legacy capability expands to.
 *
 * Intersected with what the resource actually DECLARES. A coarse `:manage`
 * means "everything on this resource", and an order cannot be published — so
 * expanding to the full vocabulary would mint `orders.publish`, a permission
 * that exists nowhere and that the boot guard would rightly reject.
 *
 * A wildcard resource is expanded against the content-type action set, since
 * `content.*` is exactly the family of content types.
 */
export function expandAlias(capability: Capability): string[] {
  const alias = LEGACY_ALIASES[capability];
  const readOnly = (alias.readOnlyResources ?? []).flatMap((resource) => {
    const declared = RESOURCES.find((r) => r.key === resource)?.actions ?? READ_ONLY;
    return READ_ONLY.filter((a) => declared.includes(a)).map((a) => `${resource}.${a}`);
  });
  const configOnly = (alias.configResources ?? []).flatMap((resource) =>
    (RESOURCES.find((r) => r.key === resource)?.actions ?? []).includes("config")
      ? [`${resource}.config`]
      : [],
  );
  return readOnly.concat(configOnly).concat(
    alias.resources.flatMap((resource) => {
      const declared: readonly Action[] = resource.includes("*")
        ? CONTENT_TYPE_ACTIONS
        : (RESOURCES.find((r) => r.key === resource)?.actions ?? alias.actions);
      return alias.actions.filter((a) => declared.includes(a)).map((a) => `${resource}.${a}`);
    }),
  );
}
