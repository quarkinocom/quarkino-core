---
id: DELETE /admin/i18n/messages/{locale}/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/messages-write.test.ts
dependsOn:
  - PUT /admin/i18n/messages/{locale}/{key}
settings: []
i18n: brings the base back for every reader of the language, for one key
notes: "Revert is deletion; the removed text stays in the history, which /admin/history can put back (D-012 C)."
perf:
  notBenchable: "a removal; repeated, it measures the 404 of an override already gone"
---

# DELETE /admin/i18n/messages/{locale}/{key} — scenarios

- **Auth:** admin · **Capability:** `messages:manage`, and the caller speaks for the instance
- **Test:** `test/endpoint/admin/messages-write.test.ts`

Reverting an override deletes it and the base answers again, in every process as a write does. It
answers the message as it now stands. The text it removed is in the history
(`message_override`, addressed `<locale>:<key>` so a later override of the same key continues the
same history), and `POST /admin/history/message_override/{locale:key}/restore` puts it back through
the same rules as a PUT: a text whose placeholders no longer match the base is refused with 409
`history.value_no_longer_valid` rather than stored.

The key is not checked against the catalogue, so an orphaned override, whose key left in an
upgrade, can be removed.

| #   | Given / When                                           | Then                                                                                                                              | Class            |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| S1  | an override, removed; removed again                    | 200 `base`, no override, the base answers the next refusal; one `message_override.removed`; then 404 `message_override.not_found` | happy · notfound |
| S2  | an orphaned override                                   | 200; the row gone                                                                                                                 | happy            |
| S3  | a company's operator                                   | 403 `message_override.instance_only`; the row stays                                                                               | forbidden        |
| S4  | the history restore of a removal, and of a replacement | 200 each; the text back, two `RESTORE` records, answered at once                                                                  | round-trip       |
| S5  | a restore of a text whose placeholders no longer match | 409 `history.value_no_longer_valid`; nothing stored                                                                               | conflict         |

**Not applicable:** `validation` (no body), `ownership` (instance-wide), `feature-gate`, `pii`,
`list`, `ratelimit`.
