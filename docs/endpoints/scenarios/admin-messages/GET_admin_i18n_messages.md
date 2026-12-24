---
id: GET /admin/i18n/messages
auth: admin
feature: "—"
test: test/endpoint/admin/messages-read.test.ts
dependsOn:
  - GET /admin/i18n/locales
settings: []
i18n: lists the system's messages themselves, in the language asked for and in English
notes: "The catalogue browsed in one language, each message with its state; the instance's overrides that need an operator are counted at the head (D-012 C)."
---

# GET /admin/i18n/messages — scenarios

- **Auth:** admin · **Capability:** `messages:manage`, and the caller speaks for the instance
- **Test:** `test/endpoint/admin/messages-read.test.ts`

## What an operator is looking for

A sentence a customer reads, to change it: "the cart is empty", the refusal of a coupon. They know
the words, not the key, so `q` searches the key, the `en` base, the language's base and the
override. Each row answers what the panel's editor needs: the `en` base (what the sentence must
mean), the base in the language (what it says now without an override), the override, what a
reader is answered now (`effective`), and the placeholders an override must keep.

## The states, and why an operator is told

An upgrade can change the base an override was written against, or remove its key. Nothing fails:

- `outdated`: the base changed since; the override still answers. Someone should check it still
  says what the new base means.
- `orphaned`: the key, or the language, is not in this build. It answers nowhere and can be removed.
- `invalid`: its placeholders no longer match the base's. The base answers, since a sentence that
  lost its amount is worse than an un-customised one.

`summary` counts these over the instance's overrides in every language, so the list's head says so
on any page. `quarkino doctor` warns with the same counts.

| #   | Given / When                                                    | Then                                                                                                        | Class              |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | `locale=fa&pageSize=5`, no overrides                            | 200; `total` is every `en` key; the first five keys in order; each `base`, `effective` and `english` agrees | happy · list       |
| S2  | one override in each state, and one in another language         | 200; `summary` `{5, 1, 1, 1}`; each row's state; an invalid row answers the base; the orphaned row listed   | round-trip · list  |
| S3  | `state=overridden`; `q` in Persian; `unit=kernel`; unknown unit | the one sound override; the key found by its text; only kernel keys; an empty page                          | list               |
| S4  | `locale=xx`; no locale; `state=lost`; `sort=key`                | 422 `message_override.unknown_locale`; 400 naming `locale`; 400; 400                                        | validation         |
| S5  | no session; without the capability; a company's operator        | 401; 403 `FORBIDDEN`; 403 `message_override.instance_only`                                                  | unauth · forbidden |

**Not applicable:** `notfound` (a list), `ownership` (instance-wide), `feature-gate`, `pii` (the
text is the operator's configuration), `conflict`, `ratelimit` (the admin surface's own).
