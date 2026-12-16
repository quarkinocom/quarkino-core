/**
 * The channel KIND, and why it is not the channel TYPE (M41 T41.1a, D41.2).
 *
 * Before this milestone there was one concept — `ChannelType.EMAIL_SMTP` — and
 * it was enough, because one transport had one provider. SMS breaks that: the
 * owner needs a domestic gateway and an international one at once, both
 * speaking SMS, each with its own credentials, its own error codes and its own
 * dialing-code reach. One of them cannot be a `config` key on the other.
 *
 * So there are two levels, and the split is the whole of D41.2:
 *
 * - The **TYPE** is a provider: `SMS_TWILIO`, `EMAIL_SMTP`. Credentials and
 *   delivery attach here. A second SMS gateway is a new type, never a
 *   discriminator buried inside a JSON blob — a discriminator the compiler
 *   cannot see is a type the registry cannot exhaustively check.
 * - The **KIND** is what the message IS: `sms`, `email`, `push`, `inbox`.
 *   Templates, render contracts, consent and quiet hours attach here, so a
 *   second SMS gateway inherits every kind-level rule without restating one.
 *
 * The kind is a string validated against this registry at every write point
 * (T41.1a AC2) rather than a database enum, because the set grows with plugins
 * and an unregistered kind must fail at SAVE with a named error — not at send,
 * in a worker, to a customer who is waiting.
 */

/**
 * Every channel kind this build knows. The order is the admin list's order.
 *
 * `chat` is a message in a conversation with a bot (M81 T81.15). The kinds stay
 * this list: a module adds a PROVIDER of a kind (`notificationChannelProviders`)
 * and never a kind, because every record below, and the preference, consent
 * and report code that reads them, is total over this list.
 */
export const CHANNEL_KINDS = ["email", "inbox", "sms", "push", "chat"] as const;

export type ChannelKind = (typeof CHANNEL_KINDS)[number];

const KIND_SET: ReadonlySet<string> = new Set(CHANNEL_KINDS);

export function isChannelKind(value: unknown): value is ChannelKind {
  return typeof value === "string" && KIND_SET.has(value);
}

/**
 * Which kind each provider type the KERNEL ships belongs to.
 *
 * A module's provider is not here and need not be (M81 T81.15): the table
 * exists for an event definition that names a shipped type where it means a
 * kind, which nothing written since M41 does.
 *
 * A static table rather than a lookup through the provider registry, and that
 * is deliberate: `events/define.ts` needs this mapping, and its whole design
 * rule is that a definition is "pure data (no service imports) so the registry
 * stays deterministic and free of import-order surprises". Importing the
 * provider registry from there would make loading an event definition load
 * nodemailer.
 *
 * The two are kept honest by {@link assertProviderKindsMatchTable}, which the
 * provider registry runs at boot: a plugin whose declared kind disagrees with
 * this table fails by name rather than drifting.
 */
const SHIPPED_KIND_FOR_TYPE = {
  EMAIL_SMTP: "email",
  SMS_TWILIO: "sms",
  SMS_IPPANEL: "sms",
  PUSH_FCM: "push",
  WEB_PUSH: "push",
  INBOX: "inbox",
} as const satisfies Record<string, ChannelKind>;

/** A provider type the kernel ships: the six the database enum named until M81 T81.15. */
export type ShippedChannelType = keyof typeof SHIPPED_KIND_FOR_TYPE;

export const KIND_FOR_TYPE: Readonly<Record<string, ChannelKind>> = SHIPPED_KIND_FOR_TYPE;

/** The kind a shipped provider type belongs to, or undefined for any other type. */
export function kindOfType(type: string): ChannelKind | undefined {
  return Object.hasOwn(KIND_FOR_TYPE, type) ? KIND_FOR_TYPE[type] : undefined;
}

/**
 * The kind existing rows migrate to.
 *
 * Every channel, route, template and delivery written before M41 was SMTP, so
 * the migration writes this one value and nothing about those rows changes.
 */
export const LEGACY_CHANNEL_KIND: ChannelKind = "email";

/**
 * Kinds that cost money per message.
 *
 * Read by the kill switch and the usage ledger (T41.1g): a metered kind is one
 * where a retry loop is a bill rather than a nuisance. Email through an
 * instance's own SMTP and a row in somebody's inbox are neither.
 */
export const METERED_CHANNEL_KINDS: ReadonlySet<ChannelKind> = new Set<ChannelKind>([
  "sms",
  "push",
]);

export function isMeteredKind(kind: ChannelKind): boolean {
  return METERED_CHANNEL_KINDS.has(kind);
}

/**
 * The address a kind delivers to (#1289): an email address, or a phone number.
 *
 * `notify()` read every recipient as an email address, so a phone number was
 * dropped before anything was written, and the one event sent by SMS, the
 * phone change's code, went to nobody. It also handed whatever it had to
 * whichever kind was routed: an email address to an SMS gateway. Each kind now
 * takes the shape it can deliver to, and a recipient of another shape is a
 * recorded skip naming the kind. `inbox` and `push` address an ACCOUNT
 * (`CHANNEL_ADDRESSING`), which the send finds by its email address.
 *
 * A `Record` over every kind, for `CHANNEL_ADDRESSING`'s reason.
 */
export const CHANNEL_ADDRESS: Readonly<Record<ChannelKind, "email" | "phone">> = {
  email: "email",
  inbox: "email",
  sms: "phone",
  push: "email",
  // A chat addresses an account, as the inbox does (M81 T81.15).
  chat: "email",
};

/**
 * The feature a kind needs switched on, or `null` for a kind that is part of
 * notifications, which are core (M72 T72.9).
 *
 * `sms_notifications` and `web_push_notifications` were declared, shown on the
 * panel, off by default, and read by nothing: a configured SMS gateway sent
 * whatever their switches said. With a kind's feature off, a send of that kind
 * is recorded SKIPPED with the reason, a channel of it cannot be created, and
 * a test send through one is refused, each through `kindStoppedBecause`.
 *
 * A `Record` over every kind, for `CHANNEL_ADDRESSING`'s reason: a kind cannot
 * be added without answering whether a switch stops it.
 */
export const CHANNEL_KIND_FEATURE: Readonly<Record<ChannelKind, string | null>> = {
  email: null,
  inbox: null,
  sms: "sms_notifications",
  push: "web_push_notifications",
  chat: "chat_notifications",
};

/**
 * What each kind ADDRESSES — a person, or a place to send to (M68 T68.4, #681).
 *
 * ## The defect this replaces
 *
 * `resolveGroupRecipients` decided it with a ternary, in two places:
 * `group.kind === "inbox" ? profile.id : address`. So `inbox` got a user id and
 * everything else got an email address — including `push`, whose provider looks
 * its devices up by `userId`. Every push send would have queried
 * `pushSubscription` with an email address, found nothing, and delivered to
 * nobody while recording a successful attempt. Silence, not an error.
 *
 * It is latent only because no shipped event declares `push`: 103 of 104 are
 * email and inbox. **The first milestone to declare it inherits a channel that
 * delivers to nobody**, which is why the answer is declared here rather than
 * left implied by a conditional that was right when there was one exception.
 *
 * ## Why `Record<ChannelKind, …>` and not a set
 *
 * A set of "kinds that address a user" answers a new kind by silently treating
 * it as the other sort. This makes omitting one a **compile** error, so a kind
 * cannot be added without answering the question. `channel-addressing.test.ts`
 * is the runtime half, for the case where somebody widens the type by hand.
 *
 * It lives beside the kind definition — the DoD asks for that specifically —
 * and `kinds.ts` is already the file the send path reads without pulling in a
 * provider.
 */
export const CHANNEL_ADDRESSING: Readonly<Record<ChannelKind, "user" | "address">> = {
  email: "address",
  sms: "address",
  inbox: "user",
  push: "user",
  // The account, and from it the person's subject at the identity provider the
  // CHANNEL names (M81 T81.15): two channels of the kind may name two systems,
  // so the subject is found per channel, where the message is sent.
  chat: "user",
};

/**
 * Does this kind address a person rather than a destination?
 *
 * The one question the send path asks. A kind that addresses a user needs an
 * ACCOUNT — no account is a recorded skip, not a send to nobody.
 */
export function addressesUser(kind: ChannelKind): boolean {
  return CHANNEL_ADDRESSING[kind] === "user";
}

/**
 * Which kinds can report that a message was OPENED or a link CLICKED
 * (M59 T59.6, #347).
 *
 * `Record<ChannelKind, …>` on `CHANNEL_ADDRESSING`'s precedent directly above,
 * and for its reason: a set of "kinds that report opens" answers a NEW kind by
 * silently treating it as the other sort, and the other sort here is the
 * dangerous one. A zero open rate on a channel that cannot report opens is not
 * a bad template — it is a number with no meaning, and it is the number
 * somebody retires a channel over. Making it a total record means the compiler
 * asks the question of whoever adds a kind.
 *
 * Only `email` is true, and it is true for a mechanical reason rather than a
 * vendor one: the open pixel and the link rewriting in `notify.ts` apply to an
 * HTML email body and to nothing else. An SMS has no body to rewrite, a push
 * notification is delivered by the operating system, and an inbox row is read
 * in this application, which would be a different measurement entirely.
 */
export const CHANNEL_REPORTS_ENGAGEMENT: Readonly<Record<ChannelKind, boolean>> = {
  email: true,
  sms: false,
  inbox: false,
  push: false,
  // A messenger shows a message inside itself: no pixel, and no link of ours
  // is rewritten into it.
  chat: false,
};
