---
id: PATCH /admin/export-destinations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/export-destinations.test.ts
dependsOn:
  - POST /admin/export-destinations/
settings: []
i18n: n/a
notes: "The one edit on this surface that silently redirects a standing disclosure — and a PATCH is a request shape, so every egress refusal has to apply to it too."
---

# PATCH /admin/export-destinations/{id} — scenarios

- **Auth:** admin holding `settings:manage` · **Test:** `test/endpoint/admin/export-destinations.test.ts`

## Why this is the most consequential route in the bundle

Pointing a nightly file of customers at a different bucket looks exactly like pointing it at the right
one, from every screen except the audit log. Nothing errors, nothing is slower, no run fails. That is
why the edit is audited with **both** values per changed field, and why "the bucket changed" is not an
entry anybody can act on six months later.

## 🔴 A PATCH is a request shape, and no egress case was one

The route's own description says the refusals are absolute and that there is **no request shape** which
accepts a plaintext or private endpoint. Every egress scenario in the suite before this bundle was a
**create**.

`S12` drives all of them through the edit — `http://`, a private literal, the cloud metadata address,
an IPv4-mapped IPv6 loopback, a bare container name, and a hostname the mocked resolver answers
privately. Removing `assertDeliverableEndpoint` from the update branch reddens it and reddens nothing
else in the repository, which is the measurement that justifies the scenario existing.

It also asserts that a refused edit **wrote nothing** — endpoint unchanged and `updatedAt` untouched.
A refusal that still moved the row would be the worst of both: the operator is told no and the nightly
file goes elsewhere anyway.

## The credential moves as a pair, and a half writes nothing

A new key id sealed beside last year's secret does not fail here. It fails at the first unattended
delivery, hours later, with an authentication error nobody can attribute to an edit made in the
afternoon. So the refusal is a 400 with its own message rather than a schema error about a missing
property — and `S13`'s assertion is the **read-back**, not the status: the sealed blob and the
fingerprint are byte-identical to what they were before the refused half.

## What the audit entry may and may not contain

An audit log is the table most widely readable by anybody who may read any of it. Putting a secret in
it would undo the sealing one layer up, so a credential change appears as a **pair of fingerprints**
and nothing else. `S14` asserts that positively — both fingerprints are the ones the service would
compute — and negatively over the serialised metadata: no secret, no stored blob, and no `v\d+:`
envelope.

`S14` also pins the other half of a useful audit log: **an unchanged field is not a change.** Patching
a bucket to the value it already holds records an empty change list. A log that recorded every field
on every edit would bury the one that mattered.

| #   | Given / When                                                  | Then                                                                 | Class      |
| --- | ------------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S12 | six egress forms through the EDIT, one of them via DNS        | 400 each; endpoint and `updatedAt` unchanged                         | validation |
| S13 | a key id alone, then a secret alone, then both                | 400 twice with the blob and fingerprint untouched; 200 and both move | round-trip |
| S14 | endpoint, bucket, prefix and credential moved at once         | both values per field; the credential only as a fingerprint pair     | contract   |
| S14 | a field patched to the value it already holds                 | an empty change list                                                 | contract   |
| S15 | an unknown id, a foreign id, a duplicate label, an empty body | 404, 404 with the row untouched, 409, and 400 from `minProperties`   | notfound   |
| S2  | the patch response                                            | no credential in value or in shape                                   | pii        |
| S18 | no credential                                                 | 401                                                                  | unauth     |
| S19 | an operator holding `content:manage`                          | 403, and the label is unchanged afterwards                           | forbidden  |

**Not applicable:** `happy` in its own right — every scenario above is a successful or refused edit and
`S13`'s second half is the golden case; `locale`, `list`, `ratelimit` and `ownership` as for the create.

**Round-trip:** `S12`, `S13` and `S14` all read the row or the audit entry back.

**Perf:** pending — the coordinator benches per area after merge.
