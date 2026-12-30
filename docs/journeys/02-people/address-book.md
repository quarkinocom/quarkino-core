# Address book

A person keeps the places they are delivered to and billed at. One of them is the default, and a
checkout begins with it. An order takes a copy, so the book may change without changing the past.

## Who, and what must be true first

- Any signed-in person, over their own book. Also an acting support visit.
- Countries come from the instance's table; a division (province, city) from the reference data.
- A contact number can be chosen only from the person's own contact phones.

## The map

```mermaid
flowchart TD
  L["GET /me/addresses/"] -->|empty| N["POST: the first is the default"]
  L --> N2["POST /me/addresses/"]
  L --> E["PATCH /me/addresses/{id}"]
  L --> D["POST /me/addresses/{id}/default"]
  L --> X["DELETE /me/addresses/{id}"]
  X -->|"it was the default"| P["The one edited last is promoted"]
  E -->|"isDefault false on the default"| P
  P --> L
  D --> L
  N --> L
  N2 --> L
```

## Journeys

### J1. A person adds an address before they buy

**Where they are.** The address page, or the checkout's "new address".

1. → `GET /me/addresses/` → the default first, then the one edited last; paged.
2. The form: country, then its places down to the depth the shop asks for
   ([site bootstrap](../04-instance/site-bootstrap.md), J4 and J5), names, street, city, postcode,
   label, company, phone, contact number, "make default". With a place picked, `city` and `province`
   may be left out: they are read from the place (the city's name, the province's ISO code). The page shows
   `cityName` and `provinceName`, the same two in the reader's language, which every answer gives beside
   the stored text: null for an address that names no place, where `city` and `province` are what there is.
   Where the page has a map, the pin they drop is `latitude` and `longitude`, in degrees; the server asks no
   map service and does not compare the pin with the text. `secondPhone` is another number for the courier,
   often a landline: written the national way it is completed with the shop's calling code, and nothing is
   ever sent to it.
3. → `POST /me/addresses/` → 201 and the address. It can be chosen at once.

**Result.** The address is in the book; the first one is the default whatever was ticked.

**If, and else.**

| What is different                                                  | The answer                                                      | What the person sees             | What next                                                                                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A first name, street, city, postcode or country missing            | 400 naming it                                                   | By the field                     | —                                                                                                                                              |
| Half a pin (one of `latitude`, `longitude`)                        | 422 `address.location_incomplete` by the missing one            | By the map                       | Send both, or neither; the same on an edit                                                                                                     |
| A pin off the globe                                                | 400                                                             | —                                | -90 to 90, -180 to 180                                                                                                                         |
| A `secondPhone` that is no complete number                         | 422 `contact.phone_malformed` by `secondPhone`                  | By the field                     | Add the area or country code                                                                                                                   |
| No family name (`lastName`)                                        | 201, `lastName` null                                            | —                                | A shop that requires one (`customer_required_fields`) asks at checkout: 422 by `last_name`                                                     |
| No city, and a place with a city above it                          | 201, the city read from the place                               | The city's name                  | —                                                                                                                                              |
| No city, and a place with none above it                            | 422 `validation.required` by `city`                             | By the field                     | Type the city                                                                                                                                  |
| A country without postcodes                                        | 400: a postcode is required                                     | They invent one                  | See below                                                                                                                                      |
| `it`, `ITA`                                                        | 400 by the pattern                                              | —                                | Offer a list                                                                                                                                   |
| A country the instance does not know                               | 400 `account.country_unknown`, without a field                  | A message on the form            | —                                                                                                                                              |
| A country the shop does not ship to                                | 201. It is found at the checkout                                | Accepted here, refused there     | `10-promotions-tax-shipping`                                                                                                                   |
| A postcode of another country                                      | 201: free text by decision                                      | —                                | —                                                                                                                                              |
| An unknown division                                                | 422 `geo.not_found` by `divisionId`                             | —                                | —                                                                                                                                              |
| A division of another country                                      | 422 `geo.outside_country` by `divisionId`                       | By the place                     | Clear it with the country                                                                                                                      |
| A retired division                                                 | 422 `geo.retired` by `divisionId`                               | "No longer offered"              | Choose another                                                                                                                                 |
| A place less precise than the shop asks                            | 422 `geo.too_shallow` by `divisionId`                           | "Choose a more precise place"    | The next list. A place with nothing below it always passes                                                                                     |
| No place, when the shop requires one (`address_division_required`) | 422 `geo.division_required` by `divisionId`                     | "Choose the place from the list" | Only in a country whose tree reaches the depth. An edit of a label or a phone leaves an older text-only address alone; a move asks for a place |
| Somebody's contact number                                          | 400 `contact.phone_not_yours`                                   | —                                | —                                                                                                                                              |
| A phone not in international form                                  | 400                                                             | —                                | —                                                                                                                                              |
| A second click                                                     | 201 twice: two equal addresses                                  | A double                         | Disable the button; delete one                                                                                                                 |
| The very first, twice at once                                      | 201 twice; the writes wait on a lock, the second is the default | One default                      | —                                                                                                                                              |
| A thousand addresses                                               | 201: no limit                                                   | —                                | —                                                                                                                                              |
| Right to left                                                      | Address lines as written, postcode and phone left to right      | —                                | —                                                                                                                                              |

**What else changes.** No audit row; the change history records the new address (target `address`,
with the actor) and, when the default moved, the address that lost it, naming the fields and not their
values (`src/repositories/account/address.repository.ts`). The operator sees it at once
([find-and-open-a-person.md](find-and-open-a-person.md)).

**Order and time.** Every write of the book first locks the person's row, and "make default" clears
the old one and writes the new in that transaction; a partial unique index keeps one default per
person (`addresses_one_default_per_user`).

**Can it be taken back.** Delete it.

### J2. A person moves house

**Where they are.** The address page, with the old address marked as default.

1. They edit → `PATCH /me/addresses/{id}` with what changed; `null` clears an optional, a key left out
   stays → 200. The pin is sent whole, both numbers or both `null`. An edit that changes the street, city,
   province, postcode, country or place and says nothing of the pin **removes the pin**: a courier follows it,
   and it would lead to the old door. The page sends the new pin with the new address.
2. Or they add the new one and press "default" → `POST /me/addresses/{id}/default` → 200.
3. They remove the old → `DELETE /me/addresses/{id}` → 204.

**Result.** The next checkout starts with the new one. Past orders show the old, from their own copy.

**If, and else.**

| What is different                                               | The answer                                                                           | What the person sees     | What next              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------ | ---------------------- |
| Somebody else's id, a gone id                                   | 404 `address.not_found`, one answer for both                                         | —                        | Read the list          |
| An empty edit, an unknown key                                   | 400                                                                                  | —                        | —                      |
| The place the address names was retired since, and is sent back | 200: an address keeps its place                                                      | —                        | —                      |
| A new place: retired, foreign or too shallow                    | 422 by `divisionId`, as on J1                                                        | By the place             | —                      |
| A new country, the old place kept                               | 422 `geo.outside_country` by `divisionId`                                            | By the place             | Send the new place too |
| `isDefault: false` on the default                               | 200; the address edited last becomes the default; the only address stays the default | The default moves        | —                      |
| "Default" on the default                                        | 200                                                                                  | —                        | —                      |
| Two tabs, two "default"                                         | 200 twice, one after the other: the last one wins                                    | One marked               | —                      |
| Deleting the only one                                           | 204, an empty book                                                                   | —                        | —                      |
| Delete, clicked twice                                           | 404; in the same instant 500, from the missing row                                   | An error after a success | Treat both as gone     |
| An open cart or an unpaid order uses it                         | `12-buying`, `11-order-desk`                                                         | —                        | —                      |

**What else changes.** The book, and the change history of each address written (also its delete).

**Order and time.** After deleting the default, the promotion is a second step: in between there is none.

**Can it be taken back.** An edit by hand. A delete not.

## Seen as a product

1. **Fixed (F-278):** `updateAddress` makes the most recently updated other address the default when
   the default is unticked, and keeps the only address of a book the default
   (`src/repositories/account/address.repository.ts`).
2. **Fixed (F-279):** every write of the book locks the person's row first, and the partial unique index
   `addresses_one_default_per_user` holds one default per person
   (`src/repositories/account/address.repository.ts`,
   `prisma/migrations/20261224100000_address_one_default/migration.sql`).
3. **Fixed (F-280):** `address` is a tracked target of the change history: create, edit, default moves
   and delete are recorded with the actor, naming the fields that changed and not their values
   (`src/services/history/registry.ts`, `src/repositories/account/address.repository.ts`).
4. The postcode is required for every country. Some have none. Checked.
5. `account.country_unknown` names no field, the division does. A form cannot place it.
6. One free `phone` and one `userPhoneId` on the same address: decide which a courier is given.
7. No limit and no detection of doubles.

## Operations told here

| Operation                         | Journey | Scenario document                                                             |
| --------------------------------- | ------- | ----------------------------------------------------------------------------- |
| `GET /me/addresses/`              | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_addresses.md)             |
| `POST /me/addresses/`             | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_addresses.md)            |
| `PATCH /me/addresses/{id}`        | J2      | [scenario](../../endpoints/scenarios/profile/PATCH_me_addresses_id.md)        |
| `POST /me/addresses/{id}/default` | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_addresses_id_default.md) |
| `DELETE /me/addresses/{id}`       | J2      | [scenario](../../endpoints/scenarios/profile/DELETE_me_addresses_id.md)       |
