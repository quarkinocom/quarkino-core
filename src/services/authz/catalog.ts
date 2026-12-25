import { prisma } from "../../database/prisma.js";
import {
  grantCovers,
  parseGrant,
  isAction,
  isResourceKey,
  type Action,
  contentResourceKey,
} from "./actions.js";

/**
 * The permission catalog (M33 T33.2b).
 *
 * Generated, never hand-listed. A resource declares which of the fifteen verbs
 * apply to it — an order cannot be published, a setting cannot be trashed — and
 * the catalog is the cross-product. Content types are DATA, so their entries
 * are computed at read time from the rows: a type created through the API
 * contributes its permissions with no restart and no migration, which is the
 * property that makes "panel-toggled features" true rather than aspirational.
 *
 * Two kinds of mistake are caught at BOOT rather than at the request that would
 * have been wrongly allowed:
 *
 *   - a duplicate resource key, which would silently merge two resources'
 *     permissions into one;
 *   - an endpoint declaring a permission the catalog does not contain, which
 *     would be a route nobody can ever reach — or worse, one whose typo'd
 *     permission nobody holds and nobody notices until it is needed.
 *
 * Both throw at module load. A boot that fails loudly is cheaper than a
 * production surface with a permission that does not exist.
 */

export interface ResourceDef {
  /** Dot-segmented, lower-snake. See `docs/authorization.md`. */
  key: string;
  /** Display grouping for the panel's matrix. */
  group: string;
  /** The verbs that make sense here. */
  actions: readonly Action[];
  /** Install-tier only: a wildcard grant must never resolve these. */
  developerOnly?: boolean;
}

const CRUD: readonly Action[] = [
  "view",
  "list",
  "search",
  "create",
  "edit",
  "trash",
  "restore",
  "destroy",
];
const READ: readonly Action[] = ["view", "list", "search"];

/**
 * The static half. Content types are added at read time; everything here is a
 * resource the build knows about.
 */
export const RESOURCES: readonly ResourceDef[] = [
  // `export` (M42 T42.3c) is the price list leaving the building. It sits on
  // this resource rather than on one of its own because the price routes are
  // already gated here — prices are "part of the piece, not a separate resource
  // with its own permission", and the export follows the edit.
  // `report` (M59 T59.7) is the block-usage report: which block types are
  // placed where, and which are placed nowhere. It is an aggregate over the
  // TYPES, so it sits on the resource that owns them rather than on a resource
  // of its own \u2014 the same reasoning as the `export` above it.
  {
    key: "content_types",
    group: "content",
    actions: [...CRUD, "config", "permit", "export", "report"],
  },
  { key: "media", group: "content", actions: [...CRUD, "config"] },
  { key: "menus", group: "content", actions: [...CRUD, "config"] },
  // The SHAPES the instance offers a page to start from (M46 T46.2a). Its own
  // resource on the `order_workflow` precedent above: composing a page is an
  // editorial right, and deciding which layouts exist is configuration.
  // Collapsing them would mean anyone who may edit a landing page can also
  // redraw every layout every other page starts from.
  { key: "layout_templates", group: "content", actions: [...CRUD] },
  // Where URLs go and which ones are broken (M47) — the not-found queue,
  // redirects and short links. Its own resource rather than a verb on
  // `content_types` because a redirect is not a page: it decides where a
  // visitor is SENT, which makes it an open-redirect surface, and the person
  // who may fix a typo in an article is not automatically the person who may
  // point `/offer` at another host.
  // `report` joins the list in M65 T65.3 for the campaign report (#499). It is
  // reached by `content:manage`, which expands to every action on this
  // resource — being declared and expanded to by nothing would mean a 403 for
  // everybody including a super-admin, with every "an unauthorised actor is
  // refused" test still passing (#691).
  { key: "links", group: "content", actions: [...CRUD, "export", "report"] },
  // Approving machine translations (M61 T61.7). Its own resource on the
  // `orders.reopen` reasoning: `content.*.edit` may EDIT a machine draft, but
  // making machine text canon — publishable, and taught to the translation
  // memory — is a supervisory act, and `grantCovers` keeps a `content.*` grant
  // from ever reaching `translation_review.process`. `process` rather than a
  // new verb: the action list already names it "advance a workflow — approve".
  { key: "translation_review", group: "content", actions: [...READ, "process"] },
  // Curated, ordered sets an editor assembles by hand (M52 T52.3). Its own
  // resource rather than a verb on `content_types`, on the `layout_templates`
  // precedent: a collection holds ENTRIES, TERMS and USERS at once, so no one
  // existing resource speaks for it — gating it on `content_types` would mean
  // whoever may edit an article may also put a person on the homepage, and
  // gating it on `users` would mean the reverse. Arranging is an editorial act
  // with its own reach, and this key is what lets a role grant it alone.
  { key: "collections", group: "content", actions: [...CRUD] },
  { key: "taxonomy", group: "content", actions: [...CRUD, "config"] },
  { key: "specs", group: "content", actions: [...CRUD, "config"] },
  { key: "forms", group: "engagement", actions: [...CRUD, "config", "export"] },
  {
    key: "submissions",
    group: "engagement",
    actions: [...READ, "edit", "process", "trash", "export"],
  },
  {
    key: "newsletter",
    group: "engagement",
    actions: [...READ, "create", "edit", "destroy", "export"],
  },
  { key: "cases", group: "engagement", actions: [...READ, "edit", "process", "export"] },
  // The helpdesk's (D-011 §8.1, #182): its conversations, who owns one, its
  // settings, its moderation and its metrics, each grantable apart.
  {
    key: "helpdesk_conversations",
    group: "engagement",
    actions: [...READ, "create", "edit", "process"],
  },
  { key: "helpdesk_assignments", group: "engagement", actions: ["view", "list", "edit"] },
  {
    key: "helpdesk_settings",
    group: "engagement",
    actions: ["view", "list", "create", "edit", "destroy", "config"],
  },
  // `list` reads the organisation's visitor bans (#183 D9); `block` makes and
  // lifts one, `edit` redacts and marks spam.
  { key: "helpdesk_moderation", group: "engagement", actions: ["list", "edit", "block"] },
  { key: "helpdesk_reports", group: "engagement", actions: ["report", "export"] },
  {
    key: "ugc",
    group: "engagement",
    actions: [...READ, "edit", "process", "block", "trash", "destroy"],
  },
  {
    key: "orders",
    group: "commerce",
    actions: [...READ, "create", "edit", "process", "report", "export"],
  },
  // REOPENING a closed order (M50 T50.5a, #278 AC 4). Its own sub-resource
  // rather than a verb on `orders`, on the `order_desk.discounts` precedent
  // directly below — and for the same structural reason: `grantCovers` matches
  // segment-wise, so a two-segment `orders.*` can never cover a three-segment
  // `orders.reopen.create`. That is what stops a supervisory power arriving
  // alongside the ordinary fulfilment right in one careless wildcard.
  //
  // CLOSING is deliberately not here: it is `orders.process`, the same grant
  // that advances and refunds an order. Closing is the ordinary end of the job
  // and freezes an order into the state it is already in. REVERSING a closure
  // reopens a period that has been reported on, which is why only that half is
  // separable — and why `fulfillment` holds the first and not the second.
  //
  // `create`, because a reopen IS a row: the history is the record (AC 5), and
  // the act is creating one.
  { key: "orders.reopen", group: "commerce", actions: ["create"] },
  // RESOLVING a refund attempt nobody ever heard back about (M68 T68.2, #678).
  // Its own sub-resource on the `orders.reopen` precedent directly above, and
  // separable for the same structural reason: `grantCovers` matches
  // segment-wise, so a two-segment `orders.*` can never cover a three-segment
  // `orders.refund_resolve.create`.
  //
  // Why it is not `orders.process`, the grant that issues the refund in the
  // first place: resolving one as FAILED makes money refundable again on a
  // human's word about what a provider's statement said. The person who issued
  // the refund should not also be the person whose word settles what became of
  // it — the same separation of duties `order_desk.payments` carries below.
  //
  // `create`, because a resolution IS a record: who decided, when, and on what
  // evidence, and the act is writing one.
  { key: "orders.refund_resolve", group: "commerce", actions: ["create"] },
  // VOUCHING for a customer's VAT number out of band (#964). Its own
  // sub-resource on the `orders.reopen` precedent above, and separable for the
  // same structural reason: `grantCovers` matches segment-wise, so a
  // two-segment `users.*` can never cover a three-segment
  // `users.tax_confirm.create`.
  //
  // Why it is not `users.edit`, the grant that writes the rest of the tax
  // profile: with no registry provider configured — the default — every id is
  // `source: "format"` and `isConfirmedVatId` refuses all of those, so this
  // manual confirmation is the ONLY route by which a cross-border sale becomes
  // a reverse charge. It zero-rates the sale, and if the number turns out not
  // to exist the seller carries the tax. Administering a customer account and
  // deciding that a sale is tax-free are different powers; three comments on
  // this surface already said the boundary was elsewhere, and none of them was
  // what the code did.
  //
  // `create`, because a confirmation IS a record: who vouched, when, and with
  // what note.
  { key: "users.tax_confirm", group: "people", actions: ["create"] },
  // REMOVING SOMEBODY'S LOST SECOND STEP (F-277). Its own three-segment
  // sub-resource on the `users.tax_confirm` precedent, so `users.*` cannot cover
  // it by shape: whoever may edit a profile may not thereby open an account that
  // asked for more than a password. `destroy`, because what is done is a removal.
  { key: "users.second_factor", group: "people", actions: ["destroy"] },
  // PUTTING A NUMBER IN FORCE without its code (#252). Its own sub-resource on the
  // same precedent: whoever may edit a profile may ask for a number to be changed,
  // which waits for the code; only this puts one in force on an operator's word.
  { key: "users.phone_override", group: "people", actions: ["create"] },
  // MINTING STORE CREDIT (#942). Its own sub-resource on the `users.tax_confirm`
  // precedent immediately above, and for a sharper version of the same reason.
  //
  // `POST /admin/wallets/{id}/adjust` is the only place store credit comes into
  // existence, and store credit is a TENDER at checkout — so this endpoint
  // turns a user-administration grant into money. It was gated on
  // `users.create`, which every account administrator holds: a far wider group
  // than anyone would choose for a finance power, and the issue says so in the
  // same breath as the self-credit defect fixed in W2.3.
  //
  // Three segments, because `grantCovers` matches segment-wise and a
  // two-segment `users.*` can never cover it. That is the whole mechanism: the
  // carve-out is enforced by the shape of the key, not by anybody remembering.
  //
  // `create`, because an adjustment IS a record — a ledger entry with a
  // direction, an amount, a mandatory reason and the person who made it.
  //
  // Reading a wallet, opening one and freezing one stay on `users.*`. They are
  // customer administration and none of them brings a cent into being.
  { key: "users.wallet_adjust", group: "people", actions: ["create"] },
  // THE DEPOSITS OF EVERY WALLET (M81 T81.10): what people bought as credit,
  // how each was paid and what became of it, across wallets. Its own resource
  // and not `users.list`, because the list names money and the people who paid
  // it without opening an account, and a desk that answers "where is my
  // top-up" has no need of the rest of `users.*`. Two segments, so `users.*`
  // does not cover it by its shape: `users:manage` and `users:read` name it,
  // read-only. `view` and `list` and nothing else: a deposit is opened by the
  // person and settled by a payment, never edited here.
  { key: "wallet_deposits", group: "people", actions: ["view", "list"] },
  // MERGING TWO ACCOUNTS (M81 T81.12): one account absorbs another, with its
  // orders, its balance and its history, and the other is closed for good.
  // Its own resource and not an action of `users`, because `users:manage`
  // covers `users.*` by its shape and must not cover this: it is granted by
  // `users:merge` and by nothing else. One verb: a merge is made, and is
  // never edited, listed here, or undone.
  { key: "user_merges", group: "people", actions: ["create"] },
  // THE PAYMENTS QUEUE (M81 T81.8): reading the ledger of payment attempts and
  // deciding one that is not an order's. Its own resource, beside
  // `payment_methods` and apart from it for the reason currencies are apart
  // from settings: configuring how money is taken is instance configuration,
  // and deciding that a payer's transfer arrived is a desk's daily work.
  // `process`, because approving or refusing a receipt advances the attempt
  // and edits nothing of it. An order's payment is decided on `orders.create`,
  // by the shop's payable kind, and is not this resource's.
  { key: "payments", group: "commerce", actions: ["list", "process"] },
  // The ORDER DESK (M39): building an order for a customer who is on the phone,
  // rather than reading and fulfilling one a customer placed. Its own resource
  // on the `order_workflow` precedent above — a support desk that may read and
  // advance orders has no business composing new ones at negotiated prices —
  // and its three sensitive powers are their own sub-resources rather than
  // verbs on it, because `grantCovers` matches segment-wise: `order_desk.*` has
  // two segments and can never cover a three-segment `order_desk.payments.create`.
  // That is what keeps the separations below from being one careless grant away
  // from collapsing.
  {
    key: "order_desk",
    group: "commerce",
    actions: [...READ, "create", "edit", "process"],
  },
  // Discretionary pricing (M39 D39.1). The owner chose an UNBOUNDED model: no
  // ceiling, no approval flow. The capability IS the control, which is exactly
  // why it is separable — and why an operator who does not hold it never sees a
  // price box rather than merely being refused one.
  { key: "order_desk.discounts", group: "commerce", actions: ["create"] },
  // Recording money that arrived elsewhere (M39 D39.5). Separation of duties:
  // the person who composes an order must not also be the person whose word
  // marks it paid. Deliberately NOT granted by the draft-building role.
  { key: "order_desk.payments", group: "commerce", actions: ["create"] },
  // Selling a piece that is not on the storefront (M39 D39.3). A real deviation
  // from "identical to a storefront order", so it is named and gated rather
  // than allowed by omission.
  { key: "order_desk.unpublished", group: "commerce", actions: ["create"] },
  { key: "shipping", group: "commerce", actions: [...CRUD, "config"] },
  { key: "coupons", group: "commerce", actions: [...CRUD, "config"] },
  // Giving a REDEMPTION back (M50 T50.6, #284 AC 6). Its own sub-resource on
  // the `orders.reopen` precedent, and separable for the same structural
  // reason: `grantCovers` matches segment-wise, so a two-segment `coupons.*`
  // can never cover a three-segment `coupons.release.create`.
  //
  // Why it is not simply `coupons.edit`: editing a coupon changes what is on
  // offer from now on, and releasing one reaches back into an order that has
  // already been settled and raises what a customer owes. A marketing operator
  // who runs the code list should not thereby be able to do the second.
  { key: "coupons.release", group: "commerce", actions: ["create"] },
  // PUBLISHING a rulebook (M55 T55.4a, #555). Its own sub-resource on exactly
  // the `coupons.release` precedent above, and separable for the same
  // structural reason: a two-segment `coupons.*` cannot cover a three-segment
  // `coupons.publish.create`.
  //
  // Why it is not `coupons.edit`: editing a DRAFT changes nothing anybody can
  // redeem — it is a document nobody is spending against. Publishing changes,
  // in one act, what every code backed by that rulebook is worth, including
  // codes already in customers' hands. Those are different amounts of trust,
  // and a marketing operator who drafts promotions should not thereby be able
  // to make one live.
  { key: "coupons.publish", group: "commerce", actions: ["create"] },
  { key: "customer_groups", group: "commerce", actions: [...CRUD, "config"] },
  // Stock: its own resource rather than a verb on `orders`, on the
  // `order_workflow` precedent above. Reading what is in stock is an order-desk
  // right; writing off a damaged piece, editing the reason vocabulary and
  // adjusting a figure are inventory rights, and collapsing the two would mean
  // anyone who may fulfil an order can also make stock disappear. `report` is
  // the movement history — the answer to "why does it say two" (M38 T38.3a).
  // `export` takes that history out as a file (#758), separate from reading it
  // on the convention every other exporter's resource follows: reading a
  // ledger one screen at a time and taking all of it away are different acts.
  { key: "inventory", group: "commerce", actions: [...CRUD, "config", "report", "export"] },
  // COST, separate from stock itself (M67 T67.1 AC 8 + AC 1c, #247). What a
  // shop paid for its goods is commercially sensitive in a way the quantity on
  // the shelf is not: a warehouse operator needs to know there are two left,
  // and does not thereby need to know the buying price — which is the number a
  // supplier, a competitor or a customer would most like to have. Three verbs
  // and each is a different amount of trust: `view` reads a cost on a movement,
  // `report` reads margin (an aggregate discloses without returning a row), and
  // `config` DECLARES THE COSTING METHOD, which restates every margin figure
  // the instance will produce from its date and is an accounting-policy change
  // in most jurisdictions. That last one is gated apart from `settings.config`
  // on the `order_reopen` reasoning: the person who runs the reports is not
  // automatically the person who may change what they mean.
  { key: "inventory_cost", group: "commerce", actions: [...READ, "report", "config"] },
  // A COUNT (M67 T67.4 AC 8). Its own resource rather than a verb on
  // `inventory`, on the `order_reopen` and `claims` precedents: completing a
  // stocktake can write off ANY quantity with a reason, which is the same power
  // the order desk's money permissions were separated for. Opening and counting
  // is warehouse-floor work; `process` — reconciling and closing — is the
  // supervisor's act that moves the figures.
  { key: "stocktake", group: "commerce", actions: [...READ, "create", "edit", "process"] },
  // The workflow GRAPH — the states and transitions orders move through. Its
  // own resource, and deliberately NOT part of `orders`: reading the graph is
  // an order-desk right, editing it is shop configuration, and collapsing the
  // two would let anyone who may fulfil an order redraw the process itself.
  { key: "order_workflow", group: "commerce", actions: [...READ, "edit", "config"] },
  // RETURNS (M40 T40.1d). Its own resource rather than a verb on `orders`, on
  // the `inventory` precedent directly above: receiving a return, inspecting it
  // and deciding per item is a different job from fulfilling an order, and
  // collapsing them would mean anyone who may dispatch a parcel can also decide
  // to refund one. `config` is the reason vocabulary and the return process —
  // shop configuration, not queue work.
  { key: "claims", group: "commerce", actions: [...READ, "create", "edit", "process", "config"] },
  // MEMBERSHIPS (M48). Two resources rather than one, on the `organizations` /
  // `memberships` precedent M33 set: defining what is sold is shop
  // configuration, and giving a named customer a membership without payment is
  // an operator power that moves value. Collapsing them would mean anyone who
  // may edit the price list can also grant themselves the top tier for free.
  //
  // Note the key is `membership_plans`, not `memberships`: that one is already
  // taken by M33's organisation memberships, and an entitlement is deliberately
  // a different question from a capability (T48.2a AC5).
  { key: "membership_plans", group: "commerce", actions: [...CRUD, "config"] },
  // `process` is the grant and the revoke — the two acts that change what a
  // customer can reach without any money changing hands (T48.1d).
  // `report` (M59 T59.8) is the membership report \u2014 active members, churn,
  // lifetime value and whether grace recovers anybody. It is an AGGREGATE over
  // subscriptions, so it sits here; naming a member is `subscriptions.view`,
  // which the report\u2019s drill-through requires separately.
  {
    key: "subscriptions",
    group: "commerce",
    actions: [...READ, "create", "edit", "process", "report"],
  },
  { key: "users", group: "people", actions: [...CRUD, "block", "export", "report"] },
  // ---------------------------------------------------------------------------
  // M42 D42.4 — the personal-column half of the export split.
  //
  // A base `<entity>.export` says an operator may take this entity; these say
  // they may take the columns that identify a person. Two capabilities and not
  // one, because the common case — exporting orders to reconcile a spreadsheet
  // — does not need names and addresses, and giving them by default is how a
  // routine task becomes a disclosure.
  //
  // THREE segments, and that is the whole control rather than a naming style.
  // `grantCovers` matches segment-wise, so a two-segment `users.*` can never
  // cover `users.personal.export`: the personal columns cannot arrive alongside
  // the base right in one careless wildcard. Exactly the `order_desk.discounts`
  // reasoning, applied to disclosure instead of to discretion.
  // `orders.personal` is deliberately ABSENT. The order exports are the
  // finance reconciliation tool and carry no column that identifies a person —
  // `defineExporter` refuses a `personalColumnPermission` on an exporter with
  // no personal columns, because a permission nothing checks is a gate that
  // looks like a control. If an order export later gains an address column,
  // the boot guard demands the permission and it is added then.
  { key: "users.personal", group: "people", actions: ["export"] },
  { key: "submissions.personal", group: "engagement", actions: ["export"] },
  // What an instance ASKS its people, as opposed to what it knows about any one
  // of them (M35 T34.5a). Its own resource on the `order_workflow` precedent
  // above: an operator who may edit a customer READS the definitions, because
  // the editor cannot render without them, but deciding what every person is
  // asked is instance configuration and belongs with `settings:manage`.
  { key: "profile_fields", group: "people", actions: [...READ, "create", "edit", "destroy"] },
  { key: "roles", group: "people", actions: [...CRUD, "permit"] },
  // Organisations and memberships are separate resources for the reason
  // `order_workflow` is separate from `orders`: administering a company's
  // record and administering who may act inside it are different rights, and
  // collapsing them would mean anyone who can rename a company can also let
  // themselves into it.
  { key: "organizations", group: "people", actions: [...CRUD, "config"] },
  { key: "memberships", group: "people", actions: [...READ, "create", "edit", "destroy", "block"] },
  // An organisation's teams and who is on them (#181, D-011). Its own resource,
  // and not a verb on `memberships`, on the same split: letting somebody into a
  // company and deciding which of its queues they work are different rights. A
  // department is a scope the role's verbs apply within, so whoever may move
  // people between teams moves what they can see, which is why the grant is not
  // part of any operational role by default.
  { key: "departments", group: "people", actions: [...CRUD] },
  // Its own resource rather than a sixteenth verb on `users` (owner,
  // 2026-08-26). The precedent is the organizations/memberships split above:
  // administering a record and acting in its name are different rights, and the
  // fifteen-verb vocabulary was taken from a proven set rather than grown to fit
  // one feature. `create` is starting a session; stopping one needs no right,
  // because ending something you started is not a power.
  { key: "impersonation", group: "people", actions: ["create"] },
  // The SAFE kind of the same visit (M64 T64.1, D64.2a). A support session that
  // cannot write anything at all.
  //
  // Its own sub-resource on the `orders.reopen` precedent, and separable for
  // the same structural reason: `grantCovers` matches segment-wise, so a
  // one-segment `impersonation` can never cover a three-segment
  // `impersonation.readonly.create` by accident.
  //
  // Additive, and that is the argument. A role that was never given this is not
  // diminished by its existence, and `impersonation:manage` expands to BOTH —
  // a senior operator who could always start a writing visit must not lose the
  // ability to start the safe one, which would invert the whole feature.
  //
  // The fail-safe inversion — making `impersonation:manage` mean read-only and
  // putting writing behind a second grant — was considered and refused by the
  // owner (D64.2a). It changes the meaning of a grant roles already hold.
  { key: "impersonation.readonly", group: "people", actions: ["create"] },
  // Reading rows because of WHO made or owns them, rather than because of what
  // they are (#560). One action, `list`, and deliberately not the three read
  // verbs: the routes check exactly this one, and a permission nothing checks
  // is a gate that only looks like a control.
  //
  // A resource of its own rather than a verb on `users`, `orders` or `audit`.
  // The question it answers cuts ACROSS resources — the same right lets a
  // manager filter orders, entries, cases and submissions by operator — so
  // attaching it to any one of them would either scatter four permissions or
  // hand the power to whoever administers that one surface.
  { key: "supervision", group: "people", actions: ["list"] },
  // Finding change records by FIELD AND VALUE (#226, M56 T56.6). One verb, and
  // deliberately not a verb on `audit`: the audit log records that an act
  // happened, and this searches the VALUES a record has held. Reading a
  // record's own history is not here at all — that is gated by the target's own
  // resource, which is the rule this endpoint must not become a way around.
  { key: "history", group: "system", actions: ["search"] },
  { key: "settings", group: "system", actions: [...READ, "create", "edit", "destroy", "config"] },
  // Gated on `settings:manage` today, but each is its own thing: a currency is
  // not a setting, and modelling them as one made the mechanical migration mint
  // `settings.create` for a route that creates a CURRENCY.
  { key: "currencies", group: "commerce", actions: [...CRUD, "config"] },
  { key: "tax", group: "commerce", actions: [...CRUD, "config"] },
  { key: "payment_methods", group: "commerce", actions: [...CRUD, "config"] },
  // The place tree (M54 T54.4). Instance reference data, beside `currencies`
  // and `tax` — and its own resource rather than a verb on `settings` for the
  // reason those two are their own: a division is not a setting, and the
  // mechanical migration that modelled them as one minted a `settings.create`
  // for a route that creates a CURRENCY.
  //
  // No `trash`/`restore`: a division has no soft-delete column, and declaring a
  // verb the surface cannot perform is a permission somebody can be granted and
  // can never use.
  //
  // `export` takes the places an operator loaded from a spreadsheet out as one
  // (the `geo.divisions` exporter); loading one back is `create`.
  { key: "divisions", group: "system", actions: [...READ, "create", "edit", "destroy", "export"] },
  // A division pack: a thousand places or more, installed (`create`, which also
  // updates it to the image's version) or uninstalled (`destroy`) in one act.
  // Its own resource rather than verbs on `divisions`: an operator trusted to
  // add a town by hand is not thereby trusted to load, or delete, a country's.
  { key: "division_packs", group: "system", actions: [...READ, "create", "destroy"] },
  { key: "saved_views", group: "system", actions: [...CRUD] },
  // Where a scheduled export may send files (M57 T57.10, #370). Its OWN
  // resource rather than an action on `settings`, because a destination holds a
  // credential to somebody else's storage and pointing a nightly file at a
  // different bucket is the single most consequential edit on this surface —
  // it is not the same right as changing a currency symbol.
  { key: "export_destinations", group: "system", actions: [...CRUD] },
  // Where the instance's files are stored (#158, ADR D-010): `view` reads the
  // status, `config` changes the locations, their credentials and the private,
  // fallback and mirror locations, `process` starts and stops a migration
  // between locations, and `destroy` removes a completed migration's source
  // copies: the one action on this surface that deletes files.
  { key: "storage", group: "system", actions: ["view", "config", "process", "destroy"] },
  // A signed, short-lived link to one private file (#158 E). `create` mints
  // one; the file's own content decides, as well, whether this operator may.
  { key: "private_links", group: "content", actions: ["create"] },
  // Documents a person accepts (M80 T80.15): terms, a privacy notice, a
  // module's own. Four verbs and no more: a document and a version are never
  // deleted, because an acceptance points at both, so `trash`, `restore` and
  // `destroy` would be permissions somebody can hold and never use. Publishing
  // a version is `edit`.
  { key: "terms_documents", group: "system", actions: ["view", "list", "create", "edit"] },
  // M80 T80.5 — what a wallet top-up can be bought as. A product says how much
  // credit a store purchase is worth, so it is not on `users.*` with the
  // wallets themselves: who may read a wallet is not who may price one.
  { key: "wallet_top_up_products", group: "system", actions: ["view", "list", "create", "edit"] },
  { key: "security", group: "system", actions: [...READ, "edit", "config"] },
  // `report` joins the list for the provider-cost report (M51 T51.9a, #349).
  // Spend is commercially sensitive, and the resource that owns the channels is
  // the resource that owns what they cost — the same reasoning that keeps
  // `audit.report` on `audit` rather than minting a `spend` resource nothing
  // else would ever carry.
  { key: "notifications", group: "system", actions: [...CRUD, "config", "process", "report"] },
  { key: "features", group: "system", actions: [...READ, "config"] },
  // SERVICE CLIENTS (M81 T81.13): the outside services that call with a key of
  // their own, their scopes and their keys. No `destroy`: a client is switched
  // off and a key is revoked, and both stay so the audit entries that name
  // them still name something. Issuing and revoking a key are `edit`: they
  // change what the client is believed by.
  { key: "service_clients", group: "system", actions: ["view", "list", "create", "edit"] },
  // OUTBOUND WEBHOOKS (#1246): the URLs subscribed to domain events. `destroy`
  // is deleting one, and its log with it: a subscription is configuration, and
  // what it sent is the receiver's record as much as ours.
  { key: "webhooks", group: "system", actions: ["view", "list", "create", "edit", "destroy"] },
  // MESSAGES (#20 D14, ADR D-012 C): an operator's replacement for one sentence
  // of the catalogues. `edit` sets or replaces one; `destroy` brings the base back.
  { key: "messages", group: "system", actions: ["view", "list", "edit", "destroy"] },
  // REAL-TIME (M81 T81.4): the operator's view of the live connections. One
  // verb: it is one page of counts, with nothing to list, and nothing here is
  // edited (the ceilings are settings, under `settings`).
  { key: "realtime", group: "system", actions: ["view"] },
  // BROADCASTS (M81 T81.17): one message an operator decides to send to an
  // audience. `process` is sending it and stopping it: the acts that reach
  // people, apart from writing the draft. No `destroy`: a broadcast that was
  // sent is the record of having said it.
  { key: "broadcasts", group: "system", actions: ["view", "list", "create", "edit", "process"] },
  { key: "audit", group: "system", actions: [...READ, "report", "export"] },
  {
    key: "instance",
    group: "install",
    actions: [...READ, "config", "permit"],
    developerOnly: true,
  },
  { key: "locales", group: "install", actions: [...READ, "config"], developerOnly: true },
];

/** Verbs every content type carries. */
export const CONTENT_TYPE_ACTIONS: readonly Action[] = [...CRUD, "publish", "report", "export"];

export interface CatalogEntry {
  groupKey: string;
  resourceKey: string;
  actions: readonly Action[];
  /** The panel hides or marks these; the matcher never resolves them by wildcard. */
  developerOnly: boolean;
}

/**
 * Structural problems in the static declarations. Returned rather than thrown
 * so the boot guard can name every one at once instead of the first.
 */
export function resourceProblems(resources: readonly ResourceDef[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const [index, resource] of resources.entries()) {
    if (!isResourceKey(resource.key)) {
      problems.push(`"${resource.key}": not a valid resource key (lower-snake, dot-segmented)`);
    }
    const first = seen.get(resource.key);
    if (first !== undefined) {
      problems.push(
        `"${resource.key}": duplicate resource key — declared at index ${first} and ${index}`,
      );
    } else {
      seen.set(resource.key, index);
    }
    if (resource.actions.length === 0) problems.push(`"${resource.key}": declares no actions`);
    for (const action of resource.actions) {
      if (!isAction(action)) problems.push(`"${resource.key}": unknown action "${String(action)}"`);
    }
  }
  return problems;
}

// Boot guard #1: the static declarations themselves. Runs at module load, so a
// duplicate key cannot reach a request.
const STATIC_PROBLEMS = resourceProblems(RESOURCES);
if (STATIC_PROBLEMS.length > 0) {
  throw new Error(`Permission catalog is invalid:\n  ${STATIC_PROBLEMS.join("\n  ")}`);
}

const STATIC_ENTRIES: readonly CatalogEntry[] = RESOURCES.map((r) => ({
  groupKey: r.group,
  resourceKey: r.key,
  actions: r.actions,
  developerOnly: r.developerOnly === true,
}));

/** Every permission the STATIC half declares — no database needed. */
export function staticPermissions(): string[] {
  return STATIC_ENTRIES.flatMap((e) => e.actions.map((a) => `${e.resourceKey}.${a}`));
}

/**
 * The full catalog, including one entry per content type.
 *
 * Read at request time on purpose: a type created a second ago is in it.
 */
export async function buildPermissionCatalog(): Promise<CatalogEntry[]> {
  const types = await prisma.contentType.findMany({
    select: { key: true },
    orderBy: { key: "asc" },
  });
  const contentEntries: CatalogEntry[] = types
    .filter((t) => isResourceKey(contentResourceKey(t.key)))
    .map((t) => ({
      groupKey: "content",
      resourceKey: contentResourceKey(t.key),
      actions: CONTENT_TYPE_ACTIONS,
      developerOnly: false,
    }));
  return [...STATIC_ENTRIES, ...contentEntries];
}

/**
 * Does the catalog contain this permission?
 *
 * A **wildcard** grant is checked against the shape rather than a row: it names
 * a resource pattern and an action, and it is well-formed if the action exists.
 * Enumerating content types to validate `content.*.view` would make a grant's
 * validity depend on whether a type happens to exist right now.
 */
export function isDeclaredPermission(value: string, extra: readonly string[] = []): boolean {
  const lastDot = value.lastIndexOf(".");
  if (lastDot <= 0) return false;
  const resource = value.slice(0, lastDot);
  const action = value.slice(lastDot + 1);
  if (!isAction(action)) return false;

  if (resource.includes("*")) {
    // Well-formed pattern: every segment is a star or a valid segment.
    return resource.split(".").every((s) => s === "*" || /^[a-z][a-z0-9_]*$/.test(s));
  }
  if (resource.startsWith("content.")) return isResourceKey(resource);
  const known = RESOURCES.find((r) => r.key === resource);
  if (known) return known.actions.includes(action);
  return extra.includes(value);
}

/** Resources a wildcard grant may never reach, whatever the pattern. */
export const DEVELOPER_ONLY_KEYS: ReadonlySet<string> = new Set(
  RESOURCES.filter((r) => r.developerOnly).map((r) => r.key),
);

/**
 * Does this grant set cover the permission?
 *
 * `anyGrantCovers` does the segment-wise matching; this adds the one rule the
 * matcher must not be trusted to remember. A WILDCARD never reaches an
 * install-tier resource: `*.config` is a grant an operator could plausibly hand
 * out, and it must not quietly include `instance.config`. An explicit grant
 * still does — that is what holding the developer role means.
 */
export function permissionGranted(grants: Iterable<string>, wanted: string): boolean {
  const resource = wanted.slice(0, wanted.lastIndexOf("."));
  const isDeveloperTier = DEVELOPER_ONLY_KEYS.has(resource);
  for (const raw of grants) {
    // Parse BEFORE matching, exactly as `scopeFor` and `orgScopeFor` do (#551).
    //
    // `grantCovers` splits both sides on "." and compares segment by segment, so
    // a raw `orders.report:all_orgs` yields a last segment of `report:all_orgs`,
    // which never equals `report`. The gate therefore refused a role holding
    // only a suffixed grant while `scopeFor` resolved the very same grant to
    // "all" — the two halves of the system disagreeing about one input.
    //
    // Latent until a scoped grant is actually persisted for a role, which is
    // what per-organisation roles will do.
    const { permission } = parseGrant(raw);
    if (!grantCovers(permission, wanted)) continue;
    // The wildcard refusal reads the PARSED permission too: checking `raw` here
    // would let `content.*.edit:own` through a gate that `content.*.edit` fails.
    if (isDeveloperTier && permission.includes("*")) continue; // never by wildcard
    return true;
  }
  return false;
}

/**
 * Boot guard #2 — every permission the routes declare exists in the catalog.
 *
 * Called once the routes are registered. Failing here names the endpoint, so a
 * typo is a boot error with an address rather than a 403 nobody can explain.
 */
export function assertDeclaredPermissions(
  declarations: ReadonlyArray<{ endpoint: string; permission: string }>,
): void {
  const unknown = declarations.filter((d) => !isDeclaredPermission(d.permission));
  if (unknown.length === 0) return;
  const lines = unknown.map((d) => `  ${d.endpoint} declares "${d.permission}"`);
  throw new Error(
    `These endpoints declare permissions that are not in the catalog:\n${lines.join("\n")}\n` +
      `Add the resource to src/services/authz/catalog.ts, or fix the spelling.`,
  );
}
