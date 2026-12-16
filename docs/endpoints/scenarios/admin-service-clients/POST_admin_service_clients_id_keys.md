---
id: POST /admin/service-clients/{id}/keys
auth: admin
feature: "—"
permission: service_clients.edit
test: test/endpoint/admin/service-clients.test.ts
dependsOn:
  - POST /admin/service-clients/
  - DELETE /admin/service-clients/{id}/keys/{keyId}
settings: []
i18n: n/a
notes: "🔒 The ONE response a key's secret is in, sent `Cache-Control: no-store`. At most two live keys (409). The table holds a hash, the audit entry the prefix. Fresh step-up."
---

# POST /admin/service-clients/{id}/keys — scenarios

- **Auth:** admin, `service_clients.edit` (the capability `service_clients:manage`), **plus an
  unconditional fresh step-up**
- **Depends on:** `POST /admin/service-clients/`; `DELETE /admin/service-clients/{id}/keys/{keyId}`
  (what clears the 409)
- **Test:** `test/endpoint/admin/service-clients.test.ts`

Issues a key to a client (M81 T81.13, D81.11) and answers it whole, once.

## The secret is in this response and nowhere else

The 201 carries `key`: the literal `qsk_`, a public prefix of ten characters, an underscore, and the
secret. The instance keeps the prefix and a SHA-256 of the secret, so it cannot show the key again
and a copy of the table authenticates nobody. Everything downstream of this response names the key
by its prefix. That is one sentence, and the test holds it in five places:

- the **table**: the row's hash is the hash of the secret, and no column contains the secret;
- the **audit log**: the entry carries the prefix and the key's id, and no row of the log contains
  the secret, the hash, or a property called `secretHash`;
- the **view beside the key** in this same response: exactly eight properties, none of which could
  hold either;
- every **later read**, of the client and of the list: by value and by property name;
- the **header**: `Cache-Control: no-store`, so nothing between the instance and the operator keeps
  a copy.

And the key is real: presented at `/service/…`, it is served as the client it was issued to.

## Two live keys, so a rotation has an overlap

A client holds at most two keys that are neither revoked nor expired. One would make every rotation
an outage; more than two would be keys nobody remembers issuing. The third is 409
`service_client.key_limit`, and the way through it is in the message of the route: issue the second,
move the service to it, revoke the first. An expired key does not count.

The count and the insert happen under a lock on the client's row. Three requests at once leave two
keys and answer 201, 409, 409: the test sends them together and counts the rows.

## What a key may be given

A `label` and an `expiresAt`, both optional. An expiry at or before now is 422
`service_client.expiry_in_past`, naming the field: a key born expired would be a 201 that
authenticates nothing. Nothing else is accepted, and in particular there is no way to choose the
prefix or the secret.

The prefix is unique in the table and the server draws it, so a collision is not the caller's to be
told about: another is drawn, up to three times.

## The lenses

- **Operator.** A key can be issued to a `DISABLED` client. It is accepted from the moment the client
  is enabled. That lets a client be prepared before it is switched on; it is also a way to hold a
  live credential for a client that looks off. Read in the code, not covered by a test, and reported
  with the task.
- **UX.** The 409 is not a dead end: its message names the limit, and the revoke route is the next
  call. The response cannot be fetched again, so a panel must show the key before it navigates.
- **UI.** `serviceClientKey` is the same shape the read lists, so the new row can be appended.
- **Customer, super-admin.** Dismissed: no customer reaches it (S11); a key is one client's.

| #   | Given / When                                                                              | Then                                                                                                    | Class      |
| --- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a client with no key, `{ label }`, a fresh step-up                                        | 201, `Cache-Control: no-store`; `key` has the documented shape; the view is `LIVE` with the same prefix | happy      |
| S2  | 🔒 S1's row                                                                               | read back by its prefix: the hash of the secret, and no column that contains the secret                 | round-trip |
| S3  | 🔒 S1's audit entry, and every row of the log                                             | the prefix and the key's id; no secret, no hash, no property named for one                              | pii        |
| S4  | 🔒 the client and the list, read afterwards                                               | the prefix on the client; no secret or hash in either, by value and by name                             | pii        |
| S5  | S1's key at `/service/…`                                                                  | served as the client it was issued to                                                                   | round-trip |
| S6  | a **different** input: `{ expiresAt }` an hour ahead, then `{}`, beside one expired key   | 201 and 201; the expiry is echoed; the expired key did not count against the two                        | happy      |
| S7  | a second key beside a live one                                                            | 201, and both keys are served: the overlap                                                              | happy      |
| S8  | a third                                                                                   | 409 `service_client.key_limit`; two rows; after the first is revoked a third is 201                     | conflict   |
| S9  | 🔴 three requests at once for a client with one live key                                  | 201, 409, 409, and two rows                                                                             | conflict   |
| S10 | an expiry a minute ago                                                                    | 422 `service_client.expiry_in_past` naming `expiresAt`; no row                                          | validation |
| S11 | an unknown field; a label of 121 characters; an expiry that is not a date; no body at all | 400 `REQUEST_VALIDATION`; no table changed                                                              | validation |
| S12 | an id nobody has; an id of 65 characters                                                  | 404 `service_client.not_found`; 400 naming `id`                                                         | notfound   |
| S13 | no cookie, then a token that is not one                                                   | 401 both; no table changed                                                                              | unauth     |
| S14 | a customer's session; an operator without the capability, with a fresh step-up            | 403; no table changed                                                                                   | forbidden  |
| S15 | 🔒 the capability and a stale step-up                                                     | 403 `STEP_UP_REQUIRED`; no table changed; with the step-up the same request is served                   | forbidden  |

**Not applicable.** `ownership`: a key is issued to the client in the path and there is no second
owner to cross; the crossing is the revoke route's S5. `feature-gate`: the kernel's. `locale`: no
translatable content. `list`: not a collection. `ratelimit`: the admin surface's general limit; the
step-up wall and the two-key limit are what pace it.

**Not covered.** The redraw on a prefix collision: a collision of ten random characters cannot be
arranged through the route, and the retry is read in the code.

## What the work found

- A request with **no body at all** is a 400: the schema's `type: "object"` refuses it. The least a
  request sends is `{}`. The controller had a fallback for an absent body that could never be
  reached, and it was removed. Asserted (S11).
