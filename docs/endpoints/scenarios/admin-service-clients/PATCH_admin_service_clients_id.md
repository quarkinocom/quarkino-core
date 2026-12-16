---
id: PATCH /admin/service-clients/{id}
auth: admin
feature: "—"
permission: service_clients.edit
test: test/endpoint/admin/service-clients.test.ts
dependsOn:
  - GET /admin/service-clients/{id}
  - GET /admin/service-clients/
settings: []
i18n: n/a
notes: "Takes effect on the client's NEXT request. `DISABLED` refuses every key and revokes none. The slug is not changed. Fresh step-up, whatever the 2FA policy."
---

# PATCH /admin/service-clients/{id} — scenarios

- **Auth:** admin, `service_clients.edit` (the capability `service_clients:manage`), **plus an
  unconditional fresh step-up**
- **Depends on:** `GET /admin/service-clients/{id}`, `GET /admin/service-clients/` (for
  `availableScopes`)
- **Test:** `test/endpoint/admin/service-clients.test.ts`

Changes what a client is allowed (M81 T81.13): its name, description, scopes, address ranges, rate
and status.

## A change is the next request's

Nothing about a client is cached past a request: the key's hook reads the client's row each time. So
a scope taken away, a range narrowed and a client disabled are all refused on the client's next call,
and there is no window to wait out and nothing to flush. The test proves it through the door: a
client served a moment ago is 403 `client.disabled` on the request after the PATCH.

## `DISABLED` is not revocation

Disabling refuses every key of the client and changes no key's row. Enabling brings them back. That
is the difference from revoking, which is per key and for good, and it is why the read of a disabled
client still lists `LIVE` keys. There is no route that deletes a client: audit entries name it, so
`DISABLED` is where a client ends.

## What cannot be sent

The body is closed. `key` is not in it, so a request that names the slug is a 400, not a rename that
is quietly ignored: audit entries and log lines name the client by its slug. An empty object is a 400
too (`minProperties: 1`). Scopes and ranges are held to the same two rules as at creation, with the
same two 422s, and they are checked before the row is looked for.

## The audit entry says what the client is, not what was asked

`ServiceClientUpdated` carries the client's status, scopes, ranges and rate **after** the change,
with `changed`: the sorted names of the fields the request sent. An entry that read "scopes changed"
would not say to what. `changed` is the fields that were sent, not the fields whose value differs: a
request that re-sends the same name is recorded as having changed `name`.

## The lenses

- **Operator.** Disabling is the one-call answer to "this partner's key leaked and I do not know
  which": every key stops at once, and nothing is lost if it was a false alarm.
- **UX.** Only the first unknown scope or bad range is named in a 422 (as at creation).
- **UI.** The 200 is the read's shape, keys included, so the screen needs no second call.
- **Super-admin.** A change reaches one client. Nothing here is a setting that moves every client.
- **Customer.** Dismissed: no customer reaches it (S9).

| #   | Given / When                                                                         | Then                                                                                         | Class      |
| --- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------- |
| S1  | name, scopes, a v6 range, `ratePerMinute: null`, `status: DISABLED`, a fresh step-up | 200                                                                                          | happy      |
| S2  | S1's row                                                                             | read back from the table: every field as sent, and the slug as it was                        | round-trip |
| S3  | S1                                                                                   | one audit entry with the status and scopes after the change and the five field names, sorted | round-trip |
| S4  | a **different** input: both declared scopes, nothing else                            | 200                                                                                          | happy      |
| S5  | 🔒 `status: DISABLED` on a client that was just served                               | its next request to `/service/…` is 403 `client.disabled`                                    | round-trip |
| S6  | 🔒 a scope no composed module declares                                               | 422 `service_client.scope_unknown` naming `scopes`; the row's scopes are what they were      | validation |
| S7  | an empty object; a body that names `key`                                             | 400 `REQUEST_VALIDATION`; the table is unchanged                                             | validation |
| S8  | an id nobody has; an id of 65 characters                                             | 404 `service_client.not_found`; 400 naming `id`                                              | notfound   |
| S9  | no cookie, then a token that is not one                                              | 401 both; no table changed                                                                   | unauth     |
| S10 | a customer's session; an operator without the capability, with a fresh step-up       | 403; no table changed                                                                        | forbidden  |
| S11 | 🔒 the capability and a stale step-up                                                | 403 `STEP_UP_REQUIRED`; no table changed; with the step-up the same request is served        | forbidden  |

**Not applicable.** `conflict`: the slug, the one unique column, is not in the body, and two changes
at once are two updates of one row, the later of which stands. `ownership`: clients are the
instance's. `feature-gate`: the kernel's. `locale`: no translatable content. `pii`: nothing of a
person. `list`: not a collection. `ratelimit`: the admin surface's general limit; the step-up wall
is what paces it.

**Not covered.** A range that is not CIDR sent by a change (the 422 `service_client.address_invalid`
is asserted at creation, and the change calls the same check); a client enabled again through this
route (the door's own test enables one by its row).
