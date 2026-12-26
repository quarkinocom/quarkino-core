---
id: POST /admin/security/ip-blocks
auth: admin
feature: n/a
test: test/endpoint/admin/security-observability.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "An address is stored HASHED and a range is stored in the CLEAR — a deliberate asymmetry, asserted so it reads as a decision in the next audit. An explicit `/0` is accepted once confirmed; the parser guards the accidental empty prefix and not this."
---

# POST /admin/security/ip-blocks — blocking by hand

- **Auth:** admin (`security.edit` ← `security:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/security-observability.test.ts`

## Already covered elsewhere

`test/integration/abuse-control.test.ts` proves the automatic side in depth — the store refusing a
block with no expiry or one targeting both an address and a range, the thresholds, the decay window,
the escalation, the single ops alert per campaign, no raw address in any table or alert, and refusal
before any database query. The manual **endpoint** is what this document covers.

## The asymmetry, asserted so it reads as a decision

An address is stored as a hash. A CIDR is stored in the clear. `ip-address.ts` gives the reason and
it is arithmetic rather than principle: a hash cannot be range-matched, so hashing a CIDR would make
range blocks impossible — and a range identifies a network rather than a person.

S1 and S2 assert both halves. Without S2, the next reader auditing this table finds a plaintext
column and either "fixes" it, breaking range blocks, or files it. Measured: storing the address in
the clear reddens S1 and the list endpoint's S1.

## The normalisation that stops a block matching nothing

S3: `203.0.113.9/24` and `203.0.113.0/24` are the same range. An operator types the address they saw
in a log line; without the normalisation they get a block that matches nothing, and nobody goes
looking for a block they believe is in place. Asserted through the parser rather than the stored
string, so the scenario measures the property and not the storage detail.

## 🔴 An explicit `/0` is accepted once it is confirmed (#349)

Measured, and recorded rather than filed. The parser guards the _neighbouring_ case with unusual
care — its comment calls an **empty** prefix "the most dangerous typo this parser can meet", because
`Number("")` is 0 and a trailing slash somebody typed by accident would match every address on the
internet.

An explicit `0.0.0.0/0` is a different thing: unambiguous, requiring `security.edit`, and with a
mandatory expiry, so it is a time-bounded emergency lever rather than a typo. S6 asserts it is
accepted so that if it is ever meant to be refused, that becomes a decision somebody makes rather
than a discovery.

## An address must be an IP address

`address` is checked with `net.isIP`: `999.1.1.1` or a host name is a 422 on `address`, not a hash of
text that matches nobody (F-266). Both IPv4 and IPv6 are accepted.

## Scenarios

| #   | Class                    | Expect                                                                                                                                                                      |
| --- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip · pii | 201 — the address is stored hashed, and absent from the body                                                                                                                |
| S2  | happy                    | 201 — a CIDR is stored in the clear, deliberately                                                                                                                           |
| S3  | happy                    | 201 — a host address in a range is normalised to its network                                                                                                                |
| S4  | validation               | 422 — both targets, or neither                                                                                                                                              |
| S5  | validation               | 4xx — a malformed range, refused rather than stored                                                                                                                         |
| S6  | conflict 🔴              | their own address, a range holding it, one wider than /16 or /32: 409 `ip_block.must_confirm` with `details.reasons`; 201 with `confirm: true`, an explicit `/0` too (#349) |
| S7  | validation               | 422/400 — an expiry in the past, and none at all                                                                                                                            |
| S8  | forbidden                | 403 — nothing written                                                                                                                                                       |
| S9  | unauth                   | 401 — nothing written                                                                                                                                                       |
| S10 | ownership 🔴             | 403 `security.instance_only` — an operator acting for one organisation (`test/endpoint/admin/security-reach.test.ts`)                                                       |
