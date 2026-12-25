/**
 * Admin capabilities (M9 RBAC). Each guards one admin route group. Capabilities
 * are derived from an admin's `adminRole` via a static map — no per-user
 * permission storage, so there's a single source of truth and no drift.
 */
export const CAPABILITIES = [
  "content:manage", // content types/fields/entries/blocks (incl. catalog)
  "media:manage",
  "forms:manage",
  "submissions:manage", // leads inbox
  "orders:manage",
  // The ORDER DESK (M39), and its three separable powers. Four capabilities
  // rather than one verb on `orders:manage`, for the reason M33 T33.4c split
  // organisations from memberships: reading and fulfilling an order a customer
  // placed is one right; composing one at a negotiated price for someone on the
  // phone is another; and the two powers that move money on an operator's word
  // — discounting without a ceiling, and declaring an order paid — are the
  // textbook internal-fraud pair and must be grantable apart from each other.
  // Reversing a closed accounting period (M50 T50.5a, #278). Separated from
  // `orders:manage` for the reason the desk's money powers are separated from
  // the desk: a fulfilment operator ends the job, and restating a period that
  // has been reported on is a supervisor's decision.
  "order_reopen:manage",
  // Settling a refund attempt the gateway never answered (M68 T68.2, #678).
  // Separated from `orders:manage` on the same reasoning as the reopen above:
  // that grant ISSUES the refund, and deciding what became of one that vanished
  // rests on a person reading a provider's statement — resolving it as FAILED
  // makes the money refundable again. The one who sent it should not also be
  // the one whose word settles where it went.
  "order_refund_resolve:manage",
  // VOUCHING for a customer's VAT number out of band (#964). Separated from
  // `users:manage` on the `order_refund_resolve:manage` reasoning exactly: that
  // grant administers a customer account, and this one decides that a sale is
  // tax-free. With no registry provider configured — the default — the manual
  // confirmation is the ONLY route by which a cross-border sale becomes a
  // reverse charge, and if the number turns out not to exist the seller carries
  // the tax.
  //
  // The surface said so already and enforced something else: the routes file,
  // the controller and the service all documented `orders:manage`, and every
  // guard on it was `users.*`. So an account administrator with no order or tax
  // grant at all could zero-rate sales.
  "tax_confirm:manage",
  // MINTING STORE CREDIT (#942). Separated from `users:manage` on the
  // `tax_confirm:manage` reasoning exactly, one step further along: that grant
  // administers a customer account, and this one brings money into existence.
  // Store credit is a tender at checkout, so `POST /admin/wallets/{id}/adjust`
  // converts "may administer users" into "may pay for things", and the route
  // was gated on `users.create`.
  //
  // W2.3 fixed the half the acceptance criterion asked for — an admin can no
  // longer adjust their OWN wallet, in either direction. This is the half the
  // issue raises beside it: the refusal stops self-dealing and does nothing
  // about how wide the door is.
  "wallet_adjust:manage",
  // REMOVING A LOST SECOND STEP for somebody else (F-277, #5). Separated from
  // `users:manage` on the `tax_confirm:manage` reasoning: that grant administers
  // an account, and this one takes away what stands between a password and the
  // account, on an operator's word that the caller is who they say they are. It
  // is the account-recovery power, so it is held by the super-admin and the
  // developer out of the box and by no operational role; an instance may grant
  // it to a support role it trusts to verify people.
  "second_factor_reset:manage",
  // PUTTING A PHONE NUMBER IN FORCE for somebody who lost theirs (#252), without
  // the code a change otherwise waits for. The second-factor reset's reasoning:
  // it is the account-recovery power for an account that signs in by phone, on
  // an operator's word that the caller is who they say they are, so it is held
  // by the super-admin and the developer and by no operational role.
  "phone_override:manage",
  // THE PAYMENTS QUEUE, for what is not an order's (M81 T81.8). Confirming or
  // refusing a receipt for a wallet top-up, or for a record a module declared
  // payable, writes money on an operator's word. An order's payment keeps
  // `orders.create`, because settling it moves an order; until 2.0.0 that
  // permission guarded the whole queue, so an operator who may move an order
  // could also credit a wallet from a receipt, and in an instance without a
  // shop nobody could hold the right to do either. `review` and not `manage`:
  // it decides what a payer submitted and edits nothing.
  "payments:review",
  // Handing a coupon redemption back (M50 T50.6, #284). A money act: it reaches
  // into a settled order and raises what the customer owes. Separate from
  // `coupons:manage`, which is who edits the code list.
  "coupon_release:manage",
  // Approving a machine translation into the publishable, memory-feeding state
  // (M61 T61.7, #453 AC 6). Separated from `content:manage` on the reopen
  // reasoning above: requesting a translation SPENDS, and approving one makes
  // the spend's output canon — text the memory will re-serve and the site will
  // show. The person who spends is not automatically the person who approves,
  // and a seeded editor holding both by default is exactly the collapse the
  // separate grant exists to prevent.
  "translation_review:manage",
  // Making a set of promotion rules LIVE (M55 T55.4a, #555). Also a money act,
  // and separate from `coupons:manage` for the same reason the release is:
  // drafting a rulebook changes nothing anybody can redeem, and publishing it
  // changes what every code backed by it is worth — including codes already in
  // customers' hands.
  "coupon_publish:manage",
  "order_desk:manage",

  // --- M67: what the goods cost, and who counted them ---

  // WHAT A PIECE COST (M67 T67.1, #247). Deliberately NOT a verb on
  // `orders:manage`'s read-only `inventory`: that grant exists so a desk can
  // see what is ON THE SHELF, and the acquisition cost is what the shop PAID
  // for it. A margin is one subtraction away from the buying price, and the
  // buying price is the number a supplier, a competitor and a departing
  // employee all want. Whoever fulfils orders has no need of it.
  "inventory_cost:manage",

  // DECLARING THE COSTING METHOD (M67 T67.1). Its own grant, on the
  // `order_reopen:manage` reasoning and stated in the catalogue where the
  // resource is declared: FIFO and weighted average give different margins,
  // different stock valuations and different tax positions from the same
  // movements, so this restates every figure the instance produces from its
  // effective date onward. It is an accounting-policy change in most
  // jurisdictions. The person who READS the reports is not automatically the
  // person who may change what they mean.
  "costing_policy:manage",

  // COUNTING THE SHELF (M67 T67.4, #249). Opening a stocktake and entering
  // counts is warehouse-floor work.
  "stocktake:manage",

  // CLOSING one (M67 T67.4). The supervisor's act, and separated for the same
  // reason `order_discounts:manage` and `order_payments:manage` are separated
  // from each other: completing a stocktake writes an adjustment movement for
  // ANY quantity with a reason attached, which is a write-off with paperwork.
  // The person who counts must not also be the person whose count closes —
  // that is the oldest inventory control there is, and a seeded role holding
  // both would be exactly the collapse D39.5 refuses for the order desk.
  "stocktake_review:manage",
  // The RETURN queue (M40 T40.1d), and it should have existed since M40. The
  // `claims` resource has been declared in the catalogue and gated on five
  // routes since then, and no capability expanded to a single one of its
  // permissions — so `GET /admin/claims` answered 403 to every actor including
  // a super-admin, and every "an unauthorised actor is refused" test passed
  // more easily than it should have (#691).
  //
  // Its own grant rather than a verb on `orders:manage`, which is the reason
  // the resource is separate: M40's own route comment is that receiving a
  // return and deciding per item is a different job from dispatching a parcel,
  // and collapsing them would mean anyone who may send a box can decide to
  // refund one.
  "claims:manage",
  // Granting and revoking a membership (M48 T48.1d), and reading a customer's
  // memberships: `/admin/commerce/customers/:userId/memberships` (#1279). It
  // was declared two milestones before any route checked it, so that the
  // routes would not ship behind a dead gate (#691).
  "subscriptions:manage",
  "order_discounts:manage",
  "order_payments:manage",
  "order_unpublished:manage",
  "shipping:manage",
  "coupons:manage",
  "newsletter:manage",
  "menus:manage", // storefront navigation (menus + items)
  "taxonomy:manage", // content taxonomy (vocabularies + terms)
  "specs:manage", // spec templates (forms/groups/keys)
  "users:manage", // incl. admin-role assignment
  // Administering companies, and administering who may act inside one. Two
  // capabilities rather than one, because an operator who may rename a company
  // must not thereby be able to let themselves into it (M33 T33.4c).
  "organizations:manage",
  "memberships:manage",
  // An organisation's departments and their members (#181, D-011).
  "departments:manage",
  "settings:manage",
  "notifications:manage", // notification channels, event routing, templates
  "cases:manage", // user cases (پرونده): status changes + document review
  "ugc:manage", // reviews/comments moderation + public-profile review (M24)
  // Signing in AS somebody, for support (M34 T34.1). Its OWN capability rather
  // than a power that arrives free with `users:manage`: administering an account
  // and acting as its owner are different rights, and only one of them can be
  // mistaken for the account holder afterwards.
  "impersonation:manage",
  // Signing in as somebody with NO write power at all (M64 T64.1, D64.2a).
  // Separate from `impersonation:manage` on the `order_reopen:manage`
  // reasoning: the rarer or narrower power gets a grant of its own, and the
  // existing grant is never redefined underneath the roles that hold it.
  //
  // This one is the narrower power in the useful direction — an operator who
  // holds only this may enter an account and change nothing. First-line support
  // usually needs to see, not to change, and a visit granted with no write
  // power has a blast radius of zero.
  "impersonation_readonly:manage",
  "features:manage", // white-label feature toggles (SUPER_ADMIN)
  "audit:read",
  // Taking the columns that IDENTIFY A PERSON out of the system (M42 D42.4).
  //
  // Its own capability, and deliberately not a power that arrives with
  // `users:manage`, `orders:manage` or `submissions:manage`. The common case —
  // exporting orders to reconcile a spreadsheet — does not need names and
  // addresses, and giving them by default is how a routine task becomes a
  // disclosure. An operator who may administer customers is not thereby an
  // operator who may take a file of them away.
  //
  // It is the COARSE half of the split. The catalog carries a three-segment
  // permission per entity (`users.personal.export`, `submissions.personal.export`)
  // so that roles can be narrowed per entity the moment they grant permissions
  // directly; until then this capability expands to both, because the legacy
  // layer has no finer unit to offer. There is no `orders.personal.export`:
  // the order exporters hold no personal columns of their own, and a permission
  // nothing checks is a gate that only looks like one.
  "personal_data:export",

  // Seeing what ANOTHER operator did (#560). Held by no role out of the box —
  // see UNASSIGNED_BY_DEFAULT below.
  //
  // Its own capability rather than a power arriving with `users:manage` or
  // `orders:manage`, on the `impersonation:manage` precedent: administering a
  // surface and reviewing the people who work it are different rights. With
  // M39's order desk live an operator can compose orders, set discretionary
  // discounts and mark them paid, so "show me everything this operator did" is
  // asked in the first week — and it is a power over colleagues, which is
  // exactly the kind that should be granted deliberately rather than inherited.
  "supervision:read",

  // Searching the change history BY VALUE (#226, M56 T56.6). Held by no role
  // out of the box, beside `supervision:read` and for a sharper version of the
  // same reason.
  //
  // The forward read — one record's history — is gated by the TARGET's own
  // capability, and that is right: whoever may read an order may read what
  // happened to it. The reverse read is a different question. "Find every
  // record where this field was set to this value" is a forensics tool and it
  // is also, in the same request, exactly what somebody looking for a
  // particular person would ask. It does not widen what an operator may see —
  // the target capability is still required and the organisation narrowing
  // still applies — but it changes what they can FIND, and being able to find
  // is the whole of what an insider is short of.
  "history:search",

  // ---------------------------------------------------------------------------
  // The NARROW TIER (wave 2, option 4). Minted BESIDE the coarse grants above,
  // never instead of them.
  //
  // Every capability in this block expands to a strict SUBSET of a `*:manage`
  // that already exists, so nobody loses a power and no live role changes. They
  // exist because the routes draw distinctions the grant layer could not
  // express: a route declaring `users.list` and a route declaring `users.edit`
  // admitted exactly the same actors, because one capability reached both. The
  // declaration was real in the source and decorative in effect, and a test for
  // the split could not be written at all — an actor for it did not exist.
  //
  // Two suffixes, and they mean the same thing on every resource:
  //
  // - `:read`   — the READ_ONLY set: view, list, search, and the aggregate and
  //               extract forms of reading, intersected with what the resource
  //               declares. Never a write.
  // - `:author` — the working tier. Everything the coarse grant covers EXCEPT
  //               the one verb that COMMITS: publishing, sending, finalising,
  //               or deciding what everyone else's files are allowed to be. An
  //               author builds; a manager commits. Which verb is withheld is
  //               argued per capability below, because it is a different verb
  //               on each resource and a suffix cannot carry the argument.
  //
  // 🔴 All of them are UNASSIGNED_BY_DEFAULT, and that is what makes this block
  // free of a migration. Granting one to a role that already holds the coarse
  // capability grants NOTHING — it is a subset — so seeding them would write
  // rows that change no answer. They exist to be the WHOLE grant of a narrower
  // role, and such a role is created by an instance, not shipped by us. That is
  // the `impersonation_readonly:manage` reasoning exactly.

  // #690. `users.list`, `users.export` and `users.edit` were reachable only
  // through `users:manage`, so no role could read the customer list without
  // also being able to IMPORT into it — and the importer writes production
  // data from a human's uploaded file, five columns at a time, across every
  // account it matches. A migration analyst, a support agent and a
  // data-protection reviewer all need the read; none of them needs that.
  //
  // The evidence that somebody already reached for this: M57 T57.4a wrote
  // `operator(["users:read"])` and it would not compile.
  //
  // Reading includes `export`, which is deliberate — taking a list of customers
  // out is a read. The columns that IDENTIFY a person are a different question
  // and already have their own grant, `personal_data:export`.
  "users:read",

  // M81 T81.10: the deposits of every wallet, read and nothing else. Who paid
  // for credit, how, and what became of it is what a finance or support desk
  // is asked about, and until 2.0.0 it could be answered only wallet by
  // wallet, by a holder of `users.view`. `users:manage` and `users:read` reach
  // the list too, read-only, so whoever could open a wallet yesterday can find
  // a deposit today; this is the WHOLE grant of a role that reads deposits and
  // may not open the accounts behind them. `:view`, not `:read`: the resource
  // declares `view` and `list` and no aggregate or extract, so the suffix
  // names the two verbs there are.
  "wallet_deposits:view",

  // F-061: the newsletter's subscribers, read, and NOT carried away. The CSV is
  // the whole consent record in one file, and `newsletter:manage` was the only
  // grant that reached the list, with export inside it; this is the whole grant
  // of a role that may look a subscriber up and may not take the file.
  "newsletter:view",

  // M81 T81.13: the callers that are not people (`/admin/service-clients`).
  // Whoever holds it decides which outside services reach this API, with which
  // scopes, and issues the keys they are believed by. A capability of its own
  // and a power of no other: it is not administration of people (`users:manage`
  // names accounts, and a client is not one) and not configuration of the
  // instance (`settings:manage` would hand every operator who edits a footer
  // the means to mint a credential). Granted by default, so the developer and
  // the super-admin hold it and no operational role does.
  "service_clients:manage",

  // M81 T81.4: what the live connections are doing (`GET /admin/realtime`, and
  // the dashboard's tile): how many, on which process, what was dropped and
  // refused. A capability of its own, read-only, and a power of no other. Not
  // `settings:manage`: whoever edits a footer has no business with the hosts
  // and process ids of the deployment. Not `instance:manage`: the developer's
  // tier is denied to the super-admin, and the person who runs the instance is
  // the one who is asked why the streams are slow. Granted by default, so the
  // developer and the super-admin hold it and no operational role does.
  "realtime:view",

  // #158 (ADR D-010): where the instance's files live. Two rights, because
  // reading which stores are reachable and how much each holds is a duty of
  // whoever watches the instance, while pointing it at another bucket, with a
  // credential, is the most consequential edit there is to its files. Granted
  // by default, so the super-admin and the developer hold both and no
  // operational role holds either; an instance grants them to a role of its own.
  "storage:status",
  "storage:configure",
  // #158 C: moving every file to another location, and afterwards removing the
  // source's copies. Its own right, because it is the only one that deletes
  // files at a location wholesale.
  "storage:migrate",
  // #158 E: a signed, short-lived link to one private file. Its own right,
  // because it lets bytes leave the panel; it opens nothing by itself, since a
  // link to a file also asks for the permission of the content the file is in.
  "media:private_link",

  // M81 T81.17: one message to an audience (`/admin/broadcasts`). Whoever
  // holds it writes to every account the instance has, through a channel that
  // may bill for each. A capability of its own and a power of no other:
  // `notifications:manage` configures how the instance speaks when something
  // happens and `notifications:author` writes that copy, and neither is the
  // decision to address everybody. Granted by default, so the developer and
  // the super-admin hold it and no operational role does. Sending also asks
  // for a fresh step-up, whatever the role.
  "broadcasts:manage",

  // #1246: outbound webhooks (`/admin/webhooks`). Whoever holds it decides
  // which outside systems this server tells of the instance's events, and
  // holds the secrets they verify it by. A capability of its own and a power of
  // no other: not `settings:manage` (whoever edits a footer has no business
  // opening a channel out of the instance) and not `service_clients:manage`
  // (that is who may call in). Granted by default, so the developer and the
  // super-admin hold it and no operational role does. Every write also asks
  // for a fresh step-up.
  "webhooks:manage",

  // #20 D14 (ADR D-012, Q2): the sentences of the catalogues, overridden
  // (`/admin/i18n/messages`). Fixing a sentence is an operator's job; adding a
  // language is not (`locales:manage`, the developer tier). Granted by default,
  // so the developer and the super-admin hold it.
  "messages:manage",

  // M81 T81.12: merging two accounts into one (`POST /admin/users/{id}/absorb`).
  // Its own capability and NOT a power of `users:manage`: a merge moves a
  // person's orders and balance to another account, ends an account, and is
  // never undone, on nothing but the operator's judgement that two accounts
  // are one person's. Whoever may edit a profile or deactivate an account is
  // not thereby trusted with that. Unassigned: no system role holds it but
  // the super-admin, whose reach is everything.
  "users:merge",

  // #981. Every `content.*` permission came from `content:manage` alone, so the
  // six actions the content routes distinguish — view, list, create, edit,
  // publish, destroy — partitioned the same single set of actors. A read-only
  // content operator was inexpressible: somebody who may browse entries, the
  // glossary and the translation memory and change nothing.
  "content:read",

  // #1017 and #981's second role. `content:manage` minus `publish` and minus
  // `destroy` — the two verbs the content routes' own comments call out as
  // different in kind: "both verbs decide what the public sees", and a delete
  // is the one act repeating the opposite of does not undo.
  //
  // The routes drew this line first and said why; the vocabulary could not draw
  // it, so `POST /admin/entries/{id}/pin` (publish) and `PUT
  // /admin/entries/{id}/parent` (edit) admitted and refused exactly the same
  // actors while two comments described an architecture that did not exist.
  "content:author",

  // #1024. Exactly one capability touched `media`, and it granted every action,
  // so M36 T36.1d AC 1 — "an operator who may add a photo to the library may
  // not thereby decide what any file is allowed to be" — described an operator
  // who could not exist. The upload-policy routes were already correct in
  // advance of it: they declare `media.config` and always have.
  "media:read",
  "media:author",

  // #925. `notifications:manage` took the full action set with no comment
  // beside it, and `process` on this resource means CAUSING THE INSTANCE TO
  // SEND. So anyone who could list a channel could also trigger delivery on it.
  // Three aliases in the same file already withhold a verb and each argues for
  // it; this one did not, which is what distinguishes a decision from a
  // default.
  "notifications:author",

  // #1073. The desk gates four permissions — `order_desk.view/create/edit/
  // process` — and one capability reached all four, so the split the routes
  // argue for twice ("building an order and COMMITTING one are different acts,
  // and only the second is irreversible") could not be configured. The proof
  // that it was meant to be real is `order_desk.payments.create`, three
  // segments, which `order_desk.*` cannot cover and which IS enforced.
  "order_desk:author",

  // #1033. `inventory.config` is the stock REASON VOCABULARY — what every
  // movement is filed under, and therefore the shape of every stock report,
  // retrospectively. `settings:manage` was the only capability reaching it, so
  // the separation `admin/inventory.routes.ts` states ("letting anyone who may
  // edit a setting rewrite it would put the shape of every stock report in the
  // wrong hands") had no actor on either side.
  //
  // `:manage` rather than `:author` because it is a single-action grant, on the
  // `costing_policy:manage` shape directly above — a capability naming one
  // resource and one verb.
  //
  // ⚠️ This gives the POSITIVE half only. `settings:manage` still reaches
  // `inventory.config`, because option 4 leaves every coarse grant untouched;
  // withdrawing it is option 2 and would take a power from roles that hold it
  // today. Recorded in the wave's report rather than done quietly.
  "inventory_config:manage",

  // #1048. `TIMELINE_TARGETS` separates "may look at this record's timeline"
  // from "may attest to a node on it", and says in its own doc-comment that the
  // split is deliberate — "confirming is a claim of responsibility, not a side
  // effect of being able to look". For `order` and `case` it was exactly a side
  // effect: the read gate is literal membership of `orders:manage`, and
  // `orders:manage` grants `orders.process`, which IS the confirm permission.
  // The confirm check could only ever refuse a caller the read check had
  // already refused eleven lines earlier — a gate with an empty refusal set.
  //
  // `MANAGE_NOT_PROCESS`, the `stocktake:manage` / `stocktake_review:manage`
  // shape, whose docblock names the control this is: `process` as the
  // supervisor's half of a two-person rule. A record of who attested is only
  // worth keeping if attesting is a distinct authority from reading; today the
  // audit row proves who clicked, not who was trusted to.
  "orders:author",
  "cases:author",

  // #1061. A drill-through's `recordPermission` exists so that the right to
  // read an AGGREGATE is not also the right to read the RECORDS behind it —
  // M59 T59.2's reason being that a report right is granted widely precisely
  // because it names nobody. For three of the four reports declaring one, every
  // capability reaching the report permission also reached the record
  // permission, so the gate ran on every request and could refuse nobody.
  //
  // A `:read` tier cannot fix this and the wave's own decision said so in
  // advance: `READ_ONLY` contains BOTH `report` and `view`, so a read-shaped
  // grant hands over the records with the aggregate. It needs a report-SHAPED
  // grant — one verb, the way `costing_policy:manage` is one verb — which is
  // the third suffix in the narrow tier and the only one that is a single
  // action.
  "orders:report",
  "content:report",
  "subscriptions:report",

  // --- The helpdesk module's (D-011 §8.1, #182) ---
  // Work the queues of one's departments and what is assigned to one: read,
  // reply, note, claim, release, a ticket's status and priority.
  "helpdesk:work",
  // Give or take a conversation to or from somebody else, within what one sees.
  "helpdesk:assign",
  // See every conversation of the acting organisation (`@all_orgs`: of every one).
  "helpdesk:oversee",
  // Widgets, the departments' helpdesk settings, categories, shared replies.
  "helpdesk:configure",
  // Redact a message, mark spam, block and unblock a requester.
  "helpdesk:moderate",
  // Metrics over what one sees.
  "helpdesk:reports",

  // --- Developer/Owner tier ONLY (M26) — a SUPER_ADMIN does NOT hold these ---
  "instance:manage", // root/install settings + provisioning (the install tier)
  "locales:manage", // enable/disable languages (consumed by M27 language activation)
] as const;

export type Capability = (typeof CAPABILITIES)[number];

declare const moduleCapability: unique symbol;

/**
 * A capability a module outside the core declares (M72 T72.5).
 *
 * Branded, so a string only becomes one through `defineCapability`, which
 * checks its shape: the core's own capabilities keep their literal union above,
 * and a typo in a first-party guard stays a compile error.
 */
export type ModuleCapability = string & { readonly [moduleCapability]: true };

/** A capability of the core, or of a module: what a role may hold and a guard may check. */
export type AnyCapability = Capability | ModuleCapability;

/**
 * The developer-only capabilities. These sit ABOVE super-admin: the install-time
 * DEVELOPER account holds them and a SUPER_ADMIN does not. Single source of truth
 * for the tier ceiling — keep this the only place the boundary is defined.
 */
export const DEVELOPER_CAPABILITIES = [
  "instance:manage",
  "locales:manage",
] as const satisfies readonly Capability[];

/**
 * Capabilities no system role holds when the instance is provisioned (#560).
 *
 * A THIRD axis, and not the same one as {@link DEVELOPER_CAPABILITIES}. That
 * set is a CEILING: the install tier holds it and a super-admin never does, so
 * a grant would be an escalation. This set is a DEFAULT: any role may be given
 * one of these, and none is given one until somebody decides to. The two would
 * be wrong to merge — a developer-only capability that became grantable would
 * be a security hole, and an unassigned capability that became ungrantable
 * would be a gate nobody can pass.
 *
 * It exists because `SUPER_ADMIN_CAPABILITIES` is derived as "everything except
 * the developer tier", so a new capability otherwise reaches super-admin the
 * moment it is written. For a supervisory power the owner's decision was the
 * opposite: registered, and assigned to nobody, so that granting it is an act
 * somebody performs rather than one that already happened.
 *
 * The corollary, and the reason this needs no migration: no role holds it, so
 * there is no `role_capabilities` row to insert. A capability nobody has been
 * given writes nothing.
 *
 * ⚠️ The two sets look alike and the instinct on meeting them is to merge them.
 * Do not. They are also asserted DISJOINT in
 * `test/unit/developer-capabilities.test.ts`, because subtracting two sets
 * separately means nothing unless they cannot overlap.
 */
export const UNASSIGNED_BY_DEFAULT = [
  "supervision:read",
  "history:search",
  // M64 T64.1 — and for a reason unlike the two above, which is worth stating
  // because the instinct on meeting this list is that everything in it is
  // dangerous.
  //
  // This one is here because giving it to anybody would grant NOTHING.
  // `impersonation:manage` already expands to `impersonation.readonly` as well
  // as `impersonation` (D64.2a), so every seeded role that could start a
  // read-only visit can already start one. The capability exists to be the
  // WHOLE grant of a role that holds neither — first-line support, which may
  // enter an account and change nothing — and such a role is created by an
  // instance, not seeded by us.
  //
  // The corollary is the same as above: no role holds it, so there is no
  // migration to write. That is the only reason this file can add a capability
  // without one.
  "impersonation_readonly:manage",

  // The whole narrow tier (wave 2, option 4), for the same reason as the line
  // above and with a cleaner argument: each of these expands to a strict SUBSET
  // of a coarse capability the seeded roles already hold, so granting one to a
  // super-admin would change no answer it gives. They are the WHOLE grant of a
  // role an instance mints for itself — a support agent who may read customers,
  // an author who may not publish, a clerk who may build a desk order and not
  // finalise it — and a role like that is designed by whoever runs the shop.
  //
  // The corollary is the one that matters operationally: **no migration.** No
  // role holds them, so there is no `role_capabilities` row to insert, and
  // `system-roles.test.ts` asserts exactly that for this list.
  "users:read",
  // M81 T81.10: a subset of what `users:manage` reaches, as the tier is.
  "wallet_deposits:view",
  // F-061: a subset of `newsletter:manage`, as the tier is.
  "newsletter:view",
  // M81 T81.12: held by nobody until an operator grants it. An irreversible
  // act on two people's-worth of data is not handed out by an upgrade.
  "users:merge",
  "content:read",
  "content:author",
  "media:read",
  "media:author",
  "notifications:author",
  "order_desk:author",
  "orders:author",
  "cases:author",
  "orders:report",
  "content:report",
  "subscriptions:report",
  // `inventory_config:manage` is the one member of the narrow tier that is NOT
  // a subset of a capability at the same reach — it is a subset of
  // `settings:manage`, which the seeded roles hold, so the same argument
  // applies: granting it changes no answer any seeded role gives.
  "inventory_config:manage",
] as const satisfies readonly Capability[];

const DEVELOPER_CAPABILITY_SET: ReadonlySet<Capability> = new Set(DEVELOPER_CAPABILITIES);

const CORE_CAPABILITY_SET: ReadonlySet<string> = new Set(CAPABILITIES);

/**
 * Whether this is one of the core's capabilities (M72 T72.5): the literal
 * union, with an expansion in `legacy-aliases.ts`. A module's own capability
 * expands to nothing and is checked directly, with `requireCapability`.
 */
export function isCoreCapability(capability: string): capability is Capability {
  return CORE_CAPABILITY_SET.has(capability);
}

/** A resolved capability set — the answer `capability-resolver.ts` produces. */
export type CapabilitySet = ReadonlySet<AnyCapability>;

/** No capabilities at all: what a caller without an admin identity holds. */
export const NO_CAPABILITIES: CapabilitySet = new Set<AnyCapability>();

/**
 * Does this resolved set include the capability?
 *
 * Deliberately takes a SET rather than a role (M33 T33.1e). Authorisation is
 * answered once per request, from the caller's role rows, and the answer is
 * passed down — so a service can no longer reach a different verdict than the
 * gate that let the request in, and nothing below the plugin knows the enum
 * exists.
 */
export function hasCapability(capabilities: CapabilitySet, capability: AnyCapability): boolean {
  return capabilities.has(capability);
}

/** Whether a capability is exclusive to the developer/owner tier. */
export function isDeveloperCapability(capability: AnyCapability): boolean {
  return isCoreCapability(capability) && DEVELOPER_CAPABILITY_SET.has(capability);
}
