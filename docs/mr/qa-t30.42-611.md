# T30.42 — admin shipping carriers & methods

Endpoint QA for the nine endpoints of bundle #611: the five carrier endpoints and the four method
endpoints under `/admin/shipping`. Closes #611.

## What this covers

| endpoint                               | scenarios | test                                                        |
| -------------------------------------- | --------- | ----------------------------------------------------------- |
| `GET /admin/shipping/carriers`         | 7         | `test/endpoint/admin/shipping-carriers-and-methods.test.ts` |
| `GET /admin/shipping/carriers/{id}`    | 6         | same                                                        |
| `POST /admin/shipping/carriers`        | 9         | same                                                        |
| `PATCH /admin/shipping/carriers/{id}`  | 9         | same                                                        |
| `DELETE /admin/shipping/carriers/{id}` | 7         | same                                                        |
| `GET /admin/shipping/methods`          | 6         | same                                                        |
| `POST /admin/shipping/methods`         | 11        | same                                                        |
| `PATCH /admin/shipping/methods/{id}`   | 9         | same                                                        |
| `DELETE /admin/shipping/methods/{id}`  | 8         | same                                                        |

Scenario documents under `docs/endpoints/scenarios/admin-shipping/`.

## Acceptance criteria

- **AC1 — carrier credentials are encrypted at rest and never returned.** Holds. Stored as `v1:`
  secret-box blobs; the DTO returns `credentialFields` names only, on create, get and list. The
  encryption itself is already proved by `test/integration/shipping-carriers.test.ts` (AC7), so this
  bundle asserts the HTTP boundary instead — the layer that test cannot reach, and the one where a
  Fastify response schema could hide a regression by stripping a field it does not declare.
- **AC2 — an unknown provider key is refused.** Holds. 422 `VALIDATION_FAILED` naming `providerKey`,
  on create and on update. `providerKey` is optional in the schema but the column defaults to
  `manual`, which is registered, so the optional field is not a fail-open hole.
- **AC3 — disabling a method takes it out of the offers without affecting placed orders.** Holds.
  Both halves asserted. An order snapshots `shippingMethodTitle` and `shippingCourier` as plain
  strings and has no relation to `ShippingMethod` at all, so a placed order is immune by construction.
- **AC4 — per-method checkout fields are enforced.** Holds _while the form exists_, proved by
  `test/integration/shipping-slots.test.ts` (422 naming the field, answer snapshotted onto the order).
  It stops holding when the form is deleted — filed as #911.

## Defects filed

| issue                                                                         | severity | what                                                                                 |
| ----------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------ |
| [#904](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/904) | high     | an unknown `taxClassKey` is accepted, then silently taxed under another class        |
| [#905](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/905) | medium   | a carrier credential can never be removed once written                               |
| [#906](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/906) | low      | `settings` is stored and returned in plaintext beside an encrypted `credentials`     |
| [#911](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/911) | medium   | a method whose form is deleted silently stops asking its required checkout questions |
| [#914](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/914) | low      | the method writes return 409 and 422 but declare neither in the published spec       |

None is fixed here. Each either changes checkout behaviour, touches money, or edits a route file three
other M30 bundles are working in.

## Skipped scenarios

Seven, each against a filed issue and each written the way the endpoint should behave:

| scenario                                                                              | issue |
| ------------------------------------------------------------------------------------- | ----- |
| `PATCH /admin/shipping/carriers/{id}` S3 — a credential can be removed                | #905  |
| `DELETE /admin/shipping/carriers/{id}` S4 — the loser of a concurrent delete gets 404 | #842  |
| `POST /admin/shipping/methods` S6 — an unknown `taxClassKey` is refused               | #904  |
| `POST /admin/shipping/methods` S7 — an unknown `formId` is refused                    | #911  |
| `POST /admin/shipping/methods` S8 — an unknown `mediaAssetId` is refused              | #911  |
| `PATCH /admin/shipping/methods/{id}` S6 — repointing at a missing form is refused     | #911  |
| `DELETE /admin/shipping/methods/{id}` S5 — the loser of a concurrent delete gets 404  | #842  |

Both concurrency skips have a deterministic sibling that is **not** skipped: it asserts the
repository call itself rejects with Prisma `P2025`, which needs no interleaving to reproduce. A
scenario that goes green because the race did not happen is worse than no scenario.

## Sabotage

Every 🔴 scenario that guards live behaviour was proved to fail. Six runs, each restored with
`git checkout --` against an explicit path and verified byte-identical to HEAD afterwards.

| broken                                                | result                                                   |
| ----------------------------------------------------- | -------------------------------------------------------- |
| `toCarrierDTO` returns the raw `credentials` bag      | **green** — see below                                    |
| `carrierSchema` declares a `credentials` property     | **green** — see below                                    |
| both together                                         | **red**, on the `v1:` assertion in the list and the read |
| the empty-string skip in `mergeCredentials`           | **red**, "an empty string means keep, not clear"         |
| the `enabled` filter in `listEnabledMethods`          | **red**, the disabled method still offered               |
| `assertProviderRegistered` never fires                | **red**, both AC2 scenarios                              |
| the duplicate-key pre-check in `createShippingMethod` | **green** — see below                                    |

**The masking assertion was rewritten after the first version proved unfalsifiable.** The scenarios
originally asserted the mask by searching the body for the plaintext credential. On this surface that
assertion _cannot fail_: `credentials` is secret-boxed at rest, so the plaintext exists nowhere the API
could return it, and a mapper copying the whole bag through leaks `v1:…` blobs, which share no
characters with the string being searched for. Two scenarios — the create and the credential-merge
update — had only that check and were therefore inert.

They now call one helper that asserts two things that can fail: no `credentials` key anywhere in the
object tree, and no string with the shape of a stored blob, matched as `v<digits>:` rather than the
literal `v1:` so it survives a change of prefix. Re-running the both-layers sabotage takes the
scenarios that catch the leak from **two to four**, each naming the path it appeared at:

```
a stored credential blob reached the response at $.carriers[0].credentials.token: v1:6pGvNeDXEy…
a stored credential blob reached the response at $.carrier.credentials.other:     v1:W8si8esAhe…
```

Two of those deserve their own sentence.

**The credential masking is enforced by the response schema, not by the mapper.** Breaking either
layer alone leaves the suite green, because Fastify strips response fields it does not declare, so a
leaking mapper never reaches the wire. `carrierSchema` omitting `credentials` is the actual guard.
This is the shape the lane contract records from an earlier bundle — a mapper returning a
`passwordHash` that a PII check missed until the schema was broken too — reproducing exactly. The
scenarios here catch the pair; the direction is written up in the `POST /admin/shipping/carriers`
document so the next person to add a field to that schema knows what it costs.

**The duplicate-key pre-check is redundant with its own P2002 catch.** Deleting it changes nothing —
the catch answers 409 by itself. So the conflict scenarios prove a duplicate is refused, not that
the pre-check runs. That is the right design and also a limit on what those scenarios can show, so
it is stated rather than left implied.

The cascade in `DELETE /admin/shipping/methods/{id}` was not sabotaged: it is a schema-level
`onDelete: Cascade`, and a migration is a forbidden file in a worktree.

## Where the schema net does and does not reach

Neither `carrierSchema` nor `methodSchema` declares `additionalProperties: true` at its root, which is
why the sabotage above could show the schema stripping an undeclared `credentials`. Two fields inside
them are open objects, and are therefore returned unfiltered:

| field              | consequence                                                               |
| ------------------ | ------------------------------------------------------------------------- |
| `carrier.settings` | anything an operator puts here is echoed verbatim — this is #906          |
| `method.rules`     | rule configs pass through unfiltered; they are configuration, not secrets |

The first is worth stating alongside #906 rather than only inside it: the reason a credential placed in
`settings` comes back in full is not just that the mapper passes it on, but that no schema nets it
either. On that field the mapper is the only guard, which is the opposite of the situation for
`credentials` one line above it.

## What only the typecheck caught

The round-trip helpers take a `ModelName`, which is `keyof typeof prisma` — the camelCase delegates.
This file was first written with PascalCase model names throughout, and **every scenario passed**:
the generated Prisma client exposes both casings at runtime, so `expectPersisted("ShippingCarrier", …)`
resolved to a real delegate and a deliberately false match still threw. The assertions were sound;
they simply would not compile.

Only `npm run typecheck` found it — 29 errors under `tsconfig.test.json`, the strict one. A green
`vitest run test/endpoint/admin` says nothing about it, which is the argument for running all three
parts of the fast check rather than the one that looks relevant. Two strict-index errors came with
it, from fixtures typed as `Record<string, string>` where `.id` is then `string | undefined`.

## Coverage referenced rather than repeated

Three rules were already proved elsewhere and are referenced from the scenario documents instead of
being asserted a second time:

- credentials encrypted at rest — `test/integration/shipping-carriers.test.ts`, AC7
- a deleted carrier leaves its shipments readable — same file, AC9
- a required per-method checkout field is enforced with the field named — `test/integration/shipping-slots.test.ts`

What this bundle adds around them is the HTTP boundary, which those service-level tests cannot reach.
It matters here specifically: a Fastify response schema strips fields it does not declare, so a mapper
that stopped masking would be hidden from any assertion made on a response body alone.
