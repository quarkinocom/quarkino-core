import { NO, purgeable, retained, scoped } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";

/**
 * The tables the `helpdesk` module owns (D-011 §4.9, #182 C1), each classified
 * in every registry that governs data. The registries read these whether or
 * not the module is composed: the tables exist either way.
 */
export const HELPDESK_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "HelpdeskConversation",
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "requesterUserId" },
      export: "full",
      // The conversation is the organisation's record of what it was asked and
      // what it answered; the person stops being named in it.
      erase: "detach",
      columns: ["requesterName", "requesterPhone", "requesterLocale"],
      // NOT NULL in effect: a CHECK wants a requester, so the address becomes
      // the account row's own non-routable tombstone rather than null.
      replace: { requesterEmail: "@tombstone" },
      note: "a guest's conversation names an address and no account; it is not reached by an account's erasure. `assigneeId` and `createdById` name operators, who acted.",
    },
    merge: "moves",
    mergeColumns: ["requesterUserId"],
    retention: purgeable(
      "a requester's conversation with an organisation: what they asked, what they were told, and " +
        "the notes operators kept about it. Kept so a returning requester and the operator who " +
        "answers them have the history, and no longer than that is worth. Aged from when it last " +
        "closed, so an open conversation is never purged (a null `closedAt` is never before a " +
        "cutoff).",
      { by: "age", days: 730, settingKey: "helpdesk_retention_days", floorDays: 30 },
    ),
    exportSection: "support",
    purge: {
      key: "helpdesk_conversations",
      model: "HelpdeskConversation",
      column: "closedAt",
      description:
        "Helpdesk conversations closed longer ago than the retention window, with their messages, " +
        "read states and participants. An open conversation has no `closedAt` and is never taken.",
      settingKey: "helpdesk_retention_days",
    },
  }),
  defineModel({
    model: "HelpdeskMessage",
    scope: scoped("HelpdeskConversation"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "authorUserId" },
      // The public ones; an internal note is the organisation's working note
      // about the person, and is left out (D-011, maintainer's decision).
      export: "full",
      erase: "detach",
      columns: ["body", "bodyLanguage"],
      eraseOnly: {
        where: { authorType: "REQUESTER" },
        because:
          "a reply the person wrote as an AGENT is the organisation's answer to somebody else, and keeps its words; it stops naming them. What they wrote as the requester goes blank.",
      },
      note: "what the person wrote as the requester becomes empty and stops naming them; the row and both sequence numbers stay, so the thread keeps its shape. Internal notes are not exported.",
    },
    merge: "moves",
    mergeColumns: ["authorUserId"],
    retention: retained(
      "a message of a conversation. It has no lifetime of its own: it cascades with the " +
        "conversation, which is what retention ages.",
    ),
    exportSection: "support",
  }),
  defineModel({
    model: "HelpdeskReadState",
    scope: scoped("HelpdeskConversation"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "none",
      reason:
        "how far an operator has read a conversation: two counters that drive an unread badge. It says nothing about the person a copy of their data would be for.",
      erase: "delete",
    },
    merge: "stays",
    mergeBecause:
      "a reader's place is keyed by the account in `readerKey`; the survivor's own place is the one that counts, and the absorbed account's is left with it.",
    retention: retained(
      "a reader's place in a conversation. It cascades with the conversation, and with the " +
        "operator's account.",
    ),
  }),
  defineModel({
    model: "HelpdeskParticipant",
    scope: scoped("HelpdeskConversation"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "none",
      reason:
        "that an operator follows or was mentioned in a conversation: a working marker of the organisation's, which grants nothing.",
      erase: "delete",
    },
    merge: "stays",
    mergeBecause:
      "one row per operator per conversation, and an operator's working marker: the survivor follows what it follows already, and the absorbed account's markers stay with it.",
    retention: retained(
      "an operator's place among a conversation's followers. It cascades with the conversation.",
    ),
  }),
  defineModel({
    model: "HelpdeskTicket",
    scope: scoped(),
    // Reached through its conversation, which names the requester. The subject
    // line is usually what the requester wrote, so it is in their copy and goes
    // blank with what else they wrote; the number, status and times are the
    // organisation's record of the case and stay (#182 C4).
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "HelpdeskConversation", through: "conversation" },
      export: "full",
      erase: "detach",
      // NOT NULL: blanked rather than nulled, and the panel says it was removed.
      replace: { subject: "" },
      reason:
        "the ticket aspect of a person's conversation: its subject is usually their own words, so " +
        "it is exported with the conversation and blanked on erasure, as their messages are. The " +
        "number, status, priority and times are the organisation's record of the case and survive; " +
        "the conversation's own detach is what stops the ticket naming them.",
    },
    exportSection: "support",
    // No merge decision: it names no account, and the merge plan refuses a
    // decision on a model that names nobody. The conversation's `moves` carries
    // the requester.
    retention: retained(
      "the ticket aspect of a conversation. It has no lifetime of its own: it cascades with the " +
        "conversation, which is what retention ages.",
    ),
  }),
  defineModel({
    model: "HelpdeskCounter",
    scope: scoped(),
    personalData: NO,
    retention: retained(
      "an organisation's next ticket number. Deleting it would hand out numbers already given; it " +
        "goes only with its organisation, by cascade.",
    ),
  }),
]);
