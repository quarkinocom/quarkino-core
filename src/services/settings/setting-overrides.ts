/**
 * Which settings an organisation may override (#153, M34).
 *
 * The owner chose an **opt-out** model (2026-08-26): a key is overridable unless
 * it is named here. That is the more flexible half of the trade and it carries a
 * real cost — a setting added next year is tenant-overridable by default, which
 * is a decision nobody will have made. So the cost is paid where it can be seen:
 * `test/unit/setting-overrides.test.ts` pins the overridable set, and a new key
 * turns up as a line in that diff rather than as silence. Adding it is then an
 * act, which is all the opt-in model was ever buying.
 *
 * ## What the overlay is FOR
 *
 * The instance has one storefront — the owner settled that when organisations
 * were scoped: "one shop whose organisations own CONTENT, not a marketplace".
 * So this is not multi-site branding. It is the BACK OFFICE and the messages it
 * sends: an operator acting inside a company sees that company's identity, and
 * that company's leads and ops notices reach that company's people. The public
 * `GET /settings` stays instance-wide, because there is one public site to
 * describe.
 *
 * ## What the instance keeps
 *
 * Three kinds of thing, and each denial says which:
 *
 *   - **install tier** — what the instance IS. A tenant that could rewrite it
 *     would be administering the installation.
 *   - **the shop's own rules** — VAT, reserve windows, payment providers,
 *     wallets. There is one shop and one merchant account; a per-tenant VAT rule
 *     is a different product.
 *   - **safety and uniqueness** — upload limits, anti-abuse thresholds,
 *     download token lifetimes, robots.txt, tracking-code prefixes. A control is
 *     not a preference, and a uniqueness prefix that varies per tenant is a
 *     collision waiting to be found.
 *
 * ## D62.1 — this table is the ONLY place a key is instance-only (#674, M62b)
 *
 * The owner's decision, 2026-09-04, is **option 2 of the three #674 sets out**:
 * every settings reader resolves through `resolveSettingValue`, and `commerce`
 * stays denied above with its #153 reason intact.
 *
 * The defect #674 reports is not the `commerce` denial — that is a recorded
 * decision with a written reason. It is that ten readers used to call
 * `findSetting` directly and so ignored the overlay **by accident**, which made
 * this file a claim rather than a mechanism: a key was instance-only either
 * because the table said so or because a reader had never heard of the table,
 * and nothing could tell the two apart. Since T62.1 there is exactly one
 * answer. Every reader in `src/services/settings/` resolves, whether or not the
 * keys it reads are overridable today, and
 * `test/unit/setting-reader-overlay.test.ts` derives the reader list from the
 * filesystem and fails naming any file that goes back to the repository.
 *
 * That is what makes the un-taken options cheaper rather than dearer. Option 3
 * — splitting `commerce` so a per-tenant close window is possible — is now a
 * change to the record below and nothing else; before T62.1 it would have been
 * a change to eleven readers as well. When a real tenant asks for one, **split
 * the group**: this file's own warning against carving a per-key exception into
 * a denied group is unchanged and is the reason the option is spelled that way.
 *
 * The reverse direction is what `setting-resolution.ts` checks on the way OUT.
 * Moving a key back to instance-only leaves every override already written for
 * it sitting in `organization_settings`, and a resolver that trusted the write
 * path would go on serving them. Re-classifying is a code change here, never a
 * data migration.
 */
import { KIND_LIMIT_KEYS } from "../notifications/limit-keys.js";

/**
 * Whole groups the instance keeps. Each entry states why, because a denial
 * without a reason is indistinguishable from an oversight.
 */
export const INSTANCE_ONLY_GROUPS: Readonly<Record<string, string>> = {
  clients:
    "which versions of an installed app are served, and the notice every client is handed (M80 " +
    "T80.12). The gate runs before a request has an organisation, on routes that never get one; " +
    "an app is a client of the instance, and a tenant that could raise its minimum would be " +
    "locking out every other tenant's users.",
  instance:
    "the install tier — what the instance is and who provisioned it. A tenant that could " +
    "rewrite it would be administering the installation.",
  locales:
    "language activation is an install-level act, already gated to the developer tier by " +
    "`setting-groups.ts`. Two sources of truth for who may change it is one too many.",
  commerce:
    "one shop, not a marketplace. VAT inclusivity, reserve windows and guest checkout are the " +
    "SHOP's rules, and a per-tenant answer to 'is the price VAT-inclusive' is a different " +
    "product from the one the owner scoped. This also catches `reports_timezone` and " +
    "`instance_calendar` (T62.2, superseding `reports_calendar`), which are arguably " +
    "presentation rather than rule — they stay with the group because the shop is what the " +
    "reports are OF, one instance cuts its months one way, and carving a per-key exception INTO " +
    "a denied group is the kind of subtlety this table exists to avoid.",
  payments: "the payment provider is the instance's merchant account, not a tenant's.",
  wallet: "money. Provisioning currencies per tenant would fragment one ledger into several.",
  frontend:
    "infrastructure — the revalidation webhook points at the one deployed storefront, and a " +
    "tenant-supplied URL would be an outbound request the instance makes on their say-so.",
  auth:
    "how people sign in — which identifiers and methods this instance accepts, the password " +
    "minimum, and the anti-automation thresholds. A tenant widening any of it would be widening " +
    "it for accounts the instance is answerable for, and the CAPTCHA secret lives in this group " +
    "(M34 T34.4a).",
  media:
    "the allowed MIME list and the size cap are upload SAFETY limits. A control is not a " +
    "preference, and a tenant who could widen them would be widening them for the instance's " +
    "own storage and scanner.",
  automation:
    "the assist providers are the instance's own metered accounts (M45): the spend alert, the " +
    "call limits and the breaker bound what the INSTANCE pays and what one vendor outage does to " +
    "every tenant at once. Read for the instance, never for an organisation (F-217).",
  search:
    "infrastructure — which engine answers the public search (M76 T76.6). One engine indexes " +
    "every storefront, and a tenant choosing another would be choosing where the instance sends " +
    "its readers' queries.",
};

/**
 * Individual keys the instance keeps, inside groups that are otherwise
 * overridable.
 */
/** The one sentence every sign-in setting below is denied for (#812). */
const SIGN_IN_IS_INSTANCE_WIDE =
  "signing in happens before an organisation is known — a person signs in to the instance and " +
  "chooses which tenant to act in afterwards, and an account may belong to two — so a " +
  "per-tenant answer has no request to apply to.";

export const INSTANCE_ONLY_KEYS: Readonly<Record<string, string>> = {
  /*
   * The `security` group is OVERRIDABLE, and these keys are not (#812).
   *
   * That split is the group's existing decision, not a new one:
   * `security_data_export_ttl_hours` was already denied inside it, and
   * `security_trusted_device_days` is asserted as served — a tenant may decide
   * how long a device it trusts stays trusted.
   *
   * What cannot be per-tenant is everything that governs SIGNING IN.
   * Authentication happens before an organisation is known: a person signs in
   * to the instance and chooses which tenant to act in afterwards, and an
   * account may belong to two. A per-tenant lockout threshold, PoW difficulty,
   * risk policy or step-up window therefore has no request to apply to — there
   * is no organisation in scope when the decision is made.
   *
   * Three more, for reasons of their own: `security_captcha_secret` is a
   * credential, and an overridable secret is #810's defect with a second copy;
   * the provider goes with its secret; and the WebAuthn relying-party id and
   * origin are properties of the DOMAIN, so a per-tenant answer would mint
   * credentials that do not verify.
   *
   * 🔴 Until #812 none of these was classified at all. The pinned set read one
   * seed file of three and could not see `prisma/seed/security.ts`, so sixteen
   * keys were overridable by omission — and the `auth` group's reason above
   * claimed to cover them ("the anti-automation thresholds, and the CAPTCHA
   * secret lives in this group"), which was wrong about where they live.
   */
  two_factor_policy: SIGN_IN_IS_INSTANCE_WIDE,
  two_factor_issuer: SIGN_IN_IS_INSTANCE_WIDE,
  security_max_failures: SIGN_IN_IS_INSTANCE_WIDE,
  security_lockout_minutes: SIGN_IN_IS_INSTANCE_WIDE,
  security_step_up_max_age_minutes: SIGN_IN_IS_INSTANCE_WIDE,
  security_step_up_phone_cooldown_hours: SIGN_IN_IS_INSTANCE_WIDE,
  sign_in_risk_admin: SIGN_IN_IS_INSTANCE_WIDE,
  sign_in_risk_customer: SIGN_IN_IS_INSTANCE_WIDE,
  security_pow_after_failures: SIGN_IN_IS_INSTANCE_WIDE,
  security_pow_difficulty: SIGN_IN_IS_INSTANCE_WIDE,
  security_captcha_provider:
    "the provider whose secret the instance holds; choosing it per tenant would name a provider " +
    "no credential answers for.",
  security_captcha_secret:
    "a credential. #810 is about a secret reaching a surface it should not, and an overridable " +
    "secret is the same defect with a second copy of the value.",
  security_webauthn_rp_id:
    "a property of the DOMAIN rather than of a tenant — a passkey is minted against the relying " +
    "party it will later be verified against, so a per-tenant answer mints credentials that do " +
    "not verify.",
  security_webauthn_origin: "the origin the relying party above is bound to; the same argument.",
  security_log_retention_days:
    "one security log, kept for one period. A tenant shortening it would be deciding how long " +
    "the INSTANCE keeps the record of what happened to accounts it is answerable for.",
  security_idempotency_retention_days:
    "one store of answered requests, keyed by the person and pruned on one clock. A person acts " +
    "in more than one organisation with the same account, and a key they repeat is remembered " +
    "for the same time wherever they sent it.",
  // `storefront_url` is NOT here, and was until #1106. It was denied because a
  // per-tenant address had nowhere to be served from: no public request carried
  // an organisation. One does now — `x-storefront-key` names a shop — so a
  // shop's canonical links, its search results and the QR code printed for its
  // short links carry its own address (`storefront-url.ts`).
  realtime_heartbeat_seconds:
    "one API process holds every tenant's connections behind one proxy, and the keep-alive is " +
    "set to that proxy's idle timeout (M81 T81.3).",
  realtime_recheck_seconds:
    "how long a deactivated account may go on receiving: a security control on the instance's " +
    "own connections.",
  realtime_max_connections_per_user:
    "a person is one account in every organisation, and their connections are counted in one " +
    "place: a ceiling that varied by tenant would be the highest any tenant chose (M81 T81.4).",
  realtime_max_connections_per_process:
    "what one API process can hold is a fact about the machine it runs on, not about a tenant.",
  realtime_max_topics_per_connection:
    "the shape of a connection is one contract for every client of the instance.",
  realtime_max_connection_minutes:
    "how long a connection outlives a look at its session: a security control on the " +
    "instance's own connections, as the recheck is.",
  robots_disallow:
    "robots.txt is one file served by one site. Per-tenant lines have nowhere to go.",
  robots_allow: "as above — one site, one robots.txt.",
  address_division_depth:
    "one address form and one address check for the instance's one storefront; a tenant asking for a different depth would be asking the same customers for a different address.",
  address_division_required:
    "as the depth: one address form and one check, and a tenant relaxing it would accept, for the same customers, the addresses the instance refuses.",
  term_path_pattern:
    "where the one storefront mounts a term page; the sitemap and search link to it, and both are instance-wide.",
  case_tracking_prefix:
    "tracking codes are unique across the instance. A prefix that varied per tenant is a " +
    "collision waiting to be found, and the code is a credential.",
  ugc_pow_bits: "the anti-automation cost. An abuse control, and one a tenant could lower to zero.",
  reviews_verified_purchase:
    "what the one storefront tells every shopper about a review's author. A per-tenant answer " +
    "would mark the same kind of review two ways on the same product grid.",
  reviews_rating_only:
    "a rating with no text is published without a moderator reading it, so it is an abuse " +
    "control, and the one review form the storefront renders asks the same thing everywhere.",
  impersonation_notify_customer:
    "whether a customer is told that support signed in as them. A disclosure decision about the " +
    "instance's own staff, and one a tenant lowering it would be lowering for accounts the " +
    "instance is answerable for (M34 T34.1d).",
  gated_download_ttl_hours: "the lifetime of a download CREDENTIAL — a security control.",
  security_data_export_ttl_hours:
    "how long a built data export stays collectable (#547). The stored object is one person's " +
    "entire account, so its lifetime is a security control on the instance's own storage — and " +
    "a tenant lengthening it would be lengthening it for accounts the instance is answerable for.",
  gated_download_bind_ip: "whether a download token is bound to an address — a security control.",
  media_scan_enabled:
    "whether uploaded files are scanned for malware before they are served (M60 T60.6). A " +
    "tenant switching it off would be switching it off for the instance's own storage and for " +
    "every visitor the instance is answerable for — and the record would then say SKIPPED for " +
    "files the instance believes were scanned.",
  media_scan_host: "where the scanner lives. Instance infrastructure, not a tenant preference.",
  media_scan_port:
    "the port that scanner answers on. Instance infrastructure, and a wrong one is an outage " +
    "for every tenant at once, not a preference one of them may hold.",
  upload_grant_sweep_grace_hours:
    "how long an abandoned upload's object survives before the only job in the system that " +
    "deletes bytes removes it (M60 T60.5). A tenant lowering it would be shortening the window " +
    "in which everybody else's in-flight uploads are safe, on the instance's own storage.",
  upload_grant_daily_limit_per_actor:
    "how many direct-upload grants one operator may be issued in a day (M60 T60.3). Issuance is " +
    "cheap for the caller and the storage bill is the instance's, so this is a spend control on " +
    "the instance's own money — and a tenant raising it would be raising it against that bill.",
  upload_grant_daily_limit_per_organization:
    "the same allowance for a whole tenant. A tenant able to set their own would be setting the " +
    "ceiling that exists to bound them.",
  content_version_keep:
    "how many versions the instance stores. A storage policy, not a preference.",
  consent_doc_version:
    "the consent document version is what a recorded consent points AT. Per-tenant versions " +
    "would make one recorded consent mean different things.",
  checkout_terms_document:
    "which document a checkout agrees to. Documents are the instance's own (they have no " +
    "organisation), so a tenant naming another would be naming a text it cannot publish.",
  visit_salt_rotation_days:
    "how long the anonymous read counter's key stays reproducible (M44 T44.1a). It is a privacy " +
    "control over ONE instance-wide salt, and a tenant lengthening it would be lengthening it " +
    "for every visitor to the site, not only to their pages.",
  visit_dedupe_window_minutes:
    "the bucket the same instance-wide salt deduplicates against. A per-tenant window would mean " +
    "one visitor counted differently on two pages of the same site, which makes the two numbers " +
    "incomparable — and lowering it is the cheapest way to inflate a count.",
  support_read_retention_days:
    "how long the record that an operator viewed somebody's data survives (M64 T64.3). A tenant " +
    "shortening it would be shortening the instance's own evidence of its operators' behaviour " +
    "— and support operators act ACROSS tenants, so one tenant's window would decide what " +
    "another tenant's customers can be shown about a visit to their account.",
  visit_retention_days:
    "how long a raw visit row lives. A data-retention decision about the instance's own storage, " +
    "and one a tenant lengthening it would be lengthening for readers the instance is " +
    "answerable for.",
  engagement_reactions_per_minute:
    "an abuse control on a public write surface (M44 T44.2b), and one a tenant could raise into " +
    "a vote-stuffing surface the instance would have to defend.",
  slug_transliteration:
    "the slug is the public site's URL shape and there is one public site (M61 T61.5). Switching " +
    "standards mid-life already leaves two vintages of slug — the accepted cost of D61.4 — and a " +
    "per-tenant standard would multiply that by tenant inside one URL namespace.",
  helpdesk_retention_days:
    "how long a closed helpdesk conversation is kept (#182, D-011 O4). The purge reads one window " +
    "for the instance; an organisation's answer would be shown and ignored. A window per " +
    "organisation is its own change, with a purge that reads it.",
  helpdesk_guest_link_days:
    "how long a guest's link to their helpdesk conversation opens it (#182 C6): a credential's " +
    "lifetime. A tenant lengthening it would be lengthening how long a forwarded or leaked link " +
    "reads somebody's conversation, which the instance answers for.",
  export_file_retention_days:
    "how long a generated export file stays on the instance's own storage — one person's rows, " +
    "or a whole table's. As `security_data_export_ttl_hours`, a security control on storage the " +
    "instance is answerable for (F-217).",
  not_found_max_paths:
    "how many broken addresses the one public site's collector keeps before it sweeps: one " +
    "table, one cap, and a tenant raising it would be growing storage the instance pays for " +
    "(F-217).",
  not_found_resurface_after_hits:
    "when a dismissed broken address comes back to the queue: the collector is one table for the " +
    "one public site, and the reader never asks an organisation (F-217).",
  redirect_allowed_hosts:
    "which outside hosts a redirect may send a visitor to. A tenant widening it would be widening " +
    "the instance's own open-redirect surface, and the reader never asks an organisation (F-217).",
  visit_aggregation_batch_days:
    "how many days one aggregation run folds: a job parameter of the one nightly job, not a " +
    "preference (F-217).",
  translation_review_required:
    "an editorial safety bar over the publish gate (M61 T61.7 AC 4). Per-tenant it would let one " +
    "tenant's off-switch publish unreviewed machine text while the instance believes review is " +
    "on — the gate either holds for the installation or it is not a gate.",

  ...Object.fromEntries(
    [
      "notifications_metered_kill_switch",
      "notifications_spend_alert_minor",
      "notifications_usage_currency",
      "notifications_rate_alert_sends",
      "notifications_rate_alert_window_minutes",
      "notifications_channel_rate_per_window",
      "notifications_channel_rate_window_seconds",
      "notifications_channel_max_attempts",
      ...KIND_LIMIT_KEYS,
      "notifications_breaker_threshold",
      "notifications_breaker_cooldown_seconds",
    ].map((key) => [
      key,
      "the instance's own metered channels (M41): what they cost, how fast they send and when a " +
        "vendor outage stops them are facts about the accounts the INSTANCE holds, and the " +
        "reader never asks an organisation (F-217).",
    ]),
  ),
  ...Object.fromEntries(
    [
      "notifications_quiet_hours_start",
      "notifications_quiet_hours_end",
      "notifications_quiet_hours_timezone",
      "notifications_reminder_cap_per_window",
      "notifications_reminder_cap_window_hours",
      "notifications_tracking_base_url",
    ].map((key) => [
      key,
      "read for the instance's one sender: reminders, their quiet hours and the address tracking " +
        "links are built on are not asked of an organisation, and a per-tenant answer would " +
        "have nothing to apply to (F-217).",
    ]),
  ),
};

/**
 * May an organisation override this setting?
 *
 * Takes the group as well as the key, because the group is where most of the
 * answer lives and a caller that had only the key would have to look the row up
 * twice.
 */
export function isOverridable(key: string, group: string): boolean {
  return !(group in INSTANCE_ONLY_GROUPS) && !(key in INSTANCE_ONLY_KEYS);
}

/** Why a key is the instance's alone, for an error message and for the panel. */
export function instanceOnlyReason(key: string, group: string): string | null {
  return INSTANCE_ONLY_KEYS[key] ?? INSTANCE_ONLY_GROUPS[group] ?? null;
}
