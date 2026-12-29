---
id: POST /admin/newsletter/subscribers/{id}/unsubscribe
auth: admin
feature: newsletter
permission: newsletter.edit
test: test/endpoint/admin/newsletter.test.ts
dependsOn:
  - GET /admin/newsletter/subscribers
settings: []
i18n: n/a
notes: "On a person's request. The end state of their own link; there is no way back from here."
---

# POST /admin/newsletter/subscribers/{id}/unsubscribe — scenarios

- **Auth:** admin · **Permission:** `newsletter.edit`, for an operator of the instance
- **Depends on:** `GET /admin/newsletter/subscribers`
- **Test:** `test/endpoint/admin/newsletter.test.ts`

Somebody asks an operator to be taken off, by phone or letter. Withdrawing must be as easy as consenting
(GDPR, article 7(3)), and it cannot depend on finding an old mail. It does what the link in a mail does,
through the same function, and no operation subscribes anybody: consent is the person's own.

| #   | Given / When                                                      | Then                                                                                                                     | Class              |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | 🔴 a subscriber whose address is an account the row does not name | 200, `UNSUBSCRIBED` with its time; the account's consent is off; the stored link still answers; audited with who and why | happy + round-trip |
| S2  | again                                                             | 200, the same; the first time stands and nothing more is audited                                                         | conflict           |
| S3  | one who never confirmed                                           | 200, `UNSUBSCRIBED`                                                                                                      | happy              |
| S4  | no reason, an empty or blank one, another field                   | 400; still subscribed                                                                                                    | validation         |
| S5  | an unknown id                                                     | 404 `newsletter.subscriber_not_found`                                                                                    | notfound           |
| S6  | 🔒 an operator who may only read the list                         | 403; still subscribed                                                                                                    | forbidden          |
| S7  | no session                                                        | 401                                                                                                                      | unauth             |

**Not applicable:** `list`, `locale`. `ownership`: the list is the instance's, and an operator of one
organisation is 403 `newsletter.instance_only`, as on its reads.
