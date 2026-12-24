---
id: GET /admin/forms/{id}
auth: admin
feature: forms
test: test/endpoint/admin/forms.test.ts
dependsOn:
  - POST /admin/forms/
settings: []
i18n: n/a
notes: "🔴 Not narrowed by organisation: another tenant's form reads out in full, honeypot key and lead-notification addresses included (#846)."
---

# GET /admin/forms/{id} — one form with its fields

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin (`forms.view` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/forms.test.ts`

## 🔴 It reads across organisations

An administrator acting in organisation A receives organisation B's form in full:

```
GET /admin/forms/{B's form id}   x-organization: A   -> 200
  { slug, title, status, ackSubject, ackHeadline, ackBody,
    honeypotKey: "b_trap", notifyEmails: ["ops@b.example"], fields: [...] }
```

Two of those columns are worse than the rest. `notifyEmails` is where that tenant's leads are
emailed. `honeypotKey` is the hidden field their public form uses to catch bots — knowing its name
is precisely what lets a spammer fill everything except it.

`getForm` resolves the row through `findFormById(id)`, which is `findUnique({ where: { id } })`, and
applies nothing afterwards. Filed as **#846**, and **ruled**: `findFormByIdForOrg(id, organizationId)`,
with `getForm`, `editForm` and `removeForm` taking an organisation and using it.

S9 is written to that contract and **skipped until the fix lands**. The 200 that ships today is
deliberately not asserted — pinning it would pin the defect, and it would go red at the rebase and
read as breakage.

**404 rather than 403** is what S9 asks for. A 403 would confirm the row exists, which is the fact
being withheld.

## The same request, refused one service away

The strongest evidence is in this bundle's export document: the same caller, in the same request
context, is refused B's export with a 404 and handed B's form here with a 200. `formFieldColumns`
narrows with `{ id: formId, ...scope.where }` and says why in its own comment — even resolving the
column set would otherwise disclose another tenant's field labels. So the codebase knows how, on the
same model, one service away.

## Why two existing guards passed

Recorded because the mechanism generalises past this endpoint.

- `organization-leakage-matrix.test.ts` applies `whereForOrg` **itself** and proves the helper
  narrows. It never asks whether a service calls the helper.
- `organization-scope-reads.test.ts` requires every read of a scoped model to narrow or carry an
  exemption. `findFormById` is exempted with "six callers including the public spec read and the
  shipping delivery-window service" — which is true, and justifies the repository function, and
  covers the three admin callers with it, because the registry is keyed by the **reading function**.

An exemption granted for one caller silently covers all of them, and the reason reads as considered
because it is accurate about the callers it names.

## Not applicable

`round-trip`, `validation`, `conflict` — a read. `ownership` — the axis here is the organisation,
not a person. `list` — not a collection. `locale` — author strings. `ratelimit` — none on the route.

| #   | Given / When                                                           | Then                                                                                                               | Class        |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------ |
| S1  | A form with two assignments, stored out of order                       | 200; the fields come back in `sortOrder`, with `labelOverride` on the one that has it; `createdAt` and `updatedAt` | happy        |
| S1b | A content type whose `config.case.formSlug` is the form's slug         | `usedBy` names it (`content_type_case`, id, key, name); `[]` on another form                                       | happy        |
| S1c | `helpdesk_intake_forms` holds the form's id                            | `usedBy` holds `helpdesk_intake` for that form and no other                                                        | happy        |
| S2  | A form with no fields                                                  | 200 with `fields: []` — a form, not an error                                                                       | happy        |
| S3  | A well-formed id matching nothing                                      | 404 `NOT_FOUND`, never a 500                                                                                       | notfound     |
| S4  | No credentials, then a garbage token                                   | 401 for both                                                                                                       | unauth       |
| S5  | An unprivileged admin asks for an id that exists and one that does not | both 403, and equal — no id oracle                                                                                 | forbidden    |
| S6  | Any successful read                                                    | no credential material at any depth                                                                                | pii          |
| S7  | `forms` disabled                                                       | 404 `NOT_FOUND`                                                                                                    | feature-gate |
| S8  | An admin acting in A reads B's form                                    | 404 `NOT_FOUND` — **skipped until the #846 fix lands**                                                             | forbidden    |
