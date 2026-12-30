---
id: PUT /admin/i18n/messages/{locale}/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/messages-write.test.ts
dependsOn:
  - GET /admin/i18n/messages/{locale}/{key}
settings: []
i18n: changes what every reader of the language is answered for one key
notes: "Sets or replaces one override, held to decision C's rules; every process answers with it within 2 s (D-012 C, E)."
perf:
  notBenchable: "a write that changes one sentence for every reader; repeated, it measures the no-change path"
---

# PUT /admin/i18n/messages/{locale}/{key} — scenarios

- **Auth:** admin · **Capability:** `messages:manage`, and the caller speaks for the instance
- **Test:** `test/endpoint/admin/messages-write.test.ts`

## The class: a sentence that loses its data

An override is the one way an operator puts text in front of every customer, through emails and the
panel too. So each rule here is about a sentence that would mislead once stored:

- **The placeholders are the `en` base's as a set, or those of the base it replaces in its
  language.** A missing `{min}` drops the amount from "the minimum is {min}"; an extra `{x}` is shown
  as a literal. The order may differ (Persian word order is not English word order), and a
  placeholder may repeat. A translation may drop one its language does not need: the Persian of
  `reference.has_incoming` has no `{noun}`, an English plural, and an override of it need not either.
- **No markup** (`<` or `>`) unless the base, in English or in the language, has it.
- **Only a key the `en` baseline has**, in a language the build knows. A language that is known but
  not enabled is allowed, so a translation can be prepared before the language is switched on.
- **Trimmed, not blank, at most 1,000 characters as sent; at most 5,000 overrides per instance**, which
  bounds the snapshot each process holds.

## Every process answers with it

The write commits, moves the Redis stamp `i18n:v1:overrides:version`, and reloads this process's
snapshot before it answers: the next request here is answered with the new text (S1 watches the
next refusal change language by language). Another process reads the stamp every 2 s and reloads;
if the increment was lost it compares the rows every 30 s, whatever the stamp says.

The row records the SHA-256 of the base it replaced, so a later release that changes that base
makes the override `outdated` rather than silently wrong.

| #   | Given / When                                                                   | Then                                                                                                                                                                                    | Class                  |
| --- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | a Persian text for `message_override.blank`, padded                            | 200 trimmed, `overridden`, `updatedBy` named; the row and its digest; one audit row and one history record; the stamp moved; the next Persian refusal says it, the English one does not | happy · round-trip     |
| S2  | the same text again                                                            | 200; no audit row, no history, the stamp stays                                                                                                                                          | round-trip · conflict  |
| S3  | a replacement                                                                  | 200; one row; the audit's `before` and `after`                                                                                                                                          | round-trip             |
| S4  | a placeholder missing, added, renamed; the same set reordered                  | 422 `message_override.placeholders` on `message`, nothing stored; the reordered one 200                                                                                                 | validation             |
| S5  | `<b>`, a `>`; markup in a base that has it                                     | 422 `message_override.markup`; 200                                                                                                                                                      | validation             |
| S6  | a key not in `en`; `xx`; `de` known and off                                    | 422 `message_override.unknown_key`; 422 `message_override.unknown_locale`; 200 with `base: null`                                                                                        | validation             |
| S7  | blank after trim; 1,001 characters; 1,000; no `message`; an extra field | 422 `message_override.blank`; 400, the length the schema states; 200; 400; 400                                                                                                            | validation             |
| S8  | 5,000 overrides stored, a new one; a replacement of one of them                | 422 `message_override.limit`; 200, still 5,000                                                                                                                                          | validation · ratelimit |
| S9  | no session; without the capability; a company's operator                       | 401; 403 `FORBIDDEN`; 403 `message_override.instance_only`; nothing stored                                                                                                              | unauth · forbidden     |

**Not applicable:** `notfound` (an absent override is created), `ownership` (instance-wide),
`feature-gate`, `pii` (configuration), `list`.
