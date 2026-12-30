# Payment methods

A payment method is one way to pay that a payer can pick: "bank transfer", "card", "pay at a redirect gateway". It names a provider that the code knows, says which currencies it takes, and carries the words a payer reads. A shop has it because the ways to pay change without a release: an account closes, a gateway is tried for a month, a transfer text gets a new account line.

## Who, and what must be true first

- **Operator** with `payment_methods.list`, `.view`, `.create`, `.edit`, `.destroy` (all come with `settings:manage`). Restore needs `.destroy`, the right trashing needs (#97). They are the instance's, with the gateway's account behind them: an operator of one organisation of several gets 403 `payment.methods_instance_only`, and no menu item (#222). Screen "Payment methods", `/commerce/payment-methods`. No switch gates these.
- **Payer or visitor**: `GET /payments/methods`, no credential. Behind the `payments` switch.
- A **provider** must exist in the composed code; the list answers them as `providers` (card gateway, offline, a redirect gateway). The card gateway takes its keys from the environment and ignores credentials on the method; only the redirect gateway reads the method's own [src/services/payments/providers].
- Setting `payments_default_provider` says which provider a payment uses when the payer names no method.

## The map

```mermaid
stateDiagram-v2
  [*] --> Live: "created"
  Live --> Live: "edited, enabled or disabled"
  Live --> Trash: "deleted"
  Trash --> Live: "restored"
  Trash --> Trash: "edited while in the trash"
  note right of Live
    Offered to a payer only when enabled, its
    provider is registered, and the currency fits
  end note
  note right of Trash
    The key stays taken. Open payments of an
    offline method still take a receipt.
  end note
```

## Journeys

### J1. An operator offers bank transfer

**Where they are.** "Payment methods", empty or with a few rows: key, title, provider, offline mark, enabled mark, currencies, order, and how many payments.

1. The screen opens: `GET /admin/payments/methods` with `page`, `pageSize`, perhaps `q` (key and title), `sort` (`sortOrder` or `createdAt`). It also brings `providers`, so the form can offer a list instead of a free text: each with `labelKey`, `localizedLabel` in the request's language, and the `credentialFields` and `settingFields` a method of it holds (`key`, `labelKey`, `label`, `required`, `type`), `null` where it declares none; and `registrations`: what the gateway must be told first, `server_ip` (this server's address) or `callback_domain` (where a payer comes back), `null` where its documentation does not say; and `supportsRefund`: false where an order's refund is not asked of the gateway, and a person gives the money back and records it.
2. They press "New", choose the provider "offline" ("offline" follows the provider), type the key `bank-transfer`, the title, and in the description the account and the reference a payer must write. The description is what a payer reads as instructions, so it is written for them, not for the desk.
3. They choose currencies. Leaving them empty means every currency the provider supports.
4. `POST /admin/payments/methods` → 201 with the method. Left out: `isOffline` follows the provider (true only for "offline"), `enabled` true, `currencyCodes` empty. Currency codes are stored in capitals, each once.
5. They check the site's payment step: `GET /payments/methods?currency=EUR` now lists it, ordered by `sortOrder`, then by age.

**Result.** The way is offered at once. Nothing is cached: the public list is `no-store`. A gateway method saved without a field its provider requires is kept and not offered: `configured` is false and `missingFields` names what is missing.

**If, and else.**

| What is different                                                        | Answer                                                             | What the person sees                           | What next                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------- |
| Provider key unknown to this build                                       | 422 `payment.provider_unknown`                                     | Error at the provider field                    | Pick from `providers`                                             |
| The key is taken, by a live or a trashed method                          | 409 `payment.method_key_exists`                                    | "Key exists", perhaps of a row they cannot see | Open the trash and restore it, or use another key                 |
| Something shaped like a credential typed into `settings`                 | 422 from the credential-shape guard                                | Refused before it is stored in the clear       | Put it under credentials                                          |
| Two clicks on "Save"                                                     | 201, then 409 `payment.method_key_exists`                          | An error for work that succeeded               | Close the form; the row is there                                  |
| Network lost after the call                                              | Same as above on retry                                             | Same                                           | Reload the list                                                   |
| "Offline" ticked off with provider "offline", or on with a card provider | 422 `payment.offline_provider_mismatch`, field `isOffline` (F-528) | Error at the offline mark                      | Leave it to follow the provider                                   |
| A currency in small letters                                              | 201; stored in capitals (F-529)                                    | Saved as `EUR`                                 | —                                                                 |
| A currency the instance does not have                                    | 422 `currency.not_found`, field `currencyCodes` (F-529)            | Error at the currencies                        | Add the currency first (10-promotions-tax-shipping), or remove it |
| No permission                                                            | 403 `auth.you_do_not_have_permission_to`                           | No menu item; a direct link is refused         | Ask for `settings:manage`                                         |
| Session ended                                                            | 401                                                                | The sign-in page                               | Sign in; the typed form is lost unless the panel keeps it         |
| Another language or right to left                                        | Title and description are one text                                 | Every payer reads the same words               | One text for all languages (see "Seen as a product")              |

**What else changes.** One audit row with field names only. No notification, no job.

**Order and time.** Nothing is locked: two operators editing the same row, the later save wins field by field.

**Can it be taken back.** Yes: disable (J2) or trash (J3).

### J2. An operator replaces a gateway credential and checks nothing broke

**Where they are.** The method's page.

1. `GET /admin/payments/methods/{id}` → the method with `credentialFields`: the **names** of what is stored, never a value. The form shows "stored" beside each.
2. They type only the new value and leave the rest empty. An empty string means "keep what is stored".
3. `PATCH /admin/payments/methods/{id}` → 200. The value is encrypted before it is written.
4. They pay a small amount as a customer ([paying-for-a-record](paying-for-a-record.md)). There is no "test this method" button.

**Result.** The next payment uses the new credential; one already at the gateway goes on as it was.

**If, and else.**

| What is different                                                | Answer                                                                          | What the person sees                              | What next                                       |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Unknown id                                                       | 404 `payment.method_not_found`                                                  | Not found                                         | Back to the list                                |
| They want to **remove** a credential                             | There is no value that removes it                                               | Empty keeps it                                    | **Dead end**: make a new method, trash this one |
| The instance's encryption key changed since it was stored        | 200 on reading; the value is silently absent when used                          | Field says "stored"; payments fail at the gateway | Type it again                                   |
| They rename the key                                              | 200; the payments and top-ups made under the old key are carried to the new one | Saved                                             | —                                               |
| `isOffline` changed against the provider, or a currency as in J1 | 422 `payment.offline_provider_mismatch` or `currency.not_found` (F-528, F-529)  | Field error                                       | —                                               |
| Key renamed onto another's                                       | 409 `payment.method_key_exists`                                                 | Field error                                       | Another key                                     |
| Method is in the trash                                           | 200: a trashed row can be edited                                                | Saved, still in the trash                         | Restore when ready                              |
| Empty body                                                       | 400                                                                             | "Nothing to change"                               | —                                               |

**What else changes.** An audit row naming the changed fields. Old values are not kept, so "what was the text last week" has no answer here.

**Order and time.** Immediate, no cache.

**Can it be taken back.** Text, by typing it again. A credential, no.

### J3. An operator retires a method that people are still paying with

**Where they are.** The list. The row says 40 payments: those made through this method's own key, open or not (F-530).

1. The safe way: `PATCH …/{id}` `enabled: false`. It leaves the public list; payments already begun go on, and a receipt is still accepted.
2. The other way: `DELETE /admin/payments/methods/{id}` → 200, moved to the trash. A second delete also answers 200.
3. Later, the trash: `GET /admin/payments/methods?trashed=true` (only the trashed ones; `total` is their number), then `POST /admin/payments/methods/{id}/restore` → 200, live again with the same key and whatever `enabled` it had.

**Result.** New payers cannot choose it. A payer who had it on screen meets 422 `payments.method_unavailable` at `POST /me/payments/`.

**If, and else.**

| What is different                                           | Answer                                                     | What the person sees | What next |
| ----------------------------------------------------------- | ---------------------------------------------------------- | -------------------- | --------- |
| A payer has an open transfer and the method is **disabled** | Receipt accepted                                           | Nothing changes      | —         |
| A payer has an open transfer and the method is **trashed**  | Receipt accepted; the payment still shows the instructions | Nothing changes      | —         |
| Filter "offline" in the trash                               | 200: the offline ones among the trashed                    | Those                | —         |
| Restore when nothing was trashed                            | 200, unchanged                                             | —                    | —         |
| Restore without `payment_methods.destroy`                   | 403 (restoring needs what trashing needs, #97)             | No such button       | Ask       |

**What else changes.** Audit rows for trash and restore.

**Order and time.** Between a payer's list and their choice the method may go; the check is made again at the start.

**Can it be taken back.** Yes, by restore. There is no permanent delete.

### J4. A payer reads what they may pay with

**Where they are.** The payment step of a site, perhaps not signed in.

1. `GET /payments/methods?currency=EUR&kind=wallet_deposit`. Without `currency` the instance's default is used, else EUR. `kind` is what is being paid for.
2. Each answer has key, label, whether it is offline, and instructions. The page draws one choice each.
3. Nothing chosen yet: the next call is `POST /me/payments/`, which checks all of it again.

**Result.** Only methods that are enabled, not trashed, whose provider is present and supports the currency, and that hold every credential and setting their provider declares required.

**If, and else.**

| What is different                                 | Answer               | What the person sees                                                | What next                                                                    |
| ------------------------------------------------- | -------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A method lacking a required credential or setting | Not listed           | It is not offered                                                   | An operator completes it (J2)                                                |
| No method for this currency                       | 200, empty list      | "No way to pay in this currency"; the page has to write that itself | Pay in another currency where the record allows it; otherwise a **dead end** |
| Unknown `kind`                                    | 200, empty list      | The same empty page: a typo looks like a closed shop                | —                                                                            |
| `currency` not three characters                   | 400                  | —                                                                   | —                                                                            |
| `payments` switched off                           | The switch's refusal | The payment step cannot open                                        | —                                                                            |
| A visitor not signed in                           | 200                  | Sees the instructions, bank account included                        | Sign in to pay                                                               |

**What else changes.** Nothing.

**Order and time.** Not cached.

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Fixed (F-168):** src/services/payments/payment-receipt.service.ts and my-payments.service.ts read the method including a trashed one, and renaming a method's key carries the new key to the payments and top-ups made through it, so neither trashing nor renaming strands a payer.
2. **Fixed (F-528):** a method is offline exactly when its provider is the offline one: a create or edit that says otherwise is 422 `payment.offline_provider_mismatch` naming `isOffline`, and a create without `isOffline` follows the provider (`src/services/payments/payment-method.service.ts` `assertOfflineMatchesProvider`).
3. **Fixed (F-529):** currency codes are upper-cased and de-duplicated on write, and one that is not among the instance's currencies is 422 `currency.not_found` naming `currencyCodes` (`src/services/payments/payment-method.service.ts` `normaliseCurrencyCodes`).
4. **Fixed (F-530):** `transactionCount` counts the payments made through the method's own key, so two methods of one provider show their own numbers (`src/services/payments/payment-method.service.ts`, `countTransactionsForMethod`).
5. **Fixed:** the trash honours the `offline` filter (`src/repositories/payments/payment-method.repository.ts`).
6. No way to remove one stored credential (checked). An operator handing the shop over needs it.
7. No "test this method". A wrong merchant number is discovered by a customer. Proposal: a check that asks the provider something harmless.
8. Title and instructions have one language (checked: plain columns, no translation map). On an instance in several languages the bank instructions are in one of them.
9. The trash should say, before a delete, how many **open** payments name the method. Today the number shown is all payments of the method, closed ones included.
10. The audit row names fields and not values (checked). Right for credentials, poor for "who changed the account line in the instructions": that is exactly the edit a dishonest operator would make.

## Operations told here

| Operation                                   | Journey | Scenario document                                                                              |
| ------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `GET /admin/payments/methods`               | J1, J3  | [scenario](../../endpoints/scenarios/admin-payments/GET_admin_payments_methods.md)             |
| `POST /admin/payments/methods`              | J1      | [scenario](../../endpoints/scenarios/admin-payments/POST_admin_payments_methods.md)            |
| `GET /admin/payments/methods/{id}`          | J2      | [scenario](../../endpoints/scenarios/admin-payments/GET_admin_payments_methods_id.md)          |
| `PATCH /admin/payments/methods/{id}`        | J2, J3  | [scenario](../../endpoints/scenarios/admin-payments/PATCH_admin_payments_methods_id.md)        |
| `DELETE /admin/payments/methods/{id}`       | J3      | [scenario](../../endpoints/scenarios/admin-payments/DELETE_admin_payments_methods_id.md)       |
| `POST /admin/payments/methods/{id}/restore` | J3      | [scenario](../../endpoints/scenarios/admin-payments/POST_admin_payments_methods_id_restore.md) |
| `GET /payments/methods`                     | J4      | [scenario](../../endpoints/scenarios/payments/GET_payments_methods.md)                         |
