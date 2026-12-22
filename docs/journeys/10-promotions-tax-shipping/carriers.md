# Carriers

A carrier is an account with somebody who carries parcels: a name, a kind of connection, and the secrets to use it. The core ships one kind, "by hand"; a module can add others.

## Who, and what must be true first

- **Delivery manager** with `shipping.list`, `.view`, `.create`, `.edit`, `.destroy`. The `shipping` feature.
- The secret box of the instance, which encrypts what is stored.
- **Screen.** `shipping`, the Carriers tab.

## The map

```mermaid
stateDiagram-v2
  [*] --> On: "created"
  On --> Off: "enabled false"
  Off --> On: "enabled true"
  On --> [*]: "deleted, its parcels keep their words"
  Off --> [*]: "deleted"
  state On {
    Quotes: "answers provider_quote rules"
    Parcels: "takes parcels of orders"
  }
```

## Journeys

### J1. Enter an account with a carrier

**Where they are.** Shipping → Carriers: `GET /admin/shipping/carriers` → the carriers, and `providers`, the kinds this instance knows: `manual`, and whatever modules brought. For each, `credentialFields`: the **names** of the secrets that are set, never a letter of them.

1. New → the kinds to pick from, with their names and the secrets each asks for, are `carrierProviders` of `GET /admin/shipping/descriptors` (`credentialFields`: key, label, required; an empty list for `manual`, which needs none; `null` for a kind that says nothing). Then key, name, kind, settings (plain: an account's region, a test switch) and credentials (secret).
2. `POST /admin/shipping/carriers` `{key, name, providerKey, settings, credentials: {apiKey: "…"}}` → `201`, the carrier without the values.
3. Open it later → `GET /admin/shipping/carriers/{id}`; each set field is drawn as an empty box marked "set".
4. To let it price: a `provider_quote` rule on a method, naming its key ([methods](shipping-methods-and-offers.md)).
5. To let it carry: an order's parcel names it ([working an order](../11-order-desk/working-an-order.md)).

**Result.** An account, encrypted. It is on unless said otherwise.

**If, and else.**

| What is different                                  | The answer                                                                                 | What the person sees          | What they can do next                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------ |
| a kind nobody registered                           | `422` `shipping.carrier_provider_unknown`, the field in English                            |                               | pick from `providers`                                              |
| the key exists; second click; a race               | `409` `shipping.carrier_key_exists`                                                        |                               | reload                                                             |
| a capital or space in the key                      | `400`                                                                                      |                               |                                                                    |
| **a secret typed in settings** (`settings.apiKey`) | `422` `validation.credential_in_plaintext_settings`, every such path at once, however deep | "this belongs in the secrets" | move it                                                            |
| a secret that is wrong                             | `201`: nothing is tried                                                                    |                               | there is no "test the connection"; the first parcel or quote tells |
| `manual` with credentials                          | `201`, kept, never used                                                                    |                               |                                                                    |
| session gone while typing a secret                 | `401`; the screen must not keep the secret anywhere                                        | type again                    |                                                                    |
| lost answer                                        | the key decides                                                                            |                               | reload                                                             |

**What else changes.** Audit `shipping.create`, `resource: carrier`; no secret in it.

**Can it be taken back.** J2, J3.

### J2. Change the secret, or switch it off

1. `PATCH /admin/shipping/carriers/{id}`. A secret box left empty, or not sent, keeps what is stored; a typed value replaces; `null` removes the field.
2. `enabled: false` → quotes from it stop, so a method priced only by it is no longer offered.

**Result.** At the next use.

**If, and else.**

| What is different                                               | The answer                                                        | What the person sees                                 | What they can do next |
| --------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------- | --------------------- |
| **the key is changed**                                          | `200`; rules that name the old key find nobody                    | the method disappears from the checkout with no word | change the rules too  |
| `null` for a field that was not set                             | `200`, nothing                                                    |                                                      |                       |
| two people change different secrets at once                     | each writes the whole set it read: one change can be lost         |                                                      | set again             |
| gone meanwhile                                                  | `404` `shipping.carrier_not_found`                                |                                                      |                       |
| the instance's key was rotated and an old secret cannot be read | `credentialFields` still says "set"; at use the field is left out | the carrier refuses, or nothing is offered           | type it again         |

**What else changes.** Audit `shipping.update`; when secrets were removed, a second row naming the fields, never the values.

**Can it be taken back.** A replaced secret cannot be read back.

### J3. Part with a carrier

1. `DELETE /admin/shipping/carriers/{id}` → `204`.

**Result.** The account and its secrets are gone. Parcels it carried stay, with the carrier's key and tracking as text; their link to it is empty.

**If, and else.** A second click: `404`. Rules naming it: the method is not offered. A parcel under way: what is written stays; nothing more is asked of the carrier.

**What else changes.** Audit `shipping.delete`. **Order and time.** Nothing waits. **Can it be taken back.** No; enter it again, with the secrets. A new one with the same key is found by the rules, not linked to old parcels.

### J4. A carrier prices a parcel

**Where they are.** A buyer at the checkout, a draft at the desk. No call of its own: it happens inside the quote.

1. The quote finds a `provider_quote` rule, asks the carrier with weight, volume, fragility, sum and destination, and makes **one offer per service** it answers with: "Courier — Express", "Courier — Standard".
2. The buyer picks; the order is made with the method's id.

**If, and else.** `manual` answers nothing, a carrier switched off or failing the same: the method is left out (`shipping.carrier_unavailable` inside; nobody outside is told). A price in a currency that cannot be converted: left out. The choice between services: lost, see below.

**What else changes.** Nothing is stored but the offer taken. **Order and time.** Asked at the public offers, with no goods, and again at the order: every question is a call to the outside where a module brings a real one. **Can it be taken back.** A quote binds nobody.

## Seen as a product

1. **Found (checked):** src/services/order/order-composition.ts:414 picks the first offer with the method's id, and all services of a carrier share it (`methodKey` differs, the order is not asked for it). Whoever picks Express gets the first service the carrier listed, at its price.
2. With only `manual` built in, a method with `provider_quote` is never offered: the rule editor should not offer it unless a kind that quotes is registered.
3. Nothing checks, when a carrier's key changes or it is deleted, whether a rule names it.
4. No connection test, and no date of the last success.
5. **Found (checked):** the read-merge-write of secrets has no lock [src/services/shipping/carrier.service.ts:386-401].
6. The public, shared route makes outside calls with an empty parcel: cost and noise.

## Operations told here

| Operation                              | Where | Scenario                                                                                  |
| -------------------------------------- | ----- | ----------------------------------------------------------------------------------------- |
| `GET /admin/shipping/carriers`         | J1    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_carriers.md)       |
| `POST /admin/shipping/carriers`        | J1    | [scenario](../../endpoints/scenarios/admin-shipping/POST_admin_shipping_carriers.md)      |
| `GET /admin/shipping/carriers/{id}`    | J1    | [scenario](../../endpoints/scenarios/admin-shipping/GET_admin_shipping_carriers_id.md)    |
| `PATCH /admin/shipping/carriers/{id}`  | J2    | [scenario](../../endpoints/scenarios/admin-shipping/PATCH_admin_shipping_carriers_id.md)  |
| `DELETE /admin/shipping/carriers/{id}` | J3    | [scenario](../../endpoints/scenarios/admin-shipping/DELETE_admin_shipping_carriers_id.md) |
