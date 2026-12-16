---
id: GET /me/identities
auth: user
feature: "—"
test: test/endpoint/account/identities.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "M81 T81.11. Which other systems know this person as this account. 🔒 The provider's id for the person (`subject`) is in no answer here; the data export carries it."
---

# GET /me/identities — the other systems that know me as this account

- **Auth:** user
- **Test:** `test/endpoint/account/identities.test.ts`

A person who arrived through a messenger has an account whose only identifier is that messenger's id
for them. This is where a client shows it: "linked to the messenger since March", with the way to
take it away (`DELETE /me/identities/{provider}`). The list is small by construction: an account has
at most one identity per provider, and a provider is a module's declaration.

## What is not in the answer, and why

The provider's own id for the person. It is theirs and they may have it (the data export's
`identities` section carries it with the provider's last word about them), but this list is read on
a screen, and a messenger's numeric id is exactly what somebody else would use to find the person
there. S1 reads the whole serialised body for the caller's own two subjects and another person's.

There is also no way to ADD an identity here. One is linked by the module that talks to the other
system, after it has verified there who it is talking to. A route taking a provider and a subject
from a signed-in person would let anybody claim to be anybody.

## The label

`label` is the provider's name in the request's language where the module ships a translation for
its `labelKey`, else the name it declared, else the key itself where the module that declared the
provider is no longer composed: the row outlives the module, and the person must still be able to
see it and remove it.

## The lenses

- **customer**: claim "another person's identity could appear": the read is by the session's user id
  and nothing from the request. S1 has a second person with an identity of the same provider.
- **ui**: the list is not paginated. Its length is bounded by the number of providers composed, a
  handful.
- **operator**: the operator's view is the user detail (`GET /admin/users/{id}`), which does carry
  the subject, because an operator searches by it.

| #   | Given / When                                                        | Then                                                                                             | Class     |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| S1  | 🔒 a person with two identities, and another person with one (AC13) | 200; their two, oldest first, `provider`, `label`, `linkedAt`, `lastSeenAt`; no subject anywhere | ownership |
| S2  | a second input: an account that has none                            | 200 `{ identities: [] }`                                                                         | happy     |
| S3  | no cookie                                                           | 401                                                                                              | unauth    |

**Not applicable:** `validation` (no body, no query), `forbidden` (every signed-in person has their
own list), `notfound`, `round-trip` and `conflict` (a read), `feature-gate` (no feature), `list`
(unpaginated and bounded, above; S2 is the empty set), `pii` (S1 is the leak assertion, over the
whole body), `locale` (the label falls back to the declared name; a fixture ships no catalogue),
`ratelimit`.
