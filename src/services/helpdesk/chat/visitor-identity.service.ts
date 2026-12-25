import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { limitsApi } from "../../../modules/kernel/public/limits.js";
import {
  findSiteUserVisitor,
  findVisitorByTokenHash,
  findVisitorStanding,
  insertSiteUserVisitor,
  insertVisitor,
  inVisitorTransaction,
  linkVisitorToUser,
  refreshSiteUserVisitor,
  stampVisitorConversations,
  touchVisitor,
  type VisitorAddress,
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
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { looksSigned, siteUserAt } from "./site-token.js";
import { addressDigests, banCovers, visitorBanned } from "./visitor-bans.js";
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
 *   nobody holds and stamps it, #182 C12) or purged by retention, 30 days
 *   after no conversation names it. A ban does not revoke it (#183 D9): it
 *   refuses the token while it stands, with the same 401, and a lifted or
 *   expired ban lets it back.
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
 * New visitors of one widget, a minute, from every address together (#183
 * D9): the ceiling that stops one site's widget being flooded with visitors
 * from many addresses, each under its own ten. A shop's busiest minute starts
 * far fewer chats than this (a visitor is started when the chat is opened, and
 * resumed after); past it, new visitors wait a minute and returning ones are
 * never counted. The trade-off: a flood from enough addresses can hold the
 * widget's new visitors back for as long as it lasts. That is abuse
 * throttling, not a spend ceiling (AGENTS.md rule 8).
 */
export const WIDGET_VISITOR_STARTS_PER_MINUTE = 600;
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

/** The one 401 of the widget's visitor routes: every refused token, and every ban, is this. */
export const tokenInvalid = () =>
  new UnauthorizedError({ messageKey: "helpdesk.visitor_token_invalid" });
const startLimited = (retryAfterSeconds: number) =>
  new LimitReachedError(retryAfterSeconds, { messageKey: "helpdesk.visitor_start_limited" });

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

/** A widget a page may talk to: known, not revoked, switched on, and its organisation active. */
export interface PageWidget {
  id: string;
  /** Its public key: the audience a site's signed token names (#183 D9). */
  key: string;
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
    key: row.key,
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
  const from = await addressDigests(arrival.ip);
  // A banned address is answered as a busy one: the ban is never told (D9).
  if (await banCovers(widget.organizationId, null, from)) throw await bannedStart(from);
  await spendVisitorStart(widget, from);

  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const { id } = await insertVisitor({
    organizationId: widget.organizationId,
    widgetId: widget.id,
    tokenHash: digest(token),
    ...from,
    ...arrivalFacts(arrival),
  });
  return { token, visitorId: id };
}

/**
 * The 429 a banned address's visitor start is answered (#183 D9): the busy
 * address's, its `Retry-After` counted down over a minute window of its own as
 * a real limit's is, so neither the body nor the header is a constant a
 * banned party could tell from a limit by.
 */
async function bannedStart(from: VisitorAddress): Promise<LimitReachedError> {
  const window = await limitsApi.hit(`helpdesk:visitor-start:held:${from.bucketHash}`, {
    limit: 1,
    windowSeconds: 60,
  });
  return startLimited(window.allowed ? 60 : window.retryAfterSeconds);
}

/** The user agent, truncated, and the locale, when it is one. */
function arrivalFacts(arrival: VisitorArrival) {
  return {
    userAgent: arrival.userAgent ? arrival.userAgent.slice(0, USER_AGENT_MAX) : null,
    locale: arrival.locale && LOCALE_SHAPE.test(arrival.locale) ? arrival.locale : null,
  };
}

/**
 * Count one new visitor against its address bucket (ten a minute) and its
 * widget ({@link WIDGET_VISITOR_STARTS_PER_MINUTE}); 429
 * `helpdesk.visitor_start_limited` over either. The bucket first, so one
 * address over its own ten spends nothing of the widget's ceiling.
 */
async function spendVisitorStart(widget: PageWidget, from: VisitorAddress): Promise<void> {
  const mine = await limitsApi.hit(`helpdesk:visitor-start:${from.bucketHash}`, {
    limit: VISITOR_STARTS_PER_MINUTE,
    windowSeconds: 60,
  });
  if (!mine.allowed) throw startLimited(mine.retryAfterSeconds);
  const site = await limitsApi.hit(`helpdesk:visitor-start:w:${widget.id}`, {
    limit: WIDGET_VISITOR_STARTS_PER_MINUTE,
    windowSeconds: 60,
  });
  if (!site.allowed) throw startLimited(site.retryAfterSeconds);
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
 * The visitor a site's signed token names at a `jwt` widget (#183 D9): the one
 * visitor of the widget for that site user, whichever browser presents it.
 * Null for every refusal alike: a token `site-token.ts` refuses, a site user
 * not started here yet, a revoked visitor.
 */
async function siteVisitorAt(widget: PageWidget, token: string, now: Date) {
  const user = await siteUserAt(widget, token, now);
  if (!user) return null;
  const row = await findSiteUserVisitor(widget.organizationId, widget.id, user.externalId);
  if (!row || row.revokedAt !== null) return null;
  return row;
}

/**
 * The visitor the presented token opens at this widget, or 401
 * `helpdesk.visitor_token_invalid`: the same body for a missing, malformed,
 * unknown, revoked or another widget's token. At a `jwt` widget the header
 * may carry the site's signed token instead (#183 D9): one the verifier
 * refuses is the same 401.
 *
 * The request's address `ip` is required, so no caller can skip the ban
 * check by leaving it out (D9): a standing ban of the visitor, of that address
 * or of its bucket is the same 401 too, and the visitor's last address is
 * noted with its return.
 */
export async function resolveVisitor(
  widget: PageWidget,
  token: unknown,
  ip: string,
  now: Date = new Date(),
): Promise<PresentedVisitor> {
  const row =
    widget.identityMode === "jwt" && looksSigned(token)
      ? await siteVisitorAt(widget, token, now)
      : await visitorAt(widget, token, now);
  if (!row) throw tokenInvalid();
  const from = await addressDigests(ip);
  if (await banCovers(widget.organizationId, row.id, from, now)) throw tokenInvalid();
  await touchVisitor(row.id, now, new Date(now.getTime() - TOUCH_EVERY_MS), from);
  return {
    id: row.id,
    organizationId: row.organizationId,
    widgetId: row.widgetId!,
    userId: row.userId,
  };
}

/** What a site user's signed arrival at a `jwt` widget answered (#183 D9). */
export interface SiteUserArrival {
  visitorId: string;
  created: boolean;
}

/**
 * A site user's arrival at a `jwt` widget with the site's signed token (#183
 * D9): their visitor, started on their first arrival, the same one on every
 * later arrival from any browser. No visitor token is minted: the site's
 * token is the credential, presented on every call.
 *
 * - A token the verifier refuses, a revoked visitor, and a standing ban of the
 *   visitor, the address or its bucket are the one 401.
 * - A new site user counts as a new visitor does against the address's and
 *   the widget's limits (429 `helpdesk.visitor_start_limited`); a returning
 *   one never does.
 * - The name and address the token gives are kept on the visitor, as the
 *   site's latest word: the operator reads them. They link no account.
 */
export async function arriveSiteUser(
  widget: PageWidget,
  token: string,
  arrival: VisitorArrival,
  now: Date = new Date(),
): Promise<SiteUserArrival> {
  const user = await siteUserAt(widget, token, now);
  if (!user) throw tokenInvalid();
  const from = await addressDigests(arrival.ip);
  const known = await findSiteUserVisitor(widget.organizationId, widget.id, user.externalId);
  if (known?.revokedAt) throw tokenInvalid();
  if (await banCovers(widget.organizationId, known?.id ?? null, from, now)) throw tokenInvalid();
  const facts = {
    ...(user.name !== undefined ? { name: user.name } : {}),
    ...(user.email !== undefined ? { email: user.email } : {}),
  };
  if (known) {
    await refreshSiteUserVisitor(known.id, facts);
    await touchVisitor(known.id, now, new Date(now.getTime() - TOUCH_EVERY_MS), from);
    return { visitorId: known.id, created: false };
  }

  await spendVisitorStart(widget, from);
  const { row, created } = await insertSiteUserVisitor({
    organizationId: widget.organizationId,
    widgetId: widget.id,
    // A digest of a value nobody holds: this visitor opens by its site's token only.
    tokenHash: digest(randomBytes(TOKEN_BYTES).toString("base64url")),
    externalId: user.externalId,
    name: user.name ?? null,
    email: user.email ?? null,
    ...from,
    ...arrivalFacts(arrival),
  });
  if (row.revokedAt !== null) throw tokenInvalid();
  if (!created) await refreshSiteUserVisitor(row.id, facts);
  return { visitorId: row.id, created };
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
 * and not revoked, its organisation is active, and no standing ban names it
 * (#183 D9). Asked when a ticket is spent
 * and at every recheck, so a revoked visitor, a switched-off widget and a
 * suspended seller each end an open connection within one recheck.
 */
export async function visitorStillStands(visitorId: string): Promise<boolean> {
  const row = await findVisitorStanding(visitorId);
  const stands =
    row !== null &&
    row.revokedAt === null &&
    row.widget !== null &&
    row.widget.isActive &&
    row.widget.revokedAt === null &&
    row.organization.status === "ACTIVE";
  // A banned visitor's connection ends at the next recheck (#183 D9).
  return stands && !(await visitorBanned(visitorId));
}
