---
id: PATCH /me/preferences
auth: user
feature: "—"
test: test/endpoint/account/preferences.test.ts
dependsOn:
  - GET /me/preferences
settings: []
i18n: per-locale
notes: "🔴 The body schema is open by design, so the service is the ONLY gate — and it must refuse the whole request."
---

# PATCH /me/preferences — scenarios

- **Auth:** user
- **Depends on:** `GET /me/preferences`
- **Test:** `test/endpoint/account/preferences.test.ts`

## 🔴 An open body schema makes the service the only gate

`updatePreferencesBodySchema` sets `additionalProperties: true`, and the schema file says why: the
registry decides which keys exist, a schema listing them would be a second copy edited every time a
preference is added, and a 400 that names no key is a worse answer than the service's 422 that names
the one that was wrong. That is a good decision, and it is stated rather than assumed (#530 AC 9).

It also means nothing upstream of the handler refuses anything. The failure this shape invites is
not an unknown key getting through — the existing criterion-shaped block already proves it does not
— it is a request that is **partly** valid being **partly** applied. A loop that validates and
writes in one pass does that, and every single-key test in this file passes for it.

S1 is therefore one valid answer and one invented key in the same body, with the row checked
afterwards. `updatePreferences` collects every offending key first and throws before it composes the
write, so nothing is stored; the assertion is on the column, not on the status code.

## Only what was actually answered is stored

The write composes the next bag from the keys this person has answered plus the ones in this
request — never from the resolved set. Writing defaults in would freeze today's default into every
account that has never been asked, so an instance changing a default later would change it for
nobody.

That is invisible from any response: a frozen default and a real default read identically. An empty
body used to make it visible — it was a 200 that moved the column from null to an empty bag, a write
no reader could tell apart from null. It is a 400 now (#1058), and S4 asserts that the row, and its
`updatedAt`, are untouched.

| #   | Given / When                                         | Then                                                                        | Class      |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 one valid answer and one invented key in one body | 422 naming the invented key; the column is still null; the valid half unset | validation |
| S2  | a preference flipped away from its default           | 200; the echo, the row and a fresh read all agree                           | round-trip |
| S3  | any successful write                                 | the response is the whole screen, so a client re-renders from one answer    | happy      |
| S4  | an empty body                                        | 400; the row and its `updatedAt` are untouched (#1058)                      | validation |
| S5  | no credentials, with a body                          | 401 and **no** `details.fields`                                             | unauth     |

**Also covered, in the criterion-shaped blocks above it:** an unregistered key alone, a value of the
wrong type, every offending key reported at once, the merge across two writes, a retired key ignored
and not carried forward, a bag that is not an object at all, `ownership`, and the labels in the
caller's language.

**Not applicable:** `forbidden` (no capability sits above the account's own choices), `notfound`
(the route addresses the caller), `conflict`, `feature-gate`, `list`, `ratelimit` (app default).
