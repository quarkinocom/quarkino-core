/**
 * Endpoint test files that are a test of a RULE rather than of an endpoint
 * (#1027, #1036).
 *
 * ## Why this file exists
 *
 * `conventions.test.ts` reads a file's endpoints out of its `describe` titles.
 * A file that names none used to be skipped by the orphan rule — deliberately,
 * on the stated grounds that the round-trip rule below it covered writes — and
 * the round-trip rule then skipped it too, because `methodsIn()` reads the
 * method out of **the same titles** and returns `[]`. The fallback the comment
 * promised was the source of truth that had already failed, so a file that
 * named no endpoint was invisible to the whole meta-test, and the way to become
 * invisible was to do nothing.
 *
 * At the time of the backfill 39 of 228 files were in that state, and the split
 * was almost exactly half. The endpoint-shaped ones were renamed; the rest are
 * listed below, because renaming them
 * would be a lie with a tick beside it: `user-erasure.test.ts` derives its
 * assertions from `personal-data.ts` and iterates them at test time — it is a
 * test of the MAP; `entry-visibility.test.ts` is one test per channel the rule
 * could leak through; `role-guards.test.ts` is the guards on the grant path,
 * each written as a deliberate attempt.
 *
 * Deliberately no count of this map in this comment. The rule below recomputes
 * the population from the tree on every run, so a number written here could only
 * ever disagree with it — and the disagreement would be silent, because nothing
 * reads prose. The list itself is the count.
 *
 * ## Why a registry rather than a comment in each file
 *
 * A marker comment would be a substring match over file text, which is #1037 —
 * a rule a comment can satisfy. This is a declaration with a reason attached,
 * in the house style of `scoped-tables.ts` and `org-scope-predicates.ts`, and
 * `conventions.test.ts` fails in several directions so it cannot rot into an
 * exemption list:
 *
 * 1. a file claiming zero endpoints that is NOT declared here fails, naming it;
 * 2. a file declared here that DOES claim an endpoint fails, so a file that
 *    grew titles is taken off the list rather than left carrying a stale
 *    excuse;
 * 3. an entry naming a file that no longer exists fails;
 * 4. a declared file that drives a write must assert its effect, exactly as a
 *    file that names its endpoint must;
 * 5. a method the file demonstrably drives and does not declare fails.
 *
 * ## Why `methods` exists (#1055)
 *
 * The round-trip rule reads the method out of the same `describe` titles the
 * orphan rule does. A file here names no endpoint by definition, so the rule
 * returned before it looked at anything — and these files drive plenty of
 * writes: `role-guards.test.ts` drives four verbs on the grant path,
 * `impersonation-denylist.test.ts` all five. Declaring the methods is what puts
 * them back under the rule.
 *
 * ## 🔴 And why direction 5 uses an instrument that is known to be unreliable
 *
 * Reading the methods out of each file's `app.inject` calls was measured as a
 * coverage proxy earlier in this milestone and returned **142 against a real
 * 153**: tests call through per-file helpers, so the literal lives in the helper
 * rather than at the assertion — and cross-cutting files are the MOST
 * helper-heavy population there is, because asserting one rule across many
 * endpoints is what motivates a helper.
 *
 * That instrument cannot be used to DERIVE this field. It can be used to check
 * it in one direction only: a scan that under-observes can complain that a
 * declaration is missing a verb the file visibly drives, and can never claim a
 * declared verb is unused. Its error direction is silence, so it nags and never
 * lies. `acting-organization.test.ts` funnels every request through one `GET`
 * helper and `remark-mentions.test.ts` through a `POST`/`PATCH` pair — both are
 * exactly the shape the scan under-reports, and both declare more than it sees.
 *
 * ## What a reason has to say
 *
 * Not "this is cross-cutting" — the file's path already says that much. It has
 * to say **what the file is a test of instead**, so the next reader can tell a
 * genuine rule-shaped file from one nobody got round to naming. An entry whose
 * reason would be "it tests several endpoints" is an entry that should have
 * been a rename.
 *
 * `noEffect` is held to the same standard, and exists because applying
 * direction 4 to these eighteen turned exactly one of them red — for a write
 * that is asserted to be REFUSED. A refused write and a query-shaped one
 * (#1066) are the same third value the rule has no way to say.
 */
/** The HTTP methods a declared file exercises. */
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface CrossCuttingFile {
  /**
   * The methods the file exercises, declared because its `describe` titles name
   * no endpoint for `methodsIn()` to read them out of (#1055).
   */
  methods: readonly Method[];
  /** What the file is a test OF — never "it is cross-cutting". */
  reason: string;
  /**
   * Set ONLY when `methods` contains a write and there is still nothing to read
   * back. A reason rather than a boolean, for the purpose the field above
   * serves: the next reader has to be able to disagree with it.
   */
  noEffect?: string;
}

export const CROSS_CUTTING: Readonly<Record<string, CrossCuttingFile>> = {
  // --- one rule, asserted across every endpoint it could reach --------------

  "cart/order-cap.test.ts": {
    methods: ["GET", "PATCH", "POST"],
    reason:
      "the per-order cap of a unit (`maxPerOrder`) — set on the unit's thresholds, said on the " +
      "product's page, and refused at every door that sets a quantity: adding a line, changing its " +
      "quantity, and checkout. One rule across those doors; the endpoints are instruments.",
  },

  "checkout/address-location.test.ts": {
    methods: ["GET", "PATCH", "POST", "PUT"],
    reason:
      "an address's map pin and second phone (#66): given, completed, refused by halves and read " +
      "back at every door that takes an address, which are the address book, checkout and the order " +
      "desk. One rule across those doors; the endpoints are instruments.",
  },

  "admin/acting-organization.test.ts": {
    methods: ["GET"],
    reason:
      "the acting-organisation header (M33 T33.4b) — that a real request is resolved through it, " +
      "that the capability set the permission gate sees is the one the context grants, and that a " +
      "suspension reaches a session established before it. The endpoints are instruments.",
  },

  "helpdesk/widget-security.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "the chat widget's eight security rules (#183 D3, the D2 security review) — each one across " +
      "the widget's routes: a linked visitor's token opens no account conversation, a session counts " +
      "only from the instance's origins, the token comes from the header, linking is an act, an idle " +
      "token opens nothing, one visitor never reads another's, the limits, origin is not " +
      "authentication. The endpoints are instruments.",
  },

  "helpdesk/widget-availability.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "the widget's availability (#183, the reconciliation with D5) — one rule across the page " +
      "(GET /helpdesk/widgets/{key}) and the start (POST …/conversations): both follow D5's plan " +
      "for the team, office hours and queue limit included, and the start reads it afresh, never " +
      "the page's cache.",
  },
  "helpdesk/widget-bans.test.ts": {
    methods: ["GET", "POST", "DELETE"],
    reason:
      "a visitor ban at the widget's routes (#183 D9) — one rule across every route that resolves a " +
      "visitor: a banned visitor, address or /64 is refused with the answer an unrelated refusal " +
      "gets (an unknown token's 401, a busy address's 429), so a ban is no oracle; a lifted or " +
      "expired ban lets them back, an open connection ends at its recheck, another organisation's " +
      "ban touches nobody. The desk's ban routes are instruments; their own files are " +
      "`admin/helpdesk/ban-*.test.ts` and `bans-list.test.ts`.",
  },

  "helpdesk/widget-visitor-first.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "the visitor before the body (#183 D3, D9) — one rule across every widget route that names a " +
      "visitor: no token, a refused one and a ban are the one 401 whatever the body, an accepted " +
      "token's body is still checked, and the widget and the visitor are resolved once per " +
      "request. The endpoints are instruments.",
  },

  "helpdesk/widget-jwt.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "the `jwt` identity mode (#183 D9) — one rule across the widget's routes: a site's signed " +
      "token opens its user's one visitor per widget only when it is honestly made (HS256, the " +
      "widget's current secret, its audience, an expiry at most ten minutes ahead), and every " +
      "refusal is the 401 an unknown visitor token gets. The endpoints are instruments.",
  },

  "admin/helpdesk/cross-organization-audit.test.ts": {
    methods: ["GET"],
    reason:
      "the audit of a helpdesk read that reaches another organisation (#182 C5a, D-011 §8.1) — one " +
      "rule across the desk's four reads: one entry per request when `oversee@all_orgs` reached past " +
      "the acting organisation, none otherwise. The endpoints are instruments.",
  },

  "admin/security-reach.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "whose the account-security page is (#222) — one rule over its seven operations and its menu " +
      "item: an operator of one organisation is refused each, and whoever speaks for the instance is " +
      "answered as before. The endpoints are instruments.",
  },
  "admin/organization-last-administrator.test.ts": {
    methods: ["DELETE", "GET", "PATCH", "POST", "PUT"],
    reason:
      "that no organisation loses its last administrator (#301) — one rule over every way to lose " +
      "one: the role's capabilities, the role's deletion, and the account deactivated, demoted or " +
      "deleted. The endpoints are the ways in; the claim is the organisation's.",
  },
  "admin/user-summaries.test.ts": {
    methods: ["GET"],
    reason:
      "what the modules say about a person (#222) — the figures the list and the page of a user carry, " +
      "whose they are and which permission each asks for. The two reads are instruments.",
  },
  "admin/capability-flags.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "honest capability metadata (M35 T35.3b) — every advertised flag is exercised against the " +
      "thing that would have to be true for it, across the profile and content metadata surfaces " +
      "alike. One property: a flag promising a filter the query layer does not have.",
  },

  "admin/entry-visibility.test.ts": {
    methods: ["GET", "POST", "PATCH", "DELETE"],
    reason:
      "per-entry visibility across every channel it could leak through (M33 T33.3b) — one test " +
      "per channel, admin list, search, public read, sitemap. The claim is the set, not any one " +
      "of them.",
  },

  "admin/initial-password.test.ts": {
    methods: ["GET", "POST", "PATCH"],
    reason:
      "a password somebody else set is changed at its first use (M71 IDEA-71.1, ASVS 5.0 " +
      "6.4.1) — the session it signs in may read its own account and change the password, and " +
      "every other admin route refuses it, reads and writes alike. One property of the admin " +
      "guard; the endpoints are instruments.",
  },

  "payments/gateways/before-live.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "one rule over every way a gateway payment can end (#338): only the gateway's own word settles or " +
      "closes it, whether it comes by a return, the scheduled re-check, an operator's confirm or a " +
      "Stripe dispute. Each route's own scenarios are in its own file.",
  },
  "payments/gateways/kit.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "the Iranian gateway kit (#157) that every gateway in `providers/iran/` shares: rial and " +
      "toman conversion, a method offered only once configured, the admin descriptors, a return " +
      "that names another provider's attempt, the POST return from a bank's origin, and the page " +
      "that posts a payer to a bank. Each gateway's own file tests its start and return end to end.",
    noEffect:
      "its one POST is a bank's return naming no attempt, which must settle nothing; the gateway " +
      "files read the settled rows back.",
  },
  "public/members-only-entry-surfaces.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "a members-only entry stays closed on every surface that reaches an entry by id or slug " +
      "(F-054): album download, comments, reviews, reactions, specs, compare, breadcrumb, " +
      "reverse relations, the ugc and case forms. One resolver decides them all; the claim is " +
      "the set, and each surface is an instrument for it.",
  },

  "storefront/storefront-narrowing.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "that a storefront key narrows every public surface to its shop (#1106) — the catalogue, " +
      "content and its cached page, search, the taxonomy, rails, related entries, the basket " +
      "and its coupons, and the address a shop's links carry. One property asserted two " +
      "organisations at a time; the endpoints are instruments.",
  },

  "admin/remark-mentions.test.ts": {
    methods: ["POST", "PATCH"],
    reason:
      "🔒 that a mention notification never discloses a record the mentioned operator cannot read " +
      "(M51 T51.7a, #228) — asserted per target type, against the reader's own access, before an " +
      "address reaches notify().",
  },

  "admin/user-erasure.test.ts": {
    methods: ["POST", "DELETE"],
    reason:
      "that the database agrees with `personal-data.ts` — the assertions are DERIVED from the map " +
      "and iterated at test time (#548). It is a test of the map. A model added to the schema and " +
      "not to the map fails here, which a list of endpoints could never do.",
  },

  // --- the impersonation set: a session TYPE and what it may never do -------

  "auth/impersonation-session.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "the impersonation session token and its lifetime only (M34 T34.1a), before anything can " +
      "start one — the type is provable on its own, and a defect found here is found before it is " +
      "reachable.",
    noEffect:
      "the only write it drives is `POST /auth/refresh`, asserted to be REFUSED — an impersonated " +
      "session may not rotate itself into a long-lived one. A refusal writes nothing, so there is " +
      "no row to read back and no marker for the rule to find (#1055, #1066).",
  },

  "auth/impersonation-denylist.test.ts": {
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    reason:
      "that the denylist hook actually refuses, asserted PER ACTION (M34 T34.1c) — 'the denylist " +
      "works' is a claim about each entry rather than about the mechanism. The meta-rule next door " +
      "proves no route was forgotten; this proves the refusal happens.",
  },

  "auth/impersonation-audit.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "what SURVIVES a support session (M34 T34.1d) — both identities on every act, the customer " +
      "told or the decision recorded, and the session dying without anybody pressing stop.",
  },

  "auth/read-only-impersonation.test.ts": {
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    reason:
      "that a read-only visit cannot write, cannot be widened from inside, and reads exactly as an " +
      "ordinary one does (M64 T64.1) — the half a structural argument cannot make.",
  },

  // --- a credential TYPE, and the door every route of its scope stands behind

  "service/service-clients.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "what a service client's key reaches (M81 T81.13, D81.11): the door every `/service/…` " +
      "route stands behind, driven through a fixture module's two routes because the kernel " +
      "serves no service route of its own, so there is no endpoint of the inventory to name. " +
      "Its subject is the hook and not a handler: one body for every key that is not good, a " +
      "key that is not a session and a session that is not a key, the client's own rate, and " +
      "the client as the actor of what it writes. The six endpoints an operator manages a " +
      "client through are `admin/service-clients.test.ts`, which names them.",
  },

  // --- policy objects, asserted wherever they are enforced ------------------

  "auth/password-policy.test.ts": {
    methods: ["POST", "PATCH", "GET"],
    reason:
      "the password policy object (M34 T34.4c) — each rule refuses on its own and says WHICH, " +
      "because a single combined assertion passes on a policy that only ever checked length. " +
      "Asserted on the customer path and the admin path, which must be the same object. It " +
      "reads `GET /auth/config` too (M81 review Q5): the minimum it describes is the one the " +
      "policy refuses by, whatever the row holds.",
  },

  "auth/sign-in-methods.test.ts": {
    methods: ["POST"],
    reason:
      "identifiers and methods as configuration (M34 T34.4b) — that a method turned off is refused " +
      "AT the endpoint, that an identifier is read the same way in and out, and that the customer " +
      "password path IS the admin one.",
  },

  "account-security/two-factor-feature.test.ts": {
    methods: ["GET", "POST"],
    reason:
      "what switching `two_factor` off does and does not do (M72 T72.9): the four enrolment routes " +
      "refuse as a feature that is off, while a factor already enrolled is still asked for at " +
      "sign-in, still reported, replaced and removed, and the policy an account is shown is one it " +
      "can meet. The claim is the switch's reach across the surface, which no one endpoint holds.",
  },

  // --- least privilege, and the guards on the grant path --------------------

  "orders/orders-permissions.test.ts": {
    methods: ["GET", "PATCH", "POST"],
    reason:
      "least privilege on the orders surface (M33 T33.2c) — that reading an order and refunding " +
      "one are no longer the same grant. The claim is the SPLIT, which no single endpoint holds. " +
      "PATCH joined the list in wave 2 (#1069): the split is now asserted with three declarations " +
      "and one actor — list, edit and refund answering differently to the same cookie — because " +
      "the file's previous negative actor held an unrelated capability and proved only the gate.",
    noEffect:
      "every write it drives targets the order id `nope`, which does not exist — a permitted " +
      "caller is answered 404 and a refused one 403, and the pair is the assertion. There is no " +
      "order for either write to change, by construction; what a refund DOES is asserted by the " +
      "refund suites (#1037: this file used to pass on its fixture imports alone).",
  },

  "roles/role-guards.test.ts": {
    methods: ["POST", "PUT", "PATCH", "DELETE"],
    reason:
      "the guards on the grant path (M33 T33.1d, #154) — nobody grants what they do not hold, an " +
      "actor acts only below their own level, a system role is protected, the instance is never " +
      "locked out of itself, and who may act as whom is that same ranking. Each written as a " +
      "deliberate attempt.",
  },

  "roles/grant-expiry.test.ts": {
    methods: ["GET", "PUT", "PATCH"],
    reason:
      "that a time-bounded grant stops working at the instant it expires with no job having run " +
      "(#150) — the read-time check is the security and the sweep is housekeeping, and the two are " +
      "asserted as the different claims they are.",
  },

  "admin/named-reference-refusals.test.ts": {
    methods: ["GET", "POST", "PUT"],
    reason:
      "that a reference NAMED in a request body is a 422 carrying its field, and the thing a PATH " +
      "addresses is still a 404 (#932, #859) — `docs/api-contract-standards.md` §1. It is one " +
      "file because the claim is that eight endpoints give ONE answer: #932 measured the same " +
      "question answered four ways on one surface, two of them on the same endpoint, and split " +
      "across eight suites the next divergence is invisible because each suite stays right about " +
      "its own endpoint. The GET rows are the control: the same three message keys, from the " +
      "other side of the split, so a repair that over-reaches into 422-for-everything fails here " +
      "rather than reading as success.",
  },

  "admin/entry-subresource-tenancy.test.ts": {
    // POST is the fixture — the content type and the caller's own entry are
    // built through the admin API, because a fixture that writes the row it
    // then asks about can agree with a defect the API would have refused.
    methods: ["GET", "PUT", "POST"],
    reason:
      "🔒 that another organisation's entry id is exactly a made-up one, on every sub-resource of " +
      "`/admin/entries/{id}` (#866) — the claim is the FAMILY answering alike, which no single " +
      "endpoint holds, and the reason it needs its own file is that the fixture is a second " +
      "organisation. Seven of the family's 39 operations never resolved the parent in the " +
      "caller's organisation; five of them already 404'd an id that exists nowhere, so every " +
      "per-endpoint scenario they had was green while they answered with another tenant's " +
      "content. A suite inside one tenant cannot tell a resolver that narrows from one that " +
      "merely exists.",
  },
  "admin/people-reach.test.ts": {
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE"],
    reason:
      "🔒 whose people an operator of one organisation sees (#222, D-013), asked at every door to a " +
      "person: the people pages, the accounts, the desk's lookup, wallets, broadcasts, notes, " +
      "labels, bulk, search. The claim is that they all answer alike, which no one endpoint holds, " +
      "and the fixture is two organisations and three people.",
  },
  "admin/operator-sentences.test.ts": {
    methods: ["GET", "POST", "PATCH"],
    reason:
      "what a refusal says to the person who reads it (#362): the words of the form, in their " +
      "language, wherever a placeholder puts a code into a sentence. One case per kind of code " +
      "(a rule's type and settings, a currency's uses, a mandatory group's reason), on whichever " +
      "endpoint answers it; each endpoint's own file holds the rest of what it does.",
    noEffect:
      "every write under test is asserted to be REFUSED (400 or above), and the sentence of the " +
      "refusal is the claim; the few writes that succeed only make the record it is about. That a " +
      "refusal writes nothing is held in each endpoint's own file.",
  },
};
