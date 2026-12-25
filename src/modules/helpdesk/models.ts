import { NO, purgeable, retained, scoped } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";

/**
 * The tables the `helpdesk` module owns (D-011 §4.9, #182 C1; the chat's, #183 D1), each classified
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
      // `lastPreview` is up to 140 characters of the last public message, which
      // may be what the person wrote (#182 C12); the next message rewrites it.
      columns: ["requesterName", "requesterPhone", "requesterLocale", "lastPreview"],
      // NOT NULL in effect: a CHECK wants a requester, so the address becomes
      // the account row's own non-routable tombstone rather than null.
      replace: { requesterEmail: "@tombstone" },
      note: "a guest's conversation names an address and no account; an account reaches it in its copy and its erasure only by an address it PROVED (#182 C12, F-089), the erasure step naming the account on it so this detach takes it. `assigneeId` and `createdById` name operators, who acted.",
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
      // A message's files are `Attachment` rows no cascade reaches (#182 C12):
      // the helpdesk's executor deletes exactly these rows with their files.
      // Imported when first run, so the registries' light half loads no storage.
      execute: async (cutoff) =>
        (await import("../../services/helpdesk/lifecycle/retention.js")).purgeClosedConversations(
          cutoff,
        ),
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
    // #182 C12 (D-011 §4.9): only what the absorbed account wrote as the
    // requester moves; a reply it wrote as an operator stays its own.
    merge: { step: "helpdesk.requester_messages" },
    mergeBecause:
      "one column names both a requester and an operator: what the absorbed account wrote as the requester moves with its conversations, and what it wrote as an operator stays, the act of the person who answered.",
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
      note:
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
  defineModel({
    model: "HelpdeskChatSession",
    // Its own `organization_id`, held to its conversation's by the two-column key.
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "HelpdeskConversation", through: "conversation" },
      // Its states and times, beside the conversation it belongs to.
      export: "summary",
      // The session stays, as the conversation does: its times are the
      // organisation's metrics. Where the person was browsing goes, and what
      // they wrote beside their rating (#183 D3); the verdict stays, as a metric.
      erase: "detach",
      columns: ["pageUrl", "ratingComment"],
      note: "`agentId` names the operator who served the chat, who acted; it stays, as the conversation's assignee does.",
    },
    merge: "stays",
    mergeBecause:
      "its one account column is the operator who served the chat, who acted; the requester is reached through the conversation, which moves.",
    retention: retained(
      "a live episode of a conversation. It has no lifetime of its own: it cascades with the " +
        "conversation, which is what retention ages.",
    ),
    exportSection: "support",
  }),
  defineModel({
    model: "HelpdeskWidget",
    scope: scoped(),
    personalData: {
      ...NO,
      because:
        "an organisation's configuration of its chat: a name, its appearance, the sites that embed it. The signing secret is a credential, sealed by the secret box, and names nobody.",
    },
    retention: retained(
      "an organisation's chat configuration, for as long as the organisation keeps it. A key is " +
        "revoked, never deleted, so a visitor it brought keeps its widget; it goes with the organisation.",
    ),
  }),
  defineModel({
    model: "HelpdeskVisitor",
    scope: scoped(),
    personalData: {
      holds: "personal",
      // An anonymous visitor names no account and is reached by none; once
      // linked by a sign-in it is the account's.
      link: { by: "column", via: "userId" },
      export: "full",
      // Detached and blanked rather than deleted: a conversation names its
      // visitor, and a conversation with nobody else on it would be left with
      // no requester at all, which the database refuses.
      erase: "detach",
      columns: [
        "externalId",
        "name",
        "email",
        "phone",
        "locale",
        "ipHash",
        "bucketHash",
        "userAgent",
      ],
      note: "the row stays as a nameless browser until retention takes it, 30 days after no conversation names it. Its token hash is a random value's and identifies nobody; the erasure step replaces it with another nobody holds and stamps `revokedAt`, so the browser that kept the token reads none of its threads again (#182 C12). A conversation held only through the visitor names no account until linking stamps it (D2).",
    },
    merge: "moves",
    retention: purgeable(
      "a browser that opened an organisation's chat. Kept while a conversation names it, so the " +
        "requester's thread keeps its requester, and 30 days after the last one went (by its own " +
        "retention or never having had one), so a returning browser finds its place. A null " +
        "`noConversationSince` is never before a cutoff. A visitor a standing ban names is kept " +
        "too, until the ban is lifted or expired 30 days ago (#183 D9).",
      { by: "age", days: 30 },
    ),
    exportSection: "supportVisitors",
    purge: {
      key: "helpdesk_visitors",
      model: "HelpdeskVisitor",
      column: "noConversationSince",
      description:
        "Widget visitors no conversation has named for 30 days. A visitor a conversation names has no `noConversationSince` and is never taken, nor is one a standing ban names (#183 D9).",
      // A ban "until lifted" must not lift itself: the visitor it names, and with
      // it the ban and its digests, stays while the ban has no expiry or expired
      // less than the window ago (so an operator still sees it, as the bans'
      // own retention promises). An erasure still takes both.
      spare: (cutoff) => ({
        bans: { some: { OR: [{ expiresAt: null }, { expiresAt: { gte: cutoff } }] } },
      }),
    },
  }),
  defineModel({
    model: "HelpdeskBan",
    // Its own `organization_id`, held to its visitor's by the two-column key.
    scope: scoped(),
    personalData: {
      holds: "personal",
      // A ban names a visitor, and through it whoever the visitor is.
      link: { by: "parent", via: "HelpdeskVisitor", through: "visitor" },
      export: "none",
      reason:
        "an organisation's decision about a visitor: keyed digests of an address and an operator's note. A copy would hand the person digests that name nothing they could read, and the operator's words are the organisation's record, not the person's.",
      // ticketing-technical §3: a ban holds a hashed identifier and goes with the person.
      erase: "delete",
      note: "no address is stored, only the keyed digests the visitor row holds (`ipHash`, `bucketHash`). An erasure deletes the ban, which lifts it: the erased visitor's token is revoked by the same erasure, so the browser behind it opens nothing either way.",
    },
    retention: purgeable(
      "a ban of a visitor. It refuses nothing after it expires, so it is kept only so an operator " +
        "can see it was there, and deleted 30 days after its expiry. A ban with no expiry stands " +
        "until it is lifted: the visitors' purge spares a visitor a standing ban names, so " +
        "retention never lifts it. It goes with its visitor by cascade only when the visitor is " +
        "erased, or purged after the ban was lifted or expired.",
      { by: "age", days: 30 },
    ),
    purge: {
      key: "helpdesk_bans",
      model: "HelpdeskBan",
      column: "expiresAt",
      description:
        "Helpdesk visitor bans expired more than 30 days ago. A ban refuses nothing after its expiry; one with no expiry is never taken here.",
      // A purged visitor takes its bans with it.
      cascadesFrom: [{ job: "helpdesk_visitors", relation: "visitor" }],
    },
  }),
  defineModel({
    model: "HelpdeskAgentProfile",
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      // What they are called to visitors and what they declared, per organisation.
      export: "summary",
      erase: "delete",
    },
    merge: "stays",
    mergeBecause:
      "an operator's place in an organisation's live chat stands on the membership that organisation gave, and travels with no merge, as the membership and the team do; one row per operator per organisation.",
    retention: retained(
      "an operator's live-chat settings in one organisation. Deleted by their erasure, and with " +
        "the account or the organisation.",
    ),
    exportSection: "supportAgentProfiles",
  }),
  defineModel({
    model: "HelpdeskGuestLink",
    // Its own `organization_id`, held to its conversation's by the two-column key.
    scope: scoped(),
    personalData: {
      holds: "personal",
      // A guest has an address and no account (#182 C6): an erasure for that
      // address reaches the link by it, and deletes it, which is what revokes it.
      link: { by: "email", via: "email" },
      export: "none",
      reason:
        "a credential for one conversation: an address and the digest of a token. The conversation it opens is the record of what the guest asked and was told; a copy of the link itself would hand a person a digest that opens nothing.",
      erase: "delete",
      note: "the token is never stored, only its SHA-256. A link to the account's address is deleted here; one sent to a proved address written differently (another case) is revoked by the erasure step after the commit (#182 C12).",
    },
    retention: purgeable(
      "a guest's credential for one conversation. It opens nothing after it expires, so it is kept " +
        "only so an operator can see a link was sent and when, and deleted 30 days after its expiry. " +
        "It goes with its conversation, by cascade.",
      { by: "age", days: 30 },
    ),
    purge: {
      key: "helpdesk_guest_links",
      model: "HelpdeskGuestLink",
      column: "expiresAt",
      description:
        "Helpdesk guest links expired more than 30 days ago. A link opens nothing after its expiry; the conversation it opened is aged by its own retention.",
      // A purged conversation takes its links with it.
      cascadesFrom: [{ job: "helpdesk_conversations", relation: "conversation" }],
    },
  }),
  defineModel({
    model: "HelpdeskDepartmentSettings",
    // Its own `organization_id`, held to its department's by the two-column key (#182 C8).
    scope: scoped(),
    personalData: NO,
    retention: retained(
      "how a department routes its helpdesk queue: configuration, not a record of anybody. It " +
        "goes with its department, by cascade.",
    ),
  }),
  defineModel({
    model: "HelpdeskCannedReply",
    // #182 C11 (`ticketing-technical.md` §2.10): per organisation, always.
    scope: scoped(),
    personalData: {
      holds: "personal",
      // A personal reply is its owner's; a shared one names nobody.
      link: { by: "column", via: "ownerUserId" },
      export: "none",
      reason:
        "an operator's working text for one organisation's helpdesk, kept by the organisation for its desk; it says nothing about the operator beyond that they wrote it.",
      // Their personal replies go with them; shared ones have no owner to reach.
      erase: "delete",
      note: "`createdById` names the operator who wrote a shared reply, who acted for the organisation; the helpdesk's erasure step sets it null (an erasure keeps the user row, so the key's SET NULL never fires).",
    },
    merge: "stays",
    mergeBecause:
      "a shortcut is unique per operator per organisation, so re-pointing the absorbed account's personal replies would collide with the survivor's own; they are a working tool, and stay with the account that wrote them.",
    retention: retained(
      "an organisation's canned replies: configuration of its desk, not a record of anybody. A " +
        "personal one goes with its owner's account, a team's with the team, all of them with the " +
        "organisation, by cascade.",
    ),
  }),
]);
