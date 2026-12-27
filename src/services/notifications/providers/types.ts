import type { ChannelKind } from "../channels/kinds.js";
import type { ChannelMessage, RenderContract } from "../render/contracts.js";

export type { ChannelMessage } from "../render/contracts.js";

/**
 * The channel plugin contract (M41 T41.1b).
 *
 * Before this milestone a provider declared three things — its type, `send` and
 * `verify` — and owned "parsing and decrypting its own config" from untyped
 * JSON. That worked while there was one provider and it does not scale: every
 * new plugin re-implements secret handling, and the one that forgets leaks a
 * credential into an error message. The precedent's abstract driver declares
 * `configForm()` and `configDefaults()` as part of the contract, and it is
 * right to.
 *
 * So a plugin now declares its config schema with the secret fields MARKED, and
 * the admin service does the secret-boxing and the masking from that
 * declaration. A provider cannot forget a step it no longer performs.
 */

/** One field of a plugin's configuration, as the admin form and the guard see it. */
export interface ChannelConfigField {
  name: string;
  /** Message-catalog key for the label. Nothing user-facing is hardcoded. */
  labelKey: string;
  type: "string" | "number" | "boolean";
  required: boolean;
  /**
   * Secret-boxed at rest and never returned by any endpoint — the read serves
   * `has<Field>: boolean` instead. Declared here so it happens once, centrally,
   * rather than in each provider's memory.
   */
  secret?: boolean;
  /** Applied to a `string` field on save. A gateway id has a shape. */
  pattern?: RegExp;
  /**
   * The catalogue key of the sentence that says what shape `pattern` asks for
   * (#146). A panel shows it beside a value its own copy of the expression
   * refuses; required whenever `pattern` is declared, so no format is published
   * without the words for it.
   */
  patternMessageKey?: string;
  /**
   * The range of a `number` field, both ends inclusive (#135). Enforced on save
   * and published in the provider catalogue, so a form can bound its input from
   * what the server will accept rather than from a copy of it.
   */
  min?: number;
  max?: number;
  /** The values a `string` field may take, when it is a choice (#135). Enforced on save. */
  options?: readonly string[];
  /**
   * What a new form starts with (#222), and nothing a save applies: a required
   * field left out is still refused. On an optional field, declare what the
   * provider itself uses when the field is absent, from the same constant.
   * Never on a secret or on a field the system writes.
   */
  default?: string | number | boolean;
  /** A string of several lines, such as a PEM key: a text area, not one line (#222). */
  multiline?: boolean;
  /**
   * The field is an amount in the minor units of a currency, and this names the
   * field of the same config that holds its code (#222).
   */
  currencyKey?: string;
  /**
   * 🔒 Written by the SYSTEM and by nobody else (M81 review A2).
   *
   * A field the instance makes for itself (the secret it gave a messenger to
   * return with every update, and the address it told it to post to) and that
   * a request through the channel API may not set, replace or clear. The
   * write-only mask was not enough for a secret of this kind: an operator who
   * cannot READ it could still WRITE one they know, and then present it. For
   * a bot's webhook that is every update the bot could ever receive, forged,
   * from any sender the operator cares to name.
   *
   * The admin service refuses a request that would change the field
   * (`validation.system_owned`, by field, like every other config error) and
   * says nothing to one that repeats what is stored, or sends a secret's
   * empty "leave it alone": a form built from the masked read may send those
   * back. It is written through `writeSystemChannelConfig` only.
   *
   * When a field the credential is scoped to changes (`scopesSecret`), a
   * system-owned field is not asked for again, since nobody could supply it:
   * it is DROPPED, and the command that made it is run again against the new
   * destination.
   *
   * A system-owned field may not be `required`: no operator could then create
   * the channel. The registry refuses at module load.
   */
  systemOwned?: boolean;
  /**
   * 🔒 The credential is SCOPED to this field, so changing it invalidates the
   * stored one (#918, W8.1).
   *
   * A channel's secret is write-only through the API — stored secret-boxed, and
   * the read serves `has<Field>: true` — and the mask held. The EGRESS path did
   * not. Three correct properties composed into one defect: `host` is an
   * ordinary config field a PATCH may change; a PATCH that omits the secret
   * keeps the stored one, which is necessary or every edit would demand the
   * password; and `/verify` then opens an authenticated connection to whatever
   * `host` now says. So an operator who **cannot read** the SMTP password could
   * still make the instance send it to a server they control, in two requests,
   * and read the result of the attempt.
   *
   * A field marked here is one the credential only means anything against. When
   * it changes, the secret must be supplied again — the operator proves they
   * hold the credential they are about to point somewhere else.
   *
   * 🔴 **What this does NOT do:** it does not make the egress safe. A channel
   * with no stored secret can still be pointed at any host, and nothing here
   * constrains the destination. That is the other half, and it is an outbound
   * allowlist rather than a field declaration — OWASP's position is that the
   * destination is checked against an explicit allowlist, deny by default.
   * Filed as IDEA-8.1; saying so here is the difference between a bound and a
   * blind spot.
   *
   * A field may not be both `secret` and `scopesSecret`: a credential cannot
   * scope itself, and the registry refuses at module load rather than at send.
   */
  scopesSecret?: boolean;
  /**
   * Part of the SENDER IDENTITY, and therefore overridable per locale
   * (M51 T51.6a, #350).
   *
   * A shop sending in two languages sends from one identity, so half its
   * recipients get a sender name in a language they do not read. An identity
   * field may be given a different value per locale in `config.identities`,
   * and the send applies the recipient's before handing the config to the
   * provider.
   *
   * 🔒 **A secret field may never be an identity field**, and the registry
   * refuses at module load rather than at send. An identity is displayed on an
   * admin screen and travels in a header; a credential does neither. #350 AC5
   * is easy to get backwards precisely because the config blob already holds
   * secrets, and putting a from-name through the secret box "for consistency"
   * would make it unreadable for no gain.
   */
  identity?: boolean;
  /**
   * The pattern a per-locale OVERRIDE of this field must match, when it differs
   * from the base one.
   *
   * `fromNumber` is the case it exists for: the base value must be an E.164
   * number the gateway owns, while a per-locale override may also be an
   * alphanumeric sender id, which is a different shape with its own rules.
   */
  identityPattern?: RegExp;
}

/**
 * How a send failed, in the only vocabulary the traversal reads (T41.2b).
 *
 * The classification IS the feature. Fallback without it is how one malformed
 * number is offered to three gateways and billed three times, and how a stream
 * of bad addresses takes a healthy provider offline.
 */
export const CHANNEL_FAILURE_CLASSES = [
  /** The provider is fine, this attempt was not. Retry the SAME channel. */
  "retry_here",
  /** This provider cannot serve this message right now. Try the NEXT channel. */
  "retry_elsewhere",
  /** Nothing will fix it: a rejected recipient, content the gateway refuses. */
  "terminal",
] as const;
export type ChannelFailureClass = (typeof CHANNEL_FAILURE_CLASSES)[number];

/**
 * The default for a failure a plugin did not recognise.
 *
 * `retry_here` and not `retry_elsewhere`: an unknown error offered to every
 * configured gateway in turn is an unknown error billed by every configured
 * gateway in turn. Retrying where we are is the choice that cannot multiply a
 * cost we do not understand, and the attempt cap stops it (T41.1g).
 */
export const DEFAULT_FAILURE_CLASS: ChannelFailureClass = "retry_here";

/**
 * Only the outage classes open a breaker (T41.2c AC4).
 *
 * A terminal failure says something about the MESSAGE. Counting it toward a
 * provider's health is how a batch of invalid recipients takes a working
 * gateway out of service.
 */
export const OUTAGE_FAILURE_CLASSES: ReadonlySet<ChannelFailureClass> =
  new Set<ChannelFailureClass>(["retry_elsewhere"]);

/**
 * Whether a provider tells us what happened AFTER it accepted the message
 * (M51 T51.4a, #342 AC6).
 *
 * Declared, never inferred, and required rather than optional: a plugin that
 * forgot to answer would default to one of these, and both defaults are wrong.
 * `"none"` on a provider that does report receipts silently discards them;
 * `"webhook"` on one that does not leaves every message waiting forever for a
 * callback that is not coming — and the second is worse, because it looks like
 * an outage. Making it required means the compiler asks the question.
 */
export const RECEIPT_SUPPORTS = [
  /** Acceptance is all this transport can tell us. Nothing is pending. */
  "none",
  /** The vendor calls back asynchronously with a terminal delivery state. */
  "webhook",
  /**
   * The vendor reports delivery only when asked (M80 T80.17). The engine asks,
   * through {@link NotificationChannelProvider.fetchReceipts}, on a schedule
   * that backs off and ends at a horizon.
   */
  "poll",
] as const;
export type ReceiptSupport = (typeof RECEIPT_SUPPORTS)[number];

/**
 * What is known about a message after the transport accepted it (#342 AC1, AC3).
 *
 * `not_supported` and `undelivered` are different answers and keeping them
 * apart is the whole point of the feature: before this, a number disconnected
 * six months ago looked exactly like one that received the message, and a
 * channel that cannot report looked exactly like one that reported failure.
 */
export const RECEIPT_STATES = [
  /** This provider does not report. Terminal, and not a problem. */
  "not_supported",
  /** It reports, and has not yet. Waiting is not the same as failing. */
  "pending",
  "delivered",
  /** The provider said it did not arrive, and `receiptCode` says in its words. */
  "undelivered",
  /**
   * A polled gateway was asked until the horizon and never gave a final answer
   * (M80 T80.17). Terminal, and neither of the two above: nothing is retried,
   * because the message may well have arrived.
   */
  "unknown",
] as const;
export type ReceiptState = (typeof RECEIPT_STATES)[number];

/**
 * One delivery callback, in the only vocabulary the engine reads (M51 T51.4b).
 *
 * Translated from the vendor's own body by the plugin, because only the plugin
 * knows what Twilio calls a failure. The engine never branches on the provider.
 */
export interface ProviderReceipt {
  /**
   * The PROVIDER's own id for this callback — the idempotency key (#342 AC4).
   *
   * Theirs and not ours: a provider that retries a callback sends the same event
   * id twice, and deduplicating on anything we generate would count both.
   */
  eventId: string;
  /** Our `NotificationAttempt.id`, echoed back through the callback URL. */
  attemptId: string;
  state: Extract<ReceiptState, "delivered" | "undelivered">;
  /** The vendor's own reason CODE. Never its prose — see `NotificationAttempt.error`. */
  code?: string;
  /** When the PROVIDER says it happened, not when we heard. */
  at?: Date;
}

/** A provider failure carrying its class, and never the vendor's own words. */
export class ChannelSendError extends Error {
  /**
   * How long the vendor asked to be left alone, where it said (M81 T81.17): a
   * 429's `Retry-After`, a bot API's `retry_after`. Read for a `retry_here`
   * failure only: the worker puts the job back for that long before it tries
   * the same channel again. Bounded to an hour, so a vendor's mistake cannot
   * park a message for a week.
   */
  readonly retryAfterMs?: number;

  constructor(
    readonly failureClass: ChannelFailureClass,
    message: string,
    override readonly cause?: unknown,
    options: { retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "ChannelSendError";
    const wait = options.retryAfterMs;
    if (typeof wait === "number" && Number.isFinite(wait) && wait > 0) {
      this.retryAfterMs = Math.min(Math.ceil(wait), MAX_RETRY_AFTER_MS);
    }
  }
}

/** The longest a vendor's "come back later" is believed. */
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * What one message cost, when the transport charges for it.
 *
 * Reported by the plugin because only the plugin knows the vendor's unit — a
 * gateway bills per SEGMENT, not per message, and a 200-character body is two
 * of them. Recorded on the attempt (T41.1g), which is the usage ledger.
 */
export interface ChannelSendCost {
  units: number;
  unitKind: string;
  costMinor: number;
  currencyCode: string;
  /**
   * The gateway's own id for what it accepted (M80 T80.17).
   *
   * What a `poll` provider is later asked about. A send that returns none
   * cannot be asked about, and is recorded as `not_supported`, not as pending.
   */
  providerMessageId?: string;
}

/** What a channel's configuration says one billing unit costs. */
export interface ChannelUnitPrice {
  /** What the vendor bills in: `segments`, `messages`. */
  unitKind: string;
  costMinor: number;
  currencyCode: string;
}

/**
 * The price a gateway's configuration states by the two fields the SMS
 * providers share, `pricePerMessageMinor` and `currencyCode`, or null where
 * it states none. Neither field is a secret.
 */
export function statedUnitPrice(
  config: unknown,
  unitKind: string,
  defaultCurrency: string,
): ChannelUnitPrice | null {
  const stated = (config ?? {}) as { pricePerMessageMinor?: unknown; currencyCode?: unknown };
  const price = Number(stated.pricePerMessageMinor);
  if (!Number.isFinite(price) || price <= 0) return null;
  return {
    unitKind,
    costMinor: Math.floor(price),
    currencyCode:
      typeof stated.currencyCode === "string" && stated.currencyCode !== ""
        ? stated.currencyCode.toUpperCase()
        : defaultCurrency,
  };
}

/** One accepted message a `poll` provider is asked about. */
export interface ReceiptPollTarget {
  /** Our `NotificationAttempt.id`. */
  attemptId: string;
  /** What the provider's `send` returned for it. */
  providerMessageId: string;
}

/**
 * A final answer to a poll: a {@link ProviderReceipt}, and what the gateway
 * says the message really cost where it says so.
 *
 * `eventId` is made by the provider from its message id and the state, so the
 * same answer read twice is one receipt.
 */
export interface PolledReceipt extends ProviderReceipt {
  /** Replaces the estimate on the attempt, which is the usage ledger's row. */
  actual?: Pick<ChannelSendCost, "units" | "unitKind" | "costMinor">;
}

/** How much a `poll` provider may be asked in one run, per channel. */
export interface ReceiptPollLimits {
  /** Messages asked about per run. The gateway's rate, stated by its plugin. */
  messagesPerRun: number;
}

/** One message's outcome inside a batch send. */
export interface BatchSendOutcome {
  ok: boolean;
  error?: ChannelSendError;
  cost?: ChannelSendCost;
}

/**
 * That a provider ALSO sends approved patterns, beside the contract it renders
 * (M80 T80.10), and how its gateway takes a pattern's values.
 *
 * `named`: under the pattern's own placeholder names, so an operator binding a
 * pattern says which event variable feeds which name. `positional`: in order,
 * and the names an operator enters are labels for themselves. A gateway with
 * fixed parameter names is the named case.
 */
export interface PatternSupport {
  readonly params: "named" | "positional";
}

/** What a gateway says about one of its patterns, in the engine's words. */
export interface PatternDescription {
  /** Whether the gateway will send it now: approved, and not withdrawn. */
  usable: boolean;
  /** The gateway's own word for its state, for an operator to read. */
  status: string;
  /** The placeholders the approved text has, in its order. Empty when unknown. */
  params: string[];
}

/** Declared per-plugin limits; an operator setting overrides them (T41.1g). */
export interface ChannelLimits {
  /** Attempts before a message is recorded terminal on THIS channel. */
  maxAttempts: number;
  /** Sends per {@link ChannelLimits.windowSeconds} before further sends queue. */
  ratePerWindow: number;
  windowSeconds: number;
}

/**
 * A channel plugin.
 *
 * Contributing one is sufficient (`defineChannelProvider`, through the
 * `notificationChannelProviders` slot, M81 T81.15): the engine never branches
 * on the type. What it reads is `kind` (which template and consent rules
 * apply), `renderContract` (what shape to render), `configFields` (what to
 * store and what to hide) and `classify` (what a failure means).
 */
export interface NotificationChannelProvider {
  /**
   * What a channel row stores to name this provider, as `SMS_TWILIO`. Text
   * since M81 T81.15, so a module's provider is named like the kernel's; one
   * type has one owner across every composed unit.
   */
  readonly type: string;
  /**
   * The message that names the provider to an operator, of the catalogue of the
   * unit that contributes it (#210). Without one the panel shows the type.
   */
  readonly labelKey?: string;
  readonly kind: ChannelKind;
  /** The shape {@link send} accepts. Registration is refused without one. */
  readonly renderContract: RenderContract;
  readonly configFields: readonly ChannelConfigField[];
  /** Defaults an operator may override per channel via settings. */
  readonly limits: ChannelLimits;
  /**
   * Does this transport report delivery after accepting? (M51 T51.4a, #342 AC6)
   *
   * Required, so a new plugin cannot be silent about it — see
   * {@link RECEIPT_SUPPORTS} for why neither default is safe.
   */
  readonly receipts: ReceiptSupport;

  /**
   * Set by a provider that sends approved patterns as well as its
   * {@link renderContract} (M80 T80.10). Its `send` then accepts a `pattern`
   * message too. A provider whose contract IS `pattern` needs nothing here.
   */
  readonly patterns?: PatternSupport;

  /**
   * Ask the gateway about one of its patterns, where it can be asked.
   *
   * Optional. Used when an operator binds a pattern to an event, so a code that
   * is not approved, or whose placeholders are not the ones bound, is refused
   * at save and not discovered from a delivery log. Rejects with a
   * {@link ChannelSendError} when the gateway cannot be asked; the caller then
   * saves unchecked and says so.
   */
  describePattern?(config: unknown, patternRef: string): Promise<PatternDescription | null>;

  /**
   * Whether this channel has anywhere to send this recipient (M80, #1372).
   *
   * For a provider that addresses a person's DEVICES: one kind may have several
   * (a browser's push, a phone's), each reaching only its own. Where this
   * answers false the channel is passed over, with the reason recorded, and
   * the route's next channel is tried: no send is made, nothing is counted
   * against the channel, and a person with a phone and no browser is still
   * told. A provider without it is always asked to send.
   *
   * A chat provider needs none: the engine asks whether the person has an
   * identity at {@link addressedIdentity}, and passes the channel over the
   * same way where they have none (M81 T81.15).
   */
  reaches?(to: string): Promise<boolean>;

  /**
   * The identity provider whose subject a channel of this configuration
   * addresses (M81 T81.15): `telegram` for a bot of that messenger. Required
   * of a `chat` provider, and of no other. A function of the configuration,
   * because one provider may speak to several systems and a channel is one of
   * them. The engine finds the person's subject there and hands it to
   * {@link send} as the message's `to`; the provider reads no identity itself.
   */
  addressedIdentity?(config: unknown): string;

  /**
   * What one billing unit costs on this configuration, where it says (M81
   * T81.17). Read BEFORE a broadcast is sent, to tell the operator what an
   * audience of that size costs at least; `send` still reports what each
   * message did cost, and the usage ledger reads that. Optional: a provider
   * that does not know its price answers none, and the estimate says "not
   * priced", which is not zero. Reads no secret.
   */
  pricePerUnit?(config: unknown): ChannelUnitPrice | null;

  /** Deliver one message; rejects on failure (the worker owns the traversal). */
  send(config: unknown, message: ChannelMessage): Promise<ChannelSendCost | void>;

  /**
   * Deliver several in one call, when the vendor has an endpoint for it.
   *
   * Optional: a plugin without it is driven one message at a time and nothing
   * changes. The results array is positional and MUST be the same length as
   * `messages` — a batch that partially fails must not mark every row sent.
   */
  sendBatch?(config: unknown, messages: readonly ChannelMessage[]): Promise<BatchSendOutcome[]>;

  /** Prove the credentials without sending anything chargeable. */
  verify(config: unknown): Promise<void>;

  /**
   * Classify a failure this provider produced.
   *
   * Optional — {@link DEFAULT_FAILURE_CLASS} applies when a plugin does not
   * recognise its own error, which is the safe direction rather than a gap.
   */
  classify?(err: unknown): ChannelFailureClass;

  /**
   * Translate this vendor's delivery callback into a {@link ProviderReceipt}.
   *
   * Required when {@link NotificationChannelProvider.receipts} is `"webhook"`,
   * and the registry refuses the combination without it at boot — a provider
   * that declares it reports and cannot read its own callbacks would leave
   * every message pending forever, which is the failure `receipts` exists to
   * make impossible.
   *
   * Returns null for a payload it does not recognise. That is a 202 and a
   * logged no-op, never a 400: telling a provider its payload was malformed is
   * how a retry storm starts, and the provider cannot fix our parser anyway.
   */
  parseReceipt?(payload: unknown): ProviderReceipt | null;

  /**
   * Required when {@link receipts} is `"poll"`: how much may be asked per run.
   * The engine never asks about more messages than this on one channel.
   */
  readonly receiptPoll?: ReceiptPollLimits;

  /**
   * Ask the gateway what became of messages it accepted (M80 T80.17).
   *
   * Required when {@link receipts} is `"poll"`, and the registry refuses the
   * declaration without it. Returns the FINAL answers only: a message the
   * gateway has not finished with is left out, and is asked about again later.
   * Rejects when the gateway cannot be asked at all; nothing is then changed
   * and the next run asks again. An id the gateway does not know is left out,
   * not thrown, so one bad id does not hold up the rest.
   */
  fetchReceipts?(config: unknown, targets: readonly ReceiptPollTarget[]): Promise<PolledReceipt[]>;
}

/** The class of a failure, whoever raised it. */
export function classifyFailure(
  provider: Pick<NotificationChannelProvider, "classify">,
  err: unknown,
): ChannelFailureClass {
  if (err instanceof ChannelSendError) return err.failureClass;
  const classified = provider.classify?.(err);
  return classified ?? DEFAULT_FAILURE_CLASS;
}
