import { isUniqueViolation } from "../../../database/unique-violation.js";
import { ConflictError } from "../../../utils/app-error.js";
import { defineEventHandler } from "../../events/define.js";
import {
  FORM_SUBMITTED,
  type FormSubmittedPayload,
} from "../../../modules/kernel/public/events.js";
import type {
  ReferencedSubmission,
  SubmittedAnswer,
} from "../../../modules/kernel/public/form-store.js";
import {
  findIntakeConversation,
  inIntakeTransaction,
  insertIntakeConversation,
  type IntakeConversationData,
} from "../../../repositories/helpdesk/intake.repository.js";
import { findFormSubmission } from "../../organization/instance-references.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import {
  appendMessageInTransaction,
  HELPDESK_MESSAGE_BODY_MAX,
  type AppendAuthor,
} from "../core/message.service.js";
import { noticeTicketOpened } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { openTicket } from "./ticket.service.js";

/**
 * Tickets opened from somewhere else (#182 C7, `ticketing-technical.md` §4):
 * a form's submission, and an order's "contact the seller".
 *
 * Each opens a conversation, its first public message (the requester's) and
 * its ticket in ONE transaction, through C3's append and C4's `openTicket`:
 * either all three land or none does, and the ticket takes its number only
 * with them. The source is the conversation's `(organization, channel,
 * externalThreadId)`, unique, so a source opens one ticket however often it is
 * delivered; the ticket carries it as `sourceType` / `sourceId`.
 *
 * The helpdesk reads no other module's code or tables for it: the form's
 * event is the kernel's (`kernel.form.submitted`) and the submission is read
 * through the kernel's form store; an order is resolved by the caller.
 */

/**
 * The organisation setting naming the forms whose submissions open a ticket:
 * form ids, one per line (or separated by commas or spaces). Empty: none.
 */
export const INTAKE_FORMS_SETTING = "helpdesk_intake_forms";

/** The longest subject a ticket takes (characters). */
const SUBJECT_MAX = 250;

/** The channel a form's conversation is opened on, and its ticket's source type. */
const FORM_CHANNEL = "form";
const FORM_SOURCE = "form_submission";
/** The requester's own portal: where an order's "contact the seller" is written. */
const PORTAL_CHANNEL = "portal";
const ORDER_SOURCE = "order";

export type IntakeResult =
  | { kind: "opened"; conversationId: string; ticketNumber: number }
  /** The source had already opened one: this is it. */
  | { kind: "existing"; conversationId: string; ticketNumber: number | null }
  /**
   * Nothing to open: the form is not switched on, its submission cannot be
   * read, or a guest gave only a phone, which no conversation can be with.
   */
  | {
      kind: "skipped";
      reason: "form_not_switched_on" | "submission_not_found" | "no_requester_contact";
    };

/** At most `max` characters, by code point, so a pair is never cut in half. */
function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/** The form ids the setting names. */
function formIdsOf(value: unknown): Set<string> {
  if (typeof value !== "string") return new Set();
  return new Set(value.split(/[\s,]+/).filter((id) => id !== ""));
}

/** Whether a submission to `formId` opens a ticket in its organisation. */
export async function formOpensTickets(formId: string, organizationId: string): Promise<boolean> {
  const value = await resolveSettingValue(INTAKE_FORMS_SETTING, organizationById(organizationId));
  return formIdsOf(value).has(formId);
}

function answerText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(", ");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

/**
 * The first message: the answers as the requester gave them, one per line,
 * under the labels the form asked them with. A submission with no answer worth
 * a line is the form's title, so the message is never empty; one longer than a
 * message takes is clipped, as nothing the submitter can do would change it.
 */
export function formMessageBody(submission: ReferencedSubmission): string {
  const lines = submission.answers
    .map((answer: SubmittedAnswer) => ({ label: answer.label, text: answerText(answer.value) }))
    .filter(({ text }) => text.trim() !== "")
    .map(({ label, text }) => `${label}: ${text}`);
  const body = lines.length > 0 ? lines.join("\n") : submission.formTitle;
  return clip(body.trim() === "" ? submission.formId : body, HELPDESK_MESSAGE_BODY_MAX);
}

interface Opening {
  conversation: IntakeConversationData;
  author: AppendAuthor;
  subject: string;
  body: string;
  source: { type: string; id: string };
  clientMessageId?: string;
}

/**
 * Open the conversation, its first message and its ticket, or find the one
 * this source already opened. A loser of a parallel opening loses at the
 * conversation's unique source key, rolls back (its ticket number with it),
 * and answers with the winner's.
 */
async function openFromSource(opening: Opening): Promise<IntakeResult> {
  const { organizationId, channel, externalThreadId } = opening.conversation;
  const existing = async (): Promise<IntakeResult | null> => {
    const found = await findIntakeConversation(organizationId, channel, externalThreadId);
    if (!found) return null;
    // Another requester's conversation is never handed back under a key the
    // caller chose (an order's `clientMessageId`): it is refused as taken, as
    // the append refuses another author's message id.
    if (found.requesterUserId !== opening.conversation.requesterUserId) {
      throw new ConflictError({ messageKey: "helpdesk.message_id_taken" });
    }
    return {
      kind: "existing",
      conversationId: found.id,
      ticketNumber: found.ticket?.number ?? null,
    };
  };
  const already = await existing();
  if (already) return already;

  let opened: Awaited<ReturnType<typeof openInOneTransaction>>;
  try {
    opened = await openInOneTransaction(opening);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const winner = await existing();
      if (winner) return winner;
    }
    throw error;
  }
  // After the commit, as every append publishes; a failed publish is the sweep's.
  await publishAndMark(opened.message);
  await noticeTicketOpened(opened.conversationId);
  return { kind: "opened", conversationId: opened.conversationId, ticketNumber: opened.number };
}

function openInOneTransaction(opening: Opening) {
  return inIntakeTransaction(async (tx) => {
    const conversation = await insertIntakeConversation(tx, opening.conversation);
    const { message } = await appendMessageInTransaction(tx, {
      conversationId: conversation.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: opening.author,
      body: opening.body,
      channel: opening.conversation.channel,
      ...(opening.clientMessageId ? { clientMessageId: opening.clientMessageId } : {}),
    });
    const ticket = await openTicket(tx, {
      conversationId: conversation.id,
      organizationId: opening.conversation.organizationId,
      subject: opening.subject,
      source: opening.source,
    });
    return { conversationId: conversation.id, message, number: ticket.number };
  });
}

/**
 * A form's submission becomes a ticket, when its organisation has switched the
 * form on (`helpdesk_intake_forms`).
 *
 * In the form's organisation, always: the event names it, and the submission
 * is read inside it. The requester is the submitter's account when they were
 * signed in; otherwise the address they gave, as a guest. A guest's
 * conversation has no account to reach it, and is found by its address.
 */
export async function ticketFromFormSubmission(
  payload: FormSubmittedPayload,
): Promise<IntakeResult> {
  const { submissionId, formId, organizationId } = payload;
  if (!(await formOpensTickets(formId, organizationId))) {
    return { kind: "skipped", reason: "form_not_switched_on" };
  }
  const submission = await findFormSubmission(submissionId, organizationId);
  if (!submission || submission.formId !== formId) {
    return { kind: "skipped", reason: "submission_not_found" };
  }
  const account = submission.userId;
  // A guest who gave only a phone has nothing a conversation can be with: the
  // helpdesk answers by account or by mail. The lead stays in the submissions
  // inbox, where the operator has the phone.
  if (!account && !submission.contactEmail) {
    return { kind: "skipped", reason: "no_requester_contact" };
  }
  return openFromSource({
    conversation: {
      organizationId: submission.organizationId,
      channel: FORM_CHANNEL,
      externalThreadId: submission.id,
      requesterUserId: account,
      requesterName: submission.contactName,
      requesterEmail: account ? null : submission.contactEmail,
      requesterPhone: submission.contactPhone,
      requesterLocale: submission.locale,
    },
    author: account ? { type: "REQUESTER", userId: account } : { type: "REQUESTER" },
    subject: clip(submission.formTitle.trim() || submission.formId, SUBJECT_MAX),
    body: formMessageBody(submission),
    source: { type: FORM_SOURCE, id: submission.id },
  });
}

export interface OrderContactInput {
  /**
   * The ORDER's organisation, which the caller has resolved through
   * commerce's public entry and checked is the requester's order. The
   * helpdesk does not depend on commerce, and reads no order.
   */
  organizationId: string;
  orderId: string;
  /** The signed-in requester: an order's buyer is an account. */
  requesterUserId: string;
  requesterName?: string | null;
  requesterLocale?: string | null;
  /** Up to 250 characters; the caller's schema has refused a longer one. */
  subject: string;
  /** Up to {@link HELPDESK_MESSAGE_BODY_MAX} characters, not empty; the caller's schema holds it. */
  body: string;
  /** The requester's UUID for this request: a retry with it opens nothing new. */
  clientMessageId: string;
}

/**
 * An order's "contact the seller" (#182 C7): a ticket in the order's
 * organisation, from its buyer, with the order as its source.
 *
 * An order may have several tickets, so the source is not what makes it
 * idempotent; the request's `clientMessageId` is, as the conversation's key on
 * the portal channel and as its first message's. The route that calls this is
 * the requester API's (C6, `POST /me/helpdesk/tickets` with `source:
 * {type:"order", id}`), and so is the check that the order is theirs.
 */
export function ticketFromOrderContact(input: OrderContactInput): Promise<IntakeResult> {
  return openFromSource({
    conversation: {
      organizationId: input.organizationId,
      channel: PORTAL_CHANNEL,
      externalThreadId: input.clientMessageId,
      requesterUserId: input.requesterUserId,
      requesterName: input.requesterName ?? null,
      requesterEmail: null,
      requesterPhone: null,
      requesterLocale: input.requesterLocale ?? null,
    },
    author: { type: "REQUESTER", userId: input.requesterUserId },
    subject: input.subject,
    body: input.body,
    source: { type: ORDER_SOURCE, id: input.orderId },
    clientMessageId: input.clientMessageId,
  });
}

/**
 * The handler of `kernel.form.submitted`: delivered after the submission
 * committed, by the worker, at least once. It cannot fail the submission,
 * which is already there; a throw is retried with backoff, alone, and the
 * source key makes a retry find what an earlier try opened.
 */
export const ticketFromFormHandler = defineEventHandler(FORM_SUBMITTED, {
  key: "helpdesk.ticketFromForm",
  description:
    "Opens a ticket from a form's submission, when the form's organisation has switched the form on (helpdesk_intake_forms).",
  handle: async (payload) => {
    await ticketFromFormSubmission(payload);
  },
});
