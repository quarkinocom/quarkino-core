/**
 * Rate limits, as a small set of named policies (#26, M49 T49.8).
 *
 * Limits had been added where somebody thought of them. The whole picture,
 * measured rather than guessed: **623 endpoints, every one keyed by IP, 31 with
 * a bespoke number, and no per-actor limiting anywhere.**
 *
 * Per-IP-only is the defect. It is simultaneously too strict and too loose: an
 * office behind one NAT shares a single bucket, so one colleague's bulk edit
 * throttles everybody; and one authenticated account can spend the whole
 * instance's quota from a handful of addresses. The tier a route lands in is
 * mostly a statement about **which key** it should count against, and only
 * secondarily about the number.
 *
 * ## The vocabulary
 *
 * Five tiers, derived from what the endpoint already declares — its auth class
 * and its method — and declared explicitly only where the derivation is wrong
 * (D49.4). A tiering scheme that needed 623 decisions would have been 623
 * opportunities to be wrong; this one needs a decision only for the endpoints
 * that spend something.
 *
 * The pattern — a few named policies applied to endpoints, rather than a number
 * per endpoint — is what ASP.NET Core's rate limiting middleware, Tyk and Azure
 * API Management all model, and it is what #26 AC6 asks for in as many words.
 *
 * ## What this milestone deliberately does NOT change
 *
 * **The numbers.** Four of the five tiers carry today's effective ceiling of
 * 100/minute, unchanged, and `authenticated-read` and `authenticated-write` are
 * equal to each other **on purpose**. Changing the key on 623 endpoints is
 * already the largest blast radius in this round; changing the numbers at the
 * same time would make any resulting incident impossible to attribute. The
 * split exists so the two CAN diverge later by editing one line here rather
 * than six hundred routes, and so the report can show which endpoints are
 * writes.
 *
 * `metered` is the exception, and being stricter is its entire purpose.
 *
 * ## Bespoke limits are kept where they are stricter
 *
 * 31 routes set their own `config.rateLimit`. Several — the OTP endpoints, the
 * data export — are deliberately far stricter than any tier, and a tier that
 * overwrote them would be a silent loosening of exactly the endpoints somebody
 * had already thought hardest about. So the effective limit is the **stricter**
 * of the two, compared as a rate rather than as a raw `max`, because
 * `5/10 minutes` and `10/minute` cannot be compared by their first number.
 */

/** What the limiter counts against. */
export type RateLimitKey =
  /** The remote address. The only honest key when nobody is authenticated. */
  | "ip"
  /**
   * The authenticated account, from a VERIFIED token — never from a header,
   * a query parameter or an unverified claim. #26 AC10: an unauthenticated
   * caller must not be able to consume somebody's bucket by naming them.
   */
  | "actor"
  /**
   * The service client, from a key that has ALREADY been proved (M81 T81.13).
   * The `/service` context authenticates in a hook of its own that runs before
   * the limiter's, so this is never read off a header: a caller naming a
   * client's prefix without its secret is refused before anything is counted.
   */
  | "client";

export interface RateLimitTier {
  readonly max: number;
  readonly timeWindow: string;
  readonly keyBy: RateLimitKey;
  /**
   * Whether this tier's `max` is the DEPLOYMENT ceiling (`RATE_LIMIT_MAX`)
   * rather than a policy number of its own.
   *
   * This exists because applying a tier writes an explicit `max` onto every
   * route, and an explicit per-route number silently overrides the global
   * ceiling — so without this flag, tiering 623 endpoints would quietly turn
   * `RATE_LIMIT_MAX` into dead configuration. A benchmark that raises it, and
   * the several suites that raise it to stay out of their own way, would all
   * have gone on setting a value nothing read.
   *
   * `metered` is the one tier that does NOT follow it. 30/hour is a statement
   * about money, and a benchmark raising a throughput knob must not also raise
   * how many refunds an hour an account may issue. `when-higher` keeps the
   * tier's own number unless the deployment's is above it.
   */
  readonly followsDeploymentCeiling: boolean | "when-higher";
  /** Why this tier exists and why its number is what it is. */
  readonly reason: string;
}

export const RATE_LIMIT_TIERS = {
  /**
   * Anything a caller can reach without signing in — the storefront, the OTP
   * request, the public content reads.
   *
   * Keyed by IP because there is no other key: nobody has identified
   * themselves. That is a weak key behind a NAT and it is the best available
   * one, which is precisely why the authenticated tiers exist.
   */
  "public-unauthenticated": {
    max: 100,
    timeWindow: "1 minute",
    keyBy: "ip",
    followsDeploymentCeiling: true,
    reason:
      "No identity to key against, so the address is all there is. 100/minute is today's ceiling, unchanged.",
  },

  /**
   * The files a page shows. One page asks for dozens at once, from the visitor's
   * browser, so the anonymous reads' 100 a minute refused the pictures of a
   * second page. Its own number, which a lower deployment ceiling does not cut:
   * that one is tuned for answers a database computes. A CDN in front must be trusted
   * (`TRUST_PROXY`), or all its visitors are one address here.
   */
  "public-file": {
    max: 1500,
    timeWindow: "1 minute",
    keyBy: "ip",
    followsDeploymentCeiling: "when-higher",
    reason: "A page's own pictures: dozens at once, and the same bytes for everybody.",
  },

  /**
   * A signed-in caller reading. Lists, searches, lookups by id — everything
   * #26 AC2 calls enumeration.
   *
   * The number is unchanged; the KEY is the fix. A shared office address no
   * longer throttles five colleagues into one bucket, and one account can no
   * longer hide inside a busy address.
   */
  "authenticated-read": {
    max: 100,
    timeWindow: "1 minute",
    keyBy: "actor",
    followsDeploymentCeiling: true,
    reason:
      "Enumeration is the risk and the actor is the right unit for it. Same number as today, keyed per account instead of per address.",
  },

  /**
   * A signed-in caller writing. Equal to the read tier today, and separate so
   * that it need not stay equal — and so the report can distinguish them.
   */
  "authenticated-write": {
    max: 100,
    timeWindow: "1 minute",
    keyBy: "actor",
    followsDeploymentCeiling: true,
    reason:
      "Deliberately equal to the read tier for now: this milestone changes keys, not numbers. Separate so a future tightening is one line here.",
  },

  /**
   * Every call spends money or somebody's quota: a payment, a refund, a
   * machine translation, an assist run, an export that reads a whole table, a
   * message that leaves the building.
   *
   * 30/hour, per actor, and strict on purpose. A loop that would cost £100 an
   * hour at the write tier costs a few pounds here, and no legitimate operator
   * issues thirty refunds an hour by hand. This is the one tier where the
   * number is the point rather than the key.
   */
  metered: {
    max: 30,
    timeWindow: "1 hour",
    keyBy: "actor",
    followsDeploymentCeiling: false,
    reason:
      "Each call spends money or a provider quota. Strict by design: the cost of being wrong here is a bill, not a slow page.",
  },

  /**
   * Provider callbacks.
   *
   * ⚠️ Keyed by ADDRESS, and this used to say `signature-source` — which would
   * have been a better key and was not the one implemented. The signature
   * cannot be verified before the body is parsed, and the limiter runs at
   * `onRequest` precisely so that it costs nothing; keying on it would mean
   * parsing every hostile body first. Declaring a control that does not exist
   * is worse than declaring a weaker one that does, so this says what actually
   * happens.
   *
   * Tolerable because a provider's addresses are stable and few, which is the
   * case where an address IS a reasonable identity. If that stops being true
   * the fix is a signature-keyed limiter at `preHandler` for the webhook
   * routes only, not a change to this line.
   *
   * The number stays generous: throttling a provider's retry is how an order
   * we were paid for goes unrecorded, which is worse than the abuse it would
   * prevent.
   */
  webhook: {
    max: 100,
    timeWindow: "1 minute",
    keyBy: "ip",
    followsDeploymentCeiling: true,
    reason:
      "A provider retries, and dropping a retry loses an event we were paid for. Keyed by address because the signature is not verifiable before the body is parsed.",
  },

  /**
   * An outside service calling with its own key (M81 T81.13, D81.11).
   *
   * Keyed by the CLIENT, so one partner's batch job does not slow another's,
   * and neither is counted with the people behind the address it happens to
   * call from. 300 a minute is the tier's number; an operator lowers or raises
   * it per client (`ServiceClient.ratePerMinute`), which is why this is the
   * one tier whose number is read per request.
   *
   * It does not follow the deployment ceiling: `RATE_LIMIT_MAX` is the number
   * for people, and a machine's budget is a statement an operator made about
   * that machine.
   */
  service: {
    max: 300,
    timeWindow: "1 minute",
    keyBy: "client",
    followsDeploymentCeiling: false,
    reason:
      "A machine calls faster than a person and is one known party. Keyed by the client its key proved; an operator sets a client's own number.",
  },
} as const satisfies Record<string, RateLimitTier>;

export type RateLimitTierName = keyof typeof RATE_LIMIT_TIERS;

export const TIER_NAMES = Object.keys(RATE_LIMIT_TIERS) as RateLimitTierName[];

/**
 * The endpoints that spend something, and what each one spends (#26 AC3).
 *
 * DECLARED rather than derived, because nothing in a route's shape says
 * "this one calls Stripe". A reason per line, so that removing an entry is
 * visibly a decision about money rather than a tidy-up — and
 * `rate-limit-policy.test.ts` fails on an entry naming an endpoint that no
 * longer exists, so the list cannot rot into a list of excuses.
 *
 * Keyed by the inventory's endpoint id: `METHOD /path`.
 */
export const METERED_ENDPOINTS: Readonly<Record<string, string>> = {
  // --- money leaves, or moves -------------------------------------------
  //
  // D49.6 — the three PUBLIC checkout endpoints are deliberately NOT here.
  // `POST /checkout/`, `POST /checkout/{orderId}/pay` and
  // `POST /checkout/pay-link` all spend, and metering them would key a guest —
  // who has no account — by address at 30/hour. Behind carrier-grade NAT that is
  // thousands of people in one bucket, and the failure is refusing a paying
  // customer at the checkout: the worst thing this system can do, silently to
  // the browser and invisibly to the operator.
  //
  // What is ACCEPTED: card testing on a public checkout is handled by the
  // payment provider's fraud controls and by the abuse gate, not by a rate
  // tier. A tier's job is to stop volume; it cannot tell a fraudulent
  // authorisation from a real one, so choosing it over the controls that can —
  // and paying for it in lost orders — is the wrong trade.
  //
  // They are not left on the ceiling either: 100/minute is 6,000 payment
  // attempts an hour from one address. The first two carry a bespoke 20/minute
  // per address, two orders of magnitude above the metered tier so a shared
  // address is not a problem and two below the ceiling so the door is not open.
  // `pay-link` keeps the 30/10-minutes its author already chose, against shared
  // addresses, for a token that is 256 bits and cannot be usefully guessed at
  // any rate.
  "POST /admin/orders/{id}/payments": "records a payment against an order, on an operator's word.",
  "POST /admin/orders/{id}/refund": "sends money back. The textbook internal-fraud path (M39).",
  "POST /admin/orders/{id}/payments/excess-refund":
    "sends back what an edit left above the total, as the refund does.",
  "POST /admin/orders/{id}/payment-links": "mints a provider payment link for a composed order.",
  "POST /admin/payments/transactions/{id}/confirm": "settles a transaction — money moves.",

  // --- a provider's metered quota ---------------------------------------
  "POST /admin/entries/{id}/translate":
    "machine translation, billed per character by the provider.",
  // T61.6: the estimate deliberately is NOT here — it calls no provider, and
  // metering it would push operators into starting without one.
  "POST /admin/i18n/bulk-translate/":
    "starts up to fifty machine translations in one act — the largest single spend one click can cause.",
  "POST /admin/assist/actions/{action}/run":
    "an assist run, billed per call by the model provider.",
  "POST /admin/assist/actions/{action}/accept": "applies an assist result, and may re-run it.",

  // --- a message leaves the building ------------------------------------
  "POST /auth/otp/request": "sends an email or an SMS on every call. Already the strictest route.",
  "POST /me/profile/email": "sends a verification message to an address the caller chose.",
  "POST /me/profile/phone/code": "sends an SMS to the account's own number.",
  "PATCH /admin/users/{id}/email": "sends a verification message on an operator's behalf.",

  // M51's notification surface. All three send a REAL message through a real
  // gateway to the acting operator; `POST /admin/notifications/channels/{id}/verify`
  // is deliberately absent because it tests the connection and sends nothing.
  "POST /admin/notifications/events/{key}/templates/{channelKind}/test-send":
    "sends one real message through the gateway, billed like any other.",
  "POST /admin/notifications/channels/{id}/test":
    "sends a real notification through the channel being tested.",
  "POST /admin/notifications/events/{key}/test":
    "sends a real notification through the event's whole routing — one message per configured step.",

  // --- a capability that outlives the request -----------------------------
  //
  // Two reasons, and the second is the one that generalises.
  //
  // The cost: issuance is the cheapest request in the system to make and one of
  // the most expensive to honour — the caller spends a round trip, the instance
  // spends storage it pays for every month afterwards. Denial-of-wallet is the
  // live risk rather than a theoretical one, and the owner's metered-provider
  // policy deliberately sets no hard spend ceiling, so a bounded and visible
  // metered surface is the only control there is.
  //
  // The shape: this endpoint sends nothing and spends nothing AT THE MOMENT of
  // the request. What it produces is a signed capability that works for the
  // next fifteen minutes from anywhere, without touching this server again.
  // Every other entry in this list is throttled because the call itself costs
  // money or emits a message; this one is throttled because of what the caller
  // is still holding after it returns. That is a third reason to meter, and it
  // is worth naming: an endpoint that mints something durable does not look
  // expensive from inside the request.
  //
  // This tier is the burst half. The sustained half is a daily quota counted
  // from the grant rows (`getUploadGrantQuota`), because 30 an hour sustained
  // is 720 objects a day from one account.
  "POST /admin/media/uploads":
    "mints a signed capability to write an object the instance then pays to store.",

  // --- a whole table's worth of work, and a file at the end --------------
  "POST /admin/exports/": "reads an entire table and writes a file somebody can download.",
  "POST /admin/reports/{key}/export": "the same, for a report.",
  "POST /me/data-export": "assembles everything held about one person (M42).",
  "GET /admin/users/export": "streams the user table.",
  "GET /admin/newsletter/subscribers/export": "streams the subscriber list.",
  "GET /admin/forms/{id}/submissions/export": "streams a form's submissions.",

  // --- a capability is minted -------------------------------------------
  // M62b T62.8. The only entry here that spends nothing and sends nothing: it
  // MINTS. One call produces an unforgeable token that opens a purchased file,
  // and the token outlives the request. The tier exists for calls whose output
  // is worth more than the call, and a download capability is exactly that —
  // whereas `GET /me/downloads` beside it reads rows the caller already owns
  // and is deliberately NOT here.
  "POST /me/downloads/{id}/link": "mints a fresh, unforgeable download token for a purchased file.",
  // #178. The same kind of mint: a signed link that opens a person's own private file.
  "POST /me/media/{id}/private-link":
    "mints a signed link that opens one of the caller's private files.",
};

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The tier an endpoint lands in, from what it already declares.
 *
 * `auth` is the inventory's classification — `public`, `user`, `admin` or
 * `machine` — so this stays a pure function of the spec and the declared list,
 * and the report can be generated without booting anything.
 *
 * The metered lookup goes through `meteredReasonFor`, which normalises the two
 * ways one endpoint can be spelled. Read its comment before adding an entry.
 */
export function meteredReasonFor(endpointId: string): string | undefined {
  // HEAD is the same work as GET with the body thrown away — the handler still
  // runs, so it still spends whatever GET spends — and the declared list is
  // keyed by the operation the document carries, which is the GET.
  const id = endpointId.startsWith("HEAD ") ? `GET ${endpointId.slice(5)}` : endpointId;
  const direct = METERED_ENDPOINTS[id];
  if (direct) return direct;
  // A plugin's root route is `/checkout` in Fastify and `/checkout/` in the
  // OpenAPI document, and this list is keyed by the document's spelling. Without
  // this, the lookup would miss precisely the endpoints registered at a prefix
  // root — `POST /checkout/` and `POST /admin/exports/`, two of the nineteen.
  // Found by counting the tiers in the generated spec, not by re-reading the
  // list: the list looked right, and five of its entries were not being applied.
  const alt = id.endsWith("/") ? id.slice(0, -1) : `${id}/`;
  return METERED_ENDPOINTS[alt];
}

/** The media proxy's reads, and not the signed link of a private file beside them. */
const PUBLIC_FILES = /^(GET|HEAD) \/media\/\{assetId\}/;

export function tierFor(
  endpointId: string,
  auth: string,
  method: string,
): { tier: RateLimitTierName; declared: boolean } {
  if (meteredReasonFor(endpointId)) return { tier: "metered", declared: true };
  if (auth === "machine") return { tier: "webhook", declared: false };
  if (auth === "service") return { tier: "service", declared: false };
  if (PUBLIC_FILES.test(endpointId)) return { tier: "public-file", declared: true };
  if (auth === "public") return { tier: "public-unauthenticated", declared: false };
  return {
    tier: WRITE_METHODS.has(method.toUpperCase()) ? "authenticated-write" : "authenticated-read",
    declared: false,
  };
}

/**
 * A limit as a rate, so two windows can be compared.
 *
 * `5 per 10 minutes` and `10 per minute`: the first number says the first is
 * stricter and it is not. Every comparison in this file goes through here, and
 * an unparseable window throws rather than defaulting — a silently mis-parsed
 * window would pick the wrong limit and look like a decision.
 */
export function perMinute(max: number, timeWindow: string): number {
  const match = /^(\d+)?\s*(second|minute|hour|day)s?$/.exec(timeWindow.trim());
  if (!match) throw new Error(`unrecognised rate-limit window: "${timeWindow}"`);
  const count = Number(match[1] ?? 1);
  const minutes = { second: 1 / 60, minute: 1, hour: 60, day: 1440 }[match[2]!]!;
  return max / (count * minutes);
}

/** The stricter of the two, compared as rates. Ties keep the bespoke one. */
export function stricter(
  tier: { max: number; timeWindow: string },
  bespoke: { max: number; timeWindow: string } | undefined,
): { max: number; timeWindow: string } {
  if (!bespoke) return tier;
  return perMinute(bespoke.max, bespoke.timeWindow) <= perMinute(tier.max, tier.timeWindow)
    ? bespoke
    : tier;
}

/**
 * The auth class of an endpoint: `public`, `user`, `admin`, `machine` or
 * `service` (a service client's key, M81 T81.13).
 *
 * One definition, used twice — by `tierFor` at boot, and by the endpoint
 * inventory when it derives the same column from the generated spec. It lives
 * here rather than in the generator because the plugin cannot import from
 * `scripts/`, and two copies of this would drift into a report that disagrees
 * with the limiter it describes.
 *
 * `secured` is "the operation declares a security requirement" — the same
 * question the spec answers with a non-empty `security` array and a route
 * answers with `schema.security`.
 */
export function authClassOf(secured: boolean, path: string): string {
  if (path.startsWith("/webhooks")) return "machine";
  if (path === "/service" || path.startsWith("/service/")) return "service";
  if (!secured) return "public";
  if (path.startsWith("/admin")) return "admin";
  return "user";
}

/** A limit as `@fastify/rate-limit` takes it. */
export interface EffectiveLimit {
  readonly max: number;
  readonly timeWindow: string;
}

/**
 * What a route is actually limited to: its tier, adjusted to the deployment
 * ceiling, then the stricter of that and anything the route declares itself.
 *
 * The order matters. Adjusting first and comparing second means a deployment
 * that LOWERS `RATE_LIMIT_MAX` below a bespoke number still wins, which is what
 * an operator turning the knob down is asking for; comparing first would have
 * pinned the route to a bespoke value the operator was trying to get under.
 */
export function effectiveLimit(
  tier: RateLimitTier,
  bespoke: EffectiveLimit | undefined,
  deploymentCeiling: number,
): EffectiveLimit {
  const max =
    tier.followsDeploymentCeiling === "when-higher"
      ? Math.max(tier.max, deploymentCeiling)
      : tier.followsDeploymentCeiling
        ? deploymentCeiling
        : tier.max;
  const applied: EffectiveLimit = { max, timeWindow: tier.timeWindow };
  return stricter(applied, bespoke);
}

/**
 * How many exports one operator may ask for, for the screen that shows it
 * (#222): the limit the route `POST /admin/exports/` runs with.
 */
export const EXPORT_REQUEST_LIMIT: EffectiveLimit = effectiveLimit(
  RATE_LIMIT_TIERS[tierFor("POST /admin/exports/", "admin", "POST").tier],
  undefined,
  // The tier does not follow the deployment's ceiling, so none is read.
  Number.POSITIVE_INFINITY,
);

/**
 * What is being done about an endpoint the rate-limit pass found unprotected
 * (#26 DoD, M49 T49.9).
 *
 * #26's definition of done is explicit: *a finding without a disposition is not
 * done*. So a gap may exist — some things genuinely cannot be fixed inside one
 * milestone — but it may not exist silently. Each entry names the issue that
 * carries the work and writes out the risk of leaving it, in the same file as
 * the rule, so the two cannot drift apart.
 *
 * **Empty, and that is the finding.** The pass over all 623 endpoints found no
 * unprotected endpoint: the tier is derived rather than declared, so an endpoint
 * cannot arrive without one, and the only routes not tiered are the ones running
 * a stricter limiter of their own. There was nothing to defer.
 *
 * `gen:inventory` FAILS on a gap with no entry here, and on an entry naming an
 * endpoint that no longer exists — an untended disposition list stops being a
 * record of decisions and becomes a list of excuses.
 */
export interface RateLimitDisposition {
  /** The issue carrying the work, as `#123`. */
  readonly issue: string;
  /** What is risked by leaving it as it is. Not "to be done later". */
  readonly risk: string;
}

export const RATE_LIMIT_DISPOSITIONS: Readonly<Record<string, RateLimitDisposition>> = {};
