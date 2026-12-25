# Features

Parts of the product an owner can switch on and off from the panel without a deployment: coupons,
reviews, the cart, sign-in by two factors, live connections. Some need others. Off means the part does
not exist for anybody: its addresses answer "not found", its menu items go, its data stays.

## Who, and what must be true first

- **Switching a feature is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Operator**: `features.list` to see, `features.config` to switch (inside `features:manage`).
- Only the features of **installed** modules appear. A module not installed is another thing: its
  features are unknown here.
- Core features (sign-in, content, media, users, settings, notifications) cannot be switched.
- Switching is for the whole instance; no organisation has its own.

## The map

```mermaid
stateDiagram-v2
  [*] --> Off
  [*] --> On
  Off --> On: every feature it depends on is on
  On --> Off: nothing that depends on it is on, not core, policy allows
  On --> Refused: 409 core, dependents, or two-factor demanded by policy
  Off --> Refused: 409 missing dependencies
```

The chains: `cart` needs `catalog`; `checkout` needs `cart` and `shipping`; `coupons` need `cart`;
`cases` need `forms`; `image_description` needs `content_automation`
[src/services/features].

## Journeys

### J1. An owner looks at what the product can do

**Where they are.** System, Features: cards in groups with switches.

1. → `GET /admin/features/` → per feature: key, label, description, group, whether core, whether on,
   `dependsOn`, `dependents`, the capability its screens need, whether the site is told of it; and
   `groups`, the headings to show them under. The words are in their language (#20 D14).

**Result.** They see that "Checkout" is grey because "Cart" is off.

**If, and else.**

| What is different    | Answer                                         | What they see                                          | What next                          |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------ | ---------------------------------- |
| `features.list` only | 200                                            | Switches that must be shown disabled                   | —                                  |
| No right             | 403                                            | —                                                      | —                                  |
| Persian panel        | 200, Persian labels, descriptions and headings | Each with its `labelKey` or `descriptionKey` (#20 D14) | —                                  |
| A module was removed | Its features are absent                        | —                                                      | Their rows are kept for its return |

**What else changes.** Nothing. **Order and time.** Up to 30 s old in another process. **Can it be
taken back.** Not applicable.

### J2. An owner switches reviews off

**Where they are.** The same page, the switch "Reviews".

1. The panel asks "are you sure" with what depends on it.
2. → `PATCH /admin/features/{key}` `{enabled: false}` → 200 with the feature as it is.
3. The panel reads its menu again ([panel shell](panel-shell.md)): the items have gone.

**Result.** Reviews are off everywhere: the addresses answer 404 `feature.not_found` **before** asking
who calls, the site's `features` list no longer names it, the search, tiles and bulk actions drop it,
scheduled runs skip it. Every review is still there.

**If, and else.**

| What is different                             | Answer                                                  | What they see                           | What next                                                        |
| --------------------------------------------- | ------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------- |
| Unknown key                                   | 404 `feature.unknown`                                   | —                                       | —                                                                |
| A core feature                                | 409 `feature.core_cannot_disable`                       | —                                       | Not possible                                                     |
| Others need it and are on                     | 409 `feature.has_active_dependents` with which          | "Switch off checkout and coupons first" | J3, all at once                                                  |
| What it needs is off                          | 409 `feature.missing_dependencies` with which           | —                                       | J3                                                               |
| Two-factor while a policy demands it          | 409 `feature.two_factor_required_by_policy`             | —                                       | Change the policy (01-access)                                    |
| Already so                                    | 200                                                     | —                                       | An audit row and an e-mail are still produced (checked)          |
| Step-up needed                                | 403 `STEP_UP_REQUIRED`                                  | Confirm                                 | —                                                                |
| Network lost                                  | none                                                    | Unknown                                 | Read the list                                                    |
| A customer is writing a review at that moment | 404 on sending                                          | "Not found" with their text in the form | Their text is lost unless the site keeps it: a dead end for them |
| `content_automation` off with jobs waiting    | The jobs run and are refused one by one                 | Translation runs end FAILED             | [Translating records](translating-records.md), J5                |
| `realtime` off                                | Live connections end at the next re-check at the latest | Panels poll instead                     | [Realtime](realtime.md)                                          |
| `payments` off with orders unpaid             | Their pay pages answer 404                              | Customers cannot pay                    | 13-money; nothing warns the owner here                           |

**What else changes.** The row; caches of features and of sale rules; audit `feature.enabled` /
`feature.disabled`; an e-mail to the admin audience, `admin.feature_toggled`, one per toggle
[src/services/notifications/events/ops.events.ts]. The site: within the minute of its configuration's
cache.

**Order and time.** The process that saved knows at once; others within 30 s. In between, two calls of
one page may disagree. Scheduled work is not removed: at the next "on" a run does what waited
[src/services/features/scheduled-runs.ts].

**Can it be taken back.** Switch it on: everything is where it was, except what people tried to do
meanwhile. A dashboard saved meanwhile keeps the feature's tiles ([dashboard](dashboard.md), F-316).

### J3. An owner opens the shop: several switches at once

**Where they are.** Cart, checkout, shipping and coupons are off. They tick four and press save.

1. → `PUT /admin/features/` `{features: {cart: true, checkout: true, shipping: true, coupons: true}}`
   → 200 `{processed, succeeded, failed, results}`. The server sorts: what others need is switched on
   first, and off last.
2. The panel reads **each** result: the answer is 200 even when all failed.

**Result.** Those that could be, are.

**If, and else.**

| What is different           | Answer                                                                    | What they see                                                                         | What next                                                       |
| --------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| One is refused              | 200, `failed: 1`, its `error`, `errorKey`, `details`                      | The reason in their language, with its key and the dependents or dependencies (F-317) | Act on the reason, as J2                                        |
| Unknown key among them      | 200, last in the list, failed                                             | —                                                                                     | —                                                               |
| The call dies half-way      | Those before are switched                                                 | Unknown                                                                               | Read the list; send again: idempotent but for audit and e-mails |
| Two owners, opposite wishes | One waits for the other; the second is judged on the rows the first wrote | The later one may be refused (409)                                                    | See "Seen as a product" 2                                       |

**What else changes.** One audit row and one e-mail **per feature**. **Order and time.** One after
another, not in one transaction. **Can it be taken back.** The same form.

## Seen as a product

1. **Fixed (F-317):** a refused row of the bulk answer carries `errorKey` and `details` (`key`, `dependents` or `dependencies`), and `error` is written in the caller's language (`src/services/features/feature-flags.service.ts`).
2. **Fixed (F-318):** the check and the write run under one lock, on the stored rows read inside the transaction and not on the cache, so two operators cannot both pass a dependency check (`src/services/features/feature-flags.service.ts`).
3. A toggle that changes nothing is audited and e-mailed (checked). The e-mail's de-duplication key holds the time (`src/services/features/feature-flags.service.ts:90`), so it never de-duplicates.
4. Nothing says what a switch will interrupt: open carts, unpaid orders, running translations,
   scheduled exports. An owner decides blind.
5. No timed switch ("coupons off at midnight"), no reason field, no per-organisation switch.
6. ~~Labels are English only.~~ Closed by #20 D14 (backlog 1474): labels, descriptions and the group headings answer in the request's language.
7. A feature off answers 404 to the site, exactly like a typing error: a site cannot tell "closed"
   from "wrong address" except by the key in the envelope.

## Operations told here

| Operation                     | Journey | Scenario document                                                                |
| ----------------------------- | ------- | -------------------------------------------------------------------------------- |
| `GET /admin/features/`        | J1      | [scenario](../../endpoints/scenarios/admin-platform/GET_admin_features.md)       |
| `PATCH /admin/features/{key}` | J2      | [scenario](../../endpoints/scenarios/admin-platform/PATCH_admin_features_key.md) |
| `PUT /admin/features/`        | J3      | [scenario](../../endpoints/scenarios/admin-platform/PUT_admin_features.md)       |
