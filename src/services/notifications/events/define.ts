import { isSmsForm, type SmsForm } from "../render/contracts.js";
import {
  CHANNEL_KINDS,
  KIND_FOR_TYPE,
  isChannelKind,
  kindOfType,
  type ChannelKind,
  type ShippedChannelType,
} from "../channels/kinds.js";
import { isNotificationGroupKey, type NotificationGroupKey } from "./groups.js";
import { collectPlaceholders } from "../render/interpolate.js";

/**
 * Default copy for an event's message. Subject + body are plain strings with
 * `{{variable}}` placeholders drawn from the event's declared `variables`. The
 * body is sanitized HTML for email; the pure interpolation + sanitize + Layout
 * wrap live in T10.5. Non-email channels reuse the same placeholders over text.
 */
export interface NotificationTemplateDefault {
  subject: string;
  body: string;
}

/**
 * The language every event's built-in copy (`defaults`, `defaultsByKind`) is
 * written in. A translation is a stored template row with its own locale; the
 * copy in code is English, and the email shell says so (#1276).
 */
export const BUILT_IN_COPY_LOCALE = "en";

/**
 * A code-owned event definition — the single source of truth. Each domain
 * registers its own events in a co-located `*.events.ts`; `syncNotificationEvents`
 * mirrors them into `NotificationEvent` rows (+ default routing/templates) that
 * admins toggle. Definitions are pure data (no service imports) so the registry
 * stays deterministic and free of import-order surprises.
 */
export interface NotificationEventDefinition {
  /** Stable machine key, dotted + snake_case, e.g. "order.confirmation". */
  key: string;
  label: string;
  /**
   * A note for whoever works on the code. What an operator reads is the message
   * `<unit>_event.<key>.description` of the unit's catalogue: what sends the
   * event and who receives it (#212, `event-labels.ts`).
   */
  description?: string;
  /** Who this event is for. At least one must be true. */
  audience: { user?: boolean; admin?: boolean };

  /**
   * What this event is ABOUT, from the recipient's side (M51 T51.1a, #344).
   *
   * Required, with no default, for the same reason `transactional` has none: the
   * group decides whether a person may switch the event off and whether it needs
   * consent, so an event that inherited somebody else's group would inherit a
   * mandate nobody granted it. There are 101 events and the number only grows;
   * a group that is optional is a group half the registry does not have.
   *
   * The vocabulary is closed — see `groups.ts` for what belongs where.
   */
  group: NotificationGroupKey;
  /**
   * Channel KINDS this event may deliver on (M41 T41.1d).
   *
   * A kind — `email`, `sms`, `push`, `inbox` — and not a provider type, because
   * an event's SMS wording is the same whichever gateway carries it. A provider
   * TYPE is still accepted and normalised to its kind, so every definition
   * written before M41 keeps working unchanged.
   */
  channels: (ChannelKind | ShippedChannelType)[];
  /**
   * The form a text message of this event takes on a gateway that sends
   * approved patterns (M80 T80.10). Omitted: `either`. An event that carries a
   * code or a token declares `pattern`, so it is never sent as free text where
   * a pattern is what the gateway expects. An operator may change it.
   */
  smsForm?: SmsForm;
  /**
   * Kinds among {@link channels} whose route an install or an upgrade seeds
   * switched OFF. For a metered kind on an event that fires per order: an
   * instance that never chose to pay for a text per order does not start to
   * because it upgraded. The operator switches the route on.
   */
  routedOffByDefault?: ChannelKind[];
  /** Allowed placeholder names — drives template validation + the admin UI. */
  variables: string[];
  /** Seeded default copy (an admin edit overrides it; a re-sync won't). */
  defaults: NotificationTemplateDefault;

  /**
   * Per-KIND overrides of that copy (M41 T41.1d).
   *
   * An event's email and its inbox row are not the same words: the email opens
   * with a greeting and closes with a signature, and the inbox row is a line in
   * a list. One `defaults` shared across kinds would put an email's subject in
   * somebody's notification bell. Kinds not named here fall back to
   * {@link NotificationEventDefinition.defaults}.
   */
  defaultsByKind?: Partial<Record<ChannelKind, NotificationTemplateDefault>>;

  /**
   * Which context keys travel into an inbox row's `data` (M41 T41.3a AC5).
   *
   * Declared per event rather than inferred, because once ARBITRARY events
   * reach the inbox the provider's name-shaped guess is not enough: an event's
   * context is composed for a message BODY and may legitimately hold a
   * customer's name or an address line. An event that declares this gets
   * exactly these keys; one that does not falls back to the provider's
   * ids-and-flags allow-list, which is the safe default rather than the
   * precise one.
   */
  inboxData?: readonly string[];

  /**
   * Is this message the transaction telling somebody about itself? (M41 T41.4b)
   *
   * There is deliberately NO default. A transaction authorises telling the
   * person about THAT transaction and authorises nothing else, and the
   * distinction is legal rather than editorial — so every event states its
   * answer and a new one cannot inherit somebody else's.
   *
   * Neither default is safe, which is why there is none. `true` by default
   * means an unclassified event is treated as needing no consent — the
   * permissive direction — so a marketing message added without thought reaches
   * people who never agreed to receive it, silently and unlawfully. `false` by
   * default would quietly gate a receipt nobody expected to be gated. When
   * nobody has decided yet, the honest behaviour is to refuse to start.
   */
  transactional: boolean;

  /**
   * May this event address somebody with no account? (M41 T41.4a)
   *
   * Optional and false by default, which is the safe direction: an event that
   * has not thought about guests cannot be handed an arbitrary address. The
   * events that opt in are the ones a guest checkout produces — a confirmation,
   * a shipping update, an invoice — and for those the address is still read
   * server-side from the originating record and never from a request body.
   */
  guestCapable?: boolean;

  /**
   * The feature this event belongs to (M72 T72.9). While it is off, `notify()`
   * drops the event before a delivery is written and logs the drop with the
   * event's key. A function when the feature depends on what the event is
   * about: a UGC event is a review's or a comment's by its `kind`.
   *
   * Absent means the event is sent whatever the switches say, and that is the
   * answer for money, security and a contract already made: an order's refund,
   * a second factor used, a subscription renewed. A feature that is off stops
   * serving; it does not stop owing somebody the news of what already happened.
   */
  feature?: string | ((context: Readonly<Record<string, unknown>>) => string | undefined);
}

/** A definition after {@link defineNotificationEvent} has normalised it. */
export interface ResolvedNotificationEventDefinition extends Omit<
  NotificationEventDefinition,
  "channels"
> {
  /** Always kinds. A declared provider type has been mapped to its kind. */
  channels: ChannelKind[];
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const FEATURE_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Variables every event may use without declaring them (#121).
 *
 * `siteName` is the instance's own name, read from the `site_title` setting and
 * injected by `notify()` on every send. It is ambient because the alternative
 * is a white-label product whose default emails greet a customer with another
 * client's brand — which is exactly what they did before this.
 *
 * `greeting` is the opening line in the copy's language, by the recipient's
 * first name where the event carries one and neutral where it does not
 * (#214, `render/reader.ts`).
 */
export const AMBIENT_TEMPLATE_VARIABLES = ["siteName", "greeting"] as const;

/**
 * The per-recipient link a consent-gated message withdraws its consent with
 * (M41 T41.4b AC3, #1321): minted by `notify()` for each recipient, and shown
 * only where the copy renders it.
 */
export const UNSUBSCRIBE_VARIABLE = "unsubscribeUrl";

/**
 * Validates and returns a single event definition. Throwing here means a
 * developer mistake surfaces at module load (fail fast), never at send time.
 */
export function defineNotificationEvent(
  def: NotificationEventDefinition,
): ResolvedNotificationEventDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Notification event key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) {
    throw new Error(`Notification event "${def.key}" needs a label.`);
  }
  if (!def.audience.user && !def.audience.admin) {
    throw new Error(`Notification event "${def.key}" must target a user and/or admin audience.`);
  }
  if (
    def.feature !== undefined &&
    typeof def.feature !== "function" &&
    !FEATURE_KEY_PATTERN.test(String(def.feature))
  ) {
    throw new Error(
      `Notification event "${def.key}" belongs to the feature ${JSON.stringify(def.feature)}, ` +
        "which is not a feature key (one snake_case token), nor a function of the context.",
    );
  }
  // Checked as a VALUE and not only as a type: a definition can reach this
  // function from JSON, from a test fixture, or from a file the compiler was not
  // run over, and the group decides whether a person may switch the event off.
  // A missing one must fail here rather than default to something permissive.
  if (!def.group || !isNotificationGroupKey(def.group)) {
    throw new Error(
      `Notification event "${def.key}" must declare a \`group\` from the closed vocabulary in ` +
        `events/groups.ts, and "${String(def.group)}" is not one of them. The group decides ` +
        "whether a recipient may switch this event off (#341) and whether it may be digested " +
        "(#346), so there is no default: an event that inherited another's group would inherit " +
        "a mandate nobody granted it (M51 T51.1a).",
    );
  }
  if (def.smsForm !== undefined && !isSmsForm(def.smsForm)) {
    throw new Error(
      `Notification event "${def.key}" declares smsForm "${String(def.smsForm)}", which is not a form.`,
    );
  }
  if (def.channels.length === 0) {
    throw new Error(`Notification event "${def.key}" must declare at least one channel.`);
  }
  // A provider TYPE is accepted and mapped to its kind; anything the registry
  // does not know is refused here, at module load, rather than at send.
  const channels: ChannelKind[] = [];
  for (const declared of def.channels) {
    const kind = isChannelKind(declared) ? declared : kindOfType(declared);
    if (!kind) {
      throw new Error(
        `Notification event "${def.key}" declares channel "${declared}", which is neither a ` +
          "registered channel kind nor a registered provider type. " +
          // Read off the registry, never typed out, so a new kind or type is in the
          // message the day it is registered (#1463).
          `Channel kinds: ${CHANNEL_KINDS.join(", ")}. ` +
          `Provider types: ${Object.keys(KIND_FOR_TYPE).join(", ")}.`,
      );
    }
    if (!channels.includes(kind)) channels.push(kind);
  }
  for (const kind of def.routedOffByDefault ?? []) {
    if (!channels.includes(kind)) {
      throw new Error(
        `Notification event "${def.key}" seeds the ${kind} route off, and declares no ${kind} channel.`,
      );
    }
  }
  if (typeof def.transactional !== "boolean") {
    throw new Error(
      `Notification event "${def.key}" must declare \`transactional\`: true = the transaction ` +
        "telling somebody about itself, sent without consent and with no unsubscribe; false = " +
        "consent-gated, and every message carries a working unsubscribe. There is no default " +
        "because neither one is safe. `true` would let a marketing event added without thought " +
        "reach people who never agreed to hear from us, and `false` would silently gate a receipt. " +
        "The honest answer when nobody has decided is this failure (M41 T41.4b).",
    );
  }
  if (!def.defaults.subject.trim() || !def.defaults.body.trim()) {
    throw new Error(`Notification event "${def.key}" needs a default subject and body.`);
  }
  // The unsubscribe `transactional: false` promises is in the copy (#1321):
  // the link is minted per recipient, and a body that does not render it
  // sends the message without its opt-out, which is how both marketing
  // reminders went out before this check.
  if (!def.transactional) {
    const copies = [def.defaults, ...Object.values(def.defaultsByKind ?? {})];
    const rendersIt = copies.every((copy) =>
      collectPlaceholders(copy.body).includes(UNSUBSCRIBE_VARIABLE),
    );
    if (!def.variables.includes(UNSUBSCRIBE_VARIABLE) || !rendersIt) {
      throw new Error(
        `Notification event "${def.key}" is not transactional, so every message carries a ` +
          `working unsubscribe: declare \`${UNSUBSCRIBE_VARIABLE}\` among its variables and ` +
          `render {{${UNSUBSCRIBE_VARIABLE}}} in the body of each of its default copies.`,
      );
    }
  }
  const declared = new Set([...def.variables, ...AMBIENT_TEMPLATE_VARIABLES]);
  return { ...def, channels, variables: [...declared] };
}
