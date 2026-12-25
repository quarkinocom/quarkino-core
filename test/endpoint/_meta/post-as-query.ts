/**
 * Endpoints whose HTTP method is a write and whose semantics are a QUERY
 * (#1055, #1066).
 *
 * ## Why this file exists
 *
 * The round-trip rule in `conventions.test.ts` says a write endpoint must
 * assert its effect in the database. The endpoints listed below answer a POST
 * with a computed answer and touch nothing: an estimate, previews, a
 * simulation, a validation, a connection test, a tracker, a guest lookup, and
 * stateless WebAuthn `options` mints. They are POSTs because the request
 * carries a body — a cart shape, a candidate template, an email address that
 * must not reach a query string or an access log — not because anything is
 * stored.
 *
 * For these the rule's premise is false, and so is the tick derived from it:
 * `INVENTORY.md`'s `rt` cell is two-valued on a three-valued question, and
 * ☑ and ☐ are BOTH untrue when there is no write to read back. The third value
 * already exists — a `GET` renders `— rt`. This registry is what lets the
 * generator know which writes are queries (#1066).
 *
 * Until then it earns its place by making the exemption honest. Every member
 * currently passes the round-trip rule anyway, because every one of them
 * imports the Prisma client to build fixtures and `ROUND_TRIP_MARKERS` is a
 * substring match (#1037). Passing by accident and passing by declaration look
 * identical in a green run and are not the same thing: the first breaks the day
 * the marker is tightened, and it breaks for every endpoint here — all of which
 * were right all along.
 *
 * Deliberately no count of this map in this comment. The rules below recompute
 * the population from the tree on every run, so a number written here could only
 * ever disagree with them, silently, because nothing reads prose. The list is
 * the count.
 *
 * ## What a reason has to say
 *
 * What the endpoint returns INSTEAD of writing, and where the no-row claim is
 * proved. Not "it is read-only" — the declaration already says that much. Nine
 * name the `it` block that reads the rows either side. The ones that cannot are
 * marked 🔴 with the issue that tracks the gap, in the same spirit as a skipped
 * scenario with a link.
 *
 * ## 🔴 What this file deliberately does NOT claim, and why
 *
 * A registry is a claim, so it wants a both-directions check, and the obvious
 * one — re-derive "does this handler write a row?" statically and fail when an
 * entry stops being true — has been measured and rejected twice. The route-side
 * pass it would use scored 142 against a real 153 as a coverage proxy, and the
 * version written for this census reported 83 endpoints with every row wrong,
 * then 20 of which hand-checking falsified 8. It sees one hop; a write added in
 * a service two calls down is invisible to it. A tripwire that cannot fire on
 * the realistic change, in a file whose whole subject is markers that pass for
 * the wrong reason, would be the exact mistake this registry exists to record.
 *
 * So the checks in `conventions.test.ts` are the ones that are exact — the
 * endpoint still exists, it is still a write, some test file still claims it,
 * and the reason still says something. The claim itself is HUMAN-VERIFIED: each
 * handler was read and followed into its service on 2026-09-13. An entry that
 * grows a write is caught by review, not by this file, and that is stated here
 * rather than left for the next person to discover by trusting it.
 *
 * One correction worth keeping, because the instrument produced it: the last
 * member was reported as `POST /me/orders/lookup`. It is `POST /orders/lookup`.
 * `order.routes.ts` exports two plugins — `myOrderRoutes` at `/me` and
 * `orderLookupRoutes` at `/orders` — and the resolver keyed prefixes by FILE,
 * keeping the first one it saw.
 */
export const POST_AS_QUERY: Readonly<Record<string, string>> = {
  // --- an answer computed from the request, stored nowhere ------------------

  "POST /admin/i18n/bulk-translate/estimate":
    "prices a selection with the translation job's own arithmetic and spends nothing — no " +
    "`BulkTranslationRun`, no `TranslationJob`, no `AuditLog`, no provider call. Proved by " +
    '`it("writes nothing and meters nothing")`, and by the estimate still being free the second time.',

  "POST /admin/coupon-rulebooks/{id}/preview":
    "evaluates the DRAFT rules against a hypothetical cart and returns the figure. The redemption " +
    "counts are STATED in the body rather than counted, so there is nothing to increment. Proved by " +
    '`it("writes NOTHING at all when previewing (AC6)")` and an audit-log count of zero (AC10).',

  "POST /admin/notifications/events/{key}/templates/{channelKind}/preview":
    "renders a stored or candidate template through the SAME path delivery uses, against bracketed " +
    "placeholders so no real data can appear, and returns the message. Proved by " +
    '`it("S2 200 — a preview writes nothing and queues nothing")`, delivery count zero.',

  "POST /admin/content-types/{key}/sale-rules/preview":
    "runs a candidate patch through the same validation a save would run, and returns before, after " +
    "and the changed keys — so a preview can never suggest a change the save would reject. Proved by " +
    '`it("🔴 AC1 — a preview writes nothing, compared byte for byte")` against the stored `config`.',

  "POST /admin/notifications/channels/{id}/verify":
    "asks the provider whether a stored channel config can connect and answers `{ ok }` or the " +
    "provider's own error. It records nothing — not even a `verifiedAt`. Proved by " +
    '`it("S3 200 — verify sends nothing")` with a delivery count of zero.',

  "POST /admin/tax/vat-id/validate":
    "format-checks a VAT id and, where a provider is installed, confirms it against the registry. " +
    "The only effects are a PROCESS-LOCAL memo in `vat-id-validator.ts` and an outbound call — no " +
    "row, which is why `force` exists. 🔴 Nothing asserts the no-row half yet: #1067.",

  "POST /admin/upload-policies/{id}/simulate":
    "answers whether a named file would be accepted by a stored policy, which check refused it, and " +
    "which checks it could not run, in the caller's locale. 🔴 The bundle's parity test proves the " +
    "simulator composes the same functions as a real upload; nothing proves it stores nothing: #1067.",

  // --- a read whose credential is the body, so it cannot be a GET -----------

  "POST /cases/track":
    "the public tracker — a code and the owner's address TOGETHER resolve a case and its timeline, " +
    "and a wrong pair answers exactly as a missing one does. A POST so the address never reaches a " +
    'query string. Proved by `it("S7 200 round-trip 🔴 — a lookup writes nothing at all")`.',

  "POST /orders/lookup":
    "a guest finds an order by number and email. A POST because the pair IS the credential and must " +
    "not reach a URL or an access log; rate-limited by IP for the same reason. Proved twice — `S11` " +
    "for the failed lookup and `S12` for the successful one: no order event, no claim.",

  "POST /orders/lookup/phone":
    "a guest finds an order by number and the phone on its delivery address. A POST for the same " +
    "reason as the email lookup: the pair is the credential. Proved by `P6` for the failed lookup; " +
    "the failure budget it spends lives in Redis, never in a row.",

  // --- the effect is a signed token, and the token IS round-tripped ---------

  "POST /auth/2fa/webauthn/options":
    "mints WebAuthn assertion options and a signed challenge token for a login already past the " +
    "first factor. The challenge lives in the TOKEN, not in a row, so the round-trip is asserted by " +
    "verifying it with the server's own key — #1037's other half, a round-trip that is not a row.",

  "POST /me/security/webauthn/register/options":
    "mints WebAuthn registration options and a signed challenge token for a signed-in account. " +
    "Stateless by design: `register/verify` reads the challenge back OUT of the token, so the token " +
    "is the effect and the test decodes it rather than looking for a row that was never written.",
};
