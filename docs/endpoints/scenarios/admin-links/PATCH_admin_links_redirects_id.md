---
id: PATCH /admin/links/redirects/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/redirects.test.ts
dependsOn:
  - POST /admin/links/redirects
settings:
  - redirect_allowed_hosts
i18n: n/a
notes: "The path people forget. Every rule the create enforces is re-run here, including on fields the patch did not touch."
---

# PATCH /admin/links/redirects/{id} — scenarios

- **Auth:** admin · **Permission:** `links.edit` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/redirects.test.ts`

## The update is where an open redirector gets built

The create is the endpoint everybody hardens. The update is the one that ships with a validator nobody
called, and it is the more attractive path anyway: a redirect that already exists is already trusted by
whoever reviewed it. So AC7 names the update explicitly, and every refusal the create can produce is
reachable here — the corpus, the allow-list, the status code, the self-loop, the ring, the source
clash.

## 🔴 Re-validated on EVERY update, not only when the field is being changed

`updateRedirect` recomputes `matchKind` from `input.matchKind ?? row.matchKind` and re-runs
`checkMatchKind` regardless, with the comment saying why: an exact rule edited into `/old/*`, or a
pattern retargeted at something that maps onto itself, is the same defect arriving by the other door.

The same applies to the loop walk. A patch that changes only the TARGET is checked against the row's
existing source, and a patch that changes only the SOURCE is checked against the row's existing target.
S5 and S6 are that pair, and they are separate scenarios because an implementation that validated only
the supplied fields would pass whichever one happened to be written first.

`assertNoRedirectLoop` is given `excludeId`, so a row walking into itself is not mistaken for a ring —
which is what would otherwise make every no-op patch a 409.

## An empty patch is refused, and the field it names is an underscore

`minProperties: 1` is a whole-object keyword, so the validation mapper has no field to blame and uses
`_`. Recorded because an operator reading "`_`: Invalid value." learns nothing, and because a reader of
S8 should know the `_` is the contract rather than a test artefact. The same shape as the short-link
PATCH.

## Not applicable

`list`, `ownership` (instance-wide), `feature-gate`, `locale`, `ratelimit` (tier `authenticated-write`,
derived and centrally asserted).

| #   | Given / When                                                                  | Then                                                                                                                                        | Class                 |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | `{ enabled: false }` on a live redirect, then the path is requested           | 200 and the row says false; the site stops redirecting that path                                                                            | happy · round-trip    |
| S2  | `{ target: "/elsewhere", note: "…" }`                                         | 200; both persisted; the source and the status code untouched                                                                               | happy · round-trip    |
| S3  | `{ statusCode: 302 }` on a 301                                                | 200 and the row says 302; `{ statusCode: 307 }` is a 400 naming the field                                                                   | happy · validation    |
| S4  | `{ target: <an evasion from the corpus> }`                                    | 422 `VALIDATION_FAILED` on `target`, and the stored target is unchanged                                                                     | validation · security |
| S5  | a patch changing only the TARGET into the row's own source                    | 409 `redirect.would_loop` — validated against the field that was not sent                                                                   | conflict              |
| S6  | a patch changing only the SOURCE to the row's own target                      | 409 `redirect.would_loop` — the other direction of the same rule                                                                            | conflict              |
| S7  | a patch moving the source onto another redirect's source                      | 409 `CONFLICT`, and neither row changes                                                                                                     | conflict              |
| S8  | `{}` · `{ nope: 1 }` · `{ statusCode: 307 }`                                  | 400 naming `_` · 400 naming `nope` · 400 naming `statusCode`                                                                                | validation            |
| S9  | a no-op patch that rewrites the source to its own current value               | 200, not 409 — `excludeId` keeps a row from walking into itself                                                                             | edge                  |
| S10 | an id that never existed                                                      | 404 `NOT_FOUND` in the standard envelope                                                                                                    | notfound              |
| S11 | a patch, then the audit log                                                   | one `redirect.update` row naming the actor, the source, the target and the resulting state                                                  | round-trip            |
| S12 | an admin lacking `content:manage`, then a customer, then no cookie            | 403 `FORBIDDEN`, 403, then 401 with no `details.fields` whatever the body                                                                   | forbidden · unauth    |
| S13 | a rule for a whole path pattern (`address`, #304): its source, target or kind | 409 `redirect.address_rule_follows_its_pattern`; pausing it, its note and its status are 200 (`test/integration/address-redirects.test.ts`) | conflict              |

## 🔴 S5 and S6 are guarded TWICE, and neither sabotage alone can redden them

Trying to prove S6 turned up something worth keeping. A patch that moves the source onto the row's own
target is refused by two independent checks, and either one alone is enough:

| Sabotage                                                                                                                 | S6      |
| ------------------------------------------------------------------------------------------------------------------------ | ------- |
| the explicit `targetKind === "internal" && target === sourcePath` check made conditional on the patch supplying a target | green   |
| `assertNoRedirectLoop`'s first-hop `current === sourcePath` check disabled                                               | green   |
| both                                                                                                                     | **red** |

So the explicit check is not the guard — it is _a_ guard, and the forward walk covers the same case from
the other end because a walk that starts at the row's own source arrives there on hop zero. Recorded
because the first sabotage reported the scenario passing, which reads exactly like "the test does not
catch this" and would have cost a correct scenario. The rule the lane contract already carries is that a
green sabotage is a finding about the layers, not a verdict on the test.

Neither check is redundant, though. The explicit one produces the refusal without a query; the walk is
what catches the ring of three that no single write creates. What is true is that the SELF-loop is
covered twice, and any future tidy-up that removes one should know the other is load-bearing for it.

## 🔴 S1 has two halves and only one of them is the row

Asserting `enabled: false` on the response and on the row proves a column was written. It does not prove
the site stopped redirecting — resolution reads the column itself, through a cache, and a resolver that
ignored it (or a cache that was not busted) would leave both those assertions green while every visitor
kept being sent to the new path. So S1 requests the source afterwards and asserts the ordinary 404.
That is the assertion that fails when the disable becomes decorative, and it is the same shape the
short-link disable needed.
