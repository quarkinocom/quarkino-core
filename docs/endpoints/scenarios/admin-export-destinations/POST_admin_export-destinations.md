---
id: POST /admin/export-destinations/
auth: admin
feature: "—"
test: test/endpoint/admin/export-destinations.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "A scheduled export is an SSRF primitive with a cron behind it — the egress refusals are absolute and there is no request shape that waives them."
---

# POST /admin/export-destinations/ — scenarios

- **Auth:** admin holding `settings:manage` · **Test:** `test/endpoint/admin/export-destinations.test.ts`

## Two properties, failing in opposite directions

**The credential goes in and never comes out.** It arrives on the create, is sealed immediately, and
no read an operator can reach returns it. What comes back instead is a truncated digest of the
**access key id** — enough to tell two destinations apart and no help at all in using one. It is
derived from the half of the pair that is already an identifier rather than from the half that is a
password, because a digest of a secret is a small oracle: cheap to confirm a guess against.

**Nothing is delivered anywhere private.** Everything else in this system that fetches a URL does it
once, in a request, with somebody watching. This one runs unattended, on a timer, with a file of real
data in its hand — so an endpoint pointing at `169.254.169.254` is not a misconfiguration, it is an
exfiltration channel that keeps working.

## 🔴 Which layer guards the credential, and why the assertion is written in four parts

`exportDestinationSchema` declares nine properties with `additionalProperties: false`, so **on this
surface the response schema is the guard**: a mapper that spread the whole row would have the
ciphertext stripped on the way out, and a leak assertion over the body would stay green. The
integration suite found that the expensive way and reads the repository directly as its second layer.

From the endpoint the useful addition is a different one, and it was measured rather than argued.
`S2` asserts four independent things — two about values, two about shape:

|       | assertion                                | what it catches                            |
| ----- | ---------------------------------------- | ------------------------------------------ |
| value | the plaintext secret is absent           | a genuinely unencrypted column             |
| value | the **stored** sealed blob is absent     | the row's own ciphertext spread into a DTO |
| shape | no `v\d+:` envelope anywhere in the body | a credential **re-sealed** on the way out  |
| shape | no credential-named key at any depth     | a renamed or nested credential field       |

The third row is the one that earns its place. A sabotage returning the credential **re-encrypted
under the benign key `region`** was caught by that assertion and by **nothing else** — the plaintext
search misses ciphertext, the stored-blob search misses a fresh encryption of the same secret, and
the key-set walk sees an innocent field name. The failure message names it:

```
AssertionError: read: a secret-box envelope: expected '{"destination":{"id":…' not to match /v\d+:[A-Za-z0-9_-]{10,}/
```

`v\d+:` rather than `v1:` for the same reason the contract gives: pinning today's version number
makes the assertion go inert the day it becomes `v2`, silently, in exactly the way a plaintext search
is already inert.

## 🔴 The route reaches the resolver, and until this bundle nothing proved it

`assertDeliverableEndpoint(raw, lookup)` takes an injectable resolver. **The controller passes none**,
so through HTTP the real `node:dns/promises` runs. Every DNS scenario in the suite today calls
`createExportDestination(body, actor, lookup)` directly — which proves the rule and says nothing about
whether a request ever gets there.

`S8` mocks the module instead, which is the only seam a request-level test has, and drives all four
outcomes through the route: a name resolving privately, a name that does not resolve, an **empty**
answer, and a name resolving publicly. The last is not decoration — without it the other three are
equally consistent with "a hostname endpoint is never accepted at all".

`S7` asserts the complementary fact about the literal cases: **the resolver is never called**. A
literal address is the answer already, and if one of the thirteen ever reached DNS the guard has been
reordered.

## What the DNS check cannot do, stated rather than implied

Resolution happens at **write** time. A name that resolves publicly now and privately at delivery
time — DNS rebinding — is not closed by this and no check at this layer can close it; the only place
that could is the socket, and the driver offers no seam. So the **literal** check is the load-bearing
half and it is deterministic. The scenarios are written in that order for that reason.

| #   | Given / When                                            | Then                                                        | Class      |
| --- | ------------------------------------------------------- | ----------------------------------------------------------- | ---------- |
| S1  | a minimal body, then one with region and path prefix    | 201 twice; the sealed column decrypts back to the pair sent | round-trip |
| S2  | the create, list, read and patch responses              | no credential in value or in shape, four ways, on all four  | pii        |
| S3  | two destinations sharing a key id; one with another     | the fingerprint follows the KEY ID, not the secret          | contract   |
| S4  | empty, over-length and unknown fields; a missing one    | 400 naming the field in `details.fields`; nothing written   | validation |
| S5  | the same label twice, then the same label elsewhere     | 409 naming it; 201 in another organisation                  | conflict   |
| S6  | `http://`, and both write schemas                       | 400 naming `https`; no waiver property in either body       | validation |
| S7  | thirteen private, loopback, link-local and local forms  | 400 each, and the resolver is never reached                 | validation |
| S8  | a name resolving privately, unresolvable, empty, public | three 400s and one 201 — the route's own resolver           | validation |
| S18 | no credential, and a garbage token                      | 401 on all five routes                                      | unauth     |
| S19 | an operator holding `content:manage` instead            | 403 on all five, and nothing written                        | forbidden  |
| S20 | the capability catalogue                                | one capability grants this resource — see below             | contract   |

**Not applicable:** `notfound` — a create addresses no id. `ownership` — this is an organisation-scoped
resource rather than a personal one, and the cross-organisation case lives with the reads. `locale` —
nothing here is translatable. `list` — not a collection. `ratelimit` — the route declares none and is
covered by its tier; it reads and writes one small configuration row.

**Round-trip:** `S1`, `S4`, `S6`, `S7`, `S8` all read `export_destinations` back.

**Perf:** pending — the coordinator benches per area after merge.

## 🔴 AC 7 asks for an operator the permission model cannot express

The criterion asks for an operator without `export_destinations.edit`. **There is no such operator.**
`settings:manage` is the only capability that expands to this resource and it grants the whole CRUD
set, so `S19` proves the **capability** is required and cannot prove the **action** is — no role holds
`list` without `edit`.

Written down rather than dressed up. A loop over the five actions with a differently-grantless actor
would read as thoroughness and assert exactly what `S19` already does. `S20` asserts the real,
checkable fact instead — that exactly one capability grants the resource — so the day a narrower one
is added, the claim in this document fails rather than quietly becoming false. The finer claim needs a
different instrument entirely: read the route's permission constant rather than exercising it with
actors. See #956 and §4a-quinvicies.
