---
id: DELETE /admin/notifications/channels/{id}/patterns/{patternId}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channel-patterns.test.ts
dependsOn:
  - PUT /admin/notifications/channels/{id}/patterns
settings: []
i18n: n/a
notes: "the id is looked up under the channel in the path: another channel's binding is 404"
perf:
  notBenchable: "a delete of one row by primary key under its channel; nothing to measure but the database"
---

# DELETE /admin/notifications/channels/{id}/patterns/{patternId} — unbind

- **Auth:** admin (`notifications.edit` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channel-patterns.test.ts`

Removes one binding. The event then sends as its form says with nothing bound: refused on this
channel where the form is `pattern`, as text where it is `either`.

| #   | Given / When                                   | Then                                             | Class                |
| --- | ---------------------------------------------- | ------------------------------------------------ | -------------------- |
| S1  | a bound pattern                                | 204; the row is gone                             | happy · round-trip   |
| S2  | the same again; the id through another channel | 404 both; the second leaves the row where it was | notfound · ownership |
| S3  | nobody; no permission                          | 401; 403                                         | unauth · forbidden   |
