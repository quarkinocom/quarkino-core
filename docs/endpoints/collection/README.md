# API collection

> **Generated** by `npm run gen:collection` from `docs/endpoints/openapi.json`. Do not hand-edit —
> every file is derived and an edit here is overwritten on the next run.
> `npm run gen:collection:check` fails when this tree is stale.

1052 requests, grouped by the endpoint manifest's own areas. Open the folder in
[Bruno](https://www.usebruno.com/) and pick the `local` environment.

## Nothing here is real, and nothing here may become real

Every value is a placeholder. **Do not paste a token, an address or a production host into any file in
this tree** — it is committed, and it names every endpoint the system has, so anything pasted here is
published. Put real values in Bruno's own environment settings, which are not part of this repository.

`test/unit/collection-secrets.test.ts` fails on anything that looks like a credential, an email
address or a non-local host, and it looks for the shapes rather than for a list of known strings.

## Filling in a request

Bodies are `{}` on purpose. A body invented from the schema looks authoritative and is usually
wrong — required fields carrying plausible values that fail a cross-field rule read as a broken
endpoint rather than as a placeholder. The schema for each endpoint is in the OpenAPI document.

Path parameters are named variables with example values taken from the spec; where the spec offers
none the value reads `replace-me-<name>`, which is a question rather than a guess.
