import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { indexSchemas } from "./schema-index.js";

/**
 * A response that carries an actor id also carries the actor (#545).
 *
 * Thirteen schemas answered "who did this" with a cuid. The fix is only half a
 * fix without this rule: the point of a SHARED representation is that thirteen
 * schemas cannot drift into thirteen shapes, and nothing stops a fourteenth
 * being added with a bare id tomorrow.
 *
 * The rule reads response schemas, so it sees the contract a client actually
 * gets rather than the mapper that fills it in.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");

/**
 * A property that names a person.
 *
 * Deliberately a list rather than a pattern ending in `Id`: `entryId` and
 * `assetId` end in `Id` too, and a rule that flagged them would be trained away
 * by exemptions within a week.
 */
const ACTOR_ID =
  /(^|\s)(actorId|authorId|userId|ownerUserId|createdById|updatedById|adminId|assignedToId|reviewedById|moderatedById):/;

/** How a schema says it carries the shared representation. */
const CARRIES_ACTOR = /:\s*actorSchema\b/;

/** Request schemas take an id; only RESPONSES owe a name. */
const REQUEST_SCHEMA = /(?:Body|Query|Querystring|Params)\w*Schema$/;

/**
 * Schemas that carry an actor id and deliberately do NOT resolve it, each with
 * its reason. Narrow on purpose: "the panel does not need it yet" is not one.
 */
const NO_ACTOR: Readonly<Record<string, string>> = {
  agentSchema:
    "the caller's own helpdesk desk state (#182 C8). Its `userId` is the CALLER, the subject of " +
    "the answer and nobody who acted on it: a status is declared by its own operator, and the " +
    "answer already carries their display name.",
  requesterSchema:
    "the requester panel of a helpdesk conversation (#182 C5a). Its `userId` is the PERSON the " +
    "conversation is with, the subject of the panel and nobody who acted, and the panel already " +
    "carries their name, email and phone beside it.",
  banSchema:
    "a visitor ban at the desk (#183 D9). Its `visitor.userId` names the ACCOUNT the banned " +
    "visitor was linked to, the subject of the ban and nobody who acted; the visitor's own name " +
    "and the site's id for it sit beside it. Who banned, and who lifted, is on the audit log, " +
    "which resolves actors; the ban row keeps no operator.",
  chatLimitResponseSchema:
    "an operator's own chat limit (#183). Its `userId` is the OPERATOR the limit is for, the id " +
    "the caller named in the path and nobody who acted. Who set it is on the audit log " +
    "(`helpdesk.operator.chat_limit_updated`), which resolves actors; the profile keeps no setter.",
  memberSchema:
    "a member of a department (#181). Its `userId` is the PERSON on the team, the subject of the " +
    "row and nobody who acted, and the row already carries their email and name beside it. Who " +
    "added them is on the audit log, which resolves actors.",
  privacyRequestSchema:
    "a privacy request in the operator's list (#1470 D10). Its `userId` is the ACCOUNT that asked for " +
    "the copy, the subject of the row and nobody who acted; a postponed erasure has no actor at all, " +
    "its subject is masked. Who erased an account is on the audit log, which resolves actors.",
  membershipRowSchema:
    "a membership in the all-customers list (#1470 D8). Its `userId` is the CUSTOMER who holds it, the " +
    "subject of the row and nobody who acted: who granted one is on the customer's own list. A name beside " +
    "it would put every customer's identity in a list guarded by a permission that does not read customers.",
  deliveryDetailSchema:
    "one delivery of the instance's outbox (#1470 D2). Its `userId` names the account the message " +
    "was FOR, the subject of the row and nobody who acted: a delivery is written by the system, " +
    "and a name beside a masked address would undo the mask.",
  deliverySchema:
    "who a broadcast did not reach, and why (M81 T81.17). Its `userId` names the RECIPIENT a " +
    "delivery was written for, the subject of the row and nobody who acted: the operators who " +
    "drafted, sent and cancelled the broadcast are on the broadcast itself, resolved. The list " +
    "is also deliberately an id and a reason and nothing that reads as a person: an audience " +
    'can be every account, and a page of names beside "no marketing consent" is a list this ' +
    "surface has no reason to print.",
  chatBotUpdateRowSchema:
    "what a messenger posted to a bot (D11 of #1470). Its `userId` names the account the SENDER's " +
    "identity pointed at, the subject of the row and nobody who acted on this instance. The list " +
    "holds nothing a person wrote and no name of theirs: what it is read for is a payment notice " +
    "that settled nothing, and the id opens the account where more is needed.",
  adminUgcProfileSchema:
    "the public-profile moderation queue (M24 T24.7). Its `userId` names the SUBJECT of the " +
    "decision, not somebody who made one — a profile row is a thing being judged, and the only " +
    "actor on that surface is the moderator, who is in the audit row. The shared shape is also " +
    "the wrong shape here for a specific reason: `displayName` on this schema is the " +
    "USER-SET name, which is the string under review and starts life PENDING, while the actor " +
    "representation is deliberately sourced from the account instead. Putting both on one row " +
    "would show a moderator two names and not say which one they are deciding about.",
  deskCustomerCreateResponseSchema:
    "what comes back when an operator creates a customer at the desk (M39 T39.1e). Its `userId` " +
    "names the person who was JUST CREATED — the subject of the request, not somebody who acted " +
    "on it; the actor is the operator, and they are in the audit row. The response is also " +
    "deliberately two fields and nothing else: an id to attach the order to and the normalised " +
    "email, because everything else on this surface is a credential or a step towards one.",
  holdSchema:
    "the operator hold list (M39 T39.4a). Its `userId` and `orderId` name WHO IS HOLDING a " +
    "piece, not somebody who did something to it — a hold is a state, and nobody acted. The " +
    "actor shape is also the wrong shape for this one: the reason an operator opens this list is " +
    "to ring the person, which needs the email the actor shape deliberately omits, and the " +
    "holder object is closed precisely so the one thing that must never appear — the guest cart " +
    "TOKEN, a bearer credential for that cart — cannot arrive by accident.",
  deskCustomerLookupResponseSchema:
    "the order desk's customer search (M39 T39.1d). Its `userId` names the SUBJECT of the " +
    "search, not somebody who did something — nobody acted here, an operator typed a name. The " +
    "closed actor shape is also the wrong shape for it on purpose: this surface exists so an " +
    "operator on the phone can tell two people apart, which needs the email and the phone the " +
    "actor shape deliberately omits, and it is bounded, capped and audited for exactly that " +
    "reason. Wrapping the subject in an actor would say something untrue about what happened.",
};

interface Offender {
  file: string;
  name: string;
}

function collect(): { offenders: Offender[]; carrying: string[]; exempted: string[] } {
  const offenders: Offender[] = [];
  const carrying: string[] = [];
  // Exempted schemas are recorded rather than skipped silently, so the
  // staleness check below can tell "still carries an actor id and is excused"
  // from "gone". Until M39 added the first exemption, `NO_ACTOR` was empty and
  // that check could never fire — every entry would have read as stale.
  const exempted: string[] = [];
  // `includeInternal`: an actor id lives on the ROW shape, which is usually a
  // non-exported constant the list envelope references.
  for (const [name, definitions] of indexSchemas(REPO_ROOT, { includeInternal: true })) {
    if (REQUEST_SCHEMA.test(name)) continue;
    for (const definition of definitions) {
      if (!ACTOR_ID.test(definition.body)) continue;
      if (CARRIES_ACTOR.test(definition.body)) {
        carrying.push(name);
        continue;
      }
      if (name in NO_ACTOR) {
        exempted.push(name);
        continue;
      }
      offenders.push({ file: definition.file, name });
    }
  }
  return { offenders, carrying, exempted };
}

describe("a response with an actor id carries the actor (#545)", () => {
  const { offenders, carrying, exempted } = collect();

  it("finds the schemas at all — the matcher must not rot", () => {
    // Pins the corpus rather than a weak lower bound: T33.5b's rule asserted
    // "more than four" and passed while skipping six of fifteen models.
    expect(offenders.length + carrying.length).toBeGreaterThanOrEqual(8);
    // The audit log is the case the issue was raised on, and the actor sits on
    // the ROW shape rather than the list envelope.
    expect(carrying).toContain("auditLogSchema");
  });

  it("does not flag an id that is not a person", () => {
    // `entryId` and `assetId` end in `Id` too. A rule that flagged them would
    // be trained away by exemptions inside a week.
    expect(ACTOR_ID.test('    entryId: { type: "string" },')).toBe(false);
    expect(ACTOR_ID.test('    assetId: { type: "string" },')).toBe(false);
    expect(ACTOR_ID.test('    actorId: { type: "string" },')).toBe(true);
    expect(ACTOR_ID.test('    ownerUserId: { type: "string" },')).toBe(true);
  });

  it("recognises the shared representation, and only the shared one", () => {
    expect(CARRIES_ACTOR.test("    actor: actorSchema,")).toBe(true);
    expect(CARRIES_ACTOR.test("    author: actorSchema,")).toBe(true);
    // A hand-rolled lookalike is exactly what the shared shape exists to stop.
    expect(CARRIES_ACTOR.test('    actor: { type: "object", properties: {} },')).toBe(false);
  });

  it("every response with an actor id resolves it, or says why not", () => {
    const report = offenders.map((o) => `${o.file} → ${o.name}`);
    // AC5, literally. 7 → 6 → 5 → 2 → 0 as each schema adopted the shared
    // shape. The seven were the honest count: the issue said thirteen, which
    // counted actor-id PROPERTIES across request schemas too.
    expect(
      report,
      `${report.length} response(s) expose an actor id and no actor. Add \`actor: actorSchema\` ` +
        `(or \`author\`), resolve it through the batched resolver, or add the schema to ` +
        `NO_ACTOR in this file WITH the reason:\n  ` +
        report.join("\n  "),
    ).toEqual([]);
  });

  it("the actor shape is a CLOSED set — widening it is a deliberate act (AC4)", () => {
    // The rule the owner set on 2026-08-25: hydration follows the referencing
    // row, with no extra capability. That is only safe while the shape exposes
    // strictly LESS than the user record — an id, a name, an avatar, a flag.
    //
    // Adding `email` or `phone` here would silently turn every comment list
    // into a user directory readable by anyone who can read comments. This test
    // is what makes that a decision somebody has to argue for rather than a
    // one-line diff nobody notices.
    // The definition is `actorComponentSchema`, the one `Actor` component; routes
    // name it through `actorSchema`, its reference (#1133).
    const common = indexSchemas(REPO_ROOT).get("actorComponentSchema");
    expect(common, "actorComponentSchema must be exported from common.schemas.ts").toBeDefined();
    const body = common![0]!.body;

    const properties = [...body.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]);
    expect(properties.sort()).toEqual(["avatarUrl", "deleted", "displayName", "id"]);
    // …and nothing may be smuggled in past the declared list.
    expect(body).toMatch(/additionalProperties:\s*false/);
  });

  it("every declared exemption still names a schema that exists", () => {
    const present = new Set([...offenders.map((o) => o.name), ...carrying, ...exempted]);
    const stale = Object.keys(NO_ACTOR).filter((name) => !present.has(name));
    expect(stale, `exempt but no longer carries an actor id:\n  ${stale.join("\n  ")}`).toEqual([]);
  });
});
