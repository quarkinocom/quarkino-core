# Abuse control

A security operator sees who is trying to get in, which address the system has already refused, blocks
one by hand and lifts a block that hurts an innocent person.

## Who, and what must be true first

- An administrator with `security.list` to read and `security.edit` to block and lift; otherwise 403
  `auth.you_do_not_have_permission_to`. The menu item is `system.security`.
- They act for the **instance**: in its own organisation, or with a grant across organisations. An attempt names
  an account and an address and belongs to no organisation, and a block stops an address for everybody. To an
  operator acting for one organisation every operation here is 403 `security.instance_only`, whatever their role
  there grants. An instance with one organisation is not affected.
- Where the operator's second-step policy is `required`, the two writes also need a recent
  [step-up](password-and-step-up.md).
- Addresses are kept as a keyed hash, never as text. A range (CIDR) is kept as text, because somebody has
  to read it back to lift it.
- An automatic block is of the **client**: an IPv4 address, or the whole /64 network of an IPv6 one, whose
  addresses the client changes as it likes (#352). Failures are counted the same way. A block an operator makes
  by `address` is of that address alone; for an IPv6 client give its /64 as `cidr`.

## The map

```mermaid
flowchart TD
  F["Failed sign-in, password or second step"] --> A["GET /admin/security/login-attempts"]
  F --> C["Counter per address and action"]
  C -->|"over the threshold"| B["Automatic block"]
  B --> N["Notice to operations, at most every 15 minutes"]
  N --> O["GET /admin/security/ip-blocks/overview"]
  O --> L["GET /admin/security/ip-blocks"]
  P["GET /admin/security/sensitive-actions"] -. "thresholds" .-> C
  A -->|"operator decides"| M["POST /admin/security/ip-blocks"]
  M --> G["Gate: 429, as a rate limit"]
  L --> U["POST /admin/security/ip-blocks/{id}/lift"]
  U --> L
```

## Journeys

### J1. An operator is told of an attack and looks

**Where they are.** The notice `security.ip_block.created`, or the security screen.

1. `GET /admin/security/ip-blocks/overview`: `active`, `createdToday`, `createdThisWeek`,
   `automaticThisWeek`, `manualThisWeek`, `weeklyDailyAverage`. Today against the average is the figure to
   act on. `daily` is the chart: blocks made on each of the last 30 days, `automatic` and `manual`, in the
   instance's time zone (`timeZone`).
2. `GET /admin/security/login-attempts`: newest first, filtered by `email` (what was typed), `success`,
   `context` (`admin`, `customer`) and dates. Each row: reason, method, address, browser, signals.
3. `GET /admin/security/sensitive-actions`: the actions the system counts, by name in their language, with threshold, window,
   how long the first, second, third block is (15 minutes to 7 days), and `countersDegraded` when the
   counters cannot be trusted.

**Result.** They know whether it is one person who forgot a password or an attack.

**If, and else.**

| What is different                           | Answer                                            | What the person sees                                               | Next                                                                    |
| ------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Nobody ever failed                          | 200, empty lists, zeros                           | "Quiet"                                                            | Nothing                                                                 |
| Reads only                                  | 403 on the writes                                 | No block button                                                    | Ask a colleague                                                         |
| No permission                               | 403 `auth.you_do_not_have_permission_to`          | No menu item                                                       | 03-governance                                                           |
| They act for one organisation               | 403 `security.instance_only`, reading and writing | No menu item: `GET /admin/navigation` leaves `system.security` out | Switch to the instance's own organisation, for whoever has a role there |
| Page size or field out of bounds            | 400 `REQUEST_VALIDATION`                          | A screen's bug                                                     | Fix                                                                     |
| A row's address is wanted in the block list | not possible: the list has hashes                 | Two screens that cannot be joined by eye                           | Type the address into a block                                           |
| Sign-ins by code                            | 200: in the list, method `otp`                    | Right and wrong codes, as for passwords                            | Nothing                                                                 |
| `countersDegraded: true`                    | 200                                               | A warning: counts are too low                                      | Look at the server                                                      |
| Persian panel                               | 200                                               | Right to left; addresses and hashes left to right                  | Nothing                                                                 |

**What else changes.** Nothing; reading is not audited.

**Order and time.** Counters are by the hour, so a "60 minutes" window reaches back to the beginning of an
hour and may hold up to two. Attempts older than `security_log_retention_days` are gone.

**Can it be taken back.** Nothing to take back.

### J2. An operator blocks an address or a range

**Where they are.** Security screen, "block"; the address was copied from an attempt.

1. They give exactly one of `address` or `cidr`, an `action` (`*` for all, the default), a `reason` (to
   500 characters), an end (required) and a `note`. The screen repeats the address and says whom a range
   could hit, the operator's own network first.
2. `POST /admin/security/ip-blocks`. 201 with the block: hash or range, action, end, `offenceCount`,
   author.
3. The list shows it under "active".

**Result.** For `*`, visitors from there without a session whose signature verifies get 429
`RATE_LIMITED` with `Retry-After: 60`, the same answer as any rate limit, on every route. For one
action, every route that names that action in its `abuseActions` (sign-in, codes, password reset,
reactions, forms, uploads, payment starts) is refused the same way, signed in or not; other routes
are served.

**If, and else.**

| What is different                                                                     | Answer                                                                                 | What the person sees                                              | Next                                               |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------- |
| Both or neither                                                                       | 422 `ip_block.target_exactly_one`                                                      | Boxes marked                                                      | Choose                                             |
| Bad range                                                                             | 422 `ip_block.cidr_invalid`                                                            | Marked                                                            | Fix                                                |
| Bad address (`999.1.1.1`, a host name)                                                | 422 `ip_block.address_invalid`                                                         | Marked                                                            | Fix                                                |
| Their own address, or a range holding it; a range wider than /16 (IPv4) or /32 (IPv6) | 409 `ip_block.must_confirm`, `details.reasons`: `own_address`, `very_wide` (#349)      | "This would lock you out" or "This covers 131,072 addresses"      | Correct it, or repeat with `confirm: true`         |
| Unknown action                                                                        | 422 `ip_block.action_unknown`                                                          | Marked                                                            | Choose from `sensitive-actions`                    |
| An action other than `*`                                                              | 201; the routes of that action are refused, even with a session                        | Blocked for that action only                                      | Nothing                                            |
| Only spaces as reason                                                                 | 422 `ip_block.reason_required`                                                         | Marked                                                            | Write it                                           |
| End not a date, or past                                                               | 422 `ip_block.expiry_invalid`, `ip_block.expiry_in_past` (400 when the shape is wrong) | Marked                                                            | Fix; mind the time zone                            |
| `0.0.0.0/0`                                                                           | 201: accepted on purpose                                                               | Every visitor without a session is refused, the sign-in page too  | Lift it from an open session; with none open, wait |
| An IPv6 address                                                                       | 201, that address alone; the client may come back from another in its /64              | The screen offers the /64 as a range                              | Block `2001:db8:1:2::/64` as `cidr`                |
| The same address twice                                                                | 201, two blocks                                                                        | Two rows                                                          | Both must be lifted                                |
| The operator's own address                                                            | 201                                                                                    | They keep working (they hold a cookie), colleagues cannot sign in | Lift                                               |
| Recent proof missing (policy `required`)                                              | 403 `STEP_UP_REQUIRED`                                                                 | Dialog, form kept                                                 | Prove                                              |
| Second click                                                                          | 201, a second block                                                                    | Two rows                                                          | Button disabled                                    |
| Lost network after the save                                                           | unknown                                                                                | The screen reads the list by `createdAt`                          | Not send again blindly                             |

**What else changes.** Audit `ip_block.create` (with the range, never the address). Nobody is notified of a
manual block.

**Order and time.** In this process at once; in other processes within ten seconds, because each holds a
copy of the list. Ends by itself at its time.

**Can it be taken back.** J3.

### J3. A customer cannot get in, and an operator lifts a block

**Where they are.** A customer complained: "too many requests", for hours.

1. The operator asks for their public address. The list cannot be searched by it: `GET
/admin/security/ip-blocks` filters by `active`, `action`, `createdByKind` and dates, so they go by time
   and by range.
2. `POST /admin/security/ip-blocks/{id}/lift` with `{ note }`. 200 with `liftedAt`, `liftedBy`.
3. The list with `active=false` keeps the row.

**Result.** The address is served again.

**If, and else.**

| What is different                       | Answer                                                                                                                                      | What the person sees                                                     | Next                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------- |
| Unknown id                              | 404 `ip_block.not_found`                                                                                                                    | Read the list again                                                      | Nothing                           |
| Already lifted                          | 409 `ip_block.already_lifted`                                                                                                               | Who lifted it and when                                                   | Nothing                           |
| Expired                                 | 200: it is marked lifted                                                                                                                    | Harmless                                                                 | Nothing                           |
| Two operators at once                   | 200 once, 409 `ip_block.already_lifted`                                                                                                     | The first one's name                                                     | Nothing                           |
| A note                                  | added after the block's note                                                                                                                | Both notes, one per line                                                 | Nothing                           |
| Another block covers the same address   | 200                                                                                                                                         | Still refused                                                            | Lift that one too                 |
| The customer fails again after the lift | counted from zero: the lift reset the block's counters; but a second automatic block within 24 hours of the first covers every action (`*`) | Served until they reach the threshold again, then blocked on every route | Wait out the window before trying |
| The customer has a session              | was never refused                                                                                                                           | The complaint has another cause                                          | Rate limits                       |
| `note` over 1000 characters             | 400 `REQUEST_VALIDATION`                                                                                                                    | Marked                                                                   | Shorten                           |

**What else changes.** Audit `ip_block.lift`. For an address block, the counters of the blocked action
(every action for `*`) are reset in the same transaction; an operator's block of one IPv6 address has none of
its own, since failures count by the /64. The customer is not told.

**Order and time.** As J2: ten seconds elsewhere.

**Can it be taken back.** Block again; `offenceCount` goes on counting.

## Seen as a product

1. **Fixed (F-001):** a route names its `abuseActions`, and `buildAbuseGate` in `src/plugins/abuse-gate.ts` refuses it when an active block covers one of them, as well as for a `*` block.
2. **Fixed (F-264):** a second automatic block for one address within 24 hours, or a cross-action trip
   (60 failures in an hour), is a `*` block; the first single-action block stays on its action
   (`recordAbuseFailure` in `src/services/security/ip-block.service.ts`).
3. **Fixed (F-265):** `liftBlock` updates only a block not yet lifted (a second lift is 409), adds the
   note after the earlier one and resets the counters the block was earned from; earning a block resets
   them too (`resetCounters` in `src/services/security/ip-block.service.ts`).
4. **Fixed (F-266):** `createManualBlock` refuses an `address` that is not an IPv4 or IPv6 address with 422
   `ip_block.address_invalid` (`src/services/security/ip-block.service.ts`).
5. **Fixed (F-002):** `provesSession` in `src/plugins/abuse-gate.ts` verifies the signature of the presented token, so a made-up cookie or `Bearer` text no longer lifts a `*` block.
6. **Fixed (F-260):** each of the eight sensitive actions is now counted: routes name `abuseActions` and `abuseFailureStatuses`, and `buildAbuseFailureCounter` in `src/plugins/abuse-gate.ts` records their refusals.
7. Both halves of J3 hurt: the customer is told "too many requests" by design, and the operator cannot
   find the block by the customer's address. A search that hashes what is typed would keep the secrecy.
   (checked in code)
8. Open question: should a `/0`, or a range with the operator's own address, ask for a second press on the
   server side? The scenario records it as accepted on purpose.
9. `expiresAt` is compared with the server's clock and the screens may show a Persian calendar: the form
   must send an instant, not a day. (checked in code)

## Operations told here

| Operation                                  | Journey | Scenario document                                                                                  |
| ------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/security/login-attempts`       | J1      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_security_login-attempts.md)     |
| `GET /admin/security/sensitive-actions`    | J1, J2  | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_security_sensitive-actions.md)  |
| `GET /admin/security/ip-blocks/overview`   | J1      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_security_ip-blocks_overview.md) |
| `GET /admin/security/ip-blocks`            | J2, J3  | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_security_ip-blocks.md)          |
| `POST /admin/security/ip-blocks`           | J2      | [scenario](../../endpoints/scenarios/admin-observability/POST_admin_security_ip-blocks.md)         |
| `POST /admin/security/ip-blocks/{id}/lift` | J3      | [scenario](../../endpoints/scenarios/admin-observability/POST_admin_security_ip-blocks_id_lift.md) |
