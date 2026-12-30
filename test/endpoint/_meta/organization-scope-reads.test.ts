import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  modelsNeedingColumn,
  scopingColumns,
  tableScope,
} from "../../../src/services/authz/scoped-tables.js";
import { functionBlocks, type Fn } from "./function-blocks.js";
import {
  basename,
  couldReadAModel,
  delegateOf,
  organizationAware,
  readsModel,
  readSource,
  readSourceWithoutComments,
  sourceFiles,
  withoutComments,
} from "./org-scope-predicates.js";
import { schemaModels } from "./parent-scope-links.js";
import { composeFirstParty } from "../../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A scoped model is not read without the organisation narrowing (M33 T33.5b AC5).
 *
 * The leakage matrix next door proves the fifteen models that exist today. It
 * says nothing about the sixteenth, and nothing about a repository function
 * added next week that queries an existing one — which is the shape the whole
 * milestone keeps having to defend against. T33.3c made the record-scope rule
 * mechanical for exactly this reason; this is the same rule one axis over.
 *
 * The rule: a function that READS a scoped model must either take the
 * organisation into account, or be listed below with the reason it does not.
 * Deliberately noisy to exempt, because an omission and a decision are
 * indistinguishable unless somebody writes the difference down.
 */

const FIXTURES = join(import.meta.dirname, "__fixtures__");

/**
 * Reads that are deliberately not narrowed by organisation, each with its reason.
 *
 * Keyed `file → function`, so a rename or a move re-opens the question rather
 * than silently carrying the exemption along.
 */
const DELIBERATELY_UNSCOPED: Record<string, string> = {
  // --- #222: a payment carries the organisation of what it pays for ----------
  "src/repositories/payments/payment-method.repository.ts → countTransactionsForMethod":
    "how many attempts a way to pay has behind it, in the whole instance (#222): the method is the instance's, its page is open only to whoever speaks for the instance, and the count is what stops it from being deleted.",
  "src/repositories/payments/payment-transaction.repository.ts → countPaymentAttemptsForOrder":
    "one order's attempts, counted to name the next one's idempotency key; the checkout has already decided that the caller may pay this order.",
  "src/repositories/payments/payment-transaction.repository.ts → countClosedOrderAttemptsByMethod":
    "one order's ended attempts by one method, for the key of the next; the checkout has already decided that the caller may pay this order.",
  "src/repositories/payments/payment-transaction.repository.ts → createPaymentTransaction":
    "the attempt already written under this idempotency key, which its caller made unique to the payer and the record. It answers the same start a second time.",
  "src/repositories/payments/payment-transaction.repository.ts → findPaymentTransactionById":
    "one payment by its id, before anybody's reach is known: the settlement reads whose it is from the row and compares it with the operator's (`transactionInReach`); the gateways and the re-check act as the system, and the payer's own routes compare the account.",
  "src/repositories/payments/payment-transaction.repository.ts → findPaymentTransactionByProviderRef":
    "one payment by the gateway's own reference, for a gateway's word about it. A gateway names no organisation and its account is the instance's.",
  "src/repositories/payments/payment-transaction.repository.ts → findPaymentTransactionByCharge":
    "whether a gateway's charge has already paid an attempt, anywhere: one charge pays once in the whole instance.",
  "src/repositories/payments/payment-transaction.repository.ts → claimPaymentTransaction":
    "the payer's own attempt, by its id, as their receipt is written on it. The caller has resolved it as theirs.",
  "src/repositories/payments/payment-transaction.repository.ts → findLatestPaymentTransactionFor":
    "the latest attempt for one record the caller has already resolved as the payer's own.",
  "src/repositories/payments/payment-transaction.repository.ts → listPaymentTransactionsFor":
    "the attempts for one order that `order-admin.service.ts` has read in the operator's organisation. A payment carries its order's organisation, so narrowing again would add nothing.",
  "src/repositories/payments/payment-transaction.repository.ts → findConfirmedIncomingWaysFor":
    "the ways a page of the customer's own orders was paid, for their refunds: the orders were read as that customer's, and a payment carries its order's organisation, so narrowing again would add nothing.",
  "src/repositories/payments/payment-transaction.repository.ts → findLatestPaymentTransactionsFor":
    "the latest attempts for a page of wallet deposits, which are the instance's and open only to whoever speaks for it.",
  "src/repositories/payments/payment-transaction.repository.ts → settlePaymentTransaction":
    "one payment by its id, inside the settlement that has already decided who may settle it.",
  "src/repositories/payments/payment-transaction.repository.ts → hasOpenPaymentTransactionFor":
    "whether one wallet deposit is still being paid by another attempt; it is asked inside the settlement.",
  "src/repositories/payments/payment-transaction.repository.ts → hasClaimedPaymentFor":
    "whether a receipt waits on one order, asked by the order's own workflow.",
  "src/repositories/payments/payment-transaction.repository.ts → hasOpenPaymentFor":
    "whether money may still arrive for one order, asked before a new checkout supersedes it.",
  "src/repositories/payments/payment-transaction.repository.ts → findPaymentTransactionOf":
    "one of a person's own payments, by their own id: theirs in whichever organisation took the money.",
  "src/repositories/payments/payment-transaction.repository.ts → listPaymentTransactionsOf":
    "a person's own payments, by their own id: theirs in whichever organisation took the money.",
  "src/repositories/payments/payment-transaction.repository.ts → listPaymentsToRecheck":
    "the sweep that asks the gateways about attempts with no answer. It acts as the system, over every organisation.",
  "src/services/order/money-by-hand.ts → moneyByHand":
    "what was taken and given back by hand on one order the caller has already read in the operator's organisation.",
  "src/services/order/money-by-hand.ts → heldByWhomNow":
    "the order a move or a return is being made on, read again by its id for what refunds have left of it since (#79). The caller found it in the operator's organisation, or is the customer's own cancel.",
  "src/services/order/money-by-hand.ts → ledgerOf":
    "one order's confirmed payments, summed by direction, of an order its caller holds already: an operator's read and an edit found it in the operator's organisation, a gateway's notice by the gateway's own reference. A payment carries its order's organisation, so narrowing again would add nothing.",
  "src/services/order/order-payment-settlement.service.ts → stateWhatWasReceived":
    "the order that was settled the line before, read again under its row lock to compare what it owes with what it holds (#79). A gateway's confirmation settles one too, and has no organisation to narrow by.",
  "src/services/order/order-payment-settlement.service.ts → squareUp":
    "the same order, read again under its row lock to say it is paid only where what was received covers what it costs now (#79). A gateway's confirmation reaches it too, and has no organisation to narrow by.",
  "src/services/order/order-balance.ts → applyToBalance":
    "the order a confirmed payment names, read under its row lock in the settlement's transaction (#79). The caller is a gateway's confirmation, or an operator whose reach the payable kind's review has asked.",
  "src/services/order/order-balance.ts → namesACharge":
    "the ledger's row for the reference this very order holds (#79): `providerRef` is unique, and only its status and provider are read.",
  "src/services/order/money-by-hand.ts → ownChargeIsUnrecorded":
    "whether the ledger has a row for the reference this very order holds (#79): `providerRef` is unique, and nothing of the row is answered.",
  "src/services/order/money-by-hand.ts → gatewayChargesOf":
    "one order's own confirmed payments at a gateway, by the order's id (#79). The caller holds the order already: a refund under its lock, a gateway's notice, or a read made in the operator's organisation.",
  "src/services/order/workflow/effects.ts → orderAsClaimed":
    "the order the invoice is issued for, read again in the transaction of the move that has just claimed it (#79). The move's handler resolved the order in the operator's organisation.",
  "src/services/order/workflow/effects.ts → assertNothingArrivedSince":
    "what was received for the order this transition is moving, read again in the move's own transaction (#79). Its handler resolved the order in the operator's organisation before the move ran.",
  "src/services/order/order-payment-record.service.ts → receivedCentsOf":
    "one order's confirmed payments, summed. The caller has read the order in the operator's organisation, or is the reconciliation, which acts as the system.",
  "src/services/order/order-payment-record.service.ts → recordOrderPayment":
    "the payment already recorded under this idempotency key. The order was read in the operator's organisation first, and a key that names another record is refused.",
  "src/services/payments/currency-uses.ts → paymentTransactionCurrencyUse.find":
    "whether any payment uses a currency the instance is about to change: a guard on a shared record counts every organisation's.",
  // --- #183 D2: a widget's page and its visitor, before any organisation is known ---
  "src/repositories/helpdesk/widget.repository.ts → findWidgetByKey":
    "a chat widget by its public key, from the page that embeds it (#183 D2): the key is the " +
    "only thing a visitor's browser holds, so the widget it names is what TELLS the organisation; " +
    "there is none to narrow by yet. The service refuses a revoked or switched-off widget and a " +
    "suspended organisation as one unknown key.",
  "src/repositories/helpdesk/visitor.repository.ts → findVisitorByTokenHash":
    "a visitor by the digest of the token its browser presents (#183 D2): the token is the " +
    "credential, and the service then refuses, as one 401, a visitor whose organisation or widget " +
    "is not the page's (`helpdesk-visitor-identity.test.ts` proves both on two organisations).",
  "src/repositories/helpdesk/widget-api.repository.ts → findWidgetPage":
    "#183 D3: one widget's row by its id, which `widgetForPage` resolved from the key a page holds " +
    "(the key is the credential, `findWidgetByKey`'s reason); the organisation is what the row says, " +
    "so a filter by organisation would be circular.",
  "src/repositories/helpdesk/widget-api.repository.ts → findVisitorEmail":
    "#183 D3: the address of the visitor whose token this request presented, by the id the token " +
    "resolved (`findVisitorByTokenHash`'s reason): the visitor is already proved to be the widget's, " +
    "and the widget the organisation's.",
  "src/repositories/helpdesk/visitor.repository.ts → findVisitorStanding":
    "the realtime layer asking whether a visitor principal still stands (#183 D2, K3): by the id " +
    "its own ticket carries, at spend and at each recheck, with no request and no acting " +
    "organisation; it answers a yes or a no, never a row to a reader.",
  // --- #183 D9: a site's signed token, and a ban an open connection is held to ---
  "src/repositories/helpdesk/chat.repository.ts → findSealedWidgetJwtSecret":
    "#183 D9: the signing secret of the widget `widgetForPage` resolved from the key a page holds " +
    "(`findWidgetByKey`'s reason), read to verify the site's token for that page: the " +
    "organisation is what the widget's row says, so a filter by organisation would be circular. " +
    "It answers the sealed envelope to the verifier only, never a select a reader sees.",
  "src/repositories/helpdesk/ban.repository.ts → visitorHasStandingBan":
    "the realtime layer asking whether a ban now names an open connection's visitor (#183 D9), " +
    "beside `findVisitorStanding` and for its reason: by the id the connection's own ticket " +
    "carries, at each recheck, with no request and no acting organisation. A ban names a visitor " +
    "only through `findOrganizationVisitorDigests`, in the visitor's own organisation, and the " +
    "answer is a yes or a no, never a row.",
  // --- #182 C6: a requester's own tickets, and a guest's link ----------------
  "src/repositories/helpdesk/requester.repository.ts → findTicketOfUser":
    "one of a person's own tickets, by their own id (#182 C6, D-011 §8.4): a requester's ticket " +
    "is theirs in whichever organisation held it, and there is no acting organisation on `/me`. " +
    "It reaches a conversation only where `requesterUserId` is the caller.",
  "src/repositories/helpdesk/requester.repository.ts → listTicketsOfUser":
    "a person's own tickets in every organisation, by their own id (#182 C6, D-011 §8.4); each " +
    "row says which organisation it is with. Returns only the caller's rows.",
  "src/repositories/helpdesk/requester.repository.ts → findGuestConversationForLink":
    "the guest's conversation a link is about to be issued for (#182 C6), by an id the caller " +
    "has already resolved: the conversation a guest just opened, or one an operator reached " +
    "through their own scope (C5b's re-send). It reads only a guest's, never an account's.",
  // --- #182 C11: the timed status sweeps -----------------------------------
  "src/repositories/helpdesk/auto-status.repository.ts → organizationsWithStatus":
    "the worker's sweep (#182 C11, auto-close and pending auto-solve) runs for no organisation: " +
    "it reads which organisations hold a ticket in one status, ids only, so that it reads each " +
    "one's own window and then its candidates through `whereForOrg` in that organisation.",
  "src/repositories/helpdesk/guest-link.repository.ts → findLiveGuestLink":
    "a guest link by the hash of its token (#182 C6). The token is the credential and names " +
    "its organisation and conversation; nothing narrows it before it is read, as a session " +
    "is read by its token.",
  "src/repositories/helpdesk/guest-link.repository.ts → findLiveGuestLinkById":
    "the helpdesk's file door asking again whether a guest link is still live (#182 C6), by the " +
    "id a signed file link carries; the door compares the link's organisation and conversation " +
    "with the file's message itself.",
  // --- #182 C12: the data lifecycle -----------------------------------------
  "src/repositories/helpdesk/lifecycle.repository.ts → openConversationsOfRequester":
    "an erased person's open conversations in every organisation, by their own id, inside the " +
    "erasure (#182 C12): a requester's conversations are theirs wherever they were held, and " +
    "an erasure has no acting organisation.",
  "src/repositories/helpdesk/lifecycle.repository.ts → liveSessionsOf":
    "the live sessions of one conversation the erasure has already resolved by the person's own " +
    "id (#182 C12); narrowing again would add nothing.",
  "src/repositories/helpdesk/lifecycle.repository.ts → visitorIdsOfUser":
    "the widget visitors linked to an erased account, in every organisation, by its own id " +
    "(#182 C12), as their copy reads them (`findVisitorsOfUser`).",
  "src/repositories/helpdesk/lifecycle.repository.ts → closedConversationIds":
    "the retention sweep over every organisation (#182 C12): one instance window " +
    "(`helpdesk_retention_days`), as the registry's own purge reads every row.",
  "src/repositories/helpdesk/lifecycle.repository.ts → helpdeskFilesOfOrganization":
    "the files of the organisation being deleted (#182 C12): narrowed by that organisation's " +
    "id in its own where, which is the delete's subject rather than an acting organisation.",
  "src/repositories/helpdesk/lifecycle.repository.ts → bytesSharedOutside":
    "whether ANY other asset, in whichever organisation, still holds the same bytes at the same " +
    "location (#182 C12): an organisation's delete must not remove a stored object another " +
    "organisation's asset points at, so it must look across organisations.",
  // --- #182: a person's copy of their data -----------------------------------
  "src/repositories/helpdesk/ticket.repository.ts → findTicket":
    "a conversation's ticket, keyed by the conversation (#182 C4). Its callers have resolved the " +
    "conversation already, through the operator's scope (`findVisibleConversation`), the " +
    "requester's own id, or a sweep over every organisation; narrowing again would add nothing.",
  "src/repositories/helpdesk/chat.repository.ts → findVisitorsOfUser":
    "the widget visitors linked to a person's account, in every organisation, for their own copy " +
    "of their data (`supportVisitors`). Read by their own id, for the person, as their conversations are.",
  "src/repositories/helpdesk/chat.repository.ts → findAgentProfilesOfUser":
    "an operator's live-chat profile in each organisation they answer chats for, for their own copy " +
    "of their data (`supportAgentProfiles`). Read by their own id and returns only their rows.",
  "src/repositories/helpdesk/conversation.repository.ts → findConversationsOfRequester":
    "the conversations a person opened, in every organisation, for their own copy of their data " +
    "(`support`). It answers the person, not an operator: a person's conversations are theirs in " +
    "whichever organisation held them, and it is read by their own id and returns only their rows.",
  // --- #182 C2: an operator's conversation, through the visibility predicate --
  "src/repositories/helpdesk/conversation.repository.ts → findVisibleConversation":
    "narrowed, though the scan cannot see it: the `where` is `conversationWhere(scope)` from " +
    "`services/helpdesk/core/visibility.ts`, whose first clause is `whereForOrg` over the " +
    "operator's scope and wraps every other branch, the assignee's included. " +
    "`helpdesk-visibility.test.ts` proves it on two organisations, and fails when that clause is dropped.",
  // --- #182 C5a: the operator desk's reads, through the same predicate -------
  "src/repositories/helpdesk/desk.repository.ts → readConversationPage":
    "narrowed, though the scan cannot see it: the `where` ANDs `conversationWhere(scope)`, whose " +
    "first clause is `whereForOrg`, into the list and its count. The desk's list test plants " +
    "another organisation's row and fails when the clause is dropped.",
  // --- #182 C13: the back office's search over the helpdesk, through the same predicate ---
  "src/repositories/helpdesk/search.repository.ts → searchVisibleConversations":
    "narrowed, though the scan cannot see it: `conversationWhere(scope)` is the first term of its " +
    "`AND`, so the search box never finds, nor counts, a conversation of another organisation " +
    "(admin-search S3 and M1, and the derived-surfaces matrix, fail when it is dropped).",
  "src/repositories/helpdesk/desk.repository.ts → findVisibleFollowUps":
    "narrowed the same way: both reads take the ticket through `conversationWhere(scope)`, so a " +
    "follow-up in another organisation, or with another team, is not named (#340).",
  "src/repositories/helpdesk/desk.repository.ts → countOtherConversationsOf":
    "narrowed the same way: `conversationWhere(scope)` is the first term of its `AND`, so the " +
    "requester panel never counts a conversation of another organisation (conversation-get S5).",
  "src/repositories/helpdesk/desk.repository.ts → readConversationParts":
    "a conversation's ticket, open session and the caller's read state, keyed by a conversation " +
    "the caller has already resolved through `findVisibleConversation`; " +
    "`helpdesk-visible-loads.test.ts` fails on a handler that reaches it any other way.",
  // --- #182 C5b: the operator desk's writes, on a conversation already resolved
  "src/repositories/helpdesk/desk-write.repository.ts → findDeskTicket":
    "a conversation's ticket, keyed by a conversation the caller has already resolved through " +
    "`findVisibleConversation` (or just opened in the acting organisation); " +
    "`helpdesk-visible-loads.test.ts` fails on a handler that reaches a conversation any other way.",
  "src/repositories/helpdesk/notify.repository.ts → findNoticeConversation":
    "the helpdesk's notices (#182 C10): a conversation by the id of a write that just committed " +
    "on it (resolved through `findVisibleConversation` by a desk handler, or the requester's own), " +
    "or by the id its delayed email job was enqueued with. Nothing of it is answered to anybody; " +
    "the recipients it names are its own requester and operators each held to `canSee` on their " +
    "own scope (`helpdesk-notify.test.ts`).",
  "src/repositories/helpdesk/desk-write.repository.ts → hasLiveSession":
    "whether a conversation the caller has already resolved through `findVisibleConversation` has " +
    'a chat going: the assignment\'s "own chat" half. Held to the door by ' +
    "`helpdesk-visible-loads.test.ts`.",
  // --- #182 C9: the helpdesk's stream kinds --------------------------------
  "src/repositories/helpdesk/realtime.repository.ts → findConversationAccess":
    "the realtime audiences (#182 C9, D-011 §5.3) read a conversation's organisation, team, " +
    "assignee and requester BY ITS ID to decide whether a subscriber may read its topic, as a " +
    "private link reads its asset and then compares the organisation: the organisation it returns " +
    "is the one the operator's scope is built in (their membership there), and `canSee` compares " +
    "it. Nothing it returns reaches the subscriber. `helpdesk-realtime.test.ts` proves another " +
    "organisation's operator is refused.",
  "src/repositories/helpdesk/realtime.repository.ts → findDepartmentOrganization":
    "the realtime queue audience (#182 C9) reads which organisation a department belongs to, by " +
    "the topic's department id, to build the subscriber's scope in that organisation; the answer " +
    "decides, and reaches nobody. Another organisation's operator is refused its queue " +
    "(`helpdesk-realtime.test.ts`).",
  "src/repositories/helpdesk/realtime.repository.ts → findConversationSnapshot":
    "the realtime publisher (#182 C9) reads the conversation a write or an append just changed, by " +
    "its id, after the commit, and says it only on that conversation's own topics; each topic's " +
    "audience admits a reader through the desk's predicate, in the conversation's organisation. " +
    "It answers no request.",
  // --- #182 C8: routing one conversation, in the worker ----------------------
  "src/repositories/helpdesk/routing.repository.ts → findConversationPlace":
    "where one conversation is queued, read by the routing worker for a job it enqueued itself " +
    "on that conversation's create or release (#182 C8): no operator and no acting organisation, " +
    "and what it answers is the conversation's own organisation, every later read narrowed by it.",
  // --- #181 B2: whether an account should reach the back office at all ------
  "src/services/organization/last-administrator.ts → administeredAmong":
    "which of a set of organisations have an administrator (#301). The set is every organisation a " +
    "write to a role or an account reaches, named by id in the `where`; an acting organisation " +
    "would hide exactly the ones that write would leave with nobody.",
  "src/services/organization/last-administrator.ts → lockOrganizationsOfRole":
    "every organisation a role is held in (#301): the role is the instance's, and an edit of it " +
    "changes who administers each of them. The routes are the instance's too.",
  "src/services/organization/last-administrator.ts → assertNotLastOrganizationAdmin":
    "every organisation one account belongs to (#301), read before it is closed, erased or " +
    "demoted, which ends its place in all of them at once.",
  "src/repositories/authz/admin-reach.repository.ts → findReachingMemberships":
    "one person's memberships across every organisation, read to decide whether their account " +
    "keeps the `/admin` door (D-011 O2). The question is about the account, not about an " +
    "organisation, so no acting organisation narrows it; it grants nothing, and what the " +
    "person may do in each organisation is still read per request from that membership.",
  "src/repositories/authz/admin-reach.repository.ts → findMembersWithoutTheDoor":
    "the members of the ONE organisation that was just set active again, named by id in the " +
    "`where`. The platform administrator who sets it acts at root, so the acting organisation " +
    "is not the one meant.",
  // --- #20: a tax class is the instance's, and so is what names it -----------
  "src/repositories/commerce/tax.repository.ts → countTaxClassUses":
    "it looks for the products of ALL organisations that pin a tax class, to refuse deleting a class " +
    "the whole instance shares. Narrowed to the acting organisation it would let a delete through " +
    "while another organisation's product still names the class.",
  "src/repositories/media/svg-asset.repository.ts → listStoredSvgs":
    "the operator's command that cleans every stored SVG again (`quarkino media clean-svg`): it acts " +
    "for the instance, from its shell, and a file left out because of whose it is would go on being served.",
  "src/repositories/media/asset.repository.ts → updateAssetAt":
    "a conditional write (#158 C) on an asset the caller has already read through the scoped " +
    "`getMedia`; the read after it is of the row just written, by id, to hand it back.",
  "src/repositories/media/asset.repository.ts → personalRecordsUsingAsset":
    "a person's link to their own file (#178) reads, by the asset's id, who holds the posts and " +
    "the profile using it, to refuse a file attached to somebody else's record; ownership is by " +
    "person, decided over every record that uses the file, whatever its organisation.",
  "src/repositories/media/asset.repository.ts → findAssetForPrivateLink":
    "a private link (#158 E) reads the asset by id and then compares its organisation with the " +
    "operator's reach for the permission the file's own content asks, which is only known once " +
    "the row is read; a refusal is the same 404 as a missing file.",
  // --- #341: the sizes of one picture that two organisations may share ------
  "src/services/media/regeneration.service.ts → variantKeysOfTwins":
    "it asks which objects of the store another asset still names, so as not to delete one from " +
    "under it. The twin is often another organisation's: narrowed, it would delete theirs.",
  // --- #158: the opt-in orphan purge is the instance's, with no actor -------
  "src/services/media/orphan-purge.service.ts → runOrphanPurge":
    "the scheduled purge runs with no actor and no organisation: it reads every organisation's " +
    "unreferenced public assets, as the operator who switched it on for the instance asked, and " +
    "each deletion goes through the ordinary delete and its guard.",
  // --- F-464: a customer group is the instance's, and so is what points at it -
  "src/repositories/commerce/customer-group.repository.ts → countCustomerGroupReferences":
    "it counts the membership plans of EVERY organisation that give one customer group, to refuse " +
    "deleting a group that is shared by all of them. Narrowed to the acting organisation it would " +
    "let a delete through while another organisation's plan still points at the group.",
  // --- F-567: the sweep of a job a dead worker left RUNNING ------------------
  "src/repositories/transfer/transfer-job.repository.ts → findStalledTransfers":
    "the worker's own sweep reads every organisation's jobs left RUNNING past the bound, with no " +
    "actor, to end them as FAILED. There is no organisation to narrow by, and a narrowed read " +
    "would leave the others stuck.",
  // --- F-302: a role is the instance's, and so is who holds it ---------------
  "src/services/authz/role-admin.service.ts → deleteRoleForAdmin":
    "a role belongs to the instance, not to an organisation, so deleting one has to see every " +
    "membership that holds it, in every organisation, to refuse while any does and to move them " +
    "all when told where. Narrowed to the acting organisation it would delete a role out from " +
    "under the members of the others.",
  "src/services/authz/role-admin.service.ts → countRoleHolders":
    "the count that deletion refuses on: every membership and open invitation that holds the " +
    "role, in every organisation, for the same reason (F-302, #260).",
  // --- #304: an old public address, and the page it leads to -----------------
  "src/services/seo/address-rules.ts → presentAddress":
    "where the page a dead public address named lives today. A visitor belongs to no " +
    "organisation and a path is the instance's; it reads only what is published, routable and " +
    "public to an anonymous reader (`whereFor(PUBLIC_VIEWER)`), and answers an address only.",
  "src/services/seo/address-rules.ts → isLiveAddress":
    "whether a public page of any organisation is at a path, so that an old rule does not send " +
    "its visitors away. Narrowed, one organisation's rule would hide another's page.",
  "src/services/seo/address-rules.ts → hasPublicRecords":
    "whether a type, which is the instance's, has a published page anywhere. Narrowed, a changed " +
    "pattern would break the old addresses of every other organisation's pages.",
  // --- M81 T81.12: a merge is of two accounts, wherever they belong ----------
  "src/services/account/merge/absorb.ts → refuseAcrossOrganizations":
    "it reads the memberships of the two accounts being merged, by their ids, in order to refuse " +
    "a merge across organisations. The question is which organisations each belongs to, so a " +
    "read narrowed to the acting one could only ever answer 'the same'.",
  // --- F-034: a mention is judged in the record's own organisation -----------
  "src/services/remarks/remark.service.ts → organizationOfTarget":
    "it reads only the organisation of the record a remark is on, by the id the author already " +
    "reached through their own narrowed read, so that the mentioned person is judged in that " +
    "organisation. Narrowed to anybody's acting organisation it could only ever answer theirs.",
  // --- F-198: the system's own pass over every organisation's uploads ----------
  "src/repositories/media/asset.repository.ts → findStalePendingScanAssetIds":
    "the scheduled pass that re-queues scans whose enqueue was lost. It runs in the worker, for " +
    "the instance, with no request to narrow by; a read narrowed to one organisation would leave " +
    "every other organisation's uploads withheld for ever, which is the bug it exists to end.",
  // --- M71 (T71.4): reference data the install writes for EVERY organisation --
  "src/services/inventory/reference-data.ts → stockLocations.read":
    "the sync gives each organisation its default stock location (D38.3), so it reads every " +
    "organisation's, by (organisation, key). It acts as the install, for all of them, and is " +
    "handed no request to narrow by; a read narrowed to one organisation would leave the rest " +
    "without the location every stock movement falls back to.",
  // --- M71 (T71.8): questions the whole instance answers, not one organisation --
  "src/services/content/recipe-refs.ts → findEntryHolding":
    "whether a recipe's entry would collide. The unique index `(contentTypeId, locale, slug)` " +
    "spans every organisation and the trash, so the plan asks exactly what the insert will: a " +
    "read narrowed to the root would plan `create` for a slug another organisation holds, and " +
    "the apply would then fail on the index. It reads an id, nothing of the row.",
  "src/services/form/recipe-kinds.ts → findFormHolding":
    "the same question for a form: `forms.slug` is unique across organisations, so a conflict is " +
    "a conflict wherever the other form lives. It reads an id, nothing of the row.",
  "src/services/content/recipe-records.ts → dependents":
    "whether removing a recipe's content type, or a field attached to it, would strand an entry. " +
    "A type is instance-wide and every organisation writes entries of it, so an entry in any " +
    "organisation keeps the type and its fields. A count, nothing of the rows.",
  "src/repositories/content/content-type.repository.ts → countContentTypeDependents":
    "the service half of the same question (`removeContentType`): the type's entries in every " +
    "organisation, deleted ones included, since the foreign key is `Restrict` across all of them.",
  "src/repositories/content/entry-purge.repository.ts → entryPurgeBlockers":
    "whether anything at all still hangs off an entry before it is purged: a review, a plan, a " +
    "cart line. The foreign keys cascade whatever organisation the dependant belongs to, so the " +
    "count is across every organisation on purpose; counts only, nothing of the rows.",
  // --- M67 (#247, #249, #252): services that take the organisation as an -----
  //     ARGUMENT and narrow by it directly
  //
  // One shape, eleven entries, and it is worth stating once rather than eleven
  // times. `whereForOrg`/`sqlForOrg` translate a REQUEST's grants into a
  // narrowing; these functions are not handed grants, they are handed an
  // `organizationId` by a caller that has already been narrowed — a route
  // guard, a job's own row, or a test. Every one of them puts that id in the
  // `where` clause literally. The scanner cannot see that, because what it
  // looks for is the helper's name.
  //
  // Passing the helper here would need a scope these functions do not have, and
  // inventing one — `all_orgs`, because a service is trusted — is exactly the
  // widening the registry exists to prevent.
  //
  // 🔴 `costing-policy.ts` is the one that could not use the helper even with a
  // scope in hand. Resolving a costing method walks the organisation and THEN
  // the root organisation, because the root row is the instance's policy and a
  // tenant without one takes it. `whereForOrg` narrows to a single
  // organisation, so applying it would break the fallback that makes an
  // instance-wide default possible at all.
  "costing-policy.ts → resolveCostingMethod":
    "resolves the costing method for an explicit organisation and falls back to the ROOT " +
    "organisation's row, which is the instance's policy. A single-organisation narrowing would " +
    "remove the fallback the whole design rests on (M67 T67.1, D67.1).",
  "costing-policy.ts → methodsInWindow":
    "the same walk as `resolveCostingMethod`, for a report's `meta`: the organisation's own " +
    "series, then the instance's. Narrowed by an explicit id in both queries.",
  "costing-policy.ts → declareCostingMethod":
    "writes a policy row for one explicit organisation, reading only the newest row of THAT " +
    "organisation to refuse a backdated change.",
  "ledger.ts → recordMovement":
    "reads the inventory item the caller named, by primary key, inside the write's own " +
    "transaction, to refuse a movement cost that disagrees with the piece's acquisition cost " +
    "(M67 T67.2 AC 3). The item is the one the movement is FOR — it was already resolved and " +
    "authorised upstream — and this is a comparison rather than a listing. The stock-movement " +
    "IMPORT (#758) names no item at all: it refuses a new row carrying a serial before the " +
    "ledger is called, so from that caller the read never happens.",
  "stock-adjust.service.ts → settleAvailability":
    "reads whether one unit, addressed by id, counts a quantity, after `adjustUnitStock` resolved it with `whereForOrg` or a stocktake's close took it from that document's own lines (#8: F-092).",
  "stocktake.service.ts → recordCount":
    "reads one stocktake by primary key to check it is still open. The document was resolved " +
    "and authorised by the route that handed its id over.",
  "stocktake.service.ts → completeStocktake":
    "reads one stocktake by primary key, with its lines, to reconcile it. Same reasoning as " +
    "`recordCount` — and every movement it writes is for a unit of that document's own lines.",
  "stocktake.service.ts → reconcileSerial":
    "resolves a counted serial WITHIN an explicit organisation, which is the whole point: the " +
    "serial is unique per organisation and a cross-organisation lookup would undo that " +
    "deliberately-chosen uniqueness.",
  "stocktake.service.ts → reviewStocktake":
    "reads one completed count by primary key for the operator who asked for it.",
  "warranty.service.ts → registerWarranty":
    "🔒 narrows the piece, the order and the registration by an explicit `organizationId` in " +
    "every query — see the AC 8 test, where two organisations hold the same serial and each " +
    "registration binds to its own. Removing the narrowing is a serial oracle across tenants, " +
    "which is the #533 lesson the model's own comment records.",
  "warranty.service.ts → findWarrantyForAdmin":
    "reads one registration by the inventory item's id, for the shop's own operator behind " +
    "`inventory.view`. The item was resolved by an organisation-narrowed read before this.",

  // --- M65 T65.5 (#503): a queue job, whose scope comes from its own row -----
  //
  // `checkOneRun` runs on the worker with a run id and NO actor: there is no
  // request, no capabilities and no `orgScope` to narrow by. It reads the run
  // by primary key and then narrows every subsequent read by THAT ROW's
  // `organizationId`, which is the scope the operator's request already
  // established when `startLinkCheck` wrote it.
  //
  // Adding `whereForOrg` here would need a scope this context does not have,
  // and inventing one — `all_orgs`, say, because the worker is trusted — would
  // widen the job past the operator who asked for it. The check that belongs
  // here is the one on the way in, and it is on the route.
  "link-check.service.ts → checkOneRun":
    "the queue job, which has a run id and no actor. It reads its own run by primary key and " +
    "narrows every read after that by the run's own organisation — the scope the operator's " +
    "request established when the run row was written.",
  // --- #756: the BEFORE-image of a row the caller was already authorised for -
  //
  // Four reads with one shape. Each is a `findUnique`/`findFirst` BY PRIMARY
  // KEY, taken inside the same transaction as the write it precedes, purely so
  // the change-history registry has something to diff the write against.
  //
  // Adding `whereForOrg` to them would be a SECOND authorisation check, weaker
  // than the one the operation already passed — and it would fail in the worst
  // available direction. A narrowed read that misses returns null, `captureChange`
  // treats a null before-image as an INSERT, and the operation proceeds: the
  // write lands and the audit trail says a row appeared out of nowhere. The
  // check that belongs here is the one on the way in (`loadEditableOrder`,
  // `findOrderById`, and the entry route's own guard), which refuses with a 404
  // instead of quietly rewriting history.
  "entry.repository.ts → softDeleteEntry":
    "the before-image of the entry being soft-deleted, read by id inside the delete's own " +
    "transaction so `deletedAt` leaves a change record (#756). The authorisation is the caller's; " +
    "narrowing here would turn a missed row into a fabricated INSERT rather than a refusal.",
  "order-recompose.ts → lockPlacedOrder":
    "the order whose lines or code are being changed, read by id under its own row lock so the " +
    "money is computed from what nobody else can be moving (F-113, F-114). Both callers, the " +
    "line edits and the coupon release, resolved it in the caller's reach before opening the " +
    "transaction; narrowing here would turn a missed row into an edit that did nothing.",
  "transition.service.ts → transitionOrder":
    "the before-image of the order changing state, read by id inside the transition's own " +
    "transaction so `stateKey` and `paymentStatus` leave a change record — the question the " +
    "registry itself posed (#756). `findOrderById` above it is the read that authorises, and it " +
    "404s before any of this runs.",

  // --- a scheduled sweep, which has no acting organisation to be narrowed by --
  //
  // The reminder scanners (M41 T41.5a) run from a WORKER on a timer. There is
  // no request, no actor and therefore no acting organisation: narrowing them
  // by one would mean choosing an organisation arbitrarily and quietly not
  // reminding everybody else's customers. What each occurrence is narrowed by
  // is the subject's own record — one order, one basket, one account — and the
  // message is addressed from that record rather than from a tenant filter.
  //
  // The same shape as the existing sweeps here: a scheduled job reads the whole
  // instance because the instance is what it is sweeping.
  // --- M50 T50.5b: the order-close sweep ------------------------------------
  //
  // The same shape as the sweeps above, with one thing worth saying out loud
  // because this one FREEZES records rather than sending a message. Narrowing
  // it by an organisation would mean picking one arbitrarily and silently never
  // closing anybody else's books — a sweep that appears to work and quietly
  // covers a fraction of the instance, which is worse than one that does
  // nothing. What bounds each closure is the order's own terminal date, not a
  // tenant filter.
  // --- M55 T55.5: the watchlist sweep ---------------------------------------
  //
  // The same shape again, with one thing worth stating because this one reads a
  // person's own list. A favourite belongs to an ACCOUNT, and an account belongs
  // to an organisation; what the sweep reads from `Entry` and `ProductUnit` is
  // the thing the person favourited, reached FROM their favourite rather than
  // found by scanning a tenant's catalogue. Narrowing by an organisation would
  // mean picking one arbitrarily and silently never telling anybody else's
  // customers that their favourite got cheaper — a feature that appears to work
  // and covers a fraction of the instance.
  "price-alert.service.ts → titleOf":
    "the scheduled watchlist sweep, which runs from a worker on a timer and has no acting " +
    "organisation. It names the entry a price bar was written for; the bar's own row is what " +
    "bounds it, not a tenant filter.",
  "price-alert.service.ts → alertFavouritesOfRestock":
    "the same sweep. It reads the unit that restocked and the entries of its translation group, " +
    "reached FROM the movement that happened rather than by scanning any organisation's " +
    "catalogue \u2014 and each message is addressed from one person's own favourite.",

  // --- M55 T55.8 (#250): the sale window, asked BY ID from a storefront ------
  //
  // The storefront cart has no acting organisation at all: a guest with a
  // cookie is not a member of anything. What this reads is addressed by the
  // entry ids the caller already holds — a cart's own lines, or the one entry
  // being read — and then by the translation groups those ids resolve to. The
  // narrowing is the id set, which is strictly tighter than an organisation
  // filter, and adding one would mean choosing an organisation for a caller who
  // has none and refusing to say whether a product is in season.
  "sale-window.ts → saleWindowsForEntries":
    "the storefront's sale-window guard. It is addressed by the entry ids the caller already " +
    "resolved — a cart's lines, or one entry being read — and reads only the units of those " +
    "entries' own translation groups. A guest cart has no acting organisation to narrow by, and " +
    "the id set is a tighter bound than one would be.",

  "order-close-sweep.service.ts → runDueOrderCloses":
    "the scheduled close sweep, which runs from a worker on a timer and has no acting " +
    "organisation to be narrowed by. It sweeps the instance because the instance is what it is " +
    "sweeping; each closure is bounded by that order's own terminal transition date.",

  // --- M55 T55.1b (#556): the price fold, which is a WRITER and not a reader --
  //
  // `observePrice` reads the entry to learn one thing — its content-type key —
  // because a campaign may be scoped to a type. It is reached two ways and
  // neither can be narrowed:
  //
  //   - from the admin price write, where `requireEntry` has ALREADY resolved
  //     and authorised the entry through the operator's own scope. The id is
  //     not caller-supplied by the time it arrives here; narrowing again would
  //     re-ask a question already answered, and answer it with no actor;
  //   - from the six-hourly sampler, which is the sweep shape above. Picking an
  //     organisation would mean silently recording no price history for
  //     everybody else's catalogue — and price history is the one thing in this
  //     milestone that cannot be backfilled, so a partial sweep is a permanent
  //     hole rather than a late one.
  //
  // Nothing read here is returned to anybody. The function's only effect is a
  // row in `entry_price_history` for the entry it was handed, so there is no
  // shape in which a wider read discloses one organisation's data to another.
  "price-history.service.ts → observePrice":
    "the price fold, reached from an admin write whose entry was already resolved and authorised " +
    "by `requireEntry`, and from the six-hourly sampler, which is a scheduled sweep with no acting " +
    "organisation. It reads one entry to learn its content-type key and returns nothing to any " +
    "caller; its only effect is that entry's own price bar.",

  // --- M43 T43.3c: a schedule read by ID, by SIGNATURE, or by a sweep --------
  //
  // Three reads, three different reasons, and none of them is "we forgot".
  //
  // `findScheduleById` returns one row and the SERVICE compares its
  // `organizationId` with the caller's, answering 404 when they differ —
  // deliberately not a `where` clause, because "no such schedule" and "not
  // yours" must be the same answer and a narrowed read cannot tell the caller
  // which it was. `requireOwnSchedule` is the only way in.
  //
  // `findScheduleBySignature` reads by the UNIQUE key `(organizationId,
  // signature)`, so the organisation is already half of the lookup — adding
  // `whereForOrg` would narrow by the column it is keyed on.
  //
  // `listDueSchedules` is the sweep, and it runs from a WORKER on a timer.
  // There is no request, no actor and therefore no acting organisation:
  // narrowing it by one would mean choosing an organisation arbitrarily and
  // quietly never delivering anybody else's schedules. Each firing is narrowed
  // by the schedule's OWN organisation, and the export it builds is narrowed
  // again by each recipient's grants.
  "report-schedule.repository.ts → findScheduleById":
    "one row by primary key; the service compares the organisation and answers 404, so that a " +
    "schedule that is not yours is indistinguishable from one that does not exist.",
  "report-schedule.repository.ts → findScheduleBySignature":
    "keyed on `(organizationId, signature)` — the organisation is half the unique key, so the " +
    "narrowing is the lookup rather than an addition to it.",
  "report-schedule.repository.ts → listDueSchedules":
    "the scheduled sweep, which has no acting organisation to be narrowed by. It sweeps the " +
    "instance because the instance is what it is sweeping; each firing narrows by its own " +
    "schedule's organisation and by each recipient's own grants.",

  // --- M42: an exporter RECEIVES its narrowing rather than building one ------
  //
  // Five entries stood here and are DELETED by #680, which is the point of the
  // change rather than a side effect. They were T42.1d AC5 expressed as
  // exemptions: an exporter definition must NOT resolve scope — the engine
  // resolves it once through `scopedQuery` on the entity's LIST permission and
  // hands the definition the `where` fragment on `context.scope` — so every one
  // of them spread that fragment and none could ever name `whereForOrg`.
  //
  // The rule can see that now, so the reads pass on what they DO rather than on
  // what somebody wrote about them. `gate.test.ts` still refuses a definition
  // that resolves its own scope, which is the other half of the same rule and
  // is not something this registry ever checked.
  //
  // `taxComponentColumns`, beside the orders exporter, needs no entry either:
  // it calls `sqlForOrg` directly, because it is raw SQL over
  // `jsonb_array_elements` and a Prisma fragment cannot narrow it.

  // --- M42: addressed by a unique key, or sweeping the whole instance --------
  //
  // Four reads of `TransferJob` that are not list views. Three are addressed by
  // a UNIQUE key and are narrowed by the requester rather than by a tenant —
  // a job is the record of what one operator took out of the system, so
  // `requestedById` is the stronger control and the one the service applies.
  // Adding an organisation filter to a primary-key lookup would not narrow
  // anything a cross-organisation actor could reach that they cannot already.
  //
  // The list view is NOT here: `listTransferJobs` takes the scope inputs and
  // applies `whereForOrg` itself.
  "transfer-job.repository.ts → findTransferJobById":
    "one job by primary key (M42 T42.1a). The service reads it and then refuses it unless the " +
    "caller is the operator who REQUESTED it — a stronger narrowing than a tenant filter, " +
    "because a job is one person's record of what they took rather than a shared row.",
  "transfer-job.repository.ts → isTransferCancelRequested":
    "one boolean about one job, read by the RUNNER between batches. The caller has already " +
    "established ownership; re-narrowing here would mean the runner needs an acting " +
    "organisation, which a worker on a timer does not have.",
  "transfer-job.repository.ts → requestImportCancel":
    "one job by primary key, marked to stop (#274). `requireOwnTransferJob` has already refused it " +
    "unless the caller is the operator who REQUESTED it, a stronger narrowing than a tenant filter.",
  "transfer-job.repository.ts → findTransferJobByTokenHash":
    "the download credential IS the address (M42 T42.1c). The row is found by a 256-bit digest " +
    "and then bound to the requester, which is what makes a forwarded link useless to whoever " +
    "receives it. An organisation filter here would narrow nothing that the binding does not " +
    "already, and would make an expired file indistinguishable from a wrong one.",
  "transfer-job.repository.ts → findExpiredTransferFiles":
    "the seven-day export-file sweep (M42 T42.1f, D42.3). It runs from a WORKER on a timer with " +
    "no request and no acting organisation, and it must see every organisation by construction: " +
    "narrowing it would mean picking one and silently leaving everybody else's copies of " +
    "personal data sitting in storage past their expiry.",

  "transfer-job.repository.ts → findExpiredImportInputs":
    "the sweep over the files operators uploaded to an import (F-078), the other half of the " +
    "export-file sweep above and for the same reason: it runs from a WORKER on a timer with no " +
    "request and no acting organisation, and it must see every organisation by construction, " +
    "or the uploads of every organisation but one would stay in storage for ever.",

  "scanners.ts → hasPurchased":
    "answers 'has this ADDRESS bought before', which decides whether a marketing reminder may " +
    "lawfully reach them. Somebody who bought from two organisations on one instance is a " +
    "previous customer either way, and narrowing this would make the lawful basis depend on " +
    "which organisation happened to be scanning.",
  // Keyed by the member that reads, since #1320: `scan` is the sweep, and
  // `stillDue` and `message` each re-read one row a reminder already names.
  "scanners.ts → orderUnpaidScanner.subjectsOf":
    "every subject of one recipient, read as ids for the frequency cap (F-245), which protects a " +
    "person's inbox: narrowed, a person written to by two shops would have two allowances. Only " +
    "a count leaves this read.",
  "scanners.ts → orderUnpaidScanner.stillDue":
    "re-reads the order named by an existing reminder row, by id, before it is sent: the " +
    "reminder is the bound, and it was written by the sweep above.",
  "scanners.ts → orderUnpaidScanner.message":
    "reads the order the reminder being sent names, by id, to word it; the reminder is the bound.",
  "scanners.ts → orderUnpaidScanner.recipient":
    "reads the address on the order the reminder being sent names, by id, to write to it " +
    "(#1330); the reminder is the bound.",
  "scanners.ts → cartAbandonedScanner.subjectsOf": "the same count, of the same person's baskets.",
  "scanners.ts → cartAbandonedScanner.stillDue":
    "re-reads the basket named by an existing reminder row, by id; the reminder is the bound.",
  "scanners.ts → cartAbandonedScanner.message":
    "reads the basket the reminder being sent names, by id, to word it; the reminder is the bound.",
  "scanners.ts → cartAbandonedScanner.recipient":
    "reads the account that owns the basket the reminder being sent names, by id, to write to " +
    "it (#1330); the reminder is the bound.",
  "contributors.ts → urls":
    "the PUBLIC sitemap (M47 T47.4a). Narrowed by `rowsOf(site)`, which this rule does not read: " +
    "an organisation's own document lists its rows alone, and the instance's, asked for without a " +
    "storefront key, every row but those of an organisation with an address of its own (F-420). " +
    "Beyond that the read is narrowed by PUBLICATION — published, not deleted, routable type — " +
    "and passed through the single exclusion predicate, where restriction is decided.",
  "store.ts → findShard":
    "takes the organisation whose document it is and filters by it; null reads the instance's " +
    "table, which holds no organisation's. The caller passes the storefront key's organisation.",
  "store.ts → hasShardsOf":
    "takes the organisation whose document it is and filters by it; null reads the instance's " +
    "table, which holds no organisation's. The caller passes the storefront key's organisation.",
  "store.ts → listXmlShards":
    "takes the organisation whose document it is and filters by it; null reads the instance's " +
    "table, which holds no organisation's. The caller passes the storefront key's organisation.",
  "store.ts → dropOtherShards":
    "takes the organisation whose document it is and filters by it; null reads the instance's " +
    "table, which holds no organisation's. The caller passes the storefront key's organisation.",
  "store.ts → organizationsWithShards":
    "the ids of the organisations whose stored sitemap the regeneration rebuilds. A background " +
    "job, so no organisation is acting, and it reads the id column alone.",
  "store.ts → oldestShardBuiltAt":
    "when the oldest sitemap document of any organisation was built, so that the schedule knows " +
    "whether something opened since; a time, handed to no caller.",

  // --- M65 T65.2: the PUBLIC canonical answer --------------------------------
  //
  // The same shape as the sitemap above, and for the same three reasons: the
  // question is asked of the SITE rather than of a tenant, a public request
  // carries no acting organisation to narrow by, and the read is already
  // narrowed by PUBLICATION — published, not deleted, routable type.
  //
  // What makes it safe rather than merely conventional is that the disclosure
  // surface is identical to the public entry read's: every row this returns is
  // put through `isVisible` with the entitlements resolved against THAT row's
  // own organisation, which is exactly what `getPublishedEntry` does. An entry
  // the caller could not read through `/content` is a 404 here too. Narrowing
  // by an acting organisation would instead mean picking one arbitrarily and
  // answering "no such page" about pages the same caller can already fetch.
  "canonical.service.ts → answerForReference":
    "the public canonical answer, by content type and slug or url-key. Narrowed by publication " +
    "and then gated by `isVisible` on the entry's own organisation \u2014 the same predicate " +
    "and the same 404 as the public entry read it describes.",
  "canonical.service.ts → findEntryByPath":
    "the public canonical answer, by path. Same narrowing and the same gate; the read itself " +
    "cannot be organisation-scoped because a path is what a crawler holds and a crawler is not " +
    "a tenant.",
  "canonical.service.ts → build":
    "the locale sisters of the entry just answered for, reached by `translationGroupId` FROM " +
    "that entry rather than found by scanning a tenant's catalogue \u2014 and each one is " +
    "separately gated by `isVisible` against its own organisation, so a translation the caller " +
    "may not read is absent rather than listed.",

  // --- reads already narrowed by a COMPOUND UNIQUE KEY ----------------------
  //
  // `membership_plans` and `membership_plan_categories` are unique on
  // (organization_id, key), so the uniqueness probe before a write is a
  // `findUnique` on that compound key. It is narrowed by the organisation as
  // tightly as a read can be — the organisation is half the key — but it cannot
  // route through `whereForOrg`, which returns a `where` FRAGMENT and has
  // nowhere to go in a compound-unique lookup.
  //
  // Note what the probe is FOR, because it is the reason a wider read would be
  // wrong rather than merely unnecessary: it answers "does THIS organisation
  // already have a plan with this key". Narrowing it any further is impossible
  // and widening it would let one tenant's key collide with another's.
  "plan.service.ts → createPlanCategory":
    "the uniqueness probe before creating a category, on the compound unique key " +
    "(organization_id, key) — the organisation IS half the lookup.",
  "plan.service.ts → createPlan":
    "the uniqueness probe before creating a plan, on the same compound unique key.",
  "plan.service.ts → updatePlan":
    "the uniqueness probe before re-keying a plan. The plan itself was already fetched through " +
    "`planOrThrow`, which does narrow by `whereForOrg`, and the probe uses that row's own " +
    "organisation rather than the caller's — so a cross-organisation actor cannot re-key one " +
    "tenant's plan into another's namespace.",
  "subscription.service.ts → activateIn":
    "reads the PLAN a subscription is being created on (M48 T48.1b). There is no acting " +
    "organisation to narrow by: this is called from a workflow effect when an order settles " +
    "(T48.1c) and from the recurring-charge sweep (T48.4b), neither of which is a request. The " +
    "plan id does not come from a caller either — it comes from the order line that was already " +
    "composed under the buyer's organisation, or from an operator's grant that passed a scoped " +
    "check first. Narrowing here would mean choosing an organisation arbitrarily inside a worker.",
  "purchasable.service.ts → assertMembershipsPurchasable":
    "answers 'does any entry in this basket price a membership plan, and can it be sold' (F-153, " +
    "F-161). The entries are the basket's own lines, resolved under the buyer's storefront " +
    "upstream; the answer is a refusal or nothing, and no plan's data comes back.",
  "repurchase.service.ts → applyMembershipPurchase":
    "reads the plan a paid order's line was already matched to, by its id, inside the settlement " +
    "transaction of that order: the `plansOnOrder` shape, for the same reason. A worker has no " +
    "acting organisation to narrow by.",
  "subscription.service.ts → plansOnOrder":
    "answers 'which of these catalogue entries price a membership plan' (M48 T48.1c). The " +
    "entries are ALREADY the order's own lines, composed under the buyer's organisation, so the " +
    "narrowing has happened upstream and re-applying it here would need an acting organisation " +
    "that a workflow effect does not have. Narrowing by the wrong one would be worse than not " +
    "narrowing: a membership bought from organisation B, settled by a worker, would silently " +
    "grant nothing. " +
    "THIRD CALLER, #891: `payment.service.ts` asks it whether an order carries a membership at " +
    "all, to decide whether to ask the gateway to keep the card. The reason holds and is " +
    "stronger there — the caller has already run `assertMayActOnOrder`, so it is proven entitled " +
    "to act on this order, and nothing about a plan is served: the answer is used as a boolean. " +
    "Narrowing by a wrong organisation would make `wantsMandate` false, so the failure direction " +
    "is a card NOT stored, never one stored that should not have been. " +
    "FOURTH CALLER, #9 (F-195): the claim's `effect.revoke_returned_lines` asks it which plans " +
    "the RETURNED lines bought, to end only those. The lines are the claim's own order's, which " +
    "the transition resolved through the claim's scoped read; the same reason as the order's own " +
    "effect, and the failure direction of a wrong narrowing is a membership NOT ended.",
  "trial.service.ts → trialEligibility":
    "reads the PLAN to answer whether it offers a trial at all, by the id the asker already " +
    "holds — the `subscription.service.ts → activateIn` shape directly above, for the same plan " +
    "and from the same direction. The caller is a customer about to buy, and a customer has no " +
    "acting organisation to narrow by; what bounds the read is the plan id, and what bounds the " +
    "second half is the asker's own user id, which is tighter than any tenant filter. Nothing " +
    "about the plan comes back: the return is two booleans and, when the answer is no, the date " +
    "of the asker\u0027s own earlier trial.",
  "src/services/membership/renewal-price.ts → resolveRenewalPrice":
    "reads the product that prices a plan being RENEWED (M48 T48.4b, F-158), and the order that sold the membership. Runs in a worker with no " +
    "request and no acting organisation, and the entry is not chosen by a caller — it is the one " +
    "the subscription's own plan already points at, which was scoped when the plan was created " +
    "(`plan.service.ts` refuses a product from another organisation). Narrowing here would mean " +
    "picking an organisation arbitrarily inside a sweep, and picking the wrong one would make a " +
    "renewal silently unpriceable rather than wrongly priced — a membership that stops renewing " +
    "with no failed charge to explain it.",
  "plan.service.ts → listPublicPlans":
    "the PUBLIC plan list (M48 T48.1a AC6). It takes the organisation it is listing FOR as its " +
    "argument rather than an actor's scope, because a storefront reader has no grant to widen: " +
    "there is no `all_orgs` reading of a shop's own shelf. `whereForOrg` takes an `OrgScope` and " +
    "would only ever be handed `own_org` here, which is what the literal already says. Reachable " +
    "since #1043 from `GET /membership/plans` (`routes/membership/public-plans.routes.ts`), which " +
    "passes the storefront's organisation (`storefrontOrganization`, #1106) — root's when the " +
    "request named no shop. Until that route existed this declaration described a function " +
    "nothing called, which is what the issue objected to.",

  // --- M53 #680: reads the rule could not see until its corpus was widened --
  //
  // These four were never looked at. The rule skipped a file unless it
  // contained the literal `prisma.`, and both of these read through a
  // TRANSACTION client instead — so seven reads of two scoped models sat
  // outside the corpus entirely, which is a worse failure than a stale
  // exemption: a rule that never opens a file reports nothing about it, and its
  // green says "no offenders" either way.
  //
  // Each is deliberate and each is written down here for the first time.
  //
  // The price importer's three are ONE mechanism. `findPrice` reads the entry
  // by slug UNSCOPED and then compares: an entry belonging to another
  // organisation returns `out_of_scope`, and the engine REFUSES the row
  // (`apply.ts:260`) rather than skipping it or creating a fork of somebody
  // else's record. Narrowing the read instead would answer "no such reference",
  // and "no such reference" is what makes an importer create a second product —
  // the precedent's documented bug, and the reason T42.2 chose refuse-and-report.
  //
  // One consequence is worth stating rather than leaving implicit: because the
  // refusal is reported, an operator CAN tell "this slug belongs to somebody
  // else" from "this slug does not exist". That is inherent in refusing rather
  // than skipping and it is the decision the message catalogue already records;
  // it discloses the existence of a reference the operator typed, and nothing
  // about the record behind it.
  "prices.import.ts → unitOfProduct":
    "reads a unit only inside the row's own product — its translation group — whose organisation " +
    "`findPrice` has already compared with the caller's. That is narrower than the organisation, " +
    "not wider: it replaced a read by code across the whole instance (#1292), which let a row for " +
    "one product name another organisation's unit.",
  // The units import (M79 T79.7) is the same shape, for the same reason.
  "units.import.ts → productOf":
    "reads the product by slug across the instance; `findUnit` and `apply` then COMPARE its " +
    "organisation with the caller's and answer `out_of_scope`, as `prices.import.ts → findPrice` " +
    "does. A narrowed read would report the reference missing, and an importer that cannot find " +
    "a product's variant creates one.",
  "units.import.ts → findUnit":
    "reads a unit inside the row's own product, its translation group, after comparing that " +
    "product's organisation with the caller's, and with the caller's organisation in the where.",
  "units.import.ts → unitsImport.apply":
    "the unit `findUnit` matched, or the combination's holder inside the row's own product, each " +
    "with the caller's organisation in the where; the product's organisation was compared first.",
  "variant-admin.service.ts → liveVariants":
    "a product's variants on sale, inside one translation group, with the `scope` its caller " +
    "built: `whereForOrg` in the operator's routes, the import's own organisation in " +
    "`units.import.ts`. The fragment is spread, so the scan does not see the helper's name.",
  "variant-admin.service.ts → createVariantWithin":
    "every read and write spreads the `scope` its caller built from `whereForOrg` (the route) or " +
    "from the import run's scope, for a product the caller resolved in that scope first.",
  "prices.import.ts → pricesImport.apply":
    "the create path, reached only after `findPrice` returned `none` for the same slug in the " +
    "same transaction — so the organisation has already been compared and a cross-organisation " +
    "reference never arrives here. Re-narrowing would make a legitimate create fail to find the " +
    "entry it was just authorised against.",

  // --- M57 T57.10: the delivery path, which runs with no acting organisation --
  //
  // A firing happens in a WORKER on a timer. There is no request, no actor and
  // therefore no acting organisation to narrow by — and the narrowing has
  // already happened twice by the time either of these runs: the schedule was
  // written under its author's organisation, and the destination it names was
  // resolved through an organisation-narrowed read at that moment.
  //
  // Every other read of both models on this surface IS narrowed:
  // `listDestinations`, `findDestination`, `updateDestination` and
  // `deleteDestination` all take the scope and apply `whereForOrg` in the
  // `where`, which is why they are absent from this map.
  "export-destination.repository.ts → findDestinationSecret":
    "the one read that returns the sealed credential, for the delivery path only. Addressed by " +
    "primary key, from a worker with no acting organisation, and reached only through a " +
    "schedule whose own organisation was fixed when it was written. Narrowing by an acting " +
    "context that does not exist would mean choosing one arbitrarily inside a sweep — and " +
    "choosing wrong would make a legitimate nightly delivery silently stop rather than deliver " +
    "somewhere it should not.",

  "export-schedule.repository.ts → listSchedulesOfDestination":
    "every schedule that holds ONE destination, which was resolved inside the acting organisation " +
    "one line above, for the refusal to delete it (#349). `schedulesHolding` names only those the " +
    "caller may open and counts the rest; narrowed here, a schedule filed elsewhere would be " +
    "missed and the delete would meet the foreign key.",
  "export-schedule.repository.ts → findExportScheduleById":
    "reads ONE schedule by primary key so the caller can compare its organisation against the " +
    "acting one and answer 404 — the comparison is `requireOwnExportSchedule`, and it has to " +
    "read the row to make it. Narrowing here would answer the same 404 by an emptier route, " +
    "which sounds equivalent and is not: the SAME read serves the worker, where there is no " +
    "acting organisation to narrow by, and a scoped signature would have forced a second " +
    "unscoped read beside it. It returns a schedule; nothing sends it anywhere without the " +
    "service's own comparison passing first.",
  "export-schedule.repository.ts → findExportScheduleBySignature":
    "addressed by the composite unique `(organizationId, signature)`, so the organisation IS in " +
    "the key — the scanner reads line at a time and cannot see that a compound `where` carries " +
    "it. Existence of a duplicate is decided per organisation and the same signature filed " +
    "elsewhere is correctly invisible.",
  "export-schedule.repository.ts → listDueExportSchedules":
    "the sweep, which runs on a timer in a worker with no acting organisation and must see EVERY " +
    "one — a nightly delivery that fires only for whichever tenant a background job happened to " +
    "pick is the failure this read exists to prevent. Each schedule it returns then fires under " +
    "its OWN creator's re-resolved grants and its own organisation, so the breadth here buys no " +
    "breadth at the disclosure.",

  "invalidation.ts → reportsChangedForUnit":
    "reads ONE unit by primary key to learn which organisation's report cache to bump (D38.5 — " +
    "the unit carries the organisation, a movement does not). Narrowing it by the ACTING context " +
    "would leave the cache stale whenever an operator with cross-organisation rights moves " +
    "another tenant's stock, which is a wrong figure served rather than a boundary enforced. It " +
    "returns nothing: one organisation id, used to invalidate a key.",

  // --- the instance's own record ------------------------------------------
  // --- instance-owned rows that carry an organisation ----------------------
  "automation.repository.ts → spendByCurrencySince":
    "the spend alerts are measured against the instance's whole bill with its vendors; a read a " +
    "tenant could narrow would let one leave the month it contributed to.",
  "automation.repository.ts → countUsageForActor":
    "a rate limit protects the vendor arrangement from one PERSON, who is named in the where. " +
    "Counting per organisation would hand somebody a fresh allowance for each one they act in.",
  "automation.repository.ts → countUsageSince":
    "the rate limit and the anomaly alert over the whole instance: a count, compared with a " +
    "threshold and shown to nobody as an organisation's.",
  "suggestion-quality.service.ts → ownSuggestionAction":
    "addressed by the row's id AND the person who asked for the answer: another operator's row " +
    "answers as an unknown id, in every organisation.",
  "suggestion-quality.service.ts → recordAnswerVerdict":
    "addressed by one row's id: with its requester for an operator's own verdict, and taken from " +
    "a translation job the reviewer was authorised on for a review.",
  "suggestion-quality.service.ts → suggestionQualityByAction":
    "what the instance's own vendor arrangement cost and returned. The route refuses whoever " +
    "does not speak for the instance (`onlyForTheInstance`), as every provider route does.",
  "src/services/currency/uses/kernel.ts → modelUsageCurrencyUse.find":
    "whether a currency is still used anywhere, asked before its minor unit may change. A count " +
    "narrowed to one organisation would let it change under another's rows.",
  "audit-logs.export.ts → auditLogsExport.count":
    "narrowed by `auditWhere`, the one `where` the count and the pages share, which applies the " +
    "job's reach. The scan reads one block and cannot follow the call; " +
    "`test/endpoint/admin/audit-log-entry.test.ts` S7 reads the file of two organisations.",
  "audit-logs.export.ts → auditLogsExport.page":
    "the pages of the count above, through the same `auditWhere`.",
  "registry.ts → retentionReport":
    "the newest run of one purge job, a system act named by its job key. A purge deletes for the " +
    "whole instance and belongs to no organisation.",
  "activity-feed.service.ts → listSecurityActivity":
    "one person's own security history: every row is by them or about them. An account is not an " +
    "organisation's, and a history missing what another one did to it would be a false one.",
  "session.service.ts → liveSupportSessions":
    "the support visits running on one account right now, shown among its sessions. The person is " +
    "owed all of them, whichever organisation's operator is inside.",
  "support-visit.service.ts → listByVolume":
    "reads through the `where` that `listSupportVisits`, which it is private to, narrowed to the reach, both " +
    "times it reads the log.",
  "support-visit.service.ts → hydrate":
    "completes a page of visits by their ids, which `listSupportVisits` selected inside the reach. " +
    "The end and the acts of a visit are read whole: they are the person's own requests and carry " +
    "no operator's organisation.",
  // --- the check of the media store (#192), run by `doctor` -----------------
  "asset.repository.ts → countAssets":
    "`doctor` on the command line: how many media records the instance has. There is no acting " +
    "organisation, and the answer is one number.",
  "asset.repository.ts → listAssetFilesNewestFirst":
    "`doctor` asks the store whether the newest records still have their files. A lost file is " +
    "the instance's fault whoever owns the record.",
  "asset.repository.ts → listUnstampedPlaceholders":
    "the placeholder rows an earlier install wrote, looked for by `doctor` across the instance.",

  "export-records.ts → buildRecordSections":
    "a person's own data export (#547). It is the ONE read in this codebase where an " +
    "organisation filter would be wrong: the bundle answers 'what does this instance hold about " +
    "me', and somebody who bought from two organisations on one instance is owed both halves. " +
    "Narrowing by the acting context would hand them a partial answer to a legal request, and " +
    "which half they got would depend on which organisation happened to be acting. Every read " +
    "here is already narrowed by something stronger — their own user id or their own address.",

  // --- the read a WRITE makes of the row it is about to write (M37 T37.1b) ---
  //
  // These read the row they are about to update, once, to compute the diff the
  // change history records. The value never leaves the function: it goes into a
  // `change_records` row for that same target and nowhere else. Narrowing by
  // organisation would not add a check — the caller resolved and authorised the
  // target through its own scoped read before calling — it would only mean a
  // legitimate write silently recorded no history when the acting context did
  // not match, which is the one failure a change history must not have.
  "entry.repository.ts → updateEntry":
    "reads the entry it is updating, to diff it. See the note above.",

  // --- the reads a STALENESS computation makes (M45 T45.2e) -----------------
  "machine-origin.service.ts → sourceDigestsFor":
    "reads the SOURCE entries the caller has already resolved through `sourcesFor`, and reduces " +
    "each to a map of field path → digest. Nothing readable comes back: a sixteen-character " +
    "hash answers 'has this sentence changed' and cannot answer 'what does it say'. Narrowing by " +
    "the acting context would only make staleness un-computable when a group's source was filed " +
    "elsewhere, which is the failure this exists to prevent.",
  "translation-memory.service.ts → captureUnitsFromHumanEdit":
    "reads the entry a human just edited — resolved and authorised by `updateEntryForAdmin` " +
    "before this hook fires — and its SOURCE sister by their shared `translation_group_id`, to " +
    "digest-verify the pair before it may enter the memory (M61 T61.1 AC 5/6). A sisterhood " +
    "group is one piece's translations and never spans organisations (the " +
    "`entry-pin.service.ts → writeAcrossGroup` shape), and the unit this feeds is written under " +
    "the entry's own organisation — the boundary the memory's own reads then enforce through " +
    "`whereForOrg`.",
  "entry-coverage.service.ts → notifyStaleTranslations":
    "the instance's daily digest of translations whose source has moved on. It is an OPS signal " +
    "about the instance rather than a read on anyone's behalf — there is no acting context, it " +
    "runs on the recurring sweep as the system, and a per-organisation figure would tell nobody " +
    "the thing the digest exists to say. It sends a COUNT and a locale list; no title, no id and " +
    "no content leaves it.",

  // --- the reads M44's engagement surfaces make (M44 T44.3, T44.4) ---------
  "saved-article.repository.ts → listSavedArticles":
    "resolves the entries behind ONE person's own favourites, by ids that came from their own " +
    "`user_relations` rows. The narrowing is the person, which is stronger than the acting " +
    "organisation and is applied first: a bookmark is kept wherever it was made (`UserRelation` " +
    "is instance-wide for exactly that reason), so an organisation filter here would make a " +
    "saved article vanish when the person switched context — which is a bookmark that does not " +
    "work rather than a tenancy boundary.",
  "user-relation.service.ts → assertTargetExists":
    "checks that the entry an edge is about to point at EXISTS and is not deleted, and returns " +
    "nothing but that fact. It is the guard a polymorphic column cannot get from a foreign key. " +
    "Narrowing it by the acting context would let an edge be created against a target the " +
    "checker could not see, which is the opposite of what the guard is for; and a bare boolean " +
    "about an id the caller already supplied discloses nothing they did not already have.",
  "entry-pin.service.ts → writeAcrossGroup":
    "reads the SISTERS of an entry the caller has already resolved and authorised, by their " +
    "shared `translation_group_id`, so a pin applies to the whole piece and so the change " +
    "history can diff every row it moved. A sisterhood group is one entry's translations and " +
    "never spans organisations, so narrowing would change nothing except to leave a piece " +
    "half-pinned when a locale row was filed elsewhere. Same shape and same reason as " +
    "`machine-origin.service.ts → sourcesFor`.",
  "entry-pin.service.ts → reorderPins":
    "the same read across several groups at once, for the same reason — and the entries it " +
    "starts from are the ids the caller sent, each resolved and permission-checked before the " +
    "reorder runs.",

  // --- the reads a TREE makes of its own nodes (M44 T44.5) ------------------
  //
  // A content type's tree lives inside one content type, and a parent is
  // refused at write time unless it shares the child's type AND locale. So a
  // chain never spans organisations by construction, and narrowing these by the
  // acting context would change nothing except to make a trail silently
  // truncate — or a subtree silently half-move — when one node happened to be
  // filed elsewhere. That is the shape of failure this whole task exists to
  // avoid: a tree with a hole in it, and no error anywhere.
  //
  // The entry these all start from is one the caller has already resolved and
  // been authorised for, through a scoped read of its own.
  "entry-hierarchy.service.ts → loadNode":
    "reads ONE node by id — the id the caller supplied and has already been authorised for — and " +
    "returns nothing but its position: `{ id, contentTypeId, locale, parentId, path, depth }`. " +
    "No title, no data, no slug.",
  "entry-hierarchy.service.ts → deepestDescendantDepth":
    "reads the deepest DEPTH under a node, to decide whether a move would breach the type's cap. " +
    "It returns an integer. Narrowing it would let a move pass the cap check by not seeing the " +
    "subtree it is about to carry.",
  "entry-hierarchy.service.ts → ancestorsOf":
    "resolves the ancestor ids ALREADY carried in the node's own path. The ids are not new " +
    "information — the caller's row contains them — and the rows come back as positions rather " +
    "than as content. What the public actually SEES of them is decided by the breadcrumb, which " +
    "names only published parents that pass the reader's gate, storefront included (F-653).",
  "entry-hierarchy.service.ts → descendantsOf":
    "the other direction of the same chain, by indexed prefix, and the same shape of answer.",
  "entry-hierarchy.service.ts → reparentChildrenToGrandparent":
    "lifts a deleted node's children (D44.2), on a delete the caller has already been authorised " +
    "for. An organisation filter here would leave a child pointing at a row that no longer " +
    "exists — the orphan the rule is written to prevent.",
  "entry-hierarchy.service.ts → parentInLocale":
    "resolves a parent's SISTER in another locale, by the parent's own translation group. Same " +
    "shape and same reason as `machine-origin.service.ts → sourcesFor`: a sisterhood group is " +
    "one entry's translations and never spans organisations.",
  "entry-hierarchy.service.ts → composedMovesFor":
    "reads the subtree's slugs to work out which composed URLs changed, so M47 can write the " +
    "redirects (D47.3). Restricted to PUBLISHED rows — a path the public could already reach — " +
    "and narrowing it would leave a live URL moving with no redirect behind it, which is the " +
    "exact failure the two milestones were ordered to prevent.",
  "entry-pin.service.ts → lapseExpiredPins":
    "the scheduled sweep that clears pins whose expiry has passed (M44 T44.4a). Like every other " +
    "sweep listed above it runs from a WORKER on a timer: no request, no actor, no acting " +
    "organisation. Narrowing it would mean choosing one arbitrarily and quietly leaving every " +
    "other tenant's expired pins at the top of their listings for good.",
  "entry.repository.ts → findBreadcrumbNodes":
    "the batched form of `findBreadcrumbNode`, which is the read a breadcrumb has always made. " +
    "Same rows, same `publishedOnly` gate, same public-visibility filter — one query for the " +
    "chain instead of one per level (M44 T44.5b). The organisation is applied per row after it, " +
    "by `entryReaderCheck`, against the reader's storefront (F-653).",

  // --- the read that resolves a SISTER of a row already authorised ----------
  "machine-origin.service.ts → sourcesFor":
    "resolves the sisters of an entry the caller has already read, by their shared " +
    "`translation_group_id`, and returns nothing but `{ id, locale, translationGroupId }` — used " +
    "only to look up a version NUMBER so a marker can be called stale. A sisterhood group is one " +
    "entry's translations and never spans organisations, so narrowing by the acting context " +
    "would change nothing except to make staleness silently un-computable when the group's " +
    "source happened to be filed elsewhere. No content, no title and no id of anything the " +
    "caller has not already got leaves this function.",

  // --- the read that avoids a constraint violation (M45 T45.1a) -------------
  "entry-duplicate.service.ts → duplicateEntry":
    "reads the SLUGS already taken for a (content type, locale), to pick the next free one in the " +
    "`-copy`, `-copy-2` series. Slug uniqueness is instance-wide — `@@unique([contentTypeId, " +
    "locale, slug])` has no organisation column — so a read narrowed by the acting context would " +
    "propose a slug that is free within the tenant and collides in the table, turning a " +
    "duplication into a raw P2002 that no operator can act on. It discloses nothing the " +
    "constraint does not already enforce: a bare boolean about one derived string, never a row, " +
    "an id or a title.",

  // --- #1103: putting a deleted entry back ----------------------------------
  "entry-restore.service.ts → restoreEntryForAdmin":
    "resolves the entry through `findEntryInOrganization` FIRST, so an id out of reach is a 404 " +
    "before anything else is read. What follows is four reads, each with its own answer. The " +
    "re-read inside the transaction is by that same id, already proved to be this caller's. " +
    "The TAKEN-NAME reads must see every organisation, on `takenNamesIn`'s reasoning: the " +
    "partial indexes on `(content_type_id, locale, slug)` and on `url_encode` carry no " +
    "organisation column, so a narrowed read would re-mint a name another tenant holds and lose " +
    "at the index — and they return names, never rows. The ANCESTOR read and the SISTER read are " +
    "narrowed by the restored row's own `organizationId` directly, which is the organisation the " +
    "first read already confirmed; `whereForOrg` would narrow by the actor's, which for an " +
    "`:all_orgs` operator is no narrowing at all and would let an entry re-hang from a node in " +
    "another tenant's tree (#1010's shape).",

  // --- the read a WRITE makes of the row it derives from (M38 T38.1b) -------
  // --- the reconciliation sweep (M38 T38.3c) --------------------------------
  //
  // Not the same reason as the state machine below, and a stronger one. This is
  // an OPERATIONS check asking "does any stock figure disagree with its ledger",
  // and it is the instance's question, not a tenant's — the `audit-log` ruling
  // at the top of this file, applied to stock. Narrowed by the acting context it
  // would report zero drift while another organisation's figures were wrong,
  // which is worse than not running it: a green reconciliation nobody can trust.
  // It returns a comparison, never rows, and reaches no field but the figure.
  "reconcile.ts → reconcileStock":
    "the instance-wide drift report. Narrowing it would hide one tenant's drift behind another's clean result.",

  // --- the back-in-stock waitlist (M38 T38.6a) ------------------------------
  //
  // A PUBLIC join carries no acting organisation, and the unit id it names came
  // from a product page the caller was already served. Each read is addressed by
  // a primary key; none returns a list to a caller.
  "waitlist.ts → publishedUnit":
    "a public join by the unit id a caller named: the unit addressed by that id, then whether its " +
    "product is published, by the unit's translation group (#1278). Both addressed, neither a list.",
  "waitlist.ts → unitOfProduct":
    "a public join by the product a page showed (#1278): the published product by its entry id, " +
    "then that product's own unit by its translation group. Both addressed, neither a list.",
  "waitlist.ts → notifyWaitlistForUnit":
    "reads the unit whose waiters it is about to write to, addressed by id, from a scheduled sweep that has no acting context at all.",
  "waitlist.ts → listOwnWaitlist":
    "the titles of the products the account's own requests name, addressed by the translation " +
    "groups those rows hold; the rows themselves are the account's, `where: { userId }`.",
  "waitlist.ts → productTitleFor":
    "the product's own title for the email body, addressed by the translation group the unit named.",

  // --- serial lookup (M38 T38.2b) -------------------------------------------
  "verification.ts → verifySerial":
    "the PUBLIC verification endpoint. There is no actor, so no `OrgScope` to hand `whereForOrg`; " +
    "the function takes the ONE organisation it looks in as an argument, because serials are " +
    "unique per organisation and an unscoped lookup would answer with whichever tenant happened " +
    "to match. The route passes the storefront's (`storefrontOrganization`, #1106), root's " +
    "when the request named no shop.",
  // 🔴 `verification.ts → lookupSerialForAdmin` was exempted here, and the
  // argument was a real one: "an operator holding a physical object in their
  // hand" asks where the piece went, and narrowing would answer "no such
  // serial" about a piece the instance demonstrably holds.
  //
  // It was written before anybody looked at what the unscoped query actually
  // returns. `InventoryItem`'s own key is `@@unique([organizationId, serial])`,
  // so two organisations may hold the SAME serial BY DESIGN — and
  // `findFirst({ where: { serial } })` then answers with whichever row it met
  // first. #1032 measured it: an operator asking about their own serial was
  // shown another tenant's piece, at another tenant's `acquisitionCostMinor`,
  // with no indication whose it was. That field is excluded from
  // `DISCLOSABLE_FIELDS` and cannot be published by any setting, precisely
  // because this module's own comment calls it "one wrong argument away from
  // publishing what a shop paid for a handbag".
  //
  // So the exemption traded a wrong ANSWER for a cross-tenant disclosure, and
  // it is deleted rather than amended: the read narrows now, and a redundant
  // exemption is a decision nobody re-checks.
  "reservation.repository.ts → markProductSold":
    "picks the specific piece being sold, narrowed by the UNIT — which is narrower than an organisation. See the state-machine note below.",
  "reservation.repository.ts → restockSoldProduct":
    "puts the specific piece back, narrowed by the UNIT. See the state-machine note below.",
  "reservation-admin.service.ts → orderHoldHasItsOwnEnd":
    "reads the expiry of the order a hold belongs to, by the hold's own `orderId`; the hold was read through `loadActiveHold`, inside the operator's organisation (#8: F-091).",
  "reservation.repository.ts → sellPieceToOrder":
    "picks the specific piece sold to one order, narrowed by the UNIT (#8: F-090). See the state-machine note below.",
  "reservation.repository.ts → restockUnit":
    "puts back the piece one order sold, by the id its consumed hold recorded, else narrowed by the UNIT (#8: F-090).",

  // --- serial-tracked items (M38 T38.2a) -------------------------------------
  //
  // Same shape as the state machine below, and the same reason. Each is
  // addressed by a primary key the caller already resolved, none returns a list
  // to a caller, and `receiveItem` reads the UNIT precisely so it can copy the
  // organisation ONTO the item — narrowing it by the acting context is what
  // would let the two disagree, which is the failure the copy exists to avoid.
  "items.ts → receiveItem":
    "takes one piece into stock against a unit the caller resolved, and copies that unit's organisation onto it.",
  "items.ts → moveItem": "moves one piece, addressed by id, with its movement. See the note above.",
  "items.ts → holdItem": "holds or releases one piece, addressed by id. See the note above.",
  "items.ts → listAvailableItems":
    "the pieces of ONE unit that can still be sold — narrowed by the unit, which is narrower than an organisation.",
  "items.ts → listItems":
    "every piece of ONE unit, for its history view — narrowed by the unit. See the note above.",

  // --- the stock state machine (M38 T38.1b/T38.1d, D38.5) --------------------
  //
  // These seven are one mechanism, and the reason is one reason. Every read is
  // addressed by a PRIMARY KEY or by a translation group the caller already
  // resolved through its own scoped, authorised read; none of them returns rows
  // to a caller, and none is a list view — they drive the availability state
  // machine and write a projection back.
  //
  // Narrowing them by the ACTING context would not add a check, it would break
  // checkout. The reservation path runs for CUSTOMERS, whose acting context is
  // not the product's organisation at all, so `whereForOrg` would silently
  // refuse to reserve or sell anything a guest put in a basket. Stock belongs to
  // the organisation its product does, by construction (D38.3) — which is what
  // the unit's own `organizationId` records.
  "reservation.repository.ts → moveUnitAvailability":
    "moves one unit, addressed by id, inside the transaction that is selling it. See the note above.",
  "product-unit.repository.ts → projectToSisters":
    "rewrites the display projection for one translation group. See the note above. Since M79 it is also called for an operator: after a variant is retired, after stock is recorded for a unit, and on an entry save of a product sold by variant. Each of those resolved the unit or the entry in the operator's organisation first, and passes that row's own group. A stop-sell threshold edit (F-458) does the same after its own scoped read of the unit.",
  "reservation.repository.ts → countedAllows":
    "asks whether a counted unit's product, addressed by the unit's own translation group, is still live, inside the transaction holding or selling that unit (#8: F-092). See the note above.",
  "reservation.repository.ts → settleCountedUnit":
    "reads one counted unit, addressed by id, to set its availability from its count and holds, inside the transaction that changed them (#8: F-092). See the note above.",
  "reservation.repository.ts → afterHoldsEnded":
    "reads whether one unit, addressed by the id of the hold that just ended, counts a quantity (#8: F-092). See the note above.",
  "reservation.repository.ts → returnUnitToShelf":
    "reads whether one unit, addressed by the id of the claim line's unit the caller resolved, counts a quantity (#8: F-092). See the note above.",
  "reservation.repository.ts → takeOut":
    "reads the oldest pieces on the shelf of one unit, addressed by id, inside the transaction selling that unit to an order (#8: F-092). See the note above.",
  "reservation.repository.ts → lockIfCounted":
    "locks the counted units among the ones a release is about to free, addressed by the ids of holds the caller already has in its hand (#8: F-092). See the note above.",
  "reservation.repository.ts → countedRoomForCart":
    "reads how much of one counted unit is free, addressed by the id of a unit the caller already resolved for a product found published in the request's storefront, or for a line of the cart the request resolved (#246). The holds it subtracts are every organisation's on purpose: stock is the unit's, and a hold anywhere takes it off the shelf. See the note above.",
  "reservation.repository.ts → unitOf":
    "resolves the unit of a product the caller already authorised: the one the caller names, checked against that product's own group, or the product's own. See the note above.",
  "product-unit.repository.ts → findUnitsForLines":
    "the units a cart's own lines name, by id (M79 T79.5). The cart was resolved from the caller's token or account, and a line's unit was checked against its product when the line was written. Since #1350 the desk reads the units of a DRAFT's own lines the same way: the draft was resolved in the operator's organisation by `findOrderInOrganization`, and each line's unit was checked against its product when the line was written.",
  "product-unit.repository.ts → unitForAdd":
    "the units of ONE product, for the product id a customer is adding (M79 T79.5). `addLineToCart` calls it only after finding that product published in the request's storefront, so a unit is reached exactly where its product is. Since #1350 the desk and the placed-order edit call it too, each only for a product `findProductEntriesByIdsInOrganization` found in the ORDER's organisation.",
  "product-unit.repository.ts → listUnitsForEntry":
    "resolves an entry to its translation group, then its units. See the note above.",
  "product-unit.repository.ts → listUnitsForGroup":
    "one product's units, addressed by the group id the caller resolved. See the note above.",
  "product-unit.repository.ts → mirrorAvailabilityToUnits":
    "copies an availability transition onto one group's units. See the note above.",
  "product-unit.repository.ts → mirrorEntryAvailability":
    "commerce's part of `content.entry.afterSave`, inside `updateEntry`'s transaction, which is " +
    "itself exempt above for the same reason: it re-reads the row being updated to copy an " +
    "availability edit onto that product's stock, and for a product sold by variant puts the " +
    "best of its units back on the entry.",

  "ledger.ts → locationFor":
    "resolves the default stock location for a movement, and is ALREADY narrowed — by the " +
    "organisation of the product the movement is about, read from the unit's own entry one line " +
    "above (D38.3). Routing it through `whereForOrg` would narrow it by the ACTING context " +
    "instead, which is a different organisation whenever an operator moves stock on behalf of " +
    "another, and would file the movement in the wrong place or refuse it outright. A movement " +
    "belongs to the organisation its product does, by construction.",

  "product-unit.repository.ts → ensureImplicitUnit":
    "mints a product's implicit unit from the entry it already belongs to, inside the " +
    "transaction that is reserving or selling it, or for the operator's units list, which " +
    "materialises the unit every product has (#1280). The caller resolved and authorised that entry " +
    "through its own scoped read before calling, and the unit inherits its organisation from it " +
    "by construction (`scoped-tables.ts`). Narrowing here would not add a check — it would mean " +
    "a legitimate reserve silently minting no unit when the acting context did not match, which " +
    "is the same failure the change-history note above describes.",
  "entry.repository.ts → writeEntryTracked":
    "the publish/unpublish writer; reads the entry it is updating, to diff it.",
  "entry.repository.ts → publishEntry":
    "reads `isTemplate` off the row it is about to publish, by primary key, immediately before " +
    "handing that same id to `writeEntryTracked` above (M52 T52.8). There is no acting " +
    "organisation to narrow by: `content-schedule.service` publishes from a worker on a timer, " +
    "which is why the refusal is here and not on the endpoint. Narrowing would not add a check — " +
    "the caller authorised the entry through its own scoped read — it would mean a template " +
    "silently publishing whenever the acting context did not match, and " +
    "`entries_template_never_published` is the floor under both. When a module's " +
    "`content.entry.beforePublish` handler is composed (M76 T76.4), it also reads, by the same " +
    "key, the fields that handler is handed: the same row, for the same reason.",
  "order.repository.ts → updateOrder":
    "reads the order it is updating, to diff it. See the note above. Since M81 T81.8 the write " +
    "that mirrors a gateway's reference onto an order is the payable kind's `onStarted` " +
    "(`order-payable-kind.ts`), for both of the checkout's starts, which called it themselves.",
  "refund-claim.ts → claimOrderRefund":
    "reads the order it is refunding, under its own row lock, to decide the amount from the " +
    "value nobody else can be holding (#573). The read exists BECAUSE it must be the locked one: " +
    "narrowing it would mean a legitimate refund silently claiming nothing when the acting " +
    "context did not match, and a refund that claims nothing after the caller has already been " +
    "authorised is the failure this whole file exists to prevent — money moving without a " +
    'record. 🔴 This entry used to end: the order id "comes from a caller that resolved and ' +
    "authorised the order through its own scoped read (`transitionOrder`, or the claim " +
    'workflow)". `transitionOrder` is exempted two entries up, and ITS reason names ' +
    "`findOrderById` as the read that authorises, which is exempted as well and does not narrow " +
    "— three entries in a row, each resting on the next, the last asserting nothing. Withdrawn " +
    "(#1072). What authorises is the admin HANDLER: every by-id order surface resolves through " +
    "`findOrderInOrganization` before a transition runs (#1052), and a refund is an effect of " +
    "that transition rather than a surface of its own. The read here stays unnarrowed for the " +
    "row-lock reason above, which never depended on a caller.",

  "refund-claim.ts → recordGatewayRefundNotice":
    "reads the order a gateway's refund notice names, under its own row lock, to raise " +
    "`refundedCents` above the locked value and write the attempt for what it adds (#9: F-103). " +
    "The same shape as `claimOrderRefund` " +
    "directly above: the read must be the locked one. The caller is a verified webhook with no " +
    "organisation to narrow by, and found the order by the gateway's own payment reference.",

  "order.repository.ts → findCouponCodesForOrders":
    "the codes of orders the caller already holds (#348), by those orders' ids and the coupon ids on " +
    "them: `listOrders` and `findOrderInOrganization` narrowed the orders. By the organisation as well " +
    "it would leave out a code whose coupon is another's, which the order carries all the same.",
  "redemption.repository.ts → listLiveRedemptionsForOrder":
    "the codes one order still holds, by its id: for the release, which read the order under its " +
    "lock, and for the paid effect, inside the transition that settles it (F-113).",
  "coupon-release.service.ts → releaseOrderCoupon":
    "reads the order it is releasing the code from, under its own row lock, to decide what the " +
    "code was worth from the value nobody else can be holding (M50 T50.6, #284 AC 4). The same " +
    "shape as `claimOrderRefund` directly above and for the same reason: the read exists BECAUSE " +
    "it must be the locked one, and narrowing it would mean a legitimate release silently " +
    "restoring nothing when the acting context did not match — which is the worse failure here, " +
    "since the customer keeps a discount the shop believes it took back. The order id comes from " +
    "an admin route that gated on `coupons.release.create`, and the service resolves the order " +
    "through the repository before opening the transaction.",

  "timeline.service.ts → notifySubject":
    "reads the order whose node was just confirmed, to find who to tell. The caller has already " +
    "passed `assertTargetVisible`, which IS organisation-narrowed, so the id is one this actor " +
    "was permitted to act on; re-narrowing here would only mean a legitimate confirmation " +
    "silently failing to notify the customer. It reads an address and an order number and " +
    "returns neither — the address goes to the notification layer, which sends to it.",

  // --- addressed by something stronger than an organisation ---------------
  "cart.repository.ts → findCartByUserId":
    "the caller's own cart, addressed by their user id AND the storefront's organisation " +
    "through the `(userId, organizationId)` unique (#1106), which the scanner does not read as " +
    "a narrowing.",
  "cart.repository.ts → findCartById":
    "internal, called with an id the caller already resolved through one of the two above.",
  "case.repository.ts → findCaseByTrackingCode":
    "public case tracking, addressed by a secret code. There is no acting organisation on that " +
    "route and the code is the credential.",
  "case.repository.ts → findCaseForUser": "the caller's own case, addressed by their user id.",
  "case.repository.ts → listCasesForUser": "the caller's own cases.",
  "case.repository.ts → listCasesForUserPage": "the caller's own cases.",
  "order.repository.ts → findOrderByNumber":
    "guest order lookup, addressed by order number plus email — the pair IS the credential.",
  "order.repository.ts → findOrderByPaymentIntentId":
    "the Stripe webhook, which acts as the system and knows only the intent id.",
  "order.repository.ts → listOrdersForUserPage": "the caller's own orders.",
  "order.repository.ts → countOrdersForUserByState":
    "the caller's own orders, counted by state for `GET /me/orders/counts`: narrowed by the user id.",
  "order.repository.ts → orderNumbersByIds":
    "the numbers of the orders a wallet's own ledger entries name, for the entry's label; the ids " +
    "come off entries already read in the wallet owner's scope, never off a request.",
  "order.repository.ts → hasPaidOrderForUser": "a fact about the caller's own history.",
  "order.repository.ts → listOrdersFromCart":
    "the orders of the basket the request holds (#275): narrowed by that basket's id, a fact of " +
    "this request, and the service moves only those of its owner (the account, or the hash of the " +
    "guest's cart token). None of it is answered to anybody but the buyer's own order number.",
  "order.repository.ts → cartOrderedMeanwhile":
    "whether the request's own basket has one more order than it had (#356): narrowed by that " +
    "basket's id. The order's id and number are answered to its own buyer alone (`isBuyersOrder`).",
  "order-payment-record.service.ts → reconcilePaidCents":
    "the drift report between an order's stored `paidCents` and its transactions (M39 T39.5d). " +
    "It is an OPERATIONAL check run by the instance, not a read on anybody's behalf: narrowing " +
    "it to one organisation would mean every other tenant's payment totals could drift " +
    "unreported, which is the one thing it exists to prevent. It returns order ids and two " +
    "integers — no name, no email, no money that identifies anybody — and it reports rather than " +
    "repairs, so it cannot change another tenant's data either.",
  "order-payment-return.service.ts → recordPaymentReturned":
    "the locked re-read of an order the same function has just resolved with " +
    "`findOrderInOrganization`, inside the caller's reach, and 404s without. Taken by id under " +
    "the row lock because the amount is decided from it (#573).",
  "order-desk.service.ts → expireStaleDrafts":
    "the scheduled sweep that kills expired drafts (M39 T39.1b). It runs as the SYSTEM on a " +
    "queue, with no acting organisation to narrow by — and narrowing it to one would leave every " +
    "other organisation's forgotten drafts holding their one-of-one pieces for ever, which is " +
    "precisely the failure the sweep exists to prevent. It selects ids and a state key and " +
    "returns a count; nothing crosses a tenant boundary because nothing is returned.",
  "order-desk.service.ts → claimDraftVersion":
    "the version of a draft the caller already reached: `loadDraftAt` found it through " +
    "`findOrderInOrganization` in the same request. It is read by that id, inside the change's " +
    "own transaction, only to say which version won when the conditional claim did not.",
  "ugc-post.repository.ts → writeStatusStated":
    "the moderation writer; reads, by primary key inside its own transaction, the status of the " +
    "post it is about to update, to say whether the review's status moved. The moderator reached " +
    "the post through the scoped admin read before calling (`ugc-admin.service`), and the hold a " +
    "community report triggers (`holdReportedPost`) acts for no moderator's organisation: " +
    "narrowing would make a moderation silently state nothing, not add a check.",
  "cart.repository.ts → findCartWalletHoldKey":
    "one column of the cart the checkout already resolved for its caller, by that cart's id: where the " +
    "search for its next wallet hold key starts. No id comes off a request.",
  "cart.repository.ts → findProductEntriesForDisplay":
    "the picture and the address of the lines a cart already holds, read by the ids of those lines. " +
    "The cart's organisation bounds what could get in there, applied where the line is added, as for " +
    "`findProductEntriesByIds`, which prices the same lines.",
  "unit-offer-change.repository.ts → findPublishedPagesOf":
    "names, in its `commerce.unit.availabilityChanged` event, the pages of the products whose units " +
    "moved: read by the translation groups the drain just took, in its own transaction. The worker " +
    "acts for no organisation, and each event names its own; narrowing would make a shop's stock " +
    "silently state nothing.",
  "entry-price.repository.ts → statePriceChanged":
    "names, in its `commerce.price.changed` event, the product whose price this transaction just " +
    "wrote: read by the entry id of that price row, inside the write's transaction. The panel " +
    "reached the product through its scoped read and the import through its organisation's " +
    "rows before writing; narrowing here would not add a check, it would make a price change " +
    "silently state nothing.",
  "collection.repository.ts → stateItemsChanged":
    "names, in its `content.collection.changed` event, the collection whose members this " +
    "transaction just wrote: read by the primary key the write used, inside the write's " +
    "transaction. The caller reached the collection through its scoped read " +
    "(`findCollectionById`/`findCollectionByKey` above) before writing; narrowing here would " +
    "not add a check, it would make a member's move silently state nothing.",
  "ugc-post.repository.ts → findUgcPostForUser": "the caller's own post.",
  "ugc-post.repository.ts → listUgcPostsForUser": "the caller's own posts.",

  // --- uniqueness pre-checks: must see everything or they mint a duplicate --
  // `asset.repository.ts → findAssetForPolicy` was exempt here until #755, on
  // the argument that "a checksum that matched only within one organisation
  // would re-upload the same bytes for every other one". That argument was
  // about the OBJECT and the exemption was on the ROW, and the two are not the
  // same thing: the object is still shared (`findStoredObjectByChecksum`, below
  // in the storage group), while the row is now per tenant because the unique
  // key is. The read narrows, so the exemption is gone rather than reworded —
  // the redundancy ratchet in this file would fail if it stayed.
  "order.repository.ts → nextOrderNumber":
    "order numbers are unique across the INSTANCE. Narrowing this would mint the same number " +
    "in two organisations.",
  "order.repository.ts → assignOrderNumber":
    "gives a finalised DRAFT its real number (M39 T39.1b), and reads the order it is about to " +
    "number to decide whether it still needs one. Addressed by id, inside the transaction that " +
    "numbers it — narrowing again would mean a legitimate finalisation silently leaving the " +
    "order on its `DRAFT-` number, which is the same failure the change-history notes above " +
    "describe. 🔴 This entry USED TO END \"and reached only through the desk's own " +
    'organisation-narrowed read". That premise is disproved: the sole caller is ' +
    "`finaliseDraftOrder`, whose `loadDraft` calls `findOrderById` — the function #1052 measured " +
    "as NOT narrowed, exempted two entries below on the grounds that its callers never act as " +
    "an organisation, and `order-desk.service.ts` is one of those callers. Two exemptions each " +
    "resting on the other being safe. The write is still deliberately unnarrowed for the reason " +
    "above; what is withdrawn is the claim that something upstream had already narrowed it.",
  "backfill.service.ts → backfillInvoices":
    "a one-time MIGRATION over the whole instance (M40 T40.2d), not a read on behalf of an " +
    "actor. It gives every historical order its stored document, and there is no acting " +
    "organisation to narrow by — it is run from the command line by an operator with the " +
    "database, exactly like the numbering migration beside it. Narrowing it would silently " +
    "leave every other organisation's history without documents, which is the failure the " +
    "insufficiency report exists to make impossible.",
  "entry.repository.ts → referenceExists":
    "a uniqueness pre-check for the product-code generator. T33.5a re-keyed the CLAIM table by " +
    "organisation; this reads entries and must see what the generator could collide with.",
  "entry.repository.ts → listUrlEncodesForType":
    "collision avoidance for url-key generation — returns keys, never rows, and must see every " +
    "key or it mints a duplicate (already exempt from the record-scope rule for the same reason).",
  "content-field.repository.ts → migrateFieldValuesInEntries":
    "the value migration a lossless widening runs (#1088/#1089). A field DEFINITION belongs to a " +
    "content type, and content types are instance-wide — so the entries holding that field are " +
    "spread across every organisation that uses the type. Narrowing this read would convert one " +
    "tenant's values and leave every other tenant's rows holding the old shape, under a " +
    "declaration that now says otherwise: precisely the silent corruption the widening table " +
    "exists to prevent, arrived at from the tenancy side. It runs in the same transaction as the " +
    "declaration write, returns only a count, and is reachable only from an operator who speaks " +
    "for the instance (#1448).",

  "entry-duplicate.service.ts → takenNamesIn":
    "the same reason as `listUrlEncodesForType` directly above, which it replaced for the " +
    "duplication path (#996): collision avoidance for slug AND url-key generation. It returns " +
    "NAMES, never rows — no field of any entry reaches a caller through it. It must see every " +
    "organisation because the constraints it is avoiding do: " +
    "`@@unique([contentTypeId, locale, slug])` and its url-key twin carry no organisation " +
    "column, so the namespace is instance-wide. A read narrowed by organisation here would " +
    "mint a name another tenant holds and lose at the index — trading a disclosure that does " +
    "not exist for a 500 that does.",

  // --- already narrowed, but not through the helper ------------------------
  "shared-fields.ts → claimSharedValues":
    "narrows by organisation through the COMPOUND UNIQUE KEY " +
    "`organizationId_fieldKey_value`, which is what T33.5a re-keyed the claim table to. " +
    "`whereForOrg` returns a `where` fragment and cannot be spread into a findUnique's compound " +
    "key, so the helper is structurally inapplicable here — the narrowing is present and is the " +
    "primary key itself.",

  // --- the storefront: no actor, therefore no acting organisation ----------
  //
  // Since #1106 a public request can NAME a shop (`x-storefront-key`), and the
  // reads below narrow to it when it does — by a `storefront` argument or a
  // check after the fetch, not by an actor's scope, which is why each is still
  // declared here. `test/endpoint/_meta/storefront-reads.test.ts` is what holds
  // every public route to that narrowing.
  "me-dashboard.service.ts → saveArticleForUser":
    "checks that the article a signed-in customer saves is PUBLISHED — the storefront content " +
    "surface with a login attached, not an organisation's back office.",
  "entry.repository.ts → findEntryByUrlEncode": "a public storefront read.",
  "entry.repository.ts → findEntryBySlug": "a public storefront read.",
  "entry.repository.ts → findPublishedGroupIdBySlug": "a public storefront read.",
  "entry.repository.ts → findPublishedGroupIdByUrlEncode": "a public storefront read.",
  "entry.repository.ts → findBreadcrumbNode":
    "the public breadcrumb trail; each parent then passes `entryReaderCheck`, which applies the " +
    "reader's storefront (F-653).",
  "entry.repository.ts → findSisters":
    "addressed by `translation_group_id`, which never spans organisations, by the i18n back office: " +
    "each caller resolved one entry of the group through its own scoped read first. The public " +
    "locale switcher asks `findReadableSisters`, with the reader's gate (#336).",
  "entry.repository.ts → findSisterInLocale":
    "addressed by `translation_group_id` and a locale, not by an organisation. A sisterhood group " +
    "is one entry's translations and never spans organisations, so the group id is the narrower " +
    "key — the same argument `entry-pin.service.ts → writeAcrossGroup` makes below. 🔴 This said " +
    '"the public locale switcher", and five of its six callers are the i18n back office: the ' +
    "translation job, the review queue, the coverage alert, the admin create-a-translation path. " +
    "The entry was not wrong about safety; it was wrong about who calls it, which is the half a " +
    "reader checks the claim against. Surfaced by #972's pin requirement.",
  "entry.repository.ts → listIndexableEntries":
    "the sitemap. One instance serves one sitemap, and narrowing it by an acting organisation " +
    "that does not exist on a public route would empty it.",
  "ugc-post.repository.ts → listApprovedThreadByRoot": "a public comment thread.",
  "ugc-post.repository.ts → listApprovedTopLevel": "public comments.",
  "ugc-post.repository.ts → listApprovedRootComments": "public comments.",
  "ugc-post.repository.ts → countApprovedRootComments": "public comments.",
  "ugc-post.repository.ts → listApprovedDescendants": "a public comment thread.",
  "ugc-post.repository.ts → listApprovedReviews": "public reviews.",
  "ugc-post.repository.ts → countApprovedReviews": "public reviews.",
  "ugc-post.repository.ts → countApprovedComments": "public comments.",
  "ugc-post.repository.ts → ratingBreakdown": "the public rating summary.",
  "ugc-post.repository.ts → ratingSummary": "the public rating summary.",
  "ugc-post.repository.ts → listEntryIdsWithPublicPostsBy":
    "the entries whose public pages showed one account's posts, in every organisation it posted in, to refresh them when the account is deactivated, reactivated or erased (#251).",
  "ugc-post.repository.ts → listApprovedByUser": "a public profile's posts.",
  "ugc-post.repository.ts → countApprovedByUser":
    "how many of them there are — the count beside `listApprovedByUser`, added when the public " +
    "profile page started reporting its page (#531 AC9, via #922). The pair must answer over the " +
    "same set or the page metadata describes a different collection from the rows.",
  "ugc-post.repository.ts → userHasReviewOnEntry":
    "the one-review-per-person guard. Narrowing it would let the same person review the same " +
    "entry once per organisation.",
  "ugc-post.repository.ts → hasRecentDuplicate":
    "the anti-abuse duplicate check. Narrowing it would make the same spam postable once per " +
    "organisation, which is the opposite of what it is for.",
  "cart.repository.ts → findProductEntriesByIds":
    "hydrates the products already in a cart, on the storefront. The CART's organisation is what " +
    "bounds which products could get in there, applied where the line is added — with a " +
    "storefront, through `findProductEntriesByIdsInOrganization` (#1106). 🔴 The order " +
    "desk is a second place lines " +
    "are added, and it applied nothing: it resolved the ids an operator TYPED through this read, " +
    "and an operator in one organisation reserved another's unique piece onto their draft " +
    "(#1115). An id from a request goes through `findProductEntriesByIdsInOrganization` now, in " +
    "the ORDER's organisation; the desk still re-prices the lines already on a draft through " +
    "this one.",
  // --- #984: the organisation surface, which `global_` used to hide entirely --
  //
  // `Membership`, `OrganizationInvitation` and `OrganizationSetting` were
  // declared instance-wide on reasons that were facts about the ROW — "it names
  // its organisation by relation", "it names its organisation in its PRIMARY
  // KEY" — and a fact about the row says nothing about whether any query filters
  // by it, which is the only thing this scanner checks. `scopedTables()` skips
  // instance models, so twelve reads of the three most organisation-shaped
  // models in the schema were never candidates. They are `scoped()` now, and
  // eight of the twelve simply route through `whereForOrg`; these four cannot.
  "organization-setting.repository.ts → findOverride":
    "addressed by the composite primary key `(organizationId, key)`, not filtered by an " +
    "organisation — a `findUnique` has no `where` a predicate can be added to, and the " +
    "organisation is half the address. This is the old model-wide reason, now attached to the " +
    "one function it was actually true of.",
  "organization-setting.repository.ts → findOverridesOfEveryOrganization":
    "the helpdesk chat idle sweep (#183 D6) runs as the SYSTEM every minute over every " +
    "organisation, and asks each one's rows by its own timings. It reads every organisation's " +
    "overrides of the three chat timing keys in one query, so the sweep can ask the database only " +
    "for what is due; narrowed, it would be one read per organisation every minute. The " +
    "resolver applies the same rules as for one organisation, and nothing it reads reaches a " +
    "reader: it becomes due times.",
  "grant-sweep.service.ts → sweepExpiredGrants":
    "the expired-grant sweep (#150) runs as the SYSTEM on a schedule, over every organisation, " +
    "with no actor and no acting context. Narrowing it would leave every other organisation's " +
    "expired memberships in place — a grant outliving its end date, which is the one thing the " +
    "sweep exists to prevent.",
  "membership.service.ts → resolveMemberships":
    "answers which organisations a person belongs to, which is what CHOOSES the acting " +
    "organisation. Narrowing it by one would be circular: the caller has no organisation yet, " +
    "and would get back only the one it had already assumed.",
  "invitation.service.ts → acceptInvitation":
    "resolves an invitation by its TOKEN HASH. The token is the authority and it names its own " +
    "organisation — the invitee has no acting organisation at that moment, which is the point " +
    "of accepting. The address is matched against the signed-in account's before anything is " +
    "granted, and a wrong token and a wrong address answer identically so neither can be probed.",

  // --- delete-guards over an INSTANCE-wide object --------------------------
  //
  // Each protects something the whole instance shares — a currency, an order
  // state — by counting the rows that still depend on it. Narrowing the count
  // to the acting organisation would let A delete an object B's rows sit on,
  // and the guard would report zero while stranding them. A guard over a shared
  // object has to see everything the object is shared WITH.
  //
  // A currency's blockers are checks each unit contributes (`currencyUses`,
  // #1315), handed a read-only client named `db` — a name the corpus filter
  // did not know, so for one commit these reads sat outside this rule and the
  // row they replaced went stale instead (#1331).
  "src/services/commerce/currency-uses.ts → orderCurrencyUse.find":
    "the deactivation and minor-unit blocker for a currency, which is instance-wide. Narrowed, " +
    "one organisation could switch off or rescale a currency another organisation's orders are " +
    "denominated in. It returns a count, never a row.",
  "src/services/commerce/currency-uses.ts → inventoryItemCurrencyUse.find":
    "the minor-unit blocker over acquisition costs (#1331). The currency is the instance's; " +
    "narrowed, one organisation could rescale a currency another's stock is costed in. It " +
    "returns a count, never a row.",
  "src/services/currency/uses/kernel.ts → bulkTranslationRunCurrencyUse.find":
    "the minor-unit blocker over a bulk translation run's recorded cost (#1331). The currency is " +
    "the instance's, and a run's cost in it is rescaled whichever organisation started the run. " +
    "It returns a count, never a row.",
  "order-workflow.repository.ts → countOrdersInState":
    "the in-use check before an order STATE is deleted. The workflow is the instance's; narrowing " +
    "this would strand another organisation's orders in a state that no longer exists.",
  "regeneration.service.ts → regeneratePolicyRenditions":
    "rebuilding the renditions of every asset a POLICY accepted (M36 T36.4b). " +
    "The policy is instance-wide (D36.3), so the set of assets it accepted is " +
    "too — narrowing this to the acting organisation would rebuild one " +
    "tenant's thumbnails and silently leave every other tenant's at the old " +
    "size, with the counts reporting success. It is instance maintenance, not " +
    "a tenant's view of its own library.",
  "asset.repository.ts → assetRelationUsages":
    "what REFERENCES this asset, for the delete guard and the usages read (#935, W8.4). It must " +
    "see every organisation, and that is the point rather than an oversight: the question is " +
    "\u201cwould deleting this break something\u201d, and a reference from another organisation " +
    "breaks just as thoroughly as one from this. A narrowed count would report zero for a " +
    "cross-tenant menu icon and let the delete proceed \u2014 the precise failure the guard " +
    "exists to prevent, and the same reasoning `countOtherAssetsWithChecksum` below is exempt on. " +
    "It returns owner IDS, never a row, a name or any column of one, so what a caller learns is " +
    "a count and a type.",
  "asset.repository.ts → countOtherAssetsWithChecksum":
    "the shared-bytes check before an asset's stored OBJECTS are deleted (M36 " +
    "T36.2c). Storage is instance-wide: two organisations that uploaded the " +
    "same file share a checksum, and every variant key derives from it. " +
    "Narrowing this read would report zero for the other tenant's asset and " +
    "delete the renditions out from under it — which is precisely the failure " +
    "the check exists to prevent.",
  "asset.repository.ts → findStoredObjectByChecksum":
    "the reuse half of the pair above (#739). It answers whether these BYTES are already in the " +
    "object store, and returns a storage key and a MIME type \u2014 never a row, an owner or any " +
    "metadata. It must see exactly what `countOtherAssetsWithChecksum` sees: if the reuse read " +
    "narrowed and the delete check did not, one organisation would upload a second copy of an " +
    "object the other still points at, and the two halves would disagree about whether the " +
    "bytes are shared. Revisit alongside `Asset`'s own scope (#707): if media turns out to be " +
    "instance-wide the question dissolves, and if it does not, this read and the delete check " +
    "move together or not at all.",
  "upload-policy.repository.ts → countAssetsForPolicy":
    "the in-use check before an upload POLICY is deleted (M36 D36.3), the same shape as the two " +
    "above. A policy is instance-wide, so narrowing this would let one organisation delete the " +
    "rule another organisation's assets were accepted under, and the count would report zero " +
    "while stranding them.",
  "upload-policy.repository.ts → countAssetsByPolicy":
    "the same count for a page of policies (#222), so the list and the single read say one number: " +
    "a total of files per instance-wide rule, with no file and no organisation named.",

  // --- the system acting as itself ----------------------------------------
  "order-workflow.repository.ts → findOrdersDueForAutoTransition":
    "the auto-transition sweep, which acts as the system and has no viewer — the same shape as " +
    "the scheduled publish/unpublish sweeps below.",
  "entry.repository.ts → findDuePublish":
    "the scheduled-sweep worker, which acts as the system and has no viewer.",
  "entry.repository.ts → findDueUnpublish":
    "the scheduled-sweep worker, which acts as the system and has no viewer.",

  // --- by-id lookups shared by public and admin paths ---------------------
  //
  // Each is called from BOTH sides — the storefront and the back office — with
  // an id the caller already resolved through a narrowed or a public route.
  // Narrowing them would break the public caller, which has no acting
  // organisation. Where the answer must be organisation-bounded the SERVICE
  // does it: `coupon-cart.service.ts` bounds by the CART's organisation.
  "asset.repository.ts → findAssetById":
    "by-id hydration behind the media library list, which IS narrowed. Its callers are pinned in " +
    '`EXEMPTION_CALLERS` — the prose used to say "ten" and had drifted to thirteen (#1063). ' +
    "**#911 made it fourteen**, `shipping-admin.service.ts`, and the pin is what said so — the " +
    "twin of the `findFormById` entry below and the same decision: a method's `mediaAssetId` was " +
    "checked for EXISTENCE at the write and published as `mediaAssetResolved` on the read, never " +
    "for its contents, and shipping has no acting organisation to narrow by. 🔴 #1093 took it " +
    "back to thirteen: that argument was sound about the READ and wrong about the REFERENCE — an " +
    "instance-wide method could name a company's asset — so shipping goes through " +
    "`findAssetByIdForOrg(id, ROOT_ORGANIZATION_ID)` in `shipping-references.ts` now. #1112 " +
    "found three more instance-wide references on it — a menu icon, a term image, an IMAGE " +
    "setting — and moved all four into `instance-references.ts`, which is what that file " +
    "became: ten callers. M81 T81.8 made it eleven: the receipt's claim moved from the checkout " +
    "to `payment-receipt.service.ts` with its guard (`assetReferenceRefusal`, #1091), since an " +
    "order's claim is one payable kind's among several; and the operator's read of a receipt " +
    "(`offline-payment.controller.ts`) takes the id from the payment's own row after " +
    "`receiptAtTheDesk` decided the operator may review that payment. M81 T81.16 made it " +
    "twelve: `chat-bots/media.ts` reads the asset a chat message carries, and the id is put " +
    "there by the code that composed the message, never by a request; a notification has no " +
    "acting organisation to narrow by.",
  "entry.repository.ts → findEntryById":
    "preview, references, downloads and specs. Its callers are pinned in `EXEMPTION_CALLERS` — " +
    'the prose used to say "ten, most of them public or internal" and had drifted to seventeen ' +
    "modules, ten of the call sites in `entry-admin.service.ts` alone. 🔴 The exemption itself is " +
    "DISPUTED by #1062, which drove a cross-organisation read through it; the pin below records " +
    "who calls it, not that calling it is right. #966, #1010 and #1025 removed the layout, pin and " +
    "sisterhood services " +
    "from that list: both read `findEntryInOrganization` now, which is the sibling this " +
    "exemption's existence keeps making it possible to miss. **#866 removed two more** — " +
    "`entry-coverage.service.ts` and `entry-spec.service.ts` — and they are the two that say what " +
    "the exemption costs: both resolved an ADMIN route's path id here, with the system viewer and " +
    "no organisation clause, and one of them was a WRITE. Neither read anything this exemption's " +
    "prose describes. `entry-term.service.ts` stays, for its post-persist reconciler only; its " +
    "admin write moved.",
  // #679's exemption for `entry.repository.ts → listEntries` was DELETED here,
  // and it is worth saying where its reasoning went rather than just removing
  // it. That entry once claimed "the admin route narrows through those" and was
  // false — `getEntries` called `scopedQuery` with five arguments, so the
  // organisation half of the pair was never built and the admin list served and
  // counted other tenants' entries. M49 corrected the controller and the text.
  //
  // What #680 removes is the need for the entry at all. `listEntries` cannot
  // narrow itself — it serves the public storefront read too, and a public
  // caller has no acting organisation — but it DOES apply the narrowing it is
  // handed, and `organizationAware` can now see that. The claim is no longer
  // prose a reader has to trust: rule A checks that the read applies the
  // fragment, rule B checks that whoever built it put the organisation in, and
  // `test/integration/ownership-filter.test.ts` pins both directions of the
  // behaviour — an alpha-only admin sees only alpha (rows AND `total`, in the
  // Prisma branch and the `?q=` branch), and an `:all_orgs` holder still sees
  // the whole instance.

  // 🔴 This entry used to read "six callers including the public spec read and
  // the shipping delivery-window service." Every word of it was true about a
  // DIFFERENT function: the public spec read calls `spec.repository.ts →
  // findFormById`, an identically-named read over `SpecForm`, which is
  // `global_()` and correctly unscoped. This one had four call sites — the
  // three admin reads in `form-admin.service.ts`, and delivery-window.
  //
  // So the exemption was accurate, and therefore read as considered, and
  // therefore covered three admin callers nobody had considered: #846, a
  // cross-tenant read, edit and DELETE of another organisation's form. The
  // three now use `findFormByIdForOrg`, and one caller is left.
  //
  // The general shape, which cost two bundles: an exemption keyed on something
  // coarser than the thing being exempted. Here the key is a reading function
  // and the decision is per-CALLER, so a new caller inherits an argument made
  // about somebody else's.
  "form-submission.repository.ts → countSubmissionsForForm":
    "one caller: `deleteFormIfEmpty`, reached from `removeForm`, which has already resolved the form inside its own organisation " +
    "before it counts (#847). The count is a safety check on a CASCADE, and the cascade is " +
    "defined by `form_id` alone — so it must see exactly the set the database would delete. " +
    "Narrowing it by the acting organisation would hide any row whose organisation had drifted " +
    "from its form's, which is the one case where the count has to be right.",
  "form.repository.ts → findFormById":
    '🔴 NOBODY, since #1093, and the history is the point. It once read "six callers including ' +
    'the public spec read and the shipping delivery-window service" — every word true of a ' +
    "DIFFERENT function (`spec.repository.ts → findFormById`, over `SpecForm`, which is " +
    "`global_()` and correctly unscoped). Being accurate about the wrong function made it read " +
    "as considered, which is how it came to cover three admin callers nobody had considered: " +
    "#846, a cross-tenant read, edit and DELETE. Those moved to `findFormByIdForOrg`. #911 then " +
    "added a fourth, `shipping-admin.service.ts`, and the caller pin is what said so. Its " +
    "argument was that shipping is INSTANCE-WIDE — the reclassification that deleted seventeen " +
    "offenders from the sweep below — so a method has no acting organisation to narrow by. True, " +
    "and it moved the boundary crossing into the REFERENCE instead: an instance-wide method " +
    "could name an organisation-scoped form, and `formResolved` said it resolved. #1093 narrows " +
    "both shipping callers to the ROOT organisation through `shipping-references.ts` (now " +
    "`instance-references.ts`, #1112) — a " +
    "reference may not point from a wider scope into a narrower one — and this exemption has no " +
    "members now, kept for the archaeology rather than for a caller.",
  "form.repository.ts → findFormBySlug":
    "the case form a case type names, and the admin submissions list, which only uses the id to " +
    "FILTER a list it has already narrowed. Public form rendering, submission and upload read " +
    "through `findPublicForm` now, narrowed to the storefront's organisation (F-056). 🔴 The " +
    "sentence named the storefront and the admin field metadata read it too, with the `admin` " +
    "audience deciding whether a draft was visible and never whose (#1117) — that read is " +
    "`findFormBySlugForOrg` now. Content types and content fields named a form by slug through " +
    "here too, so an instance-wide record could name one company's form (#1112); they resolve " +
    "through `instance-references.ts` now.",
  "order.repository.ts → findOrderById":
    "checkout, the Stripe webhook and the workflow engine. Its callers are pinned in " +
    '`EXEMPTION_CALLERS` — the prose used to say "eleven … all of which act as the system or as ' +
    'the buyer, never as an organisation" and had drifted to nineteen modules including the ' +
    "order desk. #850 and #1052 moved the ADMIN paths off it: the by-id handlers read " +
    "`findOrderInOrganization` now, and what is left here genuinely has no acting organisation. " +
    "The exemption's sentence is true again, which it had not been since the desk was built — " +
    "and the pin is what will say so the next time somebody adds a caller. It did, at the next " +
    "caller: #1022's `claim-evidence.service.ts` acts as the BUYER, refusing with the claim " +
    "route's own 404 unless `order.userId` is the caller — the shape the sentence describes, " +
    "reached by reading the code rather than by the pin passing. 🔴 And it was still not true: " +
    "#1110 found five admin sub-routes on it — payment links, a recorded payment, a coupon " +
    "release, and offline confirm/reject through the related order — because #1052 moved the " +
    "handlers it listed and the pin recorded everything else as it stood. A pin says who calls; " +
    "it cannot say who calls AS AN OPERATOR, which is what `operator-reach.test.ts` (#1065) now " +
    "asks. Those paths resolve through `findOrderInOrganization`; `payment-link.service.ts` keeps " +
    "this read for the PAYER's token and `coupon-release.service.ts` for its re-read after the " +
    "scoped check. The buyer's own reads — claims, claim evidence, the invoice and its documents, " +
    "cancel and withdraw — take the order through `loadMyOrder` in `order-read.service.ts` since " +
    "#878, so the ownership rule has one definition; `order-cancel.service.ts` keeps this read " +
    "only to re-read the order it has just transitioned. M81 T81.8 added the shop's payable " +
    "kind (`order-payable-kind.ts`): it reads what an order owes for the PAYER, who is then " +
    "asked `mayActOnOrder`, and re-reads it for the system once a gateway declined. The " +
    "operator's desk does not come through here: the kind's `review.inReach` is " +
    "`findOrderInOrganization`.",
  "ugc-post.repository.ts → findUgcPostById":
    "public engagement (reactions, replies) as well as moderation.",
  "case.repository.ts → findCaseById":
    "resolves the case a DOCUMENT belongs to, reached from the document id the caller was already " +
    "holding (`caseOfDocument`). 🔴 This used to read \"the admin review path and the user's own " +
    'document upload", and #1065 names it as one of two exemptions that were wrong the day they ' +
    'were written — a reviewer reading it aloud would hear the defect, because "the admin review ' +
    'path" is exactly the caller that must narrow. The admin review path no longer calls it: ' +
    "`getCaseForAdminView`, `changeCaseStatus` and `assignCaseToAdmin` resolve through " +
    "`findCaseInOrganization` since #1062, and what is left is not a surface at all.",
  // The four that replaced `countPaidOrdersWith*` in W3.10 (#829). Each is keyed
  // on `couponId` or `rulebookId`, and a coupon belongs to exactly one
  // organisation — so the KEY is the narrowing. Adding `organizationId` would be
  // a second predicate for the same fact, and the day the two disagreed the
  // count would be wrong in the direction that lets a cap be overspent.
  "redemption.repository.ts → countRedemptionsForCoupon":
    "a coupon's redemption budget, counted on the coupon's own id. The id names one organisation.",
  "redemption.repository.ts → countRedemptionsForCouponAndUser":
    "the same budget for one buyer. Narrowed by the coupon id and the user id, both of which are narrower than an organisation.",
  "redemption.repository.ts → countRedemptionsForRulebook":
    "a CAMPAIGN's redemption budget (M55 T55.4d), counted on the rulebook's own id.",
  "redemption.repository.ts → countRedemptionsForRulebookAndUser":
    "the same campaign budget for one buyer.",
  // The three WRITES beside them — `confirmRedemptionsForOrder`,
  // `releaseRedemptionsForOrder`, `releaseRedemptionForOrderCode` — are
  // deliberately NOT listed. This scanner tracks reads, so an exemption for a
  // write is an exemption whose subject the instrument cannot see, and the
  // staleness clause below rejects it. Listing them "for completeness" is how a
  // registry fills with entries nothing checks.

  // --- hydration for ids an already-narrowed query produced ---------------
  "entry.repository.ts → findEntriesByIds":
    "hydration for ids an already-narrowed query produced; re-narrowing would be a second " +
    "source of truth for the same decision.",
  "asset.repository.ts → findAssetsByIds":
    "hydration for ids the caller already holds. #1022 added two callers, and both hold their ids " +
    "the same way: the claim mapper and the privacy export read `Attachment` rows for claims they " +
    "have already resolved — the claim through its order, the export through the subject's own " +
    "orders — so the bound is the owner, one level up, and it is tighter than the organisation. " +
    "#1129 added a third: `withPosters` reads the poster ids stored on assets the caller already " +
    "resolved, and the database keeps a poster in its video's organisation " +
    "(`assets_poster_matches_video`), so narrowing could exclude no row. #1347 added a fourth, " +
    "the images of a product's option values: the read hydrates `Attachment` rows of the " +
    "product's own option rows, and the write reads the ids an operator names and compares each " +
    "asset's organisation with the PRODUCT's after the read, which is stricter than the " +
    "operator's reach.",
  "asset.repository.ts → findPresentAssetIds":
    "which of the pictures stored on product rows still exist, as ids and nothing of the asset " +
    "(#334): the catalogue's cards and an order's lines, whose rows were narrowed when they were " +
    "read. A company's product may show the instance's own picture, which a narrowing would drop.",
  "entry.repository.ts → findEntryPageKeys": "cache-key busting; the caller already holds the ids.",
  "entry.repository.ts → findEntryTypeKeys":
    "write-time REFERENCE validation — maps id to type key and exposes no content.",
  "entry.repository.ts → findReferencedTitles":
    "narrowed to the organisation of the entry being published, which the caller reached through " +
    "its own scoped read; its first read takes only that organisation, by that id.",
  "entry.repository.ts → findPublishedEntryIds":
    "a publish-time guard over ids the caller supplied; narrowing it would let a restricted " +
    "target silently fail validation instead of being refused.",
  "entry.repository.ts → findEntryForInherit":
    "reads the SOURCE of a translation, whose id the caller resolved through a narrowed path.",

  // --- M60 T60.2: upload grants ---------------------------------------------
  //
  // Four of the seven reads in this repository ARE narrowed and are not here:
  // `findUploadGrantById` takes the caller's scope, and
  // `countGrantsForOrganizationSince` goes through `whereForOrg`. What is
  // exempted below is a spend ceiling, a scheduled sweep, and two reads
  // addressed by a CONTENT-ADDRESSED key — and the last pair is the one worth
  // reading, because narrowing there would not be a harmless extra predicate.
  // It would delete somebody else's bytes.
  "upload-grant.repository.ts → countGrantsForActorSince":
    "a per-ACTOR spend ceiling (T60.3 AC 5). A ceiling one person can reset by switching " +
    "organisation is not a ceiling: the cost of a grant falls on the instance's storage bill " +
    "wherever it was issued, so the count has to be of everything that person was issued.",
  "upload-grant.repository.ts → findStalledConfirmedGrants":
    "the scheduled grant sweep (F-429), which runs from a worker with no acting organisation. " +
    "Narrowing it would sweep one organisation's stalled grants and silently never the rest.",
  "upload-grant.repository.ts → assetHoldsStorageKey":
    "🔒 the check that stops the sweep deleting a LIVE object, and keys are content-addressed, " +
    "so two tenants' identical bytes share one: it must see every organisation, as " +
    "`storageKeyIsLive` does.",
  "composed-address.ts → withComposedPaths":
    "reads the ancestors a row's own path names, by id, to compose its public address. They " +
    "are the row's own chain; the caller decided who may see the row.",
  "short-link.service.ts → shortLinkQrCode":
    "the target of a short link the caller was already allowed to read, by id, to say whether " +
    "it is live (F-425); the link's own organisation scoping is the gate.",
  "upload-grant.repository.ts → findSweepableGrants":
    "the scheduled grant sweep (T60.5), which runs from a worker on a timer and has no acting " +
    "organisation. Narrowing it would mean choosing one arbitrarily and silently never sweeping " +
    "anybody else's abandoned grants — a sweep that appears to work and covers a fraction of " +
    "the instance.",
  "upload-grant.repository.ts → storageKeyIsLive":
    "🔒 the check that stops the sweep deleting a LIVE object, and it must see every " +
    "organisation precisely BECAUSE keys are content-addressed. Two tenants uploading identical " +
    "bytes get one key; a narrowed read would answer 'nothing here' for the other tenant's live " +
    "asset and the sweep would then delete the object out from under it. This is the rare case " +
    "where narrowing is the leak.",
  // --- M60 T60.6: the scan verdict ------------------------------------------
  //
  // All three run from the media-scan WORKER, whose whole input is an asset id
  // it took off a queue. There is no acting operator and no acting
  // organisation, and inventing one would not narrow anything — it would pick
  // a tenant and quietly leave every other tenant's uploads unscanned while the
  // dashboard said scanning was on. Nothing read here reaches a caller: the
  // verdict is written back onto the same row, and the serving rule
  // (`resolution.ts`) is what a request goes through.
  "scan.service.ts → recordVerdict":
    "writes the verdict back onto the asset the job named. The id came from the job, which came " +
    "from the upload that created the row — the read is the write's own target, not a lookup.",
  "scan.service.ts → alertOnSustainedFailure":
    "counts consecutive FAILED verdicts ACROSS the instance, because a scanner that is down is " +
    "down for everybody. Narrowed, the streak would be split per tenant and an instance-wide " +
    "outage would never reach the threshold that raises the alarm.",
  "scan.service.ts → scanAsset":
    "reads the asset the job named so it can fetch its bytes. Same id, same row, no listing — " +
    "and a scanner that only scanned one organisation's uploads would be worse than none, " +
    "because the record would still say the file had been through it.",

  "upload-grant.repository.ts → findConfirmedGrantForKey":
    "the same content-addressed key, asked so a re-confirm returns the existing answer instead " +
    "of writing a second asset for bytes that are already stored. It reads only the grant's own " +
    "status; nothing about the other organisation's row reaches a caller.",
  "export-bundle.ts → buildExportBundle":
    "a data-subject export, which is by PERSON and not by tenant. Somebody who acted in two " +
    "organisations on one instance has a right to all of it, and narrowing this would hand them " +
    "an incomplete answer to a legal request while looking like a complete one. The narrowing " +
    "that does apply is the subject's own id, which is tighter than an organisation filter.",

  // --- #1006: a short link's ROW is the organisation's, its KEY the instance's
  // --- #1106: a storefront key is what CHOOSES the organisation ------------
  "storefront-key.service.ts → resolveStorefrontKey":
    "resolves `x-storefront-key` to its organisation. There is no organisation to narrow by " +
    "yet: finding it is the read's whole job, and the key, which is unique across the " +
    "instance, is the only input. What it returns is an organisation id the caller then " +
    "narrows by, never a row of that organisation's data.",

  "short-link-resolver.ts → resolveShortLink":
    "the public `/s/{key}` follow. A guest has no organisation, and the key is unique across " +
    "the instance precisely so that one path goes to one place — the resolver has to find the " +
    "link whoever owns it, or the printed code on a tenant's box would not work.",
  "short-link.service.ts → resolveKey":
    "the collision check for a key being claimed. The namespace is the instance's (`key " +
    "@unique`), so a key held by another organisation IS taken; narrowing this would report it " +
    "free and turn the claim into a unique-constraint 500. What it discloses is only that a " +
    "public key exists — a manual key is refused for a non-public target (AC1), so a guest " +
    "following the path learns the same thing.",
};

/**
 * The calling modules of every exemption whose reason rests on WHO calls it (#1063).
 *
 * 🔴 A justification that counts callers is only ever true on the day it is
 * written. Audited over the four entries in this map that stated a number:
 * three had drifted — `findOrderById` eleven → nineteen modules,
 * `findEntryById` ten → seventeen, `findAssetById` ten → thirteen — and the one
 * that was still accurate, `findFormById`, was accurate because #846 rewrote it
 * in the same change that fixed its defect. Nothing re-reads the prose, and a
 * new caller is neither a rename nor a move, so the key does not change and the
 * exemption carries on meaning something it stopped meaning.
 *
 * Pinning the MODULES rather than the count, for the reason a pinned count
 * always wants: the number survives a swap and the membership does not. An
 * added caller fails here by name, which is the event the prose could not see.
 *
 * **What this cannot check.** Most entries in the map above justify themselves
 * by the NATURE of a call — "the caller's own cart", "a public storefront read",
 * "acts as the system". That is a human judgement about intent, not a fact about
 * the source, and no assertion here settles it. It is also the claim that failed
 * on `findOrderById`, whose callers stayed callers and stopped acting as the
 * system. Those entries are unpinned on purpose; their being unpinned is not
 * evidence that they were checked.
 */
const EXEMPTION_CALLERS: Record<string, readonly string[]> = {
  // `requireOwnExportSchedule`, which compares the row's organisation, and the worker's record of a
  // run it made itself.
  "export-schedule.repository.ts → findExportScheduleById": [
    "src/services/export/schedule-access.ts",
    "src/services/export/schedule.service.ts",
  ],
  // The panel's save, which reached the product through its scoped read, and the price import,
  // which matched the row inside its organisation's rows: each names a product it already holds.
  // Only the checkout, for the cart it is placing an order from.
  "cart.repository.ts → findCartWalletHoldKey": ["src/services/checkout/checkout.service.ts"],
  // Only the cart's own answer, over the lines the cart holds.
  "cart.repository.ts → findProductEntriesForDisplay": ["src/services/cart/cart-line-display.ts"],
  // Only the worker's drain, over the groups it took.
  "unit-offer-change.repository.ts → findPublishedPagesOf": [
    "src/services/inventory/unit-offer-changes.service.ts",
  ],
  "entry-price.repository.ts → statePriceChanged": [
    "src/services/catalog/entry-price-admin.service.ts",
    "src/services/import/definitions/prices.import.ts",
  ],
  "automation.repository.ts → countUsageForActor": [
    "src/services/automation/start-guard.ts",
    "src/services/automation/usage.service.ts",
  ],
  "automation.repository.ts → countUsageSince": [
    "src/services/automation/start-guard.ts",
    "src/services/automation/usage.service.ts",
  ],
  "suggestion-quality.service.ts → recordAnswerVerdict": [
    "src/services/assist/assist.service.ts",
    "src/services/content/translation-review.service.ts",
  ],
  // The person's own read and their own data export. The operator's read of the
  // same history goes through this one, in the same file.
  "activity-feed.service.ts → listSecurityActivity": [
    "src/controllers/auth/account-security.controller.ts",
    "src/services/privacy/export-bundle.ts",
  ],
  // Empty since #1093. An empty pin is not a dead one: it asserts the exemption
  // has no members, which is a stronger statement than the prose above and the
  // thing that fails the day a caller comes back.
  "form.repository.ts → findFormById": [],
  // The sitemap's contributor, the canonical answer, a short link (#264) and an old
  // address's redirect (#304) compose an address from a row's own ancestors; none reads
  // on behalf of a tenant.
  "composed-address.ts → withComposedPaths": [
    "src/services/seo/address-rules.ts",
    "src/services/seo/canonical.service.ts",
    "src/services/seo/entry-paths.ts",
    "src/services/seo/short-link-resolver.ts",
    "src/services/seo/sitemap/contributors.ts",
  ],
  // Found by the rule below rather than by the audit: its reason counts callers
  // and it had no pin. The count is right; the other half of its claim — that
  // `removeForm` resolves the form inside its own organisation first — is a
  // nature claim this file cannot check, and a second caller is exactly what
  // would make it stop being true.
  "form-submission.repository.ts → countSubmissionsForForm": [
    "src/repositories/form/form.repository.ts",
  ],
  "asset.repository.ts → findAssetById": [
    "src/controllers/media/media.controller.ts",
    "src/services/case/case-document.service.ts",
    // M81 T81.16: the asset of a chat message, sent to a messenger by upload.
    "src/services/chat-bots/media.ts",
    "src/services/content/album-download.service.ts",
    "src/services/invoice/render.service.ts",
    "src/services/media/media.service.ts",
    "src/services/order/download-library.service.ts",
    // M81 T81.8: the receipt's claim, guarded (#1091), and the operator's read
    // of the receipt of a payment they may review.
    "src/controllers/payments/offline-payment.controller.ts",
    "src/services/payments/payment-receipt.service.ts",
    "src/services/seo/site-jsonld.service.ts",
    "src/services/ugc/ugc-post.service.ts",
    "src/services/ugc/ugc-profile.service.ts",
  ],
  "entry.repository.ts → findEntryById": [
    "src/services/content/attachment-mirror.ts",
    "src/services/content/content-preview.service.ts",
    "src/services/content/entry-duplicate.service.ts",
    "src/services/content/layout/row-copy.service.ts",
    "src/services/content/reference.service.ts",
    "src/services/content/translate-job.service.ts",
    "src/services/order/order-downloads.service.ts",
    "src/services/taxonomy/entry-term.service.ts",
    "src/services/ugc/ugc-post.service.ts",
    // #960: resolves the content type behind an entry to read ONE number from
    // its config, `ugc.maxDepth`. No field of the entry reaches a caller, and
    // the post whose depth is being judged was resolved with the acting
    // organisation's reach by the caller above it.
    "src/services/ugc/thread-depth.ts",
  ],
  "order.repository.ts → findOrderById": [
    "src/controllers/checkout/payment-link.controller.ts",
    "src/services/checkout/checkout.service.ts",
    "src/services/checkout/payment.service.ts",
    "src/services/checkout/stripe-webhook.service.ts",
    "src/services/coupon/coupon-release.service.ts",
    "src/services/order/order-cancel.service.ts",
    "src/services/order/order-close.service.ts",
    "src/services/order/order-desk.service.ts",
    "src/services/order/order-downloads.service.ts",
    "src/services/order/order-edit.service.ts",
    "src/services/order/order-read.service.ts",
    "src/services/order/workflow/transition.service.ts",
    "src/services/checkout/offline-payment.service.ts",
    "src/services/checkout/payment-link.service.ts",
    "src/services/order/order-payment-settlement.service.ts",
    // M81 T81.8: what an order owes, read for its payer, and the re-read after
    // a gateway's decline. Never an operator's read.
    "src/services/order/order-payable-kind.ts",
    // #9 (F-195): the claim's own order, re-read whole by the effect that
    // takes back what its returned lines granted. The claim was resolved
    // through its scoped read before the transition ran. Never an operator's
    // read of an order by id.
    "src/services/order/claim/effects.ts",
    "src/services/order/order-payment-return.service.ts",
  ],

  // --- #972: every exemption with more than one caller, not only the ones
  // whose prose happens to count them --------------------------------------
  //
  // Measured before it was decided, because #972 asked for the number first:
  // of 186 entries, 65 have no caller this scan can see, 93 have exactly one,
  // and 28 have more than one. Three of those 28 were pinned. The other 25 are
  // below, and adding them was the exercise — two justifications turned out to
  // be silent about an admin caller and one had gone stale in the good
  // direction, all three rewritten above.
  "ledger.ts → recordMovement": [
    "src/repositories/cart/reservation.repository.ts",
    "src/repositories/catalog/product-unit.repository.ts",
    "src/services/import/definitions/stock-movements.import.ts",
    "src/services/inventory/composites.ts",
    "src/services/inventory/cost-of-goods.ts",
    "src/services/inventory/items.ts",
    "src/services/inventory/reconcile.ts",
    // M79 T79.4: an operator's movement for one unit, after the route's own
    // `whereForOrg` read of that unit.
    "src/services/inventory/stock-adjust.service.ts",
    // #132: a transfer between two locations of one unit, after the route's own
    // `whereForOrg` read of that unit and a check that both locations are its
    // organisation's.
    "src/services/inventory/stock-transfer.service.ts",
    "src/services/inventory/stocktake.service.ts",
    "src/services/order/claim/effects.ts",
  ],
  "transition.service.ts → transitionOrder": [
    "src/services/checkout/supersede.ts",
    "src/services/checkout/stripe-webhook.service.ts",
    "src/services/order/order-admin.service.ts",
    "src/services/order/order-cancel.service.ts",
    "src/services/order/order-desk.service.ts",
    "src/services/order/workflow/auto-transition.service.ts",
    "src/services/order/order-payment-settlement.service.ts",
    "src/services/order/order-payment-return.service.ts",
  ],
  "transfer-job.repository.ts → findTransferJobById": [
    "src/lib/queue/workers/transfer-run.worker.ts",
    "src/services/export/export.service.ts",
    "src/services/export/inline-wait.ts",
    "src/services/export/schedule.service.ts",
    "src/services/reports/report-export.service.ts",
  ],
  "purchasable.service.ts → assertMembershipsPurchasable": [
    "src/services/cart/cart.service.ts",
    "src/services/checkout/checkout.service.ts",
  ],
  "repurchase.service.ts → applyMembershipPurchase": ["src/services/order/workflow/effects.ts"],
  "subscription.service.ts → plansOnOrder": [
    "src/services/checkout/checkout.service.ts",
    "src/services/checkout/payment.service.ts",
    "src/services/order/claim/effects.ts",
    "src/services/order/workflow/effects.ts",
  ],
  "invalidation.ts → reportsChangedForUnit": [
    "src/repositories/cart/reservation.repository.ts",
    "src/services/inventory/ledger.ts",
  ],
  "entry-duplicate.service.ts → duplicateEntry": [
    "src/controllers/content/content-entry-admin.controller.ts",
    "src/services/admin-bulk/entries.bulk.ts",
    "src/services/content/entry-translation.service.ts",
  ],
  "reservation.repository.ts → sellPieceToOrder": [
    // #8 (F-090): the sale effect, for the lines of the order being paid, and
    // a line added to an order `loadEditableOrder` resolved in scope.
    "src/services/order/order-edit.service.ts",
    "src/services/order/workflow/effects.ts",
  ],
  // F-113, F-114: a placed order's money, computed again under its lock.
  "order-recompose.ts → lockPlacedOrder": [
    "src/services/coupon/coupon-release.service.ts",
    "src/services/order/order-edit.service.ts",
  ],
  "redemption.repository.ts → listLiveRedemptionsForOrder": [
    "src/services/coupon/coupon-release.service.ts",
    "src/services/order/workflow/effects.ts",
  ],
  "product-unit.repository.ts → projectToSisters": [
    // The purchase path: the group of the unit a hold, a sale or a restock moved.
    "src/repositories/cart/reservation.repository.ts",
    // M79 T79.4 and T79.3: after the service's own `whereForOrg` read of the unit.
    "src/services/inventory/stock-adjust.service.ts",
    "src/services/inventory/unit-admin.service.ts",
    "src/services/inventory/variant-admin.service.ts",
  ],
  "product-unit.repository.ts → findUnitsForLines": [
    // All three read the units of the lines of the cart the request resolved;
    // the cart service names the line a quantity change is for (#246).
    "src/services/cart/cart-lines.ts",
    "src/services/cart/cart.service.ts",
    "src/services/checkout/checkout.service.ts",
    // #1350: the units of the lines of a draft resolved in the operator's organisation.
    "src/services/order/order-desk.service.ts",
    // The units a buyer's own orders' lines name, for their size: the orders
    // were resolved by their owner, the ids are their lines'.
    "src/services/order/customer-order-view.ts",
  ],
  "product-unit.repository.ts → unitForAdd": [
    // After the product was found published in the request's storefront.
    "src/services/cart/cart.service.ts",
    // #1350: after `findProductEntriesByIdsInOrganization` found the product
    // in the order's organisation.
    "src/services/order/order-desk.service.ts",
    "src/services/order/order-edit.service.ts",
  ],
  "product-unit.repository.ts → ensureImplicitUnit": [
    "src/repositories/cart/cart.repository.ts",
    "src/repositories/cart/reservation.repository.ts",
    "src/services/order/order-desk.service.ts",
    // #1278: the sale's own transaction, finding the units its buyer leaves the
    // waitlists of; the order was authorised by the transition that settles it.
    "src/services/order/workflow/effects.ts",
    // #1280: the operator's units list, after its own `whereForOrg` read of the
    // product, so the unit is minted only in the caller's organisation.
    "src/services/inventory/unit-admin.service.ts",
    // F-453: a public join of a published product nobody has stocked yet; the
    // entry was read by its id and its published state, and the unit inherits
    // that entry's organisation, so the join writes nothing for another's.
    "src/services/inventory/waitlist.ts",
    // M79 T79.3: the first variant of a product nothing has used yet, inside
    // the create's transaction and after its own `whereForOrg` read of the
    // product, so the unit it promotes is minted in the caller's organisation.
    "src/services/inventory/variant-admin.service.ts",
  ],
  "entry.repository.ts → publishEntry": [
    "src/services/content/content-schedule.service.ts",
    "src/services/content/entry-admin.service.ts",
  ],
  "order.repository.ts → updateOrder": [
    "src/services/checkout/stripe-webhook.service.ts",
    "src/services/order/order-desk.service.ts",
    "src/services/order/order-edit.service.ts",
    // M81 T81.8: the gateway's reference, mirrored onto the order when an
    // attempt starts. Both of the checkout's starts did this themselves.
    "src/services/order/order-payable-kind.ts",
    "src/services/order/order-payment-record.service.ts",
    "src/services/order/order-payment-settlement.service.ts",
    "src/services/order/order-payment-return.service.ts",
  ],
  "cart.repository.ts → findCartById": [
    "src/services/cart/cart.service.ts",
    "src/services/coupon/coupon-cart.service.ts",
  ],
  "case.repository.ts → findCaseForUser": [
    "src/services/case/case-document.service.ts",
    "src/services/case/case.service.ts",
  ],
  // `entry-duplicate.service.ts` left this list in #996: it used to call this
  // helper once per child, through the MODULE client, and therefore could not
  // see what its own transaction had just written. It now reads both spellings
  // once per namespace through `tx` — see `takenNamesIn` in DELIBERATELY_UNSCOPED
  // below, which inherits this exemption's reasoning verbatim.
  "entry.repository.ts → listUrlEncodesForType": [
    "src/services/content/entry-admin.service.ts",
    "src/services/content/entry-translation.service.ts",
  ],
  // F-054: every public reader of one entry by slug now goes through
  // `findReadableEntry` (in `content-read.service.ts`, beside the detail read),
  // which applies the storefront and the entitlement; the other two call it
  // where the entry is already authorised (the composed page's trail) or is the
  // album, whose purchase grant must be able to open a members-only entry's file.
  "entry.repository.ts → findEntryBySlug": [
    "src/services/content/album-download.service.ts",
    "src/services/content/content-breadcrumb.service.ts",
    "src/services/content/content-read.service.ts",
  ],
  // F-403: the restore claims the codes of the piece it brings back, for the group it came from
  // — the entry's own organisation, through the same compound key the save uses.
  "shared-fields.ts → claimSharedValues": [
    "src/services/content/entry-admin.service.ts",
    "src/services/content/entry-restore.service.ts",
  ],
  "entry.repository.ts → findSisters": [
    "src/services/content/entry-admin.service.ts",
    "src/services/content/entry-coverage.service.ts",
    "src/services/content/entry-translation.service.ts",
  ],
  "entry.repository.ts → findSisterInLocale": [
    "src/services/content/content-i18n-alert.service.ts",
    "src/services/content/entry-admin.service.ts",
    "src/services/content/entry-translation.service.ts",
    "src/services/content/onboarding/onboarding.service.ts",
    "src/services/content/related-entries.service.ts",
    "src/services/content/translate-job.service.ts",
    "src/services/content/translation-review.service.ts",
  ],
  // Added the moment #984's reclassification put this entry in the map: the
  // #972 rule above named it on the next run, which is the mechanism doing its
  // job on an entry that was five minutes old.
  "membership.service.ts → resolveMemberships": [
    "src/plugins/auth.plugin.ts",
    "src/routes/account/me-organizations.routes.ts",
    "src/services/authz/denial-explainer.ts",
    "src/services/remarks/mentions.ts",
    // F-081: a schedule's recipients, as mentions.ts does for a remark's: the
    // membership in the schedule's organisation is what chooses where their
    // rights are read, so the caller again has no acting organisation yet. The
    // same function answers for every job a worker runs for a person (#222).
    "src/services/organization/organization-grants.ts",
    // #182 C5b: whether an assignee can work a conversation, as mentions.ts
    // asks whether a person can read a record: the membership in the
    // conversation's organisation chooses where their rights are read. Moved
    // beside `operatorScopeFor` (#182 C10), where the helpdesk's notices ask
    // the same of each operator they would tell.
    "src/services/helpdesk/core/operator-scope.ts",
    // #182 C10: whether a person's own preference page shows a group gated by
    // a capability (`support_desk`, `helpdesk:work`): each active membership
    // is read as acting there would read it, since the page itself has no
    // acting organisation.
    "src/services/account/notification-preferences.service.ts",
  ],
  "ugc-post.repository.ts → ratingBreakdown": [
    "src/services/content/content-page.service.ts",
    "src/services/ugc/ugc-read.service.ts",
  ],
  "ugc-post.repository.ts → ratingSummary": [
    "src/services/content/content-page.service.ts",
    "src/services/ugc/ugc-read.service.ts",
  ],
  "cart.repository.ts → findProductEntriesByIds": [
    "src/services/cart/cart-lines.ts",
    "src/services/cart/cart.service.ts",
    "src/services/coupon/coupon-cart.service.ts",
    // M79 T79.5: the title of a cart line whose variant was retired, for the
    // refusal that names it. The line is the caller's own cart's.
    "src/services/checkout/checkout.service.ts",
    // F-494: the weights and collections of the products already in the caller's own cart,
    // for the shipping quote the cart page shows.
    "src/services/shipping/cart-quote.service.ts",
    "src/services/order/order-composition.ts",
    "src/services/order/order-desk.service.ts",
    // The products a buyer's own orders' lines name, for their pictures and
    // links: the orders were resolved by their owner, the ids are their lines'.
    "src/services/order/customer-order-view.ts",
  ],
  "redemption.repository.ts → countRedemptionsForCoupon": [
    "src/services/coupon/coupon-cart.service.ts",
    "src/services/coupon/redemption.service.ts",
  ],
  "redemption.repository.ts → countRedemptionsForCouponAndUser": [
    "src/services/coupon/coupon-cart.service.ts",
    "src/services/coupon/redemption.service.ts",
  ],
  "redemption.repository.ts → countRedemptionsForRulebook": [
    "src/services/coupon/coupon-cart.service.ts",
    "src/services/coupon/redemption.service.ts",
  ],
  "redemption.repository.ts → countRedemptionsForRulebookAndUser": [
    "src/services/coupon/coupon-cart.service.ts",
    "src/services/coupon/redemption.service.ts",
  ],
  "form.repository.ts → findFormBySlug": ["src/services/case/case-config.service.ts"],
  "ugc-post.repository.ts → findUgcPostById": [
    "src/services/ugc/ugc-engagement.service.ts",
    "src/services/ugc/ugc-post.service.ts",
    // #960: walks a thread's parent chain to count its depth. It returns a
    // NUMBER, never a row, and the walk starts from a post its caller already
    // resolved through the acting organisation's reach.
    "src/services/ugc/thread-depth.ts",
  ],
  "entry.repository.ts → findEntriesByIds": [
    "src/services/case/case-admin.service.ts",
    "src/services/content/content-read.service.ts",
    "src/services/ugc/ugc-admin.service.ts",
  ],
  "asset.repository.ts → findPresentAssetIds": ["src/services/catalog/catalog-read.service.ts"],
  "asset.repository.ts → findAssetsByIds": [
    "src/services/content/content-read.service.ts",
    "src/services/form/form-submission.service.ts",
    "src/services/inventory/option-media.service.ts",
    "src/services/media/posters.ts",
    "src/services/order/claim/claim.service.ts",
    "src/services/privacy/export-records.ts",
    "src/services/settings/settings.service.ts",
  ],
};

/**
 * The modules that call one repository function, resolved by IMPORT.
 *
 * 🔴 By import, not by name. Two repositories export `findFormById` — one
 * querying `Form`, which is organisation-scoped, and one querying `SpecForm`,
 * which is declared global — and a name-keyed count attributes one's callers to
 * the other. That mistake was made, in this map's own audit, three lines from an
 * entry recording a previous instance of it ("every word of it was true about a
 * DIFFERENT function"). A function is module + name; an identifier is not an
 * address.
 *
 * Bound, stated rather than discovered later: this sees a DIRECT named import
 * of the symbol. A caller reaching the function through a re-export, a namespace
 * import or a dynamic import is invisible here, so the pinned lists are a floor.
 */
function callersOf(repositoryFile: string, fn: string): string[] {
  const moduleFile = repositoryFile.replace(/\.ts$/, ".js");
  const named = new RegExp(`\\b${fn}\\b`);
  const called = new RegExp(`\\b${fn}\\s*\\(`);
  const out: string[] = [];
  for (const file of sourceFiles()) {
    if (basename(file) === repositoryFile) continue;
    const source = readSourceWithoutComments(file);
    const imports = [
      ...source.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g),
    ];
    if (!imports.some((m) => m[2]!.endsWith(`/${moduleFile}`) && named.test(m[1]!))) continue;
    if (!called.test(source)) continue;
    const from = file.indexOf("/src/");
    out.push(from >= 0 ? file.slice(from + 1) : file);
  }
  return out.sort();
}

/**
 * Prose that rests on a caller count, and therefore owes a pinned member list.
 *
 * Kept as a SECOND trigger beside the structural one below: an entry whose
 * reason counts its callers owes a pin even when this scan can see only one of
 * them, because the prose is asserting something about a population the scan's
 * stated bound may not reach.
 */
const COUNT_CLAIM =
  /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|\d+)\s+callers?\b/i;

describe("an exemption that rests on its callers pins them", () => {
  it("still has exactly the callers it was pinned with", () => {
    // 🔴 Collected and asserted ONCE, not asserted inside the loop. The first
    // version stopped at the first drifted entry, so a branch that added
    // callers to four exemptions reported one, went green after one pin was
    // updated, and reported the next — four runs of a nine-second suite to
    // learn something one run already knew. Worse than slow: a reader who
    // fixes the named entry and sees green has been told the sweep is clean
    // when it is not, which is the failure mode this whole file is against.
    const drift: string[] = [];
    for (const [key, pinned] of Object.entries(EXEMPTION_CALLERS)) {
      const [repositoryFile, fn] = key.split(" → ") as [string, string];
      const actual = callersOf(repositoryFile, fn);
      const added = actual.filter((m) => !pinned.includes(m));
      const gone = pinned.filter((m) => !actual.includes(m));
      if (added.length === 0 && gone.length === 0) continue;
      drift.push(
        `${key}\n` +
          (added.length > 0 ? `    added: ${added.join(", ")}\n` : "") +
          (gone.length > 0 ? `    gone:  ${gone.join(", ")}\n` : ""),
      );
    }
    expect(
      drift,
      "an exemption's reason is about WHO calls it, and these callers changed. Re-read each " +
        "justification and decide whether it still holds, then update the pin:\n  " +
        drift.join("  "),
    ).toEqual([]);
  });

  it("pins every exemption whose reason counts its callers", () => {
    // Fail-closed for the NEXT one: a justification saying "six callers" without
    // a pinned list is the same decaying claim, newly written.
    const unpinned = Object.entries(DELIBERATELY_UNSCOPED)
      .filter(([key, reason]) => COUNT_CLAIM.test(reason) && !(key in EXEMPTION_CALLERS))
      .map(([key]) => key);
    expect(unpinned, "a counted justification with no pinned member list").toEqual([]);
  });

  /**
   * 🔴 #972. The trigger above is a property of the SENTENCE — whether somebody
   * happened to write "eleven callers" — and the defect is a property of the
   * CODE. Measured across the map: 28 entries have more than one caller and
   * three of them were pinned, so the mechanism that exists covered three
   * twenty-eighths of the population it is for.
   *
   * More than one caller is the whole condition under which "a new caller
   * inherits an argument made about the others" can happen, and it is a fact
   * this file can compute. #972's own proposal was to re-key the map from
   * `file → fn` to `file → fn ← caller`; the measurement says that is the wrong
   * shape, because 65 of 186 entries have no caller for the scan to key on and
   * 93 have exactly one, where the longer key adds a word and no property.
   *
   * The transitions this makes fail-closed: 1 → 2 callers (the entry becomes
   * pinnable and has no pin), and n → n+1 for every pinned entry. The one it
   * does NOT catch is 0 → 1, which is stated rather than discovered later.
   */
  it("pins every exemption with more than one caller (#972)", () => {
    const owed: string[] = [];
    let multi = 0;
    for (const key of Object.keys(DELIBERATELY_UNSCOPED)) {
      const [repositoryFile, fn] = key.split(" → ") as [string, string];
      if (fn === "*") continue;
      if (callersOf(repositoryFile, fn).length <= 1) continue;
      multi += 1;
      if (!(key in EXEMPTION_CALLERS)) owed.push(key);
    }
    expect(
      owed,
      "an exemption reached from more than one module, with no pinned member list. Read the " +
        "justification against the callers — that reading is the point, and it is what found the " +
        "two entries whose reason was silent about an admin caller — then pin them.",
    ).toEqual([]);

    // Non-vacuity: a `callersOf` that resolved nothing would satisfy the
    // assertion above over an empty population, which is how a registry passes
    // while measuring air.
    expect(multi, "no multi-caller exemption found at all").toBeGreaterThanOrEqual(25);
  });

  it("pins nothing that is not exempted", () => {
    const orphans = Object.keys(EXEMPTION_CALLERS).filter((key) => !(key in DELIBERATELY_UNSCOPED));
    expect(orphans, "a pin whose exemption was removed").toEqual([]);
  });
});

/**
 * A justification that rests on what a CALLER did first (#1072).
 *
 * The measured instance: `assignOrderNumber` was exempt because it was "reached
 * only through the desk's own organisation-narrowed read", and that read is
 * `findOrderById`, exempt two entries below because its callers "never act as
 * an organisation" — with the desk among them. Follow either outwards and you
 * land on the other. Both read as specific, checkable reasons in isolation;
 * together they assert nothing.
 *
 * **Every other instrument in this file inspects a node.** A pinned member
 * list, a caller count, a re-measurement of one entry — each examines an entry
 * alone, which is exactly the frame in which a delegated justification looks
 * sound. The defect lives in the EDGE between two entries, and reading both in
 * one sitting is the only thing that reveals it.
 */
const UPSTREAM_CLAIM =
  /\b(reached only through|already (?:resolved|authorised|narrowed|checked)|the caller has already|caller (?:that )?resolved|upstream)\b/i;

/**
 * Exemptions that rest on an upstream AND name another exempted function, each
 * saying why the reference is not a safety delegation.
 *
 * Measured before the rule was written: four of 187 entries match both halves,
 * and nineteen more rest on an upstream without naming anything — so the rule
 * is scoped to the four it can actually reason about, and the nineteen are
 * recorded in the wave's report rather than pretended about here.
 */
const NOT_A_DELEGATION: Record<string, string> = {
  "src/repositories/helpdesk/desk-write.repository.ts → findDeskTicket":
    "names `findVisibleConversation` for the same reason `readConversationParts` does: it is " +
    "exempted only because the scan cannot see its narrowing (`conversationWhere(scope)`, whose " +
    "first clause is `whereForOrg`), and the caller is held to it by `helpdesk-visible-loads.test.ts`.",
  "src/repositories/helpdesk/desk-write.repository.ts → hasLiveSession":
    "names `findVisibleConversation` as `findDeskTicket` does, and for the same reason: a " +
    "narrowing the scan cannot see, held structurally by `helpdesk-visible-loads.test.ts`.",
  "src/repositories/helpdesk/desk.repository.ts → readConversationParts":
    "names `findVisibleConversation`, which is exempted only because the scan cannot see its " +
    "narrowing: its `where` is `conversationWhere(scope)`, whose first clause is `whereForOrg`. " +
    "The caller is held to it structurally by `helpdesk-visible-loads.test.ts`, not by trust.",
  "machine-origin.service.ts → sourceDigestsFor":
    "names `sourcesFor` to say where the ids came from, not to borrow a narrowing from it. Its " +
    "own argument stands alone and is about the RETURN VALUE: a sixteen-character digest answers " +
    '"has this sentence changed" and cannot answer "what does it say", so there is nothing for a ' +
    "narrowing to protect.",
  "entry-pin.service.ts → writeAcrossGroup":
    "names `machine-origin.service.ts → sourcesFor` as a COMPARISON — same shape, same reason — " +
    "rather than as a dependency. Its own argument is that a sisterhood group is one entry's " +
    "translations and never spans organisations, so `translation_group_id` is the narrower key. " +
    "That holds whatever `sourcesFor` does.",
  "refund-claim.ts → claimOrderRefund":
    "🔴 this one DID delegate, and to a two-hop chain: it claimed the order was authorised " +
    'upstream by `transitionOrder`, whose own entry says `findOrderById` is "the read that ' +
    'authorises", and `findOrderById` does not narrow. Three entries in a row, each pointing at ' +
    "the next, the last one asserting nothing — the #1072 shape one hop longer than the instance " +
    "the issue was filed for, and invisible to every pin because all three counts were right. " +
    "The leg is withdrawn and rewritten: what authorises is the admin HANDLER, which resolves " +
    "through `findOrderInOrganization` before any transition runs (#1052), and the refund is an " +
    "effect of a transition rather than a surface of its own. The read itself stays unnarrowed " +
    "for its own reason, which is about the row lock and never depended on the caller.",
  "order.repository.ts → assignOrderNumber":
    "names `findOrderById` in order to record that a previous version of this entry delegated to " +
    "it and that the delegation was WITHDRAWN (!269). A reference that documents a disproved " +
    "claim is the opposite of a delegation, and deleting the sentence would delete the only " +
    "trace of the measurement.",
};

describe("an exemption does not rest on another exemption (#1072)", () => {
  const exemptedFunctions = new Set(
    Object.keys(DELIBERATELY_UNSCOPED)
      .map((key) => key.split(" → ")[1]!)
      .filter((fn) => fn !== "*"),
  );

  /** Entries whose reason rests on an upstream AND names another exempted function. */
  function delegating(): string[] {
    return Object.entries(DELIBERATELY_UNSCOPED)
      .filter(([key, reason]) => {
        if (!UPSTREAM_CLAIM.test(reason)) return false;
        const self = key.split(" → ")[1]!;
        return [...exemptedFunctions].some(
          (fn) => fn !== self && new RegExp(`\\b${fn}\\b`).test(reason),
        );
      })
      .map(([key]) => key);
  }

  it("declares every justification that leans on another exempted function", () => {
    const undeclared = delegating().filter((key) => !(key in NOT_A_DELEGATION));
    expect(
      undeclared,
      "a justification that rests on what a caller did first, naming a function that is ITSELF " +
        "exempted — which is to say, naming something that does not narrow. Say why the " +
        "reference is not a delegation, or make the entry stand on its own.",
    ).toEqual([]);
  });

  it("declares nothing that no longer leans", () => {
    const current = new Set(delegating());
    expect(
      Object.keys(NOT_A_DELEGATION).filter((key) => !current.has(key)),
      "a declaration for an entry that no longer names another exemption: the prose was rewritten " +
        "and the note outlived it",
    ).toEqual([]);
  });

  it("is not vacuous", () => {
    // The rule is only worth anything if the predicate finds the population it
    // was measured over. Four, at the time of writing.
    expect(delegating().length).toBeGreaterThanOrEqual(4);
    expect(exemptedFunctions.size).toBeGreaterThanOrEqual(150);
  });
});

/**
 * Every `scopedQuery(...)` call in a module, with its argument count and the
 * function it sits in.
 *
 * Arguments are counted by walking the balanced parentheses and splitting on
 * TOP-LEVEL commas, because five of the six real arguments routinely carry
 * commas of their own — `Prisma.raw('"author_id"')`, a nested call, an object
 * literal. Counting commas would read a five-argument call as six and pass it,
 * which is the shape of failure this rule exists to catch.
 *
 * Comments are stripped first: every real call site has a multi-line comment
 * INSIDE its argument list explaining the placeholder owner field, and those
 * comments contain commas and parentheses.
 */
export function scopedQueryCalls(source: string): { enclosing: string; args: number }[] {
  const code = withoutComments(source);
  const blocks = functionBlocks(code);
  const out: { enclosing: string; args: number }[] = [];
  const CALL = /(?<![.\w])scopedQuery\s*\(/g;
  for (const match of code.matchAll(CALL)) {
    // The declaration itself is `export function scopedQuery(`, and it is not a
    // call. It lives in `src/services/authz/scope.ts` and would otherwise
    // report six parameters, which is right for the wrong reason.
    if (/\bfunction\s+$/.test(code.slice(Math.max(0, match.index - 20), match.index))) continue;
    const args = countArguments(code, match.index + match[0].length);
    if (args === null) continue;
    const enclosing =
      [...blocks].reverse().find((b) => code.indexOf(b.source) <= match.index)?.name ??
      "(top level)";
    out.push({ enclosing, args });
  }
  return out;
}

/**
 * Top-level arguments from just after an opening parenthesis to its match.
 *
 * Segments, not commas: prettier writes a TRAILING comma on every multi-line
 * call in this codebase, so `commas + 1` would report seven arguments for six
 * and wave a five-argument call through. String and template literals are
 * skipped too — `Prisma.raw(\`"author_id"\`)` is one of the six and its quotes
 * must not be read as structure.
 *
 * Returns null on an unbalanced source rather than a number: a parse that ran
 * off the end of the file and returned a count would be a silent wrong answer,
 * and this rule's whole subject is checks that look thorough.
 */
function countArguments(code: string, from: number): number | null {
  let depth = 0;
  let current = "";
  const segments: string[] = [];
  for (let i = from; i < code.length; i += 1) {
    const c = code[i]!;
    if (c === '"' || c === "'" || c === "`") {
      const end = endOfLiteral(code, i);
      if (end === null) return null;
      current += code.slice(i, end + 1);
      i = end;
      continue;
    }
    if (c === ")" && depth === 0) {
      segments.push(current);
      return segments.filter((segment) => segment.trim() !== "").length;
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (c === "," && depth === 0) {
      segments.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  return null;
}

/** The index of the closing quote of the literal starting at `start`. */
function endOfLiteral(code: string, start: number): number | null {
  const quote = code[start];
  for (let i = start + 1; i < code.length; i += 1) {
    if (code[i] === "\\") {
      i += 1;
      continue;
    }
    if (code[i] === quote) return i;
  }
  return null;
}

describe("scoped reads take the organisation into account (M33 T33.5b AC5 · T33.5c)", () => {
  const FILES = sourceFiles();

  /**
   * Every model a read could narrow, not only the ones an organisation owns.
   *
   * An instance-owned model that is stamped with an organisation (`AuditLog`,
   * `ModelUsage`) was outside this list, so no read of it was examined in any
   * file, and an operator-facing one that ignored the organisation passed as
   * quietly as one that had a reason to. Being the instance's is a reason, and
   * a reason is written down beside the read.
   */
  const NARROWABLE = modelsNeedingColumn();

  /** Models with an `organizationId` in the schema that no read could narrow by, and why. */
  const COLUMN_NARROWS_NOTHING: Record<string, string> = {
    Remark:
      "a note on an account records where it was written, and only those are narrowed by it, in " +
      "`remark.service.ts` (`ownNotes`), with null for the instance's. A note on any other record " +
      "is reached through that record.",
    MessageOverride: "a CHECK holds the column null: the table is the instance's wording only.",
    OrganizationKeyClaim:
      "the registry of keys across organisations; the column says who claimed the key, and the " +
      "one question asked of it is whether anybody has.",
    ShortLinkKeyClaim: "the same registry for retired short-link keys, which are the instance's.",
  };

  it("examines every model that carries an organisation column", () => {
    const withColumn = [...schemaModels()]
      .filter(([, body]) => /^\s+organizationId\s/m.test(body))
      .map(([model]) => model);
    expect(withColumn.length).toBeGreaterThan(40);
    const unexamined = withColumn.filter(
      (model) => !NARROWABLE.includes(model) && !(model in COLUMN_NARROWS_NOTHING),
    );
    expect(
      unexamined,
      `these carry an organisation column and no read of them is examined here. Declare the ` +
        `column in scoped-tables.ts (\`filterColumn\` for an instance-owned model), or say in ` +
        `COLUMN_NARROWS_NOTHING why it narrows nothing:\n  ` +
        unexamined.join("\n  "),
    ).toEqual([]);
  });

  it("scans the whole source tree, so the rule below is not vacuous", () => {
    // T33.5b asserted `> 4` models resolved a repository. Nine did, so it passed
    // while silently skipping six — the assertion was weak enough to hide the
    // hole it existed to rule out. This one pins the corpus instead.
    expect(FILES.length).toBeGreaterThan(300);
    expect(FILES.some((f) => f.startsWith("src/repositories/"))).toBe(true);
    expect(FILES.some((f) => f.startsWith("src/services/dashboard/widgets/"))).toBe(true);
    expect(FILES.some((f) => f.startsWith("src/services/admin-search/"))).toBe(true);
    expect(FILES.every((f) => !f.startsWith("src/generated/"))).toBe(true);
  });

  /** `file.ts → fn`, or `file.ts → *` for a whole module. */
  function exemptionFor(file: string, fn: string): string | undefined {
    const base = file.slice(file.lastIndexOf("/") + 1);
    return (
      DELIBERATELY_UNSCOPED[`${file} → ${fn}`] ??
      DELIBERATELY_UNSCOPED[`${base} → ${fn}`] ??
      DELIBERATELY_UNSCOPED[`${base} → *`]
    );
  }

  /** The KEY that exempts this block, if one does — for reporting, not deciding. */
  function exemptionKeyFor(file: string, fn: string): string | undefined {
    // A path key first: where a basename is shared (every domain's
    // `reference-data.ts`), the entry must say which file it means.
    if (DELIBERATELY_UNSCOPED[`${file} → ${fn}`]) return `${file} → ${fn}`;
    const base = file.slice(file.lastIndexOf("/") + 1);
    if (DELIBERATELY_UNSCOPED[`${base} → ${fn}`]) return `${base} → ${fn}`;
    // A wildcard covers a whole module on one argument and is not made
    // redundant by one of its blocks happening to narrow.
    return undefined;
  }

  /** Every (file, block, model) triple where a scoped model is read. */
  function scopedReads(): { file: string; block: Fn; model: string }[] {
    const out: { file: string; block: Fn; model: string }[] = [];
    const delegates = NARROWABLE.map((m) => [m, delegateOf(m)] as const);
    for (const file of FILES) {
      const source = readSource(file);
      // The corpus filter is shared with the parent-scoped rule (#688): one
      // widening, not two, so a file that becomes visible to one becomes
      // visible to both.
      if (!couldReadAModel(source)) continue;
      for (const block of functionBlocks(source)) {
        for (const [model, delegate] of delegates) {
          if (readsModel(block, delegate)) out.push({ file, block, model });
        }
      }
    }
    return out;
  }

  it("reads the files it claims to, so a green cannot mean 'never looked'", () => {
    // A fail-closed registry has TWO ways to fail open, and only one of them is
    // catchable by sabotage: it can examine a thing and reach the wrong
    // verdict, or it can never examine the thing at all. Nothing catches the
    // second, because there is no verdict to be wrong — the offender list is
    // empty either way and the green looks identical.
    //
    // This rule had the second kind. `scopedReads()` skipped any file that did
    // not contain the literal `prisma.`, and two files read scoped models
    // through a transaction client — so seven reads sat outside the corpus and
    // the rule reported nothing about them for as long as they existed.
    //
    // So the corpus is asserted, not only the verdicts.
    const files = new Set(scopedReads().map((r) => r.file));
    expect(
      files.size,
      "the corpus shrank — a file that used to be read no longer is",
    ).toBeGreaterThan(50);
    // The two the substring filter used to skip. Named rather than counted,
    // because a count survives one file leaving and another arriving.
    expect(files).toContain("src/services/import/definitions/prices.import.ts");
    expect(files).toContain("src/services/reports/invalidation.ts");
    // And one it always read, so a filter widened into nonsense fails here too.
    expect(files).toContain("src/repositories/content/entry.repository.ts");
  });

  it("keys exemptions by a basename that identifies exactly one file", () => {
    // The map is keyed `basename → fn` and the tree now has ~400 files in it.
    // Two files sharing a basename would share an exemption — one of them
    // silently, which is the failure mode this whole file exists to prevent.
    const seen = new Map<string, Set<string>>();
    for (const { file } of scopedReads()) {
      const base = file.slice(file.lastIndexOf("/") + 1);
      (seen.get(base) ?? seen.set(base, new Set()).get(base)!).add(file);
    }
    // A shared basename is harmless while every entry for it is keyed by path;
    // it is a shared exemption the moment one is keyed by the basename alone.
    const bare = new Set(Object.keys(DELIBERATELY_UNSCOPED).map((key) => key.split(" → ")[0]!));
    const collisions = [...seen.entries()]
      .filter(([base, paths]) => paths.size > 1 && bare.has(base))
      .map(([base, paths]) => `${base}: ${[...paths].join(", ")}`);
    expect(
      collisions,
      `two files that read a scoped model share a basename, so they share an exemption. ` +
        `Re-key those entries by path:\n  ` +
        collisions.join("\n  "),
    ).toEqual([]);
  });

  it("every read of a scoped model narrows by organisation, or says why not", () => {
    const offenders: string[] = [];
    for (const { file, block, model } of scopedReads()) {
      if (organizationAware(block)) continue;
      if (exemptionFor(file, block.name)) continue;
      offenders.push(`${file} → ${block.name}  [${model}]`);
    }
    // AC5, literally. T33.5b also ended at `toEqual([])`, but that zero was
    // measured over nine of the fifteen models, one file each, and never over a
    // callback. Widening the corpus to the whole tree put it back to 56.
    //
    // 56 → 48 (dashboard) → 41 (search, reports) → 31 (i18n coverage) → 18
    // (bulk, shared fields, and the reads classified as must-not-narrow) → 1
    // once shipping and campaigns were reclassified as instance-wide, which
    // deleted seventeen of them rather than narrowing them → 0.
    expect(
      offenders,
      `these read a scoped model without going through \`whereForOrg\`/\`sqlForOrg\`. Route the ` +
        `read through the helper, or add it to DELIBERATELY_UNSCOPED in this file WITH the reason ` +
        `it must see every organisation:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("no exemption is redundant — the read it covers is not already narrowed", () => {
    // #680 AC4, done mechanically rather than by assertion. "Every exemption
    // was re-read" is a claim nobody can check and nobody can repeat next
    // quarter; this is the same sweep as a ratchet.
    //
    // It matters because the widened predicate CHANGES which exemptions are
    // load-bearing. A read that only ever qualified through an exemption may
    // now qualify on its own — and an exemption left standing over a read that
    // does not need it is the thing #679 was: a written decision that stops
    // anybody re-checking the code beneath it.
    const redundant: string[] = [];
    for (const { file, block } of scopedReads()) {
      if (!organizationAware(block)) continue;
      const key = exemptionKeyFor(file, block.name);
      if (key) redundant.push(`${key}  (${file})`);
    }
    expect(
      [...new Set(redundant)].sort(),
      `these reads narrow by organisation on their own and are ALSO exempted. Delete the ` +
        `exemption — an entry that covers a read which does not need it is a decision nobody ` +
        `will re-check:\n  ` +
        [...new Set(redundant)].sort().join("\n  "),
    ).toEqual([]);
  });

  it("every declared exemption names a block that still exists", () => {
    // A stale exemption is a hole: the name it protects is gone, and the entry
    // sits there looking like a decision somebody made about today's code.
    const present = new Set<string>();
    for (const { file, block } of scopedReads()) {
      const base = file.slice(file.lastIndexOf("/") + 1);
      present.add(`${base} → *`);
      present.add(`${base} → ${block.name}`);
      present.add(`${file} → ${block.name}`);
    }
    const stale = Object.keys(DELIBERATELY_UNSCOPED).filter((k) => !present.has(k));
    expect(
      stale,
      `these are exempted and no longer exist. Remove them, or fix the name:\n  ` +
        stale.join("\n  "),
    ).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Rule B — whoever BUILDS the narrowing put the organisation into it.
  //
  // The rule above accepts a read that applies a `ScopedQuery` it received.
  // That is the correct answer to #680 and it is only half of one: a caller can
  // hand a read a `ScopedQuery` with no organisation in it at all, and the read
  // still applies it, still looks narrowed, and still returns every tenant's
  // rows.
  //
  // That is #679 exactly. `getEntries` called `scopedQuery` with FIVE
  // arguments; `scopedQuery` treats an absent sixth as a DECLARATION that the
  // caller reads every organisation rather than as a default; `listEntries`
  // spread precisely that. A registry carrying only rule A would have passed
  // the leak it exists to catch.
  //
  // So: accepting the parameter is not the property, applying it is not the
  // whole property either, and building it correctly is not optional.
  // -------------------------------------------------------------------------

  /**
   * Call sites that may build a `ScopedQuery` without an acting organisation,
   * each with its reason.
   *
   * Empty on purpose, and it should stay that way: the only honest entry would
   * be a caller that genuinely has none — a worker on a timer — and such a
   * caller reads every organisation, which is a decision loud enough to belong
   * in `DELIBERATELY_UNSCOPED` beside the read it feeds rather than here.
   */
  const SCOPE_BUILT_WITHOUT_ORGANIZATION: Record<string, string> = {};

  it("every scopedQuery call passes the acting organisation", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const source = readSource(file);
      for (const call of scopedQueryCalls(source)) {
        if (call.args >= 6) continue;
        if (SCOPE_BUILT_WITHOUT_ORGANIZATION[`${basename(file)} → ${call.enclosing}`]) continue;
        offenders.push(`${file} → ${call.enclosing}  (${call.args} arguments)`);
      }
    }
    expect(
      offenders,
      `these build a ScopedQuery with no acting organisation. In \`scopedQuery\` an omitted ` +
        `sixth argument is not a default — it DECLARES that the caller reads every ` +
        `organisation, and a read that applies the fragment then looks narrowed and is not ` +
        `(#679). Pass the acting organisation, or declare the call in ` +
        `SCOPE_BUILT_WITHOUT_ORGANIZATION with the reason it has none:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("finds the scopedQuery calls it claims to check, so the rule is not vacuous", () => {
    // The rule above passes trivially against a parser that matches nothing —
    // the "a green that means not measured" shape. Pin the corpus.
    const found = FILES.flatMap((file) =>
      scopedQueryCalls(readSource(file)).map((c) => `${basename(file)} → ${c.enclosing}`),
    );
    expect(found.length).toBeGreaterThanOrEqual(5);
    expect(found).toContain("content-entry-admin.controller.ts → getEntries");
    expect(found).toContain("gate.ts → resolveExportScope");
  });

  it("counts a call's arguments rather than its commas", () => {
    // Nested calls and object literals carry commas of their own, and
    // `Prisma.raw('"author_id"')` is one of the six. A comma count would read
    // this as more arguments than it has and pass a five-argument call.
    expect(scopedQueryCalls(fixture("scoped-query-six-arguments.txt"))[0]?.args).toBe(6);
    expect(scopedQueryCalls(fixture("scoped-query-five-arguments.txt"))[0]?.args).toBe(5);
  });

  it("the audit log is the instance's, and its reads are examined all the same", () => {
    expect(tableScope().AuditLog?.scope).toBe("instance");
    expect(scopingColumns()).not.toContain("AuditLog");
    const readers = scopedReads()
      .filter((read) => read.model === "AuditLog")
      .map((read) => `${basename(read.file)} → ${read.block.name}`);
    expect(readers).toContain("audit-log.repository.ts → listAuditLogs");
    expect(readers).toContain("dashboard-ops.repository.ts → auditFeed");
    expect(readers).toContain("support-visit.service.ts → listSupportVisits");
  });

  // -------------------------------------------------------------------------
  // The rule proved against files that break it.
  // -------------------------------------------------------------------------

  const fixture = (n: string) => readFileSync(join(FIXTURES, n), "utf8");

  it("flags a read that ignores the organisation", () => {
    const [block] = functionBlocks(fixture("org-read-unscoped.txt"));
    expect(readsModel(block!, "entry")).toBe(true);
    expect(organizationAware(block!)).toBe(false);
  });

  it("passes the same read once it narrows through the helper", () => {
    const [block] = functionBlocks(fixture("org-read-scoped.txt"));
    expect(readsModel(block!, "entry")).toBe(true);
    expect(organizationAware(block!)).toBe(true);
  });

  // -----------------------------------------------------------------------
  // The second form of narrowing (#680), proved against files that break it.
  //
  // Four of these five fixtures pass rule A's predicate to the eye — each one
  // names `scope`, four name `scope.where`, and a reviewer skimming any of them
  // would read "narrowed". Only two apply it.
  // -----------------------------------------------------------------------

  it("passes a read that SPREADS a ScopedQuery it received", () => {
    const [block] = functionBlocks(fixture("org-read-scope-applied.txt"));
    expect(readsModel(block!, "entry")).toBe(true);
    // Never names the helper — this is the case the old regex could not see.
    expect(block!.source).not.toContain("whereForOrg");
    expect(organizationAware(block!)).toBe(true);
  });

  it("passes the raw-SQL half of the same pair", () => {
    const [block] = functionBlocks(fixture("org-read-scope-sql-applied.txt"));
    expect(readsModel(block!, "entry")).toBe(true);
    expect(organizationAware(block!)).toBe(true);
  });

  it("🔒 FLAGS a read that accepts a ScopedQuery and does not apply it", () => {
    // The one that decides whether this rule was worth widening. A predicate
    // that cannot separate this from the two above would have passed
    // `listEntries` before #679 as well, and would be worse than the regex it
    // replaces because it would look thorough.
    const [block] = functionBlocks(fixture("org-read-scope-accepted-not-applied.txt"));
    expect(readsModel(block!, "entry")).toBe(true);
    expect(block!.source).toContain("scope");
    expect(organizationAware(block!)).toBe(false);
  });

  it("🔒 FLAGS a read whose only narrowing is a comment saying it is narrowed", () => {
    // A claim in a comment is checked by nothing, and three of this round's
    // defects were exactly that. Prose has no CI.
    const [block] = functionBlocks(fixture("org-read-scope-mentioned-in-a-comment.txt"));
    expect(block!.source).toContain("params.scope.where");
    expect(organizationAware(block!)).toBe(false);
  });

  it("🔒 FLAGS a read that pulls the fragment into a local and builds without it", () => {
    // The member access is present, so a predicate looking for `scope.where`
    // anywhere in the block would pass this. It goes nowhere.
    const [block] = functionBlocks(fixture("org-read-scope-dead-local.txt"));
    expect(block!.source).toContain("params.scope?.where");
    expect(organizationAware(block!)).toBe(false);
  });

  it("flags a read that TAKES an organisation and never applies it", () => {
    // The defect the first version of this rule waved through: a parameter is
    // not a control. T33.3c needed a second rule to catch the same shape one
    // axis over; here it falls out of requiring the helper.
    const [block] = functionBlocks(fixture("org-read-param-only.txt"));
    expect(readsModel(block!, "entry")).toBe(true);
    expect(block!.source).toContain("organizationId");
    expect(organizationAware(block!)).toBe(false);
  });
});
