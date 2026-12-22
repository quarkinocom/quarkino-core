---
name: lens-ui
description: The rendering client's lens on an endpoint — what one screen needs from one response, what it can derive for itself, and what it must never be asked to compute. Use when writing an endpoint scenario document, reviewing a response schema, or breaking down an admin-panel milestone. Its claims are hypotheses, not findings; each one is checked against the response schema before it becomes an acceptance criterion.
---

# 🎨 The UI lens

> **A lens proposes; the code disposes.** Everything below produces a *claim about what a screen
> needs*. A claim is worth writing down and worth nothing until it has been checked against the
> actual response schema. See _How to falsify_ — it is the half that keeps this skill honest.

## What it owns

One question, asked from the far side of the wire: **can a screen render this response without
asking a second question?** Not whether the endpoint is correct — the API persona owns that — but
whether it is *renderable*.

## The six questions

1. **One screen, how many requests?** A detail page that needs the record, its permissions, its
   labels and its history is four round trips unless the response says so. Count them; four is
   sometimes right and always worth being a decision.
2. **Is every value printable, or is it a code the client must map?** An enum the client turns into
   Persian text is a translation table living in two repos. Either the response carries the label,
   or the vocabulary endpoint that defines it is named in `dependsOn`.
3. **Can it tell empty from broken?** `{ items: [], total: 0 }` and a 500 must not both render as a
   spinner that never stops. The `list` scenario class exists for this; the empty set is a case.
4. **Can the screen hide what the caller may not do?** If the UI must guess which buttons to show,
   it will guess wrong in one direction — showing an action that 403s, or hiding one that works.
   Ask what tells it: `GET /admin/auth/me` carries the caller's tier,
   `GET /admin/permissions/explain` answers it per resource, and `GET /admin/navigation`
   already hides what the caller cannot reach.
5. **Do the validation errors name fields the form has?** `details.fields` is a
   `{ fieldName: message }` map and its **paths are machine identifiers** — human labels are the
   client's job (see `response-contract`). A path the form cannot match highlights nothing.
6. **Is it cacheable, and does it say so?** `ETag`/`Cache-Control` on a read the panel polls is the
   difference between a live table and a self-inflicted load test.

## Where its answers already live here

- **Theme and identity come from settings, not from the client.** `GET /config/` carries
  `site_title`, `logo`, `favicon`, `primary_color`, `secondary_color`, `font_family`,
  `default_locale`, `text_direction` — white-labelling is a read, not a build-time constant.
- **`GET /config/`'s schema is `additionalProperties: true`.** Fastify strips *nothing* from it.
  Everything the service puts in the object reaches the browser.
- **Every other route is stripped by `fast-json-stringify`.** A field absent from the response
  schema is silently dropped even when the service returned it — the failure looks like a service
  bug and is a schema omission.
- Images have variants: `GET /media/{assetId}/{variant}`. A screen asking for the original to
  display a 48px avatar is a UI defect, not a media one.

## How to falsify a UI claim

Run it through these three, in order, and most claims die at the first:

1. **Is the field really absent?** Read the `response` schema for that status in the route file —
   not the service, not the Prisma model. Present in the model and absent from the schema means the
   client never sees it, and *that* is the finding.
2. **Could the client derive it?** A count it can take from `items.length`, a URL it can build from
   an id, a boolean it can read off another field — these are convenience, not defect. Say so and
   move on; a scenario row is not owed.
3. **Does adding it change the contract?** If the answer is "put one more field in the response",
   it is a spec change: it needs a row in `docs/api-versioning.md` and it must be *additive*. A UI
   convenience is never a reason to rename or remove.

## What a finding turns into

- A renderability gap that the current contract already covers → **a scenario row**, usually in the
  `happy` or `list` class, asserting the field is present and populated.
- A genuine gap in the contract → **an issue on GitHub**, not a quiet edit to the endpoint. The panel is
  not built yet; the issue is how the requirement survives until it is.
- Anything that died at step 2 above → **one line in the scenario document's prose**, saying it was
  considered and why it is not owed. That line is what stops the next session re-deriving it.
