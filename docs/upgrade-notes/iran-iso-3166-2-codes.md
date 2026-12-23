---
kind: migration
action: required
---

Iran's provinces now carry today's ISO 3166-2 codes. ISO renumbered them on 2020-11-24, and the
geography extract still had the old edition, in which `IR-07` is Tehran. Today `IR-07` is Fars and
Tehran is `IR-23`; the whole table is in `scripts/geo/build-geo-seed.mjs` (`ISO_CORRECTIONS`).

The migration `20270115090000_iran_iso_3166_2_codes` moves an existing instance in one statement:

- the 31 province rows' `isoCode` (the rows and their ids stay, so addresses keep pointing at them);
- the reference-data ledger's keys for them, so the next sync creates no second province;
- the `regionCodes` of every shipping zone and tax zone;
- the `regions` of a shipping method's `destination` rule.

It runs only where the old numbering is present (`IR-32` or `IR-61` under Iran), so it changes
nothing on a new install or on a second run. An order's frozen address keeps the code it was placed
with.

**After upgrading,** check anything outside the instance that kept Iran's province codes: a
storefront or app that hard-codes them, a cached copy of `GET /reference/countries/IR/provinces`,
an integration sending `region=` to `GET /cart/shipping-quote`, or a spreadsheet of zones. Reload
them from the API. A code sent in the old numbering now names a different province.
