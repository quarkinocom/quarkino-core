# What a site reads before its first screen

The few public answers a website or a phone app needs before it can draw anything: which features
exist, the brand, the currencies, the public settings, whether this version of the app is still
served, and the places of an address form: countries, provinces and the places below them. All are cacheable, none needs a session,
and all must be safe to show to anybody.

## Who, and what must be true first

- **The site or app**, on behalf of a visitor nobody knows yet. If the site sends `x-storefront-key`, a wrong one is refused here as on every public address, and a right one changes nothing in these four answers (checked [src/plugins/storefront.plugin.ts]).
- An app that wants to be told it is out of date sends `X-Client-Id` and `X-Client-Version`.
- What comes out was put in by an operator: [settings](settings.md), [features](features.md),
  [places](places.md), and the currencies of 09-catalogue.
- No feature switch gates any of the four. No permission.

## The map

```mermaid
flowchart TD
  START["App starts"] --> C["GET /config/"]
  C -->|"client says this version is too old"| UP["Ask to update, link to the store"]
  C -->|"maintenance set"| NOTE["Show the notice, keep working"]
  C --> DRAW["Draw: brand, language, features"]
  DRAW --> S["GET /settings/ for a contact page, footer, social links"]
  DRAW --> ADDR["Address form"]
  ADDR --> CO["GET /reference/countries"]
  CO -->|"a country chosen"| PR["GET /reference/countries/{code}/provinces"]
  PR -->|"a list"| SEL["Choose a province"]
  PR -->|"empty list"| FREE["Type the province by hand"]
  SEL -->|"hasChildren, and the depth asks for more"| CH["GET /reference/divisions?parentId="]
  CH --> SEL2["Choose a city, then a neighbourhood"]
  CO -->|"they type a city"| FIND["GET /reference/divisions/search?country="]
  FIND --> SEL2
  SEL2 --> SAVE["Save: divisionId, the city read from it"]
```

## Journeys

### J1. A visitor opens the site, and the site becomes this shop

**Where they are.** A blank page with a loading mark. Nothing is known: not the colours, not the
direction of the text.

1. → `GET /config/?locale=fa` (or the browser's `Accept-Language`) → one object
   [src/services/config/config.service.ts]: `features` (the public ones that are on), `branding`
   (title, logo, favicon, colours, font, default locale, text direction), `commerce` (default
   currency and every active currency with its name in that language, symbol, decimals and which side
   the symbol goes), `settings` (the public ones by group), `push` (`vapidPublicKey`: the public key
   of the active web push channel, null while there is none or the feature is off), `client`,
   `maintenance`.
2. The site sets the language and the direction, loads the logo, and hides what is not in `features`:
   no heart icon without reviews, no basket without the cart.
3. It keeps the `ETag`. A minute later, → `GET /config/` with `If-None-Match` → 304 and nothing to do.

**Result.** The site looks like its owner's. Nothing was recorded.

**If, and else.**

| What is different                        | Answer                                                 | What the visitor sees           | What next                                                                                   |
| ---------------------------------------- | ------------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------- |
| An operator has set nothing              | 200, every brand field `null`                          | The site's own defaults         | Never print "null"                                                                          |
| The logo's file was deleted              | `logo: null`                                           | The title as text               | —                                                                                           |
| No default currency                      | `defaultCurrency: null`                                | No prices can be formatted      | The site must treat commerce as closed                                                      |
| A maintenance message is set             | 200, `maintenance: {message}`                          | A banner                        | It is a notice. The server refuses nothing because of it: the site decides whether to block |
| The asked language is not enabled        | 200 in the default one, `Content-Language` says which  | Another language than asked for | Read `Content-Language`, not what you sent                                                  |
| A shared cache between                   | `public, max-age=60`, varies by client id and language | Up to a minute old              | —                                                                                           |
| The network is lost                      | none                                                   | A blank page                    | Keep the last configuration on the device and start from it                                 |
| Too many calls from one office           | 429 with `Retry-After`                                 | —                               | Start from the kept copy                                                                    |
| The site sends a key no organisation has | 400 `storefront.unknown_key`                           | Nothing can be drawn            | A deployment mistake, not the visitor's                                                     |

**What else changes.** Nothing.

**Order and time.** A feature switched off is gone here within the feature cache's time in other
processes (30 s at most) plus the minute of `max-age`. Meanwhile its routes already answer 404
`feature.not_found`: a visitor with the old list presses a button that no longer exists. The site
should treat that 404 as "this part is closed", and re-read the configuration.

**Can it be taken back.** Not applicable.

### J2. A phone app finds it is too old

**Where they are.** The app's start screen, after months without an update.

1. → `GET /config/` with `X-Client-Id: ios-app` and `X-Client-Version: 1.2.0` → 200 always: this
   address is exempt from the version gate so the app can learn what to do. `client` holds the policy
   for that id: the minimum, the recommended version, the store's address.
2. Below the minimum, the app shows a page with one button to the store.
3. Any other call from this version → 426 `client.upgrade_required`.

**Result.** An app that cannot work any more says so instead of failing strangely.

**If, and else.**

| What is different                       | Answer                               | What they see                                                  | What next                                     |
| --------------------------------------- | ------------------------------------ | -------------------------------------------------------------- | --------------------------------------------- |
| The id is not in the operator's list    | `client: null`, everything is served | Nothing                                                        | —                                             |
| Only one of the two headers             | Served                               | Nothing                                                        | Send both                                     |
| A version that cannot be read (`beta`)  | Served                               | Nothing                                                        | —                                             |
| The operator raises the minimum at noon | Up to 30 s later in other processes  | A person in the middle of a checkout gets 426 on the next call | Their basket is on the server; after updating |
| No store address set                    | Policy without an address            | A page with no button                                          | **Dead end**: a setting is missing            |

**What else changes.** Nothing.

**Order and time.** The `client_versions` value is cached 30 s per process; the process that saved it
knows at once [src/services/clients/client-versions.ts].

**Can it be taken back.** The operator lowers the minimum ([settings](settings.md), J3).

### J3. The contact page shows what the owner typed

**Where they are.** The page with the address, phone, opening hours and social links.

1. → `GET /settings/` → the public settings as `{group: {key: value}}`. A setting appears only if it
   is marked public **and** is on the list of keys that may ever be public **and** is not a secret
   [src/services/settings/public-settings.ts]. Images are addresses, ready to use.
2. The site draws what is there and leaves out what is not: a key that is not public is absent, not
   `null`.
3. Facts the shop shows that are not one of those keys (opening hours by weekday, the seals and
   certificates in the footer, a second address) → `GET /content/singletons/{key}`, a singleton the
   operator defines for them, such as `site-footer` with a repeating group `openingHours`
   (`day`, `opens`, `closes`) and a group `trustSeals` (`image`, `url`, `label`). Its fields are typed,
   translated per language and published like any entry, and its read is negotiated as an entry's is
   (`reading-the-site.md`, J4). The core has no public setting key for such facts, and adds none:
   each key on the public list is one more value every instance carries and the panel shows, the shape
   of opening hours or of a seal differs from shop to shop, and a national scheme's seal is one shop's
   business, not the core's. A singleton is the same answer the mature headless systems give (a single
   type in Strapi, a singleton in Directus, a metaobject in Shopify): site-wide content the operator
   shapes, rather than settings the platform names.

**Result.** The page matches the panel, within five minutes.

**If, and else.**

| What is different                   | Answer                        | What they see          | What next                                                                   |
| ----------------------------------- | ----------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| Nothing is public                   | 200 `{}`-like, groups missing | An empty contact page  | Guard every read                                                            |
| The image's file is gone            | `null`                        | No image               | —                                                                           |
| The operator just changed the phone | Old for up to 300 s           | The old number         | `GET /config/` carries the same settings and is at most 60 s old: read that |
| An organisation overrode the value  | The instance's value          | Not the organisation's | By design today; see "Seen as a product" 3                                  |
| Another language                    | Values are not translated     | One language for all   | Labels are translated in the panel only                                     |

**What else changes.** Nothing.

**Order and time.** `public, max-age=300`, no `ETag` handling of its own.

**Can it be taken back.** Not applicable.

### J4. A customer fills in an address: province, then city, then neighbourhood

**Where they are.** Checkout (12-buying) or the address book (02-people), on the country field. The
site has read `address_division_depth` from `GET /settings/` (J3): `PROVINCE`, `CITY` (the default) or
`NEIGHBOURHOOD`, how far down the form asks. It has read `address_division_required` too (false by
default): when true, the lists are required and the form cannot be sent without a place, wherever the
country's tree goes that deep.

1. → `GET /reference/countries` → every country by name: code, name, region, whether it is in the
   EU. A day of cache.
2. They choose one → `GET /reference/countries/{code}/provinces` → the active places of level PROVINCE
   under that country, by name, each with its `id` (the place) and its `code` (ISO 3166-2, for
   zones).
3. A list: the form shows a select. An empty list: the form shows a text field.
4. They choose a province. If the depth asks for more → `GET /reference/divisions?parentId=<id>` →
   its active cities in the operator's order, each with `hasChildren`. An hour of cache.
5. If the depth is `NEIGHBOURHOOD` and the city `hasChildren` → the same call with the city's id →
   its neighbourhoods.
6. They go on to the street and the postcode. The address is saved with the deepest place as
   `divisionId`; `city` and `province` may be left out, and are read from the place.
7. To edit it later → `GET /reference/divisions/{id}` → the place with its ancestors, root first, so
   each select is set again.

**Result.** An address whose place can be matched by shipping zones and promotions, at the depth the
shop asks for.

**If, and else.**

| What is different                               | Answer                                                                     | What they see                       | What next                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------- |
| Unknown code                                    | 404 `reference.country_not_found`                                          | The field keeps the old list        | Choose from the list                                                   |
| Lower-case code                                 | 200                                                                        | —                                   | —                                                                      |
| The country has no node in the tree             | 200 `[]`                                                                   | A text field                        | Must not block the form                                                |
| The country's places start at cities            | 200 `[]`: only level PROVINCE is read                                      | A text field, although places exist | Search instead (J5)                                                    |
| A province with no cities (`hasChildren` false) | —                                                                          | No city select                      | The province is precise enough: the save accepts it, with `city` typed |
| A place was retired                             | Left out of every list; its children too                                   | It is not offered                   | An address that already names it keeps it                              |
| They saved a place not deep enough              | 422 `geo.too_shallow` on `divisionId`                                      | "Choose a more precise place"       | Show the next list                                                     |
| No place, when the shop requires one            | 422 `geo.division_required` on `divisionId`                                | "Choose the place from the list"    | Only where the country's tree reaches the depth; elsewhere it passes   |
| They change the country after choosing          | 422 `geo.outside_country` on save                                          | The old place would remain          | Clear the selects when the country changes                             |
| Persian page                                    | 200, names in the Persian translation where one exists, else the base name | A Persian name                      | Fixed (F-227); ancestors too                                           |
| A place was retired an hour ago                 | Still listed for up to an hour (cache)                                     | A place that is no longer offered   | The save answers `geo.retired`; re-read the list                       |
| A retired parent is asked for its children      | 404 `geo.not_found`                                                        | —                                   | Re-read the level above                                                |
| The network is lost between two calls           | none                                                                       | An empty select                     | Fall back to a text field and retry                                    |

**What else changes.** Nothing.

**Order and time.** One call per level; each depends on the one before.

**Can it be taken back.** Not applicable.

### J5. A customer types the start of their city

**Where they are.** The same form, with a search box instead of, or above, the selects.

1. They type "تهر" → `GET /reference/divisions/search?q=تهر&country=IR&level=CITY` → the active
   cities whose names contain it, those that start with it first, each with its ancestors so two
   places of one name are told apart. Arabic or Persian letters, a space or a ZWNJ, digits and
   accents are folded.
2. They pick one; the address is saved with it as `divisionId` (J4, step 6).
3. To narrow to one province → `within=<provinceId>` instead of, or with, `country`.

**Result.** A place picked without walking the lists.

**If, and else.**

| What is different                    | Answer                            | What next                               |
| ------------------------------------ | --------------------------------- | --------------------------------------- |
| Neither `country` nor `within`       | 400 `geo.search_scope_required`   | Send the country the form has           |
| `within` a place of another country  | 400 `geo.within_outside_country`  | Clear `within` when the country changes |
| A country the tree has no node for   | 404 `reference.country_not_found` | Fall back to the text field             |
| Nothing matches, or only punctuation | 200, empty                        | "No such place"; offer the text field   |
| A retired place                      | Not found, nor anything under it  | —                                       |

**What else changes.** Nothing. **Order and time.** One call per keystroke, after a pause; an hour of
cache per query. **Can it be taken back.** Not applicable.

## Seen as a product

1. **Fixed (F-599):** the scenario document of `GET /config/` now tells the closed response schema (`publicConfigResponseSchema`, #922), and that only `settings` has free keys (`docs/endpoints/scenarios/config/GET_config.md`).
2. **Fixed (F-227):** the provinces are served in the request's locale: a place's translated name, else the
   default language's, else the base name (see [places](places.md), Seen as a product 3).
3. Settings an organisation overrides never reach its site: both public answers read the instance's
   values (checked [src/services/config/config.service.ts, src/services/settings/settings.service.ts]).
   For a multi-brand instance the brand is therefore one.
4. The same settings travel twice with two cache lives (60 s and 300 s). A site that reads both can
   show two phone numbers.
5. `maintenance` closes nothing. An owner who writes "we are closed" still receives orders from a
   site that shows the banner and leaves the button.
6. `branding.default_locale` (a brand setting) and the instance's default language (group `locales`)
   are two settings. The [languages screen](languages.md) moves the first with the second at the
   instance's level (D-012 D); an organisation's own brand value, or a PATCH of the brand setting
   itself, can still differ, and a site that trusts it may ask for a language that is switched off.
7. Country names are not translated (checked); a Persian form lists "Germany".

## Operations told here

| Operation                                   | Journey | Scenario document                                                                 |
| ------------------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `GET /config/`                              | J1, J2  | [scenario](../../endpoints/scenarios/config/GET_config.md)                        |
| `GET /settings/`                            | J3      | [scenario](../../endpoints/scenarios/settings/GET_settings.md)                    |
| `GET /reference/countries`                  | J4      | [scenario](../../endpoints/scenarios/reference/GET_reference_countries.md)        |
| `GET /reference/countries/{code}/provinces` | J4      | [scenario](../../endpoints/scenarios/reference/GET_reference_provinces.md)        |
| `GET /reference/divisions`                  | J4      | [scenario](../../endpoints/scenarios/reference/GET_reference_divisions.md)        |
| `GET /reference/divisions/search`           | J5      | [scenario](../../endpoints/scenarios/reference/GET_reference_divisions_search.md) |
| `GET /reference/divisions/{id}`             | J4      | [scenario](../../endpoints/scenarios/reference/GET_reference_divisions_id.md)     |
