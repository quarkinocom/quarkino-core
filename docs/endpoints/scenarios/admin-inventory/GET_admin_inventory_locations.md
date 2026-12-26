---
id: GET /admin/inventory/locations
auth: admin
feature: "—"
test: test/endpoint/admin/stock-locations.test.ts
dependsOn: []
settings: []
perf:
  notBenchable: "a handful of rows per organisation, read by an index on the organisation"
i18n: error messages only
notes: "The locations a stock transfer takes, the default first, narrowed to the operator's organisations. Experimental."
---

# GET /admin/inventory/locations — the stock locations

- **Auth:** admin (`inventory.view` ← `settings:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/stock-locations.test.ts`

`POST /admin/inventory/transfers` takes `fromLocationId` and `toLocationId`, and until this read nothing
listed them, so a transfer form could only ask for raw ids (#172). The answer is the locations of the
organisations the operator acts in, the default one first. A location of another organisation is not
listed, because a transfer refuses it with 404, and offering it would offer a refusal (S2).

## Not applicable

- **conflict**, **validation** (no input), **pagination** (a few rows per organisation), **ratelimit**,
  **locale**, **pii** (a location holds no personal data), **round-trip** (no write).

## Scenarios

| #   | Given / When                                                | Then                                               | Class       |
| --- | ----------------------------------------------------------- | -------------------------------------------------- | ----------- |
| S1  | Two root locations, one the default                         | 200, the default first, every root location listed | `happy`     |
| S2  | A company's operator; locations in the root and the company | 200, the company's locations only                  | `ownership` |
| S6  | A retired location, without and with `includeRetired=true`  | left out; listed with its `retiredAt`              | `happy`     |
| S3  | A role without the capability; no cookie                    | 403; 401                                           | `unauth`    |
