---
id: DELETE /admin/service-clients/{id}/keys/{keyId}
auth: admin
feature: "—"
permission: service_clients.edit
test: test/endpoint/admin/service-clients.test.ts
dependsOn:
  - POST /admin/service-clients/{id}/keys
  - GET /admin/service-clients/{id}
settings: []
i18n: n/a
notes: "Refused from the next request; the row is KEPT and its prefix never reissued. Idempotent: asked again it answers the same body and audits nothing. Another client's key is 404."
---

# DELETE /admin/service-clients/{id}/keys/{keyId} — scenarios

- **Auth:** admin, `service_clients.edit` (the capability `service_clients:manage`), **plus an
  unconditional fresh step-up**
- **Depends on:** `POST /admin/service-clients/{id}/keys`, `GET /admin/service-clients/{id}` (where
  a key's id is read)
- **Test:** `test/endpoint/admin/service-clients.test.ts`

Revokes one key of one client (M81 T81.13).

## The verb says delete, and nothing is deleted

The row is given a revocation date and kept. Two things depend on that: the prefix is unique in the
table, so a revoked key's prefix is never issued again and an old log line cannot come to name a new
key; and the client's read keeps the history, so "did this client ever hold this key" has an answer.
The answer is 200 with the key as it now stands (`state: REVOKED`), not a 204, so the panel has the
row it must redraw.

The key is refused from the client's next request, with the same 401 `client.key_invalid` an unknown
key gets: a caller holding a revoked key is not told it once was one.

## Asked again

A second request for the same key answers the same body, byte for byte, and writes nothing: the
revocation date is the first one, and there is one audit entry, not two. The write is conditional on
the key not being revoked, so two operators revoking at once make one revocation.

## A key is reached through its own client

The path names the client and the key, and the key is looked for **inside** the client. A key id of
another client is 404 `service_client.key_not_found`, the same answer as an id nobody has, and the
other client's key is untouched. A client id nobody has is the same 404, by the same key: the route
asks one question, "is there such a key of such a client".

## The lenses

- **Operator.** Revoking the last live key of a client is allowed and leaves it unable to call. That
  is the point of the route, and the two-key limit is what makes it avoidable: the second key is
  issued first. An expired key can be revoked too; it then reads `REVOKED`.
- **UX.** No undo, and none is offered: a revoked key's secret is still only where the partner put
  it, and bringing it back would be a credential returning from the dead. The way back is a new key.
- **UI.** The audit entry names the key by prefix, as the issue's does, so the two entries pair up.
- **Customer, super-admin.** Dismissed: no customer reaches it (S7); a key is one client's.

| #   | Given / When                                                                   | Then                                                                                                  | Class      |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a client's live key, a fresh step-up                                           | 200 `state: REVOKED`                                                                                  | happy      |
| S2  | S1's row                                                                       | read back: it has a revocation date, and the row is still there                                       | round-trip |
| S3  | S1, with a second live key beside it                                           | the revoked key is 401 `client.key_invalid` at `/service/…`; the other is served; a new one is issued | round-trip |
| S4  | the same request again                                                         | 200 with the same body; the revocation date did not move; one audit entry, carrying the prefix        | conflict   |
| S5  | 🔒 the key id of **another** client under this client's path                   | 404 `service_client.key_not_found`; the other client's key is not revoked                             | ownership  |
| S6  | a client and a key nobody has; a key id of 65 characters                       | 404 `service_client.key_not_found`; 400 naming `keyId`                                                | notfound   |
| S7  | no cookie, then a token that is not one                                        | 401 both; no table changed                                                                            | unauth     |
| S8  | a customer's session; an operator without the capability, with a fresh step-up | 403; no table changed                                                                                 | forbidden  |
| S9  | 🔒 the capability and a stale step-up                                          | 403 `STEP_UP_REQUIRED`; no table changed; with the step-up the same request is served                 | forbidden  |
| S10 | a **different** input: the only key of another client                          | 200                                                                                                   | happy      |

**Not applicable.** `validation` beyond the path: the route takes no body and no query (the path's
bound is S6). `feature-gate`: the kernel's. `locale`: no translatable content. `pii`: the body is a
key's view, which has no property a secret could be in (asserted where a key is issued). `list`: not
a collection. `ratelimit`: the admin surface's general limit.

**Not covered.** Two revocations of one key at the same instant (the conditional write is read in
the code; S4 is the same statement run twice in turn); revoking a key that had already expired.
