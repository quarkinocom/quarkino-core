import { isChannelKind, kindOfType } from "../channels/kinds.js";
import { RENDER_CONTRACTS } from "../render/contracts.js";
import {
  RECEIPT_SUPPORTS,
  type ChannelConfigField,
  type NotificationChannelProvider,
} from "./types.js";

/**
 * A channel provider, held to its contract before a channel can name it
 * (M81 T81.15).
 *
 * The kernel and every module contribute theirs the same way, through
 * `notificationChannelProviders`, and the composition runs this over each. So
 * a module adds a way of reaching a person without an edit to the kernel: a
 * gateway, a messenger's bot. What it cannot add is a KIND: the kinds stay the
 * kernel's list, because templates, consent, preferences and reports attach
 * to them.
 *
 * Every check here is a failure that would otherwise surface at SEND time, in
 * a worker, to somebody waiting for a message, which is the discipline the
 * order-workflow effect registry applies at save time (M41 T41.1b).
 */

/** A provider's type, as `SMS_TWILIO`: what a channel row stores to name it. */
const PROVIDER_TYPE = /^[A-Z][A-Z0-9_]{1,39}$/;

export function assertChannelProvider(provider: NotificationChannelProvider): void {
  if (typeof provider?.type !== "string" || !PROVIDER_TYPE.test(provider.type)) {
    throw new Error(
      `Notification provider "${String(provider?.type)}": its type is 2 to 40 of upper-case ` +
        "letters, digits and underscores, as SMS_TWILIO. A channel stores it to name its provider.",
    );
  }
  if (!isChannelKind(provider.kind)) {
    throw new Error(
      `Notification provider "${provider.type}" declares an unregistered channel kind ` +
        `"${String(provider.kind)}". Add it to CHANNEL_KINDS or fix the provider.`,
    );
  }
  // `events/define.ts` maps a shipped type to its kind through a static table,
  // because an event definition must not import a provider. This is the check
  // that keeps the two from drifting: a plugin whose declared kind disagrees
  // with the table fails by name at boot rather than routing templates to the
  // wrong group. A module's type is not in the table, and is not asked.
  const tabled = kindOfType(provider.type);
  if (tabled && tabled !== provider.kind) {
    throw new Error(
      `Notification provider "${provider.type}" declares kind "${provider.kind}", but ` +
        `KIND_FOR_TYPE in channels/kinds.ts says "${tabled}". Templates and consent attach to ` +
        "the kind, so a disagreement here sends the wrong copy.",
    );
  }
  if (!RENDER_CONTRACTS.includes(provider.renderContract)) {
    throw new Error(
      `Notification provider "${provider.type}" declares no valid render contract — the engine ` +
        "would have nothing to render to (T41.1c AC6).",
    );
  }
  if (typeof provider.send !== "function" || typeof provider.verify !== "function") {
    throw new Error(
      `Notification provider "${provider.type}" does not implement \`send\` and \`verify\`.`,
    );
  }
  if (!RECEIPT_SUPPORTS.includes(provider.receipts)) {
    throw new Error(
      `Notification provider "${provider.type}" declares receipt support ` +
        `"${String(provider.receipts)}", which is not one of ${RECEIPT_SUPPORTS.join(", ")}. ` +
        "Whether a transport reports delivery is declared, never inferred (M51 T51.4a): a " +
        "provider wrongly marked `webhook` leaves every message pending forever, which looks " +
        "exactly like an outage.",
    );
  }
  if (provider.receipts === "webhook" && typeof provider.parseReceipt !== "function") {
    throw new Error(
      `Notification provider "${provider.type}" declares receipts: "webhook" but has no ` +
        "`parseReceipt`. It would leave every message it sends pending forever, waiting for a " +
        "callback it cannot read (M51 T51.4b).",
    );
  }
  if (
    provider.receipts === "poll" &&
    (typeof provider.fetchReceipts !== "function" ||
      !Number.isInteger(provider.receiptPoll?.messagesPerRun) ||
      (provider.receiptPoll?.messagesPerRun ?? 0) < 1)
  ) {
    throw new Error(
      `Notification provider "${provider.type}" declares receipts: "poll" but has no ` +
        "`fetchReceipts`, or no `receiptPoll.messagesPerRun` of at least one. Every message it " +
        "sends would wait for a question nobody can ask (M80 T80.17).",
    );
  }
  // A chat is addressed by an outside identity (M81 T81.15), and which system's
  // is the channel's to say: a provider that cannot say it would be handed an
  // account id where the messenger expects its own id for the person.
  if (provider.kind === "chat" && typeof provider.addressedIdentity !== "function") {
    throw new Error(
      `Notification provider "${provider.type}" is of the chat kind but has no ` +
        "`addressedIdentity`. A chat is addressed by a person's subject at an identity provider, " +
        "and the channel's configuration names which.",
    );
  }
  if (provider.kind !== "chat" && provider.addressedIdentity !== undefined) {
    throw new Error(
      `Notification provider "${provider.type}" declares \`addressedIdentity\` and is of the ` +
        `${provider.kind} kind. Only a chat is addressed by an outside identity.`,
    );
  }
  // 🔒 M51 T51.6a / #350 AC5. A sender identity is displayed on an admin screen
  // and travels in a header; a credential does neither. Declaring one field as
  // both would either leak a credential onto a screen or put a from-name
  // through the secret box, and the second is the mistake the acceptance
  // criterion warns about — the config blob already holds secrets, so adding a
  // non-secret beside them invites boxing it "for consistency".
  for (const field of provider.configFields ?? []) {
    assertConfigFieldShape(
      `Notification provider "${provider.type}"`,
      field,
      provider.configFields ?? [],
    );
    if (field.identity && field.secret) {
      throw new Error(
        `Notification provider "${provider.type}" declares "${field.name}" as both a secret and ` +
          "part of the sender identity. An identity is shown to an operator and put in a header; " +
          "a credential is neither, and a field cannot be both (M51 T51.6a, #350 AC5).",
      );
    }
    // 🔒 #918 / W8.1. A credential cannot scope itself: `scopesSecret` means
    // "changing this invalidates the stored secret", and a secret that
    // invalidated itself on every edit would make the write-only mask
    // unusable — the operator would have to supply the password in order to
    // change the password, which is not the property being protected.
    // M81 review A2. No request may write a system-owned field, so a channel
    // that needed one to exist could never be created through the API.
    if (field.systemOwned && field.required) {
      throw new Error(
        `Notification provider "${provider.type}" declares "${field.name}" as both required and ` +
          "written by the system alone. An operator creates the channel and may not supply the " +
          "field, so it could never be created (M81 review A2).",
      );
    }
    if (field.secret && field.scopesSecret) {
      throw new Error(
        `Notification provider "${provider.type}" declares "${field.name}" as both a secret and ` +
          "a field the credential is scoped to. `scopesSecret` marks what the credential is only " +
          "valid AGAINST — a host, an account id — so a credential cannot be its own scope " +
          "(#918).",
      );
    }
  }
}

/**
 * The shape rules every declared config field follows (#135, #146): a range
 * belongs to a number, a choice to a non-secret string, a pattern to a string
 * with the words for its shape. Shared by the notification providers and the
 * carrier providers, whose settings are described to a form the same way.
 */
export function assertConfigFieldShape(
  owner: string,
  field: ChannelConfigField,
  /** Every field of the same config, for the one that names another. */
  siblings: readonly ChannelConfigField[],
): void {
  // #135: a range belongs to a number, a choice to a string, and a range that
  // admits nothing is a field no operator could ever fill in.
  if (
    (field.min !== undefined || field.max !== undefined) &&
    (field.type !== "number" || (field.min ?? -Infinity) > (field.max ?? Infinity))
  ) {
    throw new Error(
      `${owner} declares a range on "${field.name}" that is ` +
        "not a number field's, or whose minimum is above its maximum (#135).",
    );
  }
  if (
    field.options !== undefined &&
    (field.type !== "string" || field.options.length === 0 || field.secret)
  ) {
    throw new Error(
      `${owner} declares options on "${field.name}", which is ` +
        "not a non-secret string field, or lists none (#135).",
    );
  }
  if (field.pattern && (field.type !== "string" || field.secret || !field.patternMessageKey)) {
    throw new Error(
      `${owner} declares a pattern on "${field.name}" that is ` +
        "not on a non-secret string field, or names no `patternMessageKey` to say what shape " +
        "it asks for (#146).",
    );
  }
  if (field.patternMessageKey && !field.pattern) {
    throw new Error(
      `${owner} declares a patternMessageKey on ` + `"${field.name}" with no pattern (#146).`,
    );
  }
  if (field.default !== undefined && !defaultFits(field, field.default)) {
    throw new Error(
      `${owner} declares a default on "${field.name}" that a save would refuse, or that would ` +
        "publish a secret or a field the system writes (#222).",
    );
  }
  if (field.multiline && (field.type !== "string" || field.options)) {
    throw new Error(
      `${owner} declares "${field.name}" as multiline, which only free text is (#222).`,
    );
  }
  if (
    field.currencyKey !== undefined &&
    (field.type !== "number" ||
      !siblings.some((other) => other.name === field.currencyKey && other.type === "string"))
  ) {
    throw new Error(
      `${owner} declares a currency field on "${field.name}" that is not a number field's, or ` +
        "names no string field of the same config (#222).",
    );
  }
}

/** Whether a form that starts with this default could be saved as it stands. */
function defaultFits(field: ChannelConfigField, value: string | number | boolean): boolean {
  if (field.secret || field.systemOwned || typeof value !== field.type) return false;
  if (typeof value === "number") {
    return value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity);
  }
  if (typeof value !== "string") return true;
  return (field.options?.includes(value) ?? true) && (field.pattern?.test(value) ?? true);
}

/**
 * Declare a channel provider. The object is returned as it was given, not
 * frozen: a provider may keep a client or a token it has exchanged.
 */
export function defineChannelProvider<P extends NotificationChannelProvider>(provider: P): P {
  assertChannelProvider(provider);
  return provider;
}
