# The list contract

Every admin list speaks the same querystring. This is that vocabulary, what each parameter is
allowed to mean, and which of them are security boundaries rather than conveniences.

The contract lives in `src/utils/list-query.ts` and is declared **once** per model with
`defineListContract`. That one declaration is consumed **twice** — by the route's querystring schema
(`contract.queryProperties`) and by the resolver the service calls (`contract.resolve(query)`). The
duplication that this exists to prevent is an OpenAPI document advertising a filter the runtime
ignores, which is worse than no filter at all, because a client builds against the document.

## The vocabulary

| Parameter                                 | From  | Meaning                                                        |
| ----------------------------------------- | ----- | -------------------------------------------------------------- |
| `page`, `pageSize`                        | #531  | The page. Over `pageSizeMax` is a `400`, never a silent clamp. |
| `sort`                                    | #544  | One signed **alias** — `total`, `-createdAt`. Never a column.  |
| `createdFrom` / `createdTo`, and siblings | #544  | A half-open range per declared date column.                    |
| `ids`, `notIds`                           | #558  | A comma-separated set of the model's unique key.               |
| `q`                                       | #1470 | Text in one of the list's named columns, in any case.          |
| `createdBy`                               | #560  | Who made the row.                                              |
| `ownerId`                                 | #560  | Whose row it is — not necessarily the same person.             |

A list adopting the contract gets all of it. `sortable` and `dateRanges` are per-model because the
columns are; `ids`/`notIds` arrive with the baseline and are **opted out of**, not into, because
they are keyed on the tiebreaker which every contract already declares.

## Aliases, not columns

`sort=total` orders by `totalCents`; `sort=totalCents` is a `400`. The two vocabularies are separate
on purpose and the separation is a security boundary, not a style: a column name is not a bound
parameter, so a client string that reaches `orderBy` is an injection surface even through Prisma.
Because the API vocabulary contains no column names, a column name is not valid input by accident.

The same reasoning covers `dateRanges` and `ownership`: the caller writes `createdBy`, and which
column that is — `authorId` on an entry, `createdByAdminId` on an order — never appears in the API.

## One `where`, for the rows and for the count

`resolve()` returns a single `where`, and the caller passes the same object to `findMany` and to
`count`. A `total` computed from a different predicate than the rows is a leak that no list test
notices: the page looks right and the count says how many rows exist that the caller may not see.
Making the two impossible to write differently is the only reliable fix, so nothing in the contract
returns a second predicate.

## Every sort is tiebroken

`ORDER BY created_at DESC` over rows sharing a timestamp has no defined order, so page 2 may repeat
or skip what page 1 showed. Every sort therefore appends the model's unique tiebreaker — including
one the caller believes is already unique, because "this column happens to be unique" is not
something the helper can know. `test/endpoint/_meta/list-contract-columns.test.ts` derives the
unique columns from `schema.prisma` and fails a contract whose tiebreaker is not one of them.

## `ids` and `notIds`

A comma-separated set of the model's tiebreaker. Both may be given; `notIds` subtracts from `ids`.

- Duplicates are removed **before** the cap, so pasting one list twice is not charged twice.
- Over `ID_SET_MAX` (the page maximum) is a `400` naming the limit. A caller who asks for 200 and
  quietly receives 100 has a wrong answer that looks like a right one.
- The raw string is bounded by the schema at `ID_SET_MAX_CHARS`, so an oversized request is refused
  by ajv before any of this runs. The semantic cap bounds the set; the string cap bounds the
  transport, which is where a denial of service actually lives.
- An id that does not exist is an **empty page**, never a `404` — and an id that exists outside the
  caller's scope is the same empty page, byte for byte. See below.

## `createdBy` and `ownerId` — and the gate on them

The two are **not** aliases. `Order` is the model that proves it: `createdByAdminId` is the operator
who keyed the order in at the desk, `userId` is the customer it belongs to, and "everything this
operator did last week" and "everything this customer bought" are different questions asked by
different people. A model declares whichever it has; most have one.

**Naming somebody other than yourself requires `supervision:read`.** The gate is a `preHandler`
(`fastify.requireSupervisionToNameAnother`), and it refuses with `403` before any query runs.
Filtering by your _own_ id needs nothing extra — the gate is on naming another, not on the
parameter. Reviewing what colleagues did is a power over people, so it is granted deliberately: the
capability is registered and, out of the box, held by no role at all. See
[authorization.md](authorization.md) → "Registered, and held by nobody".

The gate is a `preHandler` rather than an `onRequest` hook for a specific reason: at `onRequest` the
querystring is not yet validated, so `?createdBy[]=x` arrives as an array, slips past a check
looking for a string, and is coerced afterwards.

### The filter narrows. It has no means of widening.

`resolve()` takes the querystring **and nothing else** — no actor, no organisation. What it produces
is one more predicate in the same `where` the caller already ANDs with their own access rule. So a
caller holding only an `:own` grant who names another person's id gets a `200` with an empty list:
not the row, and not a `403`, because a `403` would confirm the row exists.

That last point is the one worth stating plainly, because the instinct is to refuse loudly. A
refusal that distinguishes "you may not see this" from "there is nothing here" is an existence
oracle (CWE-204): an attacker enumerating ids learns which are real without ever seeing one. The two
answers must be **identical**, which is why `test/integration/ownership-filter.test.ts` asserts them
by comparing the two responses rather than by asserting each is empty — the latter passes even when
they differ in a `total` or a header.

The organisation narrowing applies underneath all of this and is unaffected by the capability:
holding `supervision:read` while acting as organisation A reaches A's rows and no others.

## `q`

A contract that declares `search` offers `q`: rows where one of those columns contains the text, in
any case; blank is no filter. The columns are names, codes and numbers the list itself answers with.
A column that is not shown is never searched, because a search tells what it holds. It is a `contains`
over the list's own rows, not the instance's search (`GET /admin/search`): there is no ranking and no
index behind it, which suits a list an operator narrows and not a catalogue a customer browses.
`test/endpoint/_meta/list-search.test.ts` asks every list and reads what reached Postgres.

## Asking for fewer fields

You cannot, and that is decided rather than missing. `docs/decisions/D-001-sparse-fieldsets.md` (#561)
settles it: **named views** — a closed `?view=` vocabulary of server-declared projections — rather than
JSON:API-style `fields[]`, and not built yet. The measurement behind it is in the decision: the admin
entry list sends 33,532 bytes to render 3,402, and half of that is one field.

The property this page cares about carries over unchanged. A view is a **name** the client sends and
the server maps, exactly as a sort alias is, so no client string reaches a column — which is the whole
argument against `fields[]`, since `fields[]` _is_ a client string naming columns.

## Where the rules are enforced

| Rule                                                            | Enforced by                                              |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| Every contract's tiebreaker is a unique column in the schema    | `test/endpoint/_meta/list-contract-columns.test.ts`      |
| A contract on an id-less model names its natural key            | same, derived from `schema.prisma`                       |
| An `ids` opt-out carries a reason, and the list cannot go stale | same, `IDSET_EXEMPT`                                     |
| Both entry-list branches answer the same question               | `test/integration/list-id-set.test.ts` (#675)            |
| The ownership filter cannot widen a scope                       | `test/integration/ownership-filter.test.ts`              |
| Naming another person is gated                                  | same, AC6                                                |
| No parameter is unbounded                                       | `spec-input-bounds` (`docs/endpoints/CONTRACT-AUDIT.md`) |
