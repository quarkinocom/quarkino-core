import type { ChatUpdate } from "./define.js";
import type { PaidNotice, PreCheckoutQuestion } from "./invoice.js";

/**
 * A messenger's update, read (M81 T81.16).
 *
 * Both messengers post the same object: `update_id` and at most one of
 * `message`, `edited_message`, `callback_query`, `pre_checkout_query` (Bale
 * has these four and no other; Telegram is asked for these four). Every field
 * is the sender's to choose: this reads what is there, by type, and trusts
 * none of it.
 */

export type StoredUpdateKind = ChatUpdate["kind"] | "pre_checkout";

export interface ReadUpdate {
  readonly updateId: bigint;
  /** The chat the update belongs to: what its order is kept in. */
  readonly chatId: string;
  readonly kind: StoredUpdateKind;
  /** Null where the update names nobody (a channel's post). */
  readonly from: ChatUpdate["from"] | null;
  readonly privateChat: boolean;
  readonly preCheckout?: PreCheckoutQuestion;
  readonly paid?: PaidNotice;
}

type Fields = Readonly<Record<string, unknown>>;
const object = (value: unknown): Fields | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : null;
const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const whole = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null;
/** An id, as text: a messenger's ids are whole numbers, and some arrive as text. */
const id = (value: unknown): string | null =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : typeof value === "string" && /^-?\w{1,64}$/.test(value)
      ? value
      : null;

function sender(user: Fields | null): ChatUpdate["from"] | null {
  const subject = id(user?.id);
  if (!user || !subject) return null;
  const name = [text(user.first_name), text(user.last_name)].filter(Boolean).join(" ");
  return {
    subject,
    displayName: name || text(user.username),
    locale: text(user.language_code),
  };
}

/** The update, or null where it is not one: no `update_id`, or not an object. */
export function readUpdate(raw: unknown): ReadUpdate | null {
  const update = object(raw);
  const sequence = whole(update?.update_id);
  if (!update || sequence === null || sequence < 0) return null;
  const updateId = BigInt(sequence);

  const question = object(update.pre_checkout_query);
  if (question) {
    const from = sender(object(question.from));
    const questionId = text(question.id);
    if (!from || !questionId) return null;
    return {
      updateId,
      chatId: from.subject,
      kind: "pre_checkout",
      from,
      privateChat: true,
      preCheckout: {
        id: questionId,
        payload: text(question.invoice_payload),
        totalAmount: whole(question.total_amount),
        currency: text(question.currency),
        locale: from.locale,
      },
    };
  }

  const pressed = object(update.callback_query);
  const message =
    object(update.message) ?? object(update.edited_message) ?? object(pressed?.message);
  const from = sender(object(pressed?.from) ?? object(message?.from));
  const chat = object(message?.chat);
  const chatId = id(chat?.id) ?? from?.subject;
  // Nobody and nowhere: nothing can be kept in order, and nobody can be answered.
  if (!chatId) return null;
  // A chat is the sender's own where its id IS the sender's, and nowhere else
  // (M81 review A2). Both messengers give a person's chat with a bot the
  // person's own id, so the comparison is the fact; `chat.type` is a label
  // beside it, and a label saying "private" over two different ids describes
  // no chat either messenger has. What reads this flag decides whose account
  // an update speaks for.
  const privateChat = from !== null && chatId === from.subject;
  const base = { updateId, chatId, from, privateChat };

  if (pressed) return { ...base, kind: "button" };
  if (!object(update.message)) return { ...base, kind: "other" };

  const paid = object(message?.successful_payment);
  if (paid) {
    return {
      ...base,
      kind: "payment",
      paid: {
        payload: text(paid.invoice_payload),
        totalAmount: whole(paid.total_amount),
        currency: text(paid.currency),
        chargeId: text(paid.telegram_payment_charge_id),
        providerChargeId: text(paid.provider_payment_charge_id),
      },
    };
  }
  if (object(message?.contact)) return { ...base, kind: "contact" };
  return { ...base, kind: "message" };
}

/**
 * The phone number of a contact the sender shared OF THEMSELVES, or null (M81
 * review A4).
 *
 * A `contact` message is a card, and a card can be anybody's: a person
 * forwards a friend's, or types one in. Both messengers put the card owner's
 * id in `contact.user_id` where the card is of one of their users, and only
 * where that id is the SENDER's did the messenger itself take the number from
 * the sender's account. That is the one case in which the number is the
 * messenger's word about the person writing, and the only one
 * `identityApi.attachVerifiedPhone` may be given: a handler that passed it a
 * forwarded card would hand its sender the account that signs in with the
 * card owner's number.
 *
 * The rule lived in `docs/chat-bots.md` and in each handler's memory. It is
 * here so that a handler has nothing to remember: it passes this function's
 * answer, or nothing.
 *
 * Null for anything else: not a contact; a card with no `user_id` (a contact
 * that is not a user of the messenger, or a client that left it out); a card
 * of somebody else; an update whose own sender, read again from `raw`, is not
 * `update.from` (an update assembled by hand); a card with no number. The
 * number is answered as the messenger wrote it; `attachVerifiedPhone`
 * normalises it.
 */
export function ownContactPhone(update: Pick<ChatUpdate, "kind" | "from" | "raw">): string | null {
  if (update.kind !== "contact") return null;
  const message = object(object(update.raw)?.message);
  const sentBy = id(object(message?.from)?.id);
  const contact = object(message?.contact);
  const owner = id(contact?.user_id);
  if (sentBy === null || owner === null) return null;
  if (sentBy !== update.from.subject || owner !== sentBy) return null;
  return text(contact?.phone_number);
}
