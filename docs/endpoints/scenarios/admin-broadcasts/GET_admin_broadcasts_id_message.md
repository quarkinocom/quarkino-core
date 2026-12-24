---
id: GET /admin/broadcasts/{id}/message
auth: admin
feature: "—"
permission: broadcasts.view
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/
settings: []
i18n: "`locale` chooses the content; the default locale's where it has none"
notes: "The message as a recipient would get it, sent to nobody. The preview sends the same rendering."
---

# GET /admin/broadcasts/{id}/message — scenarios

- **Auth:** admin, `broadcasts.view` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

What an operator looks at before sending (#222). The preview sends one real message, which needs an
address of the operator's own and may be billed. This read renders the same message through the same
function and answers it: the subject or title, the plain text, an email's HTML, a chat's buttons.

The way out in a marketing message is the operator's own, as in the preview. Where no recipient
would be sent the message, `refusal` says why in the words their delivery would record, and the
text is `null`.

It answers for any status. Of a broadcast that was sent, it is the kept content through the class's
copy **as it stands now**, which may have been edited since.

## The lenses

- **UI.** Show the HTML in a sandboxed frame: the operator's text is escaped in it, the template's markup is not.
- **Operator.** Nothing is recorded: it is a read.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row).

| #   | Given / When                                                                  | Then                                                                           | Class      |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | a marketing draft, read by an operator with no verified address               | 200; subject, text and HTML with the text and a link; no table changed, no job | happy      |
| S2  | `?locale=fa` with Persian content; `?locale=fa` on a draft written in English | the Persian content; the English one, and `locale: en`                         | locale     |
| S3  | `?locale=zz`                                                                  | 422 `broadcast.locale_not_enabled`                                             | validation |
| S4  | a sent marketing broadcast whose copy lost its unsubscribe link               | 200; `text: null` and `refusal` with the reason                                | happy      |
| S5  | an id nobody has                                                              | 404 `broadcast.not_found`                                                      | notfound   |
| S6  | no session; a customer; an operator without the capability                    | 401; 403; 403                                                                  | unauth     |

**Not applicable.** `round-trip`, `conflict`: a read. `list`: one record. `ownership`, `feature-gate`, `pii`: as the list's document says. `ratelimit`: the back office's tier.
