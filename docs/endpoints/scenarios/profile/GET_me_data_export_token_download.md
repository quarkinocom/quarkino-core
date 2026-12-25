---
id: GET /me/data-export/{token}/download
auth: user
feature: "—"
test: test/endpoint/account/data-export-download.test.ts
dependsOn:
  - POST /me/data-export
settings: []
i18n: n/a
notes: "🔴 The link needs the caller's OWN session too — possession of a forwarded email is not identity."
perf:
  notBenchable: "single-use by design — after the first request every other one measures the 410"
---

# GET /me/data-export/{token}/download — scenarios

- **Auth:** user, **and** the single-use token from the notification
- **Depends on:** `POST /me/data-export`
- **Test:** `test/endpoint/account/data-export-download.test.ts`

## Two proofs, because the link travels by email

The token arrives in a message. A forwarded mail, a shared inbox, a corporate archive, a phone left
unlocked — none of them is proof of who is holding the URL. So the route requires the caller's own
session **as well as** the token, and `collectDataExport` checks that the request it found belongs
to the caller before anything else happens.

That check is also written so it cannot become an oracle: a token belonging to somebody else answers
**exactly** as one nobody ever issued. The scenario compares status _and_ error code between the two
rather than asserting 404 twice — two different refusals for one token would tell the caller
something neither refusal was meant to.

And a foreign attempt must not spend the link. S4 collects it successfully as the owner afterwards.

## 🔴 The link is spent before the bytes go out

`collectDataExport` writes `collectedAt` **before** it streams. The comment in the service argues
the direction: a stream that fails mid-flight is a link the person asks us to reissue, and a link
left spendable is one somebody else can use while they are still reading the email. The
round-trip scenario asserts the row, not only the 200 — a handler that streamed first and marked
afterwards would look identical on a successful request.

Every re-presentation is **recorded** as its own audit action. Whether a second use is the owner
double-clicking or somebody else holding the same message is a question only the record can answer
later, so the second use is a 410 _and_ a row.

## What the browser is told to do with one person's entire account

Four headers, and each of them is doing a specific job: `attachment` so it is never rendered inline
in the site's origin, `nosniff` so the extension does not get to decide what it is, `no-store` so it
is not left on a shared machine, and a `sandbox` content-security-policy so nothing in the file can
execute if it is opened anyway. They are asserted together, because the file is the one response in
this API that is somebody's whole account in one body.

## The 410s say different things

A window that has closed and a request that is not ready yet are both 410 — in each case the caller
is right about what they are holding and it simply is not collectable. A **FAILED** request with no
object behind it is a 404 instead: there is nothing this route could ever hand over, which makes it
indistinguishable from a link nobody issued, and that is the right answer rather than a distinction
worth leaking.

## The link is a page of the site — F-259

The mail used to carry a link to this API route, which a mail client following it answers with a 401,
because it holds no session. It now links to `{storefront_url}/account/data-export/{token}`, a page of
the site that signs the person in and then calls `GET /me/data-export/{token}/download` with the session.
The two proofs are unchanged. `test/integration/data-export-delivery.test.ts`, "carries a link and an
expiry, and no bundle".

## The copy holds only what the account has proved — F-089

The bundle includes guest orders, submissions and download grants matched by the account's address only
when that address is verified (`test/integration/export-bundle-commerce.test.ts`).

## Nothing an operator typed about an order — F-065

An order event in the copy is its `type`, a `label` and its time. The label is what the person's own
order tracker shows for that event, in their language, and null for an event the tracker does not
show. The event's stored `message` is not in the copy: a transition stored the operator's note there,
or the transition's label when there was none, and an old row cannot tell the two apart. The order's
`cancelReason`, which an operator types when the shop cancels, is not in it either; `cancelledAt` is.
`test/integration/export-bundle-commerce.test.ts`, "🔒 nothing an operator typed about the order
leaves by the export".

## An operator's text only where the person's own pages show it — #312

The rule for every free text in the copy: an operator's words are given only where the person's own
pages already show the same text.

- `orders[].cancelReason` is given when the person cancelled, read from the actor on the move
  written with `cancelledAt`. When an operator or the system cancelled, or nothing says who, it is
  null.
- A payment's `reason` is given only for a refused payment, which `/me/payments` shows as
  `rejectionReason`.
- A wallet entry's `reason` is given, since `/me/wallets/{id}` shows it, an operator's adjustment
  included.
- A deposit's and a hold's `reason` are not in the copy: no page of theirs shows them.
- A membership use's `reason` is not in the copy either: whoever recorded the use wrote it, and no
  page of theirs shows it. The use keeps its amount, kind and time.
- A return's texts and a case's notes stay, as before.

Each has a case in `test/integration/export-bundle-commerce.test.ts`, under "🔒 an operator's text is
in the copy only where the person's own pages show it".

## A file left behind by a failure — F-071

A build that fails after storing the file removes it; if removal fails, the key stays on the `FAILED`
row and the sweep removes the file later. A `FAILED` request has nothing to hand over, which is S8.

## The ceiling counts attempts, not successes

Twenty an hour. The token is the only secret in the URL, so guessing is the threat, and a limiter
that only counted successful collections would count nothing at all during an attack.

| #   | Given / When                                          | Then                                                                     | Class      |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 the owner, with a live link                        | 200 with the bundle; `collectedAt` set; one `data_export.collected` row  | round-trip |
| S2  | 🔴 the same successful collection                     | attachment, `nosniff`, `private, no-store`, a sandbox CSP, JSON          | happy      |
| S3  | 🔴 the same link a second time                        | 410, **and** a `data_export.replayed` row — still exactly one collection | conflict   |
| S4  | 🔴 somebody else's link with a valid session          | 404, identical to an unknown token in status **and** code; not spent     | ownership  |
| S5  | 🔴 the URL alone, then a garbage token                | 401 both; nothing is spent by an unauthenticated attempt                 | unauth     |
| S6  | a **different** input: a link whose window has closed | 410                                                                      | notfound   |
| S7  | a request still `PENDING`                             | 410 — the token is real, the bundle is not                               | notfound   |
| S8  | a `FAILED` request with no object key                 | 404 — nothing to hand over, so indistinguishable from an unknown link    | notfound   |
| S9  | twenty-one attempts in an hour                        | 429 — the ceiling counts every attempt, because guessing is the threat   | ratelimit  |

**Also covered, in `test/integration/data-export-delivery.test.ts`:** the notice going to the
address the account uses now (a pending change does not divert it), the mail carrying a link and an
expiry and no bundle, the notice being unsilenceable by any preference, only the hash being stored
so a leaked row cannot fetch the file, and the sweep removing the object as well as the row's claim
on it.

**Not applicable:** `validation` (the only parameter is the token, and every wrong token is a 404 by
design rather than a 400 — a shape check would be a hint), `forbidden` (holding the link and the
matching session IS the authorisation), `feature-gate`, `locale`, `list`, `pii` (the response is
deliberately the person's own data; the seam, not the body, is what this endpoint guards).
