# T30.64 — Audit log, login attempts, newsletter subscribers & global search

Endpoint QA for lane L7's eighth bundle: ten read-only observability routes across four route files.
Closes #633.

Its own branch from `origin/main`, one closing reference, per #699.

---

## One defect, and it is the most serious thing this lane has found

### #955 — CSV formula injection, reachable unauthenticated

**There are two CSV writers in this repository and only one of them guards.**

`src/lib/spreadsheet/formula-guard.ts` handles `=`, `+`, `-`, `@`, tab and carriage return, is
reversible so a round-tripped import is unchanged, and its own comment states the threat model
better than an issue can:

> a customer whose "company name" is `=cmd|'/c calc'!A0` attacks not the site but whoever opens the
> export — which is why this runs on the way OUT as well as on the way in.

`src/utils/csv.ts` is a second, older writer that does RFC-4180 quoting and nothing else. Its two
consumers are `GET /admin/newsletter/subscribers/export` and the **admin users CSV export**.

Measured end to end:

- `POST /newsletter/subscribe` — **public, unauthenticated** — accepts `=1+1@x.com`, `+1@x.com`,
  `-1@x.com` and `'x@x.com`, all 200. `=` is in `atext`, so those are legal addresses that pass
  `format: "email"`.
- the export emits each as the first cell of its row, unquoted;
- the users export emits `firstName` verbatim — seeded with `=cmd|'/c calc'!A0` it comes back
  character for character, and `firstName` is free text the account holder sets at registration.

A stranger plants a formula; an operator runs a routine export; the formula executes on the
operator's machine. It attacks the operator, not the server, and step one needs no account.

The fix is `csvCell` calling `neutralise` before quoting — reuse of already-tested code, not new
code. Sabotage confirms it: applying that exact patch reddens the scenario and nothing else.

**The users export is not one of this bundle's ten endpoints.** Both consumers share the one writer,
so a single fix closes both, but somebody outside this lane should own that half; the coordinator has
it.

## Everything else here was already well covered

Four integration files carry most of the acceptance criteria, and each new test file lists what it
references at the top rather than re-testing it: `admin-audit.test.ts` (T4.15),
`admin-login-attempts.test.ts` (M20 T20.2, the whole of AC 3's first clause),
`admin-newsletter.test.ts` (T7.5), `admin-search.test.ts` (M21 T21.3, AC 1) and
`abuse-control.test.ts` for the automatic blocking side.

So the rest of the bundle is about the gaps, and three are worth reading.

### AC 2 is a claim about routes that do not exist

> The audit log is append-only through the API: there is no write endpoint.

There is only one honest way to check an absence: ask for each write method as the most privileged
actor available and require **404**. A 401 or 403 would mean the route exists and is merely guarded,
which is a much weaker property — a guard can be widened by a role change; a missing route cannot.

The scenario enumerates `POST`, `PUT`, `PATCH`, `DELETE` against both the collection and an entry.
Measured: adding a `DELETE /:id` to the route file reddens it with _"DELETE /admin/audit-logs/
answered 204; a write route on the audit log would be a way to edit the record of what happened"_.

### AC 1's last clause is stricter than the existing check

> …never sees a user in the results, **not even as a title**.

The M21 scenario asserts the users _provider_ is absent from the group list — right for one shape of
leak, blind to another: a title leaked into a different group, or an error string naming the record,
would satisfy it. The new scenario asserts over the **whole serialised body**, with the needle
present in the customer's email, first name and last name.

Its positive half is not decoration: without it, the negative is equally consistent with _the search
is scoped_ and _the search finds nothing for anybody_.

### AC 3's page bound is refused, not clamped

`pageSize=100000` is a **400** from the query schema, not a silent clamp to 100. That is the stronger
behaviour and the scenario asserts the pair, because a caller who asked for a hundred thousand rows
and received a hundred with a 200 has no way to know their request was not honoured.

## Recorded, deliberately not filed

- **An explicit `0.0.0.0/0` block is accepted.** The parser guards the neighbouring case with unusual
  care — its comment calls an _empty_ prefix "the most dangerous typo this parser can meet". An
  explicit `/0` is unambiguous, needs `security.edit`, and has a mandatory expiry, so it is a
  time-bounded emergency lever rather than a typo. Asserted so that refusing it later is a decision
  rather than a discovery.
- **AC 4's other clause reads the opposite way round.** It asks that the export "honours unsubscribed
  state rather than exporting addresses that opted out". Measured, unsubscribed rows are exported
  **with** their state. That is defensible — a suppression list is only useful to the operator who
  can see who is on it — and the scenario records the behaviour and says so, so a change is a product
  decision made in one place.
- **The login-attempts query schema restates `maximum: 100` and `default: 20`** as literals instead
  of the shared constants. They agree today; it is the shape #531 was about.

## 🔴 Two things that cost scenarios, both worth the kit table

**The public subscribe route is rate-limited and its counter is not reset between tests.** It lives
in Redis, which `resetDatabase()` does not clear, so calls to it are shared state across every test
in a file. Two scenarios began returning 429 once a third started calling it four times. The file now
uses the public route exactly **once** — in the scenario whose finding _is_ the reachability — and
seeds every other fixture straight to the table.

**`PAGE_SIZE_MAX` is defined in `models/common.schemas.ts` and imported by `utils/pagination.ts`
without being re-exported.** Reading it from the latter yields `undefined`, and a URL built from that
produces a 400 that looks exactly like the refusal the scenario was asserting. It cost a wrong
conclusion for one run.

## Sabotage — five, all five on their predictions

| #   | Sabotage                                       | Predicted and measured     |
| --- | ---------------------------------------------- | -------------------------- |
| 1   | apply the #955 **fix** — `csvCell` neutralises | newsletter export S1       |
| 2   | the search provider list ignores capabilities  | search S2, S3              |
| 3   | the blocked address is stored in the clear     | ip-blocks POST S1, list S1 |
| 4   | the CIDR stops being normalised to its network | ip-blocks POST S3          |
| 5   | a `DELETE` route is added to the audit log     | audit S1                   |

Each anchor asserted unique; each restore `git checkout -- <explicit path>`. Sabotage 1 doubles as
verification that the patch proposed in #955 produces the intended output.

## Verification

- `npm run typecheck` — clean, exit 0.
- `npx vitest run test/endpoint/admin` — **60 files, 936 passed, 0 skipped**.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `perf: pending` — not benchmarked, per the round's split.

Nothing is skipped. #955 is asserted as it behaves today, so the repair reddens the scenario that
documents it.

**No product source was changed by this bundle.**
