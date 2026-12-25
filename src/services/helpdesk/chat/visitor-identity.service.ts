import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { limitsApi } from "../../../modules/kernel/public/limits.js";
import {
  findVisitorByTokenHash,
  findVisitorStanding,
  insertVisitor,
  inVisitorTransaction,
  linkVisitorToUser,
  stampVisitorConversations,
  touchVisitor,
  type VisitorTokenRow,
} from "../../../repositories/helpdesk/visitor.repository.js";
import {
  findWidgetByKey,
  type PublicWidgetRow,
} from "../../../repositories/helpdesk/widget.repository.js";
import {
  ConflictError,
  ForbiddenError,
  LimitReachedError,
  NotFoundError,
  UnauthorizedError,
} from "../../../utils/app-error.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { addressHashKey } from "../../security/address-key.js";
import { hashAddress } from "../../security/ip-address.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { visitorStartBucket } from "./address-bucket.js";
import { originAllowed } from "./widget-origins.js";

/**
 * Who is on the other side of a widget (#183 D2, livechat-technical §2.4, §3.1;
 * shared-foundations §6): the visitor token, what it opens, and linking it to
 * an account.
 *
 * These are the seams the widget's routes (D3) stand on. Each is proved here,
 * at the seam, so a route that calls it cannot answer differently.
 *
 * ## The token
 *
 * - **What it is.** 256 random bits, base64url (43 characters), minted by
 *   {@link startVisitor} and answered once. Only its SHA-256 is stored
 *   (`tokenHash`): the token exists in the visitor's browser (`localStorage`)
 *   and nowhere this side.
 * - **How it travels.** The header `X-Helpdesk-Visitor` ({@link
 *   VISITOR_TOKEN_HEADER}), which the request logger censors. Never a query
 *   string, which an access log, a proxy and a `Referer` would keep.
 * - **Its scope.** One widget of one organisation: the widget it was minted on.
 *   Presented at another widget, of the same organisation or another, it opens
 *   nothing there. A visitor is an organisation's own, so two sellers never
 *   share one, and an operator of one never reads another's.
 * - **Its lifetime.** That of the visitor, while the visitor keeps coming
 *   back: a token whose visitor was last seen more than
 *   {@link VISITOR_IDLE_DAYS} days ago opens nothing again (#183 D3), with the
 *   same 401 as every other refusal. Otherwise the design gives it no expiry
 *   and no rotation: it is "returned only on creation", and a returning
 *   browser is the same visitor for as long as the row stands. It ends when the visitor
 *   is revoked (`revokedAt`: an erasure replaces the digest with one of a value
 *   nobody holds and stamps it, #182 C12; a ban will, D9) or purged by
 *   retention, 30 days after no conversation names it.
 * - **One answer for every refusal.** A missing token, a malformed one, an
 *   unknown one, a revoked one and another widget's are the same 401
 *   `helpdesk.visitor_token_invalid`, so the answer cannot be asked which.
 * - **Compared in constant time.** The token is digested before anything else
 *   is done with it, the row is found by the digest, and the digests are
 *   compared with `timingSafeEqual`: no step's time depends on how much of a
 *   guessed token was right.
 *
 * ## Linking on sign-in
 *
 * {@link linkVisitorOnSignIn}: a person signed in on this instance who presents
 * their visitor token beside their session has the visitor linked to their
 * account, where the widget's `identityMode` is `instance_session` and the
 * organisation's `helpdesk_link_visitor_on_sign_in` is on. In the same
 * transaction the visitor's conversations that name no account are stamped
 * with theirs, and so is what the visitor wrote in them, so the person's copy
 * of their data, their erasure and a merge of their account reach them.
 * Audited. A visitor linked to another account is refused (409), and a
 * revoked one opens nothing: the link is one conditional write that a revoked
 * row never matches.
 */

/** The header a visitor presents its token in. */
export const VISITOR_TOKEN_HEADER = "x-helpdesk-visitor";
/** The organisation's switch for linking a signed-in visitor to their account. */
export const LINK_ON_SIGN_IN_SETTING = "helpdesk_link_visitor_on_sign_in";

/** 256 bits. */
const TOKEN_BYTES = 32;
/** What a token minted here looks like; anything else is refused before it is digested. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** New visitors from one address, a minute (livechat-technical §3.1). */
export const VISITOR_STARTS_PER_MINUTE = 10;
/**
 * How long a visitor token stays good with nobody presenting it (#183 D3, from
 * the D2 security review). A token is a bearer credential kept in a browser's
 * storage; one copied from a shared or a stolen device should not open the
 * threads behind it for ever. Ninety days lets a customer who chats once a
 * season come back to their place, and it is the longest a support thread is
 * usually followed up; past it the widget starts a new visitor, and the old
 * conversations stay with the organisation (and with the account, once
 * linked). A constant rather than a setting: an organisation lengthening it
 * would widen what a stolen token opens, which is not a seller's trade-off.
 */
export const VISITOR_IDLE_DAYS = 90;
const VISITOR_IDLE_MS = VISITOR_IDLE_DAYS * 86_400_000;
/** A returning visitor's `lastSeenAt` is written at most this often. */
const TOUCH_EVERY_MS = 60_000;
const USER_AGENT_MAX = 256;
const LOCALE_SHAPE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

const tokenInvalid = () => new UnauthorizedError({ messageKey: "helpdesk.visitor_token_invalid" });

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

/** A widget a page may talk to: known, not revoked, switched on, and its organisation active. */
export interface PageWidget {
  id: string;
  organizationId: string;
  identityMode: string;
  allowedOrigins: readonly string[];
}

function usable(row: PublicWidgetRow | null): row is PublicWidgetRow {
  return (
    row !== null && row.revokedAt === null && row.isActive && row.organization.status === "ACTIVE"
  );
}

/**
 * The widget a page names by its public key, as that page may use it. An
 * unknown key, a revoked or switched-off widget and one of a suspended or
 * archived organisation are the same 404 `helpdesk.widget_not_found`
 * (livechat-technical §3.1).
 *
 * `origin` is the request's `Origin` header. A browser always sends one on
 * these calls, and it must then be one of the widget's `allowedOrigins`
 * exactly, or 403 `helpdesk.origin_not_allowed`. A request with none comes
 * from no browser's page (an app, a server): the origin check is a browser's
 * protection, and a client that sets its own headers could name any origin
 * anyway, so its absence weakens nothing the presence would hold.
 */
export async function widgetForPage(key: unknown, origin: unknown): Promise<PageWidget> {
  const row = typeof key === "string" && key.length <= 64 ? await findWidgetByKey(key) : null;
  if (!usable(row)) throw new NotFoundError({ messageKey: "helpdesk.widget_not_found" });
  if (origin !== undefined && !originAllowed(row.allowedOrigins, origin)) {
    throw new ForbiddenError({ messageKey: "helpdesk.origin_not_allowed" });
  }
  return {
    id: row.id,
    organizationId: row.organizationId,
    identityMode: row.identityMode,
    allowedOrigins: row.allowedOrigins,
  };
}

export interface VisitorArrival {
  /** The request's address (`request.ip`). */
  ip: string;
  userAgent?: string | undefined;
  locale?: string | undefined;
}

export interface StartedVisitor {
  /** Answered this once; only its digest is kept. */
  token: string;
  visitorId: string;
}

/**
 * A new visitor of the widget, and its token, answered this once.
 *
 * At most {@link VISITOR_STARTS_PER_MINUTE} a minute from one address bucket (429
 * `helpdesk.visitor_start_limited`): an IPv4 address, or an IPv6 /64, which one
 * person holds whole ({@link visitorStartBucket}). Counted under the bucket's
 * keyed digest, so the count's key names no address. The visitor keeps the full
 * address's digest (as an IP block's, so a ban can match it), a truncated user
 * agent and a locale.
 */
export async function startVisitor(
  widget: PageWidget,
  arrival: VisitorArrival,
): Promise<StartedVisitor> {
  const key = await addressHashKey();
  const ipHash = hashAddress(arrival.ip, key);
  const bucketHash = hashAddress(visitorStartBucket(arrival.ip), key);
  const verdict = await limitsApi.hit(`helpdesk:visitor-start:${bucketHash}`, {
    limit: VISITOR_STARTS_PER_MINUTE,
    windowSeconds: 60,
  });
  if (!verdict.allowed) {
    throw new LimitReachedError(verdict.retryAfterSeconds, {
      messageKey: "helpdesk.visitor_start_limited",
    });
  }

  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const locale = arrival.locale && LOCALE_SHAPE.test(arrival.locale) ? arrival.locale : null;
  const { id } = await insertVisitor({
    organizationId: widget.organizationId,
    widgetId: widget.id,
    tokenHash: digest(token),
    ipHash,
    userAgent: arrival.userAgent ? arrival.userAgent.slice(0, USER_AGENT_MAX) : null,
    locale,
  });
  return { token, visitorId: id };
}

/** The visitor a token opens at a widget. */
export interface PresentedVisitor {
  id: string;
  organizationId: string;
  widgetId: string;
  userId: string | null;
}

/** The row a token's digest names, held to the widget; null for every refusal alike. */
async function visitorAt(
  widget: PageWidget,
  token: unknown,
  now: Date,
): Promise<VisitorTokenRow | null> {
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return null;
  const hash = digest(token);
  const row = await findVisitorByTokenHash(hash);
  if (!row) return null;
  const same = timingSafeEqual(Buffer.from(row.tokenHash, "utf8"), Buffer.from(hash, "utf8"));
  if (!same || row.revokedAt !== null) return null;
  // Another organisation's visitor, or another widget's of the same one: not here.
  if (row.organizationId !== widget.organizationId || row.widgetId !== widget.id) return null;
  // Idle too long: refused before anything touches it, so presenting it again
  // does not bring it back.
  if (now.getTime() - row.lastSeenAt.getTime() > VISITOR_IDLE_MS) return null;
  return row;
}

/**
 * The visitor the presented token opens at this widget, or 401
 * `helpdesk.visitor_token_invalid`: the same body for a missing, malformed,
 * unknown, revoked or another widget's token.
 */
export async function resolveVisitor(
  widget: PageWidget,
  token: unknown,
  now: Date = new Date(),
): Promise<PresentedVisitor> {
  const row = await visitorAt(widget, token, now);
  if (!row) throw tokenInvalid();
  await touchVisitor(row.id, now, new Date(now.getTime() - TOUCH_EVERY_MS));
  return {
    id: row.id,
    organizationId: row.organizationId,
    widgetId: row.widgetId!,
    userId: row.userId,
  };
}

/** What a sign-in beside a visitor token did. */
export type LinkOutcome =
  /** The visitor is the account's now, and its unclaimed conversations with it. */
  | { linked: true; conversations: number }
  /** Linking is not offered here: the widget's identity mode, or the organisation's switch. */
  | { linked: false; reason: "not_offered" };

/** Whether linking a signed-in visitor to their account is offered at this widget. */
export async function linkingOffered(widget: PageWidget): Promise<boolean> {
  if (widget.identityMode !== "instance_session") return false;
  const on = await resolveSettingValue(
    LINK_ON_SIGN_IN_SETTING,
    organizationById(widget.organizationId),
  );
  return on !== false;
}

/**
 * Link the visitor the token opens to the signed-in account (shared-foundations
 * §6), with its conversations, in one transaction. Answered for a request that
 * carries both a session and the token; neither alone links anything.
 *
 * - A token that opens no visitor here is 401 `helpdesk.visitor_token_invalid`.
 * - Not offered (the widget is not `instance_session`, or the organisation
 *   switched `helpdesk_link_visitor_on_sign_in` off): nothing is written.
 * - A visitor linked to another account is 409
 *   `helpdesk.visitor_linked_elsewhere`, and nothing is written. Already this
 *   account's: its conversations are stamped again (a conversation it opened
 *   since), and the audit row is written only when something moved.
 * - Revoked between the read and the write (an erasure): the conditional write
 *   matches nothing, and the answer is the 401.
 */
export async function linkVisitorOnSignIn(
  widget: PageWidget,
  token: unknown,
  userId: string,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
): Promise<LinkOutcome> {
  const row = await visitorAt(widget, token, now);
  if (!row) throw tokenInvalid();
  if (!(await linkingOffered(widget))) return { linked: false, reason: "not_offered" };
  if (row.userId !== null && row.userId !== userId) {
    throw new ConflictError({ messageKey: "helpdesk.visitor_linked_elsewhere" });
  }

  const result = await inVisitorTransaction(async (tx) => {
    const ok = await linkVisitorToUser(
      tx,
      { visitorId: row.id, organizationId: widget.organizationId, widgetId: widget.id },
      userId,
    );
    if (!ok) return null;
    return stampVisitorConversations(tx, widget.organizationId, row.id, userId);
  });
  if (result === null) {
    // Revoked, or linked to another account, after it was read.
    const now = await findVisitorByTokenHash(row.tokenHash);
    if (now && now.revokedAt === null && now.userId !== null && now.userId !== userId) {
      throw new ConflictError({ messageKey: "helpdesk.visitor_linked_elsewhere" });
    }
    throw tokenInvalid();
  }

  if (row.userId === null || result.conversations > 0) {
    await recordAudit(
      {
        actorId: userId,
        action: AuditAction.HelpdeskVisitorLinked,
        targetType: "helpdesk_visitor",
        targetId: row.id,
        organizationId: widget.organizationId,
        metadata: { conversations: result.conversations, messages: result.messages },
      },
      logger,
    );
  }
  return { linked: true, conversations: result.conversations };
}

/**
 * Whether a visitor may stay connected (the `helpdesk.visitor` principal's
 * `stillStands`, K3): it exists and is not revoked, its widget is switched on
 * and not revoked, and its organisation is active. Asked when a ticket is spent
 * and at every recheck, so a revoked visitor, a switched-off widget and a
 * suspended seller each end an open connection within one recheck.
 */
export async function visitorStillStands(visitorId: string): Promise<boolean> {
  const row = await findVisitorStanding(visitorId);
  return (
    row !== null &&
    row.revokedAt === null &&
    row.widget !== null &&
    row.widget.isActive &&
    row.widget.revokedAt === null &&
    row.organization.status === "ACTIVE"
  );
}
