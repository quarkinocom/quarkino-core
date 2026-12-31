---
id: GET /admin/search/
auth: admin
feature: per-provider
test: test/endpoint/admin/global-search.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "AC 1 says 'not even as a title'. The existing suite asserts the PROVIDER is absent; this asserts the needle is absent from the whole serialised body, which is a different and stricter claim."
---

# GET /admin/search/ — capability-scoped global search

- **Auth:** admin (no route permission; each provider carries its own) · **Feature:** per provider
- **Test:** `test/endpoint/admin/global-search.test.ts`

## Already covered elsewhere

`test/integration/admin-search.test.ts` (M21 T21.3) proves the 400 on an empty `q`, that a super
admin finds a draft entry, a user and an order with admin deep-links, that an EDITOR's users and
orders providers never run, that `?types=` restricts to one provider and stays capability-checked,
that a throwing provider drops its group while the response stays 200, that soft-deleted users are
excluded, and that `?limit` caps hits per provider.

## The route has no permission of its own

`authenticateAdmin` and nothing else. Every restriction is inside
`providersForCapabilities([...capabilities])`, which is the right design — a route-level permission
would have to be the union or the intersection of thirteen providers' — and it does mean the
scoping is the only thing between an admin and every record in the instance.

## AC 1's last clause is a stricter claim than "the provider did not run"

> …never sees a user in the results, **not even as a title**.

The M21 scenario asserts the users provider is absent from the group list. That is the right check
for one shape of leak and blind to another: a title leaked into a different group, or an error
string naming the record, would satisfy it.

S2 asserts over the **whole serialised response**. The needle is in the customer's email, first name
and last name, so any of the three escaping into any part of the body fails it — including the id.

S1 is the positive half and is not decoration: without it, S2 is equally consistent with _the search
is scoped_ and _the search finds nothing for anybody_.

S3 tries the obvious way round — naming the provider explicitly with `?types=users`. It narrows the
set; it does not widen the permission.

Measured: adding `users:manage` to the capability list inside the service reddens S2 and S3 and
nothing else.

## Scenarios

| #   | Class      | Expect                                                               |
| --- | ---------- | -------------------------------------------------------------------- |
| S1  | happy      | 200 — a holder of `users:manage` finds the customer                  |
| S2  | pii 🔴     | 200 — an admin without it sees nothing of them, anywhere in the body |
| S3  | forbidden  | 200 — `?types=users` is not a way round the capability               |
| S4  | validation | 400 — an empty or whitespace-only query                              |
| S5  | unauth     | 401 — no cookie                                                      |

## The shop by its words

`test/endpoint/admin/search-the-shop.test.ts`: `settings` and `site_fields` are matched in memory over the names the message
catalogue and the translation store hold, one for each language, so «لوگو», "logo" and «آرم» are one setting. A name and never
a value; nothing of a group closed to the caller.

## The helpdesk's group (#182 C13)

Where the opt-in `helpdesk` module runs, a `helpdesk_conversations` group answers for whoever holds
`helpdesk:work` or `helpdesk:oversee` (`permission: helpdesk_conversations.list`). It is the first
provider whose scope is the operator's, not the organisation's: its queues are the operator's teams,
so the kernel now hands every provider the searcher's id and language (`AdminSearchContext.userId`,
`.locale`), and the provider builds the scope with `operatorScopeIn`, as the desk's own routes do.
A provider may name a `labelKey`: its group's `label` is then in the reader's language.

The claim with teeth is the marketplace rule. An organisation's operator matches an email or a phone
only where the organisation's own conversation holds it; the requester's account is matched only for
an operator who speaks for the instance. So an address held by another organisation's customer, or
by an account the organisation was never given it by, answers byte for byte as an address nobody
holds. Each such row has its positive control beside it (the holder finds the same address), because
the service drops a provider that throws, and two empty answers from a broken provider prove nothing.

Tests: `test/endpoint/admin/helpdesk/admin-search.test.ts`, and the derived-surfaces matrix row in
`test/integration/organization-derived-surfaces.test.ts`.

| #   | Class     | Expect                                                                                                                                                          |
| --- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | happy     | 200 — by `#37`, `37`, subject, name, the conversation's email and phone; `Ticket #37: …`, `name · status`, `/engagement/helpdesk/{id}`; label and words in `fa` |
| H2  | happy     | 200 — a conversation with no ticket is named by its requester, open or closed                                                                                   |
| H3  | ownership | 200 — another team's, an unrouted one kept to leads, another organisation's: never hits, never counted; an overseer's are the organisation's                    |
| H4  | ownership | 200 — an operator of the instance (`oversee@all_orgs` at the root) finds every organisation's, and matches the account's email and phone                        |
| H5  | forbidden | 200, no group — without a helpdesk grant                                                                                                                        |
| M1  | pii 🔴    | 200 — another organisation's customer's address and phone answer as an address nobody holds (status, length, cache header, body less the echoed query)          |
| M2  | pii 🔴    | 200 — a shared customer's ACCOUNT address finds nothing where the organisation's conversation does not hold it                                                  |
| M3  | pii 🔴    | the provider itself answers `[]`, not an error the service would hide                                                                                           |
