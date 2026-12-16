/**
 * The action vocabulary and the resource-key convention (M33 T33.2a).
 *
 * A permission is `<resource>.<action>`. Both halves are decided here, once, so
 * that the catalog generator (T33.2b) has something to generate FROM and the
 * endpoints (T33.2c) have something to declare AGAINST.
 *
 * The actions are Quark's proven set rather than a guessed one. That platform
 * ran this model across a hundred deployments, and four of the verbs we would
 * have left out — `config`, `report`, `permit`, `process` — each earned their
 * place there over years. `permit` is the one whose absence would hurt most: it
 * is the right to GRANT rights, and without it "may edit roles" is the only way
 * to express delegation, which is the same as not being able to delegate.
 *
 * See `docs/authorization.md` for what each verb means and why the wildcard is
 * segment-wise.
 */

export const ACTIONS = [
  "view", // read one record
  "list", // read a page of them
  "search", // find them by query — separable because search crosses resources
  "create",
  "edit", // change the record's own fields
  "config", // change how the RESOURCE behaves, not one record of it
  "publish", // make visible; distinct from edit, which is the whole point
  "trash", // reversible removal
  "restore", // undo a trash
  "destroy", // irreversible removal
  "process", // advance a workflow — refund, fulfil, approve
  "block", // deny a subject: an address, an account, a device
  "report", // read aggregates, which disclose without returning a row
  "export", // take the data out of the system
  "permit", // grant others rights to this resource
] as const;

export type Action = (typeof ACTIONS)[number];

const ACTION_SET: ReadonlySet<string> = new Set(ACTIONS);

export function isAction(value: unknown): value is Action {
  return typeof value === "string" && ACTION_SET.has(value);
}

/**
 * Actions that only the developer/owner tier may ever hold, whatever resource
 * they are attached to. `config` on the instance is install-level by nature.
 */
export const DEVELOPER_ONLY_RESOURCES = ["instance", "locales"] as const;

/**
 * A resource key: dot-segmented, lower-snake within a segment.
 *
 * `content.<typeKey>` for a content type, plain nouns (`orders`, `media`,
 * `roles`) for everything else. Derivable from a content type's key without a
 * lookup table, which is what lets a type created at runtime contribute its
 * permissions with no migration.
 */
export const RESOURCE_KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

export function isResourceKey(value: string): boolean {
  return RESOURCE_KEY_PATTERN.test(value);
}

export const contentResourceKey = (typeKey: string) => `content.${typeKey}`;

export const permission = (resource: string, action: Action) => `${resource}.${action}`;

/**
 * Does a grant cover a permission?
 *
 * **Segment-wise**, and this is the whole reason the function exists. The Quark
 * precedent matched with `str_contains`, so a grant of `content.` covered
 * `content.anything`, and a check for `orders.vi` was satisfied by a permit
 * named `orders.view`. Here `*` matches exactly one segment, nothing matches
 * across a dot that is not there, and a grant is never a prefix of a permission
 * by accident.
 *
 * Deny by default: an unparseable grant covers nothing.
 */
export function grantCovers(grant: string, wanted: string): boolean {
  const g = grant.split(".");
  const w = wanted.split(".");
  if (g.length !== w.length) return false;
  // The star matches one segment on EITHER side. On the grant it means "every
  // content type"; on the check it means "at least one" — which is the question
  // a route gate asks before the record, and therefore its type, is known.
  // A record-level check then uses the concrete key (T33.3a).
  return g.every((segment, i) => segment === "*" || w[i] === "*" || segment === w[i]);
}

/**
 * Does any grant in the set cover the permission?
 *
 * 🔴 Parses each grant first, which it did not before #989. `grantCovers`
 * splits on "." and compares segment by segment, so a raw `users.list:own`
 * yields a last segment of `list:own` and never equals `list` — this function
 * REFUSED a grant that `scopeFor` resolved happily, which is the same
 * disagreement #551 fixed inside `permissionGranted` and left here.
 *
 * It was latent for exactly as long as no grant could carry a suffix. It stops
 * being latent in this commit, and the failure it would have produced is the
 * quiet kind: the import catalogue lists what `mayImport` (which does parse)
 * says you may run, and the run path 404s — a menu of refusals.
 *
 * It still differs from {@link permissionGranted} in one way, and that is not
 * an oversight: this one has no developer-tier wildcard refusal. A caller that
 * needs it must ask `permissionGranted` — which is why the import service now
 * asks `mayImport` rather than reaching for this.
 */
export function anyGrantCovers(grants: Iterable<string>, wanted: string): boolean {
  for (const grant of grants) if (grantCovers(parseGrant(grant).permission, wanted)) return true;
  return false;
}

/** The suffix that widens a grant across organisations. */
export const ALL_ORGS_SUFFIX = "all_orgs";

export interface ParsedGrant {
  /** The permission, without its scope suffix. */
  permission: string;
  scope: Scope;
  orgScope: OrgScope;
}

/**
 * Split `resource.action:own` into its parts. Unsuffixed means `all` records
 * within the acting organisation.
 *
 * `:all_orgs` is the cross-organisation grant. It says nothing about record
 * ownership — a caller who may read every organisation's rows still reads all
 * of them, which is the only reading that makes sense: a suffix that widened
 * one axis and silently narrowed the other would be a trap.
 */
export function parseGrant(grant: string): ParsedGrant {
  const colon = grant.lastIndexOf(":");
  if (colon === -1) return { permission: grant, scope: "all", orgScope: "own_org" };
  const suffix = grant.slice(colon + 1);
  if (suffix === ALL_ORGS_SUFFIX) {
    return { permission: grant.slice(0, colon), scope: "all", orgScope: "all_orgs" };
  }
  if (suffix !== "own" && suffix !== "all") {
    return { permission: grant, scope: "all", orgScope: "own_org" };
  }
  return { permission: grant.slice(0, colon), scope: suffix, orgScope: "own_org" };
}

/**
 * Record-level scope (M33 T33.3a).
 *
 * A grant may carry a scope suffix: `content.blog_post.edit:own` means "…but
 * only the ones they wrote". Without a suffix a grant is unscoped, which is
 * what every grant meant before this existed — so nothing narrows by accident.
 *
 * ## The scope goes in the QUERY
 *
 * `whereFor` returns a Prisma `where` fragment, not a predicate to filter with.
 * Filtering after fetching passes a naive list test and leaks through three
 * doors the test does not look at: the pagination `total` counts rows the
 * caller may not see, `skip`/`take` slice the unfiltered set so a page arrives
 * short, and any aggregate sums them. #531 fixed exactly this shape for the
 * settings list — `deniedGroups` excludes in the query — and this is the same
 * rule for records.
 *
 * The owner column already existed: `Entry.authorId`. The breakdown assumed it
 * did not and asked for a new one, which would have left two columns meaning
 * the same thing — the second-source-of-truth problem this milestone keeps
 * removing. Scope reads the column that is already there.
 *
 * ## The null-owner rule
 *
 * A row with no owner belongs to NOBODY. An `:own` grant never reaches it, and
 * only an unscoped grant does. The alternative — treating unowned rows as
 * everyone's — would hand every `:own` holder the entire pre-migration
 * archive, which is the opposite of what the scope is for. Recorded in
 * `docs/authorization.md`; it is a security decision, not a default.
 */

export type Scope = "own" | "all";

/**
 * How wide a grant reaches ACROSS organisations (M33 T33.5b).
 *
 * A separate axis from {@link Scope}, not more values on it: "whose record is
 * this" and "which organisation is it in" are two different questions, and a
 * caller can be narrowed on one and not the other. Collapsing them into one
 * enum would make `own` ambiguous the moment a second organisation exists.
 *
 * `own_org` is the DEFAULT, and that is the whole security property: a grant
 * that says nothing about organisations reaches only the acting one. Widening
 * has to be written down, which is what `all_orgs` is.
 */
export type OrgScope = "own_org" | "all_orgs";

/**
 * The scope a ROLE may attach to a grant (#989).
 *
 * Two values, and `all` is deliberately not among them: {@link parseGrant}
 * resolves `:all` to the same `(all, own_org)` pair as no suffix at all, so
 * storing it would be a second representation of one state. Null is the middle
 * — unscoped, which is what every grant meant before this existed.
 *
 * `own` narrows the RECORD axis; `all_orgs` widens the ORGANISATION axis. They
 * are not two points on one line, which is why the union below cannot be a
 * `Math.max`.
 */
export type GrantScope = "own" | "all_orgs";

/**
 * The scope a user ends up with when two roles grant the same capability.
 *
 * 🔴 **Widest wins, and it has to be stated rather than derived.** The
 * capability resolver's own rule is that the effective set is the UNION of
 * every role's grants, and a union that silently intersected would be the one
 * bug in this file nobody would see: an operator adds a narrow role to help
 * somebody and takes away what their other role already gave them.
 *
 * The order is `own` < null < `all_orgs`, which reads oddly until you notice it
 * is one line only because `all_orgs` implies the wide record scope too —
 * `parseGrant` says so in as many words. So there is no pair whose widest is
 * ambiguous, and a third value would break that and is why there is not one.
 */
export function widestScope(
  a: GrantScope | null | undefined,
  b: GrantScope | null | undefined,
): GrantScope | null {
  if (a === "all_orgs" || b === "all_orgs") return "all_orgs";
  // Either one being unscoped beats the other being `own`.
  if (a === undefined || a === null || b === undefined || b === null) return null;
  return "own";
}

/** Attach a role's scope to an expanded permission. Unscoped stays bare. */
export function withScope(permission: string, scope: GrantScope | null | undefined): string {
  return scope ? `${permission}:${scope}` : permission;
}
