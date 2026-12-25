---
id: GET /admin/notifications/channels/{id}/patterns
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channel-patterns.test.ts
dependsOn:
  - PUT /admin/notifications/channels/{id}/patterns
settings: []
i18n: n/a
notes: "not paged: bounded by events × audiences × enabled languages for one channel"
perf:
  notBenchable: "one indexed read of a table bounded by the event registry; the channel list beside it is the benched one"
---

# GET /admin/notifications/channels/{id}/patterns — what a channel sends by pattern

- **Auth:** admin (`notifications.view` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channel-patterns.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

Every pattern bound on one channel, ordered by event, audience and language, and `params`: how the
channel's gateway takes a pattern's values (`named` or `positional`), which is what a form needs to
know to ask for names or not. Not paged: the list cannot outgrow the event registry times the
enabled languages.

| #   | Given / When                                                       | Then                                                          | Class                         |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------- | ----------------------------- |
| S1  | a pattern channel with nothing, then one bound                     | 200 `{ params: "named", patterns: [] }`; then the one binding | happy · round-trip            |
| S2  | a second channel                                                   | its list does not contain the first channel's binding         | ownership                     |
| S3  | nobody; no permission; no such channel; a gateway with no patterns | 401; 403; 404; 409                                            | unauth · forbidden · notfound |
