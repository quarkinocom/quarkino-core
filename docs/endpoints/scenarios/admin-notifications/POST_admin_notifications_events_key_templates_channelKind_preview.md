---
id: POST /admin/notifications/events/{key}/templates/{channelKind}/preview
auth: admin
feature: n/a
test: test/endpoint/admin/notification-templates.test.ts
dependsOn:
  - GET /admin/notifications/events/{key}/templates/{channelKind}
settings: []
i18n: renders for the requested locale, falling back to the code-managed base
notes: "AC 5 holds by CONSTRUCTION — the context is bracketed variable names and nothing else is read — so the scenario asserts the construction rather than sampling the output for things it happens not to contain."
---

# POST /admin/notifications/events/{key}/templates/{channelKind}/preview — the safe render

- **Auth:** admin (`notifications.create` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-templates.test.ts`

## Already covered elsewhere

M11 T11.3 is thorough here and none of it is repeated: preview renders from sample context without
executing markup, an unresolved placeholder is **named** rather than left to render as a literal,
an event whose template was never saved still previews, a candidate with an undeclared variable is
refused, and the whole thing sends nothing, queues nothing and bills nothing.

## AC 5, and why the assertion is about the construction

> No template body or preview may echo a channel credential or an internal id that is not in the
> documented variable set.

The context is built as `{[v]: "[v]"}` from the declared variables. Nothing else is read — not a
customer record, not the channel config, not an id. So the criterion holds by construction, and S1
asserts the construction: `[siteName]` appears where the ambient variable is, and `unresolved` is
empty.

That last assertion is the useful one. An `unresolved` entry on an untouched shipped default would
be the instance telling the operator its own default template is broken — the false alarm that
trains somebody to ignore the real one.

## S3 is about the stored row, not the rendered output

The editor's live preview takes a candidate subject and body. A preview that quietly persisted them
would look identical in the response and would publish an operator's half-finished draft, so the
distinguishing assertion is `isCustomized: false` on the row afterwards.

## Scenarios

| #   | Class      | Expect                                                    |
| --- | ---------- | --------------------------------------------------------- |
| S1  | pii        | 200 — bracketed placeholders only, and nothing unresolved |
| S2  | round-trip | 200 — writes nothing, queues nothing                      |
| S3  | round-trip | 200 — a candidate is previewed without being saved        |
| S4  | notfound   | 404 — an event key nobody declares                        |
| S5  | forbidden  | 403 — an admin without `notifications:manage`             |
| S6  | unauth     | 401 — no cookie                                           |
