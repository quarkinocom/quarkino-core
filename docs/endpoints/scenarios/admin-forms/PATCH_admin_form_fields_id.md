---
id: PATCH /admin/form-fields/{id}
auth: admin
feature: forms
test: test/endpoint/admin/form-fields.test.ts
dependsOn:
  - POST /admin/form-fields/
  - GET /forms/{slug}
settings: []
i18n: n/a
notes: "An edit here rewrites a published form under its visitors. #819 closed: `config: null` clears the config, so a FILE field carrying a policy can change type — and the policy it named becomes deletable. #833/#822 closed: a config rejection is a 422 naming its field, and an impossible length range is refused over the MERGED row."
---

# PATCH /admin/form-fields/{id} — editing a definition in use

- **Auth:** admin (`forms.edit` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/form-fields.test.ts`

## The edit is live

A field definition is shared. Editing one rewrites every published form that uses it, immediately,
for everybody currently looking at it — there is no draft, no version and no review. S12 asserts
that by patching a field and reading the change out of `GET /forms/{slug}`, because an assertion
that stopped at the admin read would not distinguish "the edit was saved" from "the edit reached
the people it affects".

That is the correct behaviour for a shared vocabulary, and it is also the reason the refusals below
matter more than they would on a private resource.

## `config: null` clears it now, and that was a dead end rather than a lost write

`editField` resolved the incoming configuration as `body.config ?? existing.config`. `??` falls back
on `null` as well as on `undefined`, so an explicit `null` — the caller asking for the configuration
to be **removed** — was read as "the caller said nothing". The request schema declares `config` as
`["object", "null"]`, so `null` was an accepted input that silently did nothing, with a 200 on top.

The same expression produced a dead end. A FILE field naming a policy could not become any other
type:

```
PATCH { type: "TEXT" }               -> 422  a TEXT field takes no upload configuration
PATCH { type: "TEXT", config: null } -> 422  the same, because null resolved back to the policy
```

**There was no payload that succeeded**, and the cost is a layer further out: a policy a field still
names cannot be deleted (`assertPolicyUnreferenced`), so an unclearable config pinned an upload
policy in place forever. S15 asserts that consequence end to end — 409 while the field names it, 204
once the config is cleared — because that is what the issue is actually about (**#819**).

The resolution is `patchedValue(body.config, existing.config)` (`src/utils/patch.ts`), and the same
census repaired `content-field-admin`, `settings` and `profile-fields`. Every surviving
`?? existing.<column>` in the codebase is classified in
`test/endpoint/_meta/patch-null-clears.test.ts` with the reason a `null` cannot reach it — the point
being that `??` is the RIGHT spelling on an enum or a boolean, and the defect is only its
intersection with a property the request can null.

S16 is the control: an absent `config` still leaves the stored one alone. A repair that read both
`undefined` and `null` as "clear" would pass S13, S14 and S15 and quietly empty every partial PATCH.

S3 is the contrast that makes it legible: `placeholder: null` clears on the same request handler,
because every other optional column on that write uses an explicit `!== undefined` sentinel. Two
lines above, `normalizeOptions` uses `body.options ?? undefined`, which has the opposite and
correct effect. This is one expression out of step with its neighbours, not a policy.

## Options are not inherited from the stored row; the config is

Changing to a choice type re-validates options against the **effective** type and does not consult
the row, so `PATCH { type: "SELECT" }` on a field that has options is a 422 naming `options` until
they are resent. The asymmetry with `config`, which does consult the row, is real.

Documented rather than filed: the refusal is loud, it names what is wrong, and resending the
options recovers it. #819's dead end is different in kind — no request recovers it. S7 pins the
behaviour so a later change to it is a decision rather than a drift.

## A refused write must leave the row alone

S10 asserts the 403 **and** the columns. A handler that wrote before it checked would pass a
status-only assertion, and that is the shape of the bundle's fourth acceptance criterion: "the
negative case leaves the row unchanged". The same pairing is written for 401 (S9) and for the
feature gate (S11), because each of those is a different guard and only one of them was ever
exercised by the status alone.

## The lenses

- **operator** — S1's real assertion is the columns it did _not_ name: a partial write that resets
  what it was not asked about is the failure this catches.
- **super-admin** — one organisation's editor can rename a field another organisation's published
  form renders. Instance-wide by the recorded decision in `scoped-tables.ts`; dismissed, and the
  blast radius is why S12 exists.
- **ux** — the choice-type refusal above is recoverable; the FILE-type one is not, which is the
  distinction that decided which got filed.
- **security** — the capability is checked before the row is read, so a 403 and a 404 do not
  disagree about which ids exist.
- **customer** — sees the result of this write on a public form without being told it changed.

## Not applicable

`ownership` — no owner column. `list` — not a collection. `locale` — author strings on this
surface. `ratelimit` — no `config.rateLimit` on the route.

| #   | Given / When                                                                                     | Then                                                                                                                                                      | Class              |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | A field with placeholder and both bounds is patched with `label` only                            | 200; the label changes and `key`, `placeholder`, `minLength`, `maxLength` are untouched                                                                   | happy · round-trip |
| S2  | `isActive: false`                                                                                | 200; the row survives and reports the flag                                                                                                                | happy · round-trip |
| S3  | `placeholder: null` on a field that also has help text                                           | 200; the placeholder clears, the help text does not                                                                                                       | round-trip         |
| S4  | A FILE field is re-pointed at a second existing policy                                           | 200; `config` persists as the new key                                                                                                                     | happy · round-trip |
| S5  | `key: "Full Name"`                                                                               | 400 naming `key`, and the stored key is unchanged                                                                                                         | validation         |
| S6  | Renaming onto a key another field holds                                                          | 409 `CONFLICT`; neither row moved                                                                                                                         | conflict           |
| S7  | `type: "SELECT"` on a TEXT field, with no options resent                                         | 422 naming `options` (#833); the stored type is unchanged                                                                                                 | validation         |
| S8  | A well-formed id matching no row                                                                 | 404 `NOT_FOUND`                                                                                                                                           | notfound           |
| S9  | No credentials, then a garbage token                                                             | 401 for both, no `error.details` on the anonymous one, and the row unchanged                                                                              | unauth             |
| S10 | An admin without `forms:manage` patches label and `maxLength`                                    | 403 `FORBIDDEN`; both columns unchanged                                                                                                                   | forbidden          |
| S11 | `forms` disabled                                                                                 | 404 `NOT_FOUND`; the row unchanged                                                                                                                        | feature-gate       |
| S12 | A field on a published form gets new help text                                                   | 200, and `GET /forms/{slug}` shows the new help text                                                                                                      | round-trip         |
| S13 | `config: null` on a FILE field naming a policy                                                   | 200 and `config` reads back null                                                                                                                          | round-trip         |
| S14 | `{ type: "TEXT" }` on that field, then `{ type: "TEXT", config: null }`                          | 422, then 200 — the dead end asserted as the sequence it was                                                                                              | round-trip         |
| S15 | The policy deleted before the clear, then after it                                               | 409 while the field names it, 204 once it does not                                                                                                        | round-trip         |
| S16 | A PATCH that does not mention `config` at all                                                    | 200 and the stored config is untouched — `undefined` is still "leave it alone"                                                                            | round-trip         |
| S17 | An operator of another organisation (a tenant) who holds the permission, writing a form question | 403 `FORBIDDEN`, key `form.questions_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | forbidden          |
