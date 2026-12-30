---
id: POST /admin/broadcasts/
auth: admin
feature: "—"
permission: broadcasts.create
test: test/endpoint/admin/broadcasts.test.ts
dependsOn: []
settings: []
i18n: "a refusal of the audience's parameters names the audience and the reason in the reader's language"
notes: "A draft reaches nobody. `class` defaults to `marketing`, and `service` needs `confirmService: true`; the audience is a key a composed module declares, checked here and again at the send."
---

# POST /admin/broadcasts/ — scenarios

- **Auth:** admin, `broadcasts.create` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** nothing
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

A draft broadcast (M81 T81.17): what is said, to which audience, through which channel, as which class.

## `class` defaults to marketing, and `service` is confirmed (F-540)

Whether an announcement is a service message or marketing is the operator's legal question
(Q81.4), not the engine's: `marketing` asks each person's consent and carries the way out,
`service` asks nothing. A default would answer it for somebody who never read the question, in one
direction or the other. So the safe answer is the default: `marketing` (consent asked, the way out
carried). `service` asks nothing, so it is taken only with `confirmService: true`, else 422
`broadcast.service_needs_confirmation`, and it respects only the transactional rules.

## What is checked, and against what

- **The audience** is a key from `availableAudiences`. One no composed module declares is 422
  `broadcast.audience_unknown`, field `audience.key`. Its parameters are the audience's own to
  check: what it refuses is 422 `broadcast.audience_params_invalid`, field
  `audience.params.<name>`, naming the audience and the reason in the reader's language (a
  module's reason with no message of its own is said as it was written), and what it answers is what is stored (the validator's output, not the
  request's).
- **The channel** exists, is active, and its provider is composed (422
  `broadcast.channel_unusable`). Its kind decides what the content may hold.
- **The content** is per locale and must include the default locale, which is what a person of any
  other locale is sent. A kind with a title (email, push, inbox) needs `subject`; `sms` and `chat`
  refuse one. Buttons and an asset are a chat's. The text is a value: it is sent as written, never
  as markup.

Every one of these is checked AGAIN at the send, because the instance changes between the two.

## The lenses

- **Operator.** A draft is edited freely and reaches nobody; nothing here asks for a step-up. The
  send does.
- **UX.** A draft whose channel is later deleted stays a draft and is refused at the send with the
  same key. Recorded.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                                                                        | Then                                                                                                           | Class      |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a draft of class `marketing`                                                                        | 201; `status: DRAFT`; the row holds the class, the channel, the audience's key and parameters, and who made it | happy      |
| S2  | the same request                                                                                    | no delivery is written, nothing is enqueued, and `broadcast.created` is audited once                           | round-trip |
| S3  | no `class` (marketing); `class: service` without `confirmService`; `class: transactional`           | 201 as marketing; 422 `broadcast.service_needs_confirmation`; 400 naming `class`; nothing written on a refusal | validation |
| S4  | 🔒 an audience key no composed module declares                                                      | 422 `broadcast.audience_unknown` on `audience.key`; nothing written                                            | validation |
| S5  | parameters the audience refuses                                                                     | 422 `broadcast.audience_params_invalid` on `audience.params.list`                                              | validation |
| S10 | the same, of the kernel's two audiences, read in `en` and in `fa`                                   | the audience's label and the reason in each language                                                           | locale     |
| S6  | a channel nobody has; one switched off                                                              | 422 `broadcast.channel_unusable` on `channelId`                                                                | validation |
| S7  | content without the default locale; an email without a subject; an email with buttons; a blank text | 422, each naming its field under `content.<locale>`                                                            | validation |
| S8  | no session; a customer; an operator without the capability                                          | 401; 403; 403; no table changed                                                                                | unauth     |
| S9  | the capability and no step-up                                                                       | 201: drafting asks for none                                                                                    | happy      |

**Not applicable.** `notfound`: takes no id. `conflict`: a draft has no unique key; two drafts alike are two drafts. `ownership`, `feature-gate`, `pii`, `list`: as the list's document says. `ratelimit`: the back office's tier.
