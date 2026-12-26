---
id: PATCH /admin/content-types/{id}/fields/{fieldId}
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-types/{id}/fields
  - GET /admin/content-types/{id}
settings: []
i18n: error messages only
notes: "An attached field is edited where it stands (#349); it was detach, then attach."
---

# PATCH /admin/content-types/{id}/fields/{fieldId} — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`, speaking for the instance
- **Test:** `test/endpoint/admin/content-types.test.ts`

Detach and attach again was two writes with the type lacking the field between them, asked for the
permission to destroy, and was a 409 for a field that another field's condition, a computation or a
relation names. Only what is sent is written and judged, by the attach's own rules. The computation and
the position are not here: a new formula leaves every stored value the old one's, and `reorder` places
the whole list.

| #   | Given / When                                                                        | Then                                                                                     | Class      |
| --- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | `required` and `labelOverride` on a field another one's condition names             | 200; those two change, the group and the order stay                                      | happy      |
| S2  | a new label on a field with a condition and a group; then `visibleWhen: null`       | the condition and the group stay; then only the condition goes                           | round-trip |
| S3  | a condition that closes a circle, or names no attached field; an unknown permission | 422 `field.condition_cycle`, `field.condition_unknown_field`, `field.permission_unknown` | validation |
| S4  | an empty body                                                                       | 400 `REQUEST_VALIDATION`                                                                 | validation |
| S5  | a field that is not attached                                                        | 404 `content.field_not_attached`                                                         | notfound   |
| S6  | an operator without `content_types.edit`                                            | 403                                                                                      | forbidden  |
| S7  | any change                                                                          | one audit row `content_type.config_update` with the field and the settings changed       | audit      |

**Not applicable.** `conflict`: the last of two edits of one setting wins, as elsewhere on the type's fields. `ownership`: a type is the instance's. `ratelimit`: the general admin limit.
