# Content automation — duplication, machine translation and assist

> **M45.** What a copy carries, what a machine may translate, and what an assist action may see.
> Each section states the rule and names the file that enforces it, because a rule only written
> down is a rule that drifts.

## 1. Duplicating an entry

`POST /admin/entries/:id/duplicate`, the `entries:duplicate` bulk action, and
`duplicateEntry()` are the same operation reached three ways. There is exactly one copier —
the translation path calls it too (T45.1c).

### The copy scope

Eight concerns, each independently on or off, defaulting to **on**:

| Concern       | What it carries                                                     |
| ------------- | ------------------------------------------------------------------- |
| `fields`      | the entry's own `data` and `seo`                                    |
| `blocks`      | the composed body — the rows, their columns, and the blocks in them |
| `terms`       | taxonomy assignments                                                |
| `specs`       | the spec sheet: its form, its disable-lists and its answers         |
| `attachments` | media values. The **assets are shared**, never re-uploaded          |
| `references`  | reference and taxonomy field values — the edges to other entries    |
| `prices`      | authored per-currency prices                                        |
| `children`    | entries naming this one as their inheritance parent                 |

An **unnamed concern takes its default**, and the default is on. The direction of the mistake
decides it: a copy that carried too much is visible and one delete away; a copy that quietly
carried too little looks complete and is discovered by a customer.

A body naming a concern that does not exist is **refused**, not defaulted — a caller who
misspells `attachments` must not be left believing they excluded something.

### What is always true of a copy

- **A draft.** Regardless of the source's status, enforced in the service. Publishing a copy is a
  human act.
- **Its own identity.** A fresh slug, a fresh url key and its own translation group. It claims none
  of the source's shared **unique** values — a reference code identifies one thing, and the copy is
  a different one. A SISTER is the exception, and is derived rather than declared: a copy that
  joins the source's translation group is the same thing in another language, so it keeps them.
- **All of it, or none of it.** One transaction. A half-written duplicate appears in the list
  looking finished, which is worse than a failure.

### The slug rule

`hat` → `hat-copy` → `hat-copy-2` → `hat-copy-3`. The suffix is appended to the **source's** slug
rather than to the previous copy's, so duplicating the same entry four times gives a readable
series instead of `hat-copy-copy-copy`. Supplying a slug explicitly is honoured only for a single
copy; asking for several and a slug is a contradiction, and the series wins.

### Children, and the depth bound

**A duplicate carries its children** (D45.2). A copy that silently dropped them produces a page
that looks complete and is not — the worst failure shape, because nothing reports it. Each child
is re-pointed at the copy of **its own** parent, so a duplicated subtree is its own subtree rather
than a second view of the source's.

Depth is bounded at `MAX_COPY_DEPTH` (5, matching `MAX_INHERIT_DEPTH`). A tree deeper than the
bound is **refused naming the depth** — never truncated.

The rule travels in the response (`children: { rule, copied, depth }`), because "did it take the
sub-pages?" is the question asked immediately afterwards and answering it in a document is
answering it in the wrong place.

### Declared, never switched on

Nothing about what a copy does lives inside the copier.

- **Per model** — `src/services/content/duplicate/model-copy.ts` declares `clone` / `share` /
  `skip` for every model holding a foreign key to `entries`, with a reason, delegating to
  `src/services/content/layout/copy-behaviour.ts` for the models M46 owns.
  `test/unit/entry-copy-behaviour.test.ts` reads the set out of `prisma/schema/` and fails
  **naming** any model that has not answered.
- **Per field type** — `FieldTypeDefinition.copyBehaviour` is required, and `defineFieldType`
  refuses a type without one. `value` · `regenerate` · `reference` · `share` · `skip`.
  `src/services/content/duplicate/field-copy.ts` dispatches on the declaration; a test reads the
  duplication service's source back and fails on any field-type name in it.

The precedent is why. Quark's `PostReplicationService.fillFeaturesData` delegates to ten hardcoded
private methods, one per feature, so a feature added without its method is silently absent from
every duplicate — no error, no failing test, and a copy that looks finished.

### Provenance

A copy records `duplicatedFromEntryId` and `duplicatedByUserId` as **recorded values, not foreign
keys**. The origin is frequently deleted — an operator duplicates a piece precisely so they can
throw the first one away — and a foreign key would leave the copy either blocking that delete or
losing its provenance to a `SetNull`. "Made from an entry that no longer exists" is the true
answer, so it is the one that survives.

`duplicatedByUserId` names a person, so `personal-data.ts` finds and clears it on erasure
alongside `authorId`.

Every duplication is audited (`content.entry_duplicated`, on the SOURCE — "what was made from
this" is the question asked of the original) and recorded in the change history on the copy.

### No notification, deliberately

A bulk duplication is **synchronous**: the operator gets the count in the response they are
already looking at. A notification telling somebody what is on their screen is noise, and the
generic `admin.bulk_action` ops summary already fires on a large or partly-failed batch.

---

## 2. Machine translation

`POST /admin/entries/:id/translate` queues a job; `GET /admin/entries/:id/translate/:jobId`
reads what it did. It runs on a worker, and the job ROW outlives the queue entry — BullMQ removes a
completed job within a day, and "what happened to the Persian version" is asked after that.

### A sister is written complete, or not at all

The provider is called FIRST, for the whole sister, and the write happens only once every requested
field has come back. Nothing is rolled back because nothing was written. A field the provider never
**mentioned** counts as a failure rather than as an absence — otherwise a sister would be silently
short, which is the failure shape a half-translated page has: it looks finished.

It writes THROUGH the validated paths (`createTranslation`, then `updateEntryForAdmin`), so a
translated value is checked exactly as a typed one is.

### What may leave the system

`translatability` is declared on each field type in the M35 registry, boot-guarded, with six
answers: `text` · `rich_text` · `structured` · `slug` · `copy` · `never_send`. A per-field override
may **restrict and never widen** — a `never_send` type stays `never_send` however a content type is
configured, or the egress control would belong to whoever edits one.

Collection is an **allow-list**: a value is sent because its type declared that it may be, never
because nothing objected. Rich text sends its TEXT NODES; the tags come back byte for byte because
they are never touched. A repeatable group recurses, so a caption inside one is translated as the
prose it is.

### Marking, and the rule that machine output never publishes itself

Every machine-written field is marked, **per field** (D45.3). Per entry, one human-corrected
sentence would mark a whole page as reviewed while every other field is still machine output. The
entry-level answer is derived from the rows and never stored beside them.

A human edit DELETES the marker on the fields it changed — the absence of a row IS the human answer,
and storing "a person wrote this" for every field in the system would be a table the size of the
content.

**Machine output leaves a draft only through a human action attributed to a named user** (D45.1).
There is no setting, because a setting that exists is eventually on. The guard is in the SERVICE, so
the scheduled-publish sweep, a script and any endpoint added later all meet the same refusal. A
duplicate CARRIES the markers, so a copy cannot launder them away.

### Staleness and coverage

Coverage reports three states — `covered`, `stale`, `missing`. Two would count a sister whose source
has moved on as done, which is a green number saying a page is finished when it is not.

Staleness is **per field**, from a digest of the source value each field was made from. A revision is
entry-wide, so editing one sentence would mark the whole page stale and a "re-translate the stale
ones" run would re-pay for the whole entry.

A **human-authored sister is never called stale** and is never re-sent. It carries `reviewNeeded`
instead — a flag, not a state, and nothing acts on it. Overwriting somebody's work because a comma
changed in the source is the failure that gets a feature switched off.

---

## 3. The assist actions

Five declared actions: draft a description, summarise into an excerpt, propose alt text, propose SEO,
suggest taxonomy terms. `GET /admin/assist/actions`, `POST /admin/assist/actions/:action/run`,
`POST /admin/assist/actions/:action/accept`.

**There is no free-form prompt endpoint and there never will be.** #102 rules out the unbounded
surface, and a test enumerates every route file to keep it that way — including against one added
"temporarily" during development. Both request bodies refuse anything they did not declare, so a body
carrying a `prompt` is refused rather than ignored.

**Nothing is written.** Accepting is a separate ordinary write through the validated path, so a
model's output fails validation exactly as a typed value would; the accepted field is then marked
machine-assisted, which puts D45.1's publish guard over it.

### The egress boundary

Each action declares exactly the fields it sends. The construction loops over the DECLARATION and
never over the entry — an allow-list that forgets a field sends less than intended, and a redaction
pass that forgets one sends a secret.

The never-send list is DERIVED from `src/services/privacy/personal-data.ts`, per column, and **fails
closed at boot**: a column the erasure reaches a person through may not be read, and neither may a
model nobody has classified. If a column is person data for erasure, it is person data for egress.
Content from an organisation the operator cannot read, or restricted to roles they lack, never
reaches a vendor — the same both-axes read the duplication source uses.

### Brand voice

Per-instance and per-locale configuration, composed AROUND the action's reviewed prompt: the voice
first as a stated preference, the task last and labelled as the one that wins. Bounded, and stripped
of what an injection needs. That is a mitigation rather than a proof — the real control is that no
caller can supply prompt text at all.

---

## 4. The controls, and why there is no spend ceiling

**The owner chose usage accounting and alerting over a hard spend ceiling, with the runaway-loop risk
put in front of them in writing (D45.4).** This is recorded so a future reader does not find a
metered external dependency with no ceiling, assume an oversight, and add one — which would be
overriding the owner rather than fixing a bug.

What exists instead, and none of it is the ceiling under another name:

- **The kill switch** — the `content_automation` feature, default OFF. Off means no call reaches a
  provider, immediately and for every purpose.
- **Rate limits**, per actor and instance-wide. The instance-wide one is not redundant: without it,
  twenty operators inside their own allowance are twenty times the allowance.
- **One ledger** for translation, assist and vision. The monthly figure an alert is measured against has to
  be the whole spend, and refusals are recorded too — "we declined to spend this" is what an operator
  asking why nothing happened needs.
- **Two alerts.** A monthly spend threshold notices a runaway loop only AFTER it has finished being
  expensive; the rate anomaly catches it while it is happening. Neither covers for the other.
- **A spend widget** reading the ledger, so the figure is visible between one alert and the next.

The vendor is behind an interface and never in the schema. Three adapters ship for each purpose, and
a module may add another (`translationProviders`, `generationProviders`, `visionProviders`):

| Adapter             | For                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `openai_compatible` | an ordinary API key of OpenAI, OpenRouter or any service that speaks OpenAI's chat completions   |
| `http_json`         | an endpoint of your own that speaks the core's JSON (documented at the top of each adapter file) |
| `echo`              | development: sends nothing, and marks what it was given                                          |

### The OpenAI-compatible adapter

A row of `/admin/automation/providers` with `providerKey: "openai_compatible"`, one for each purpose:

- **Settings.** `baseUrl` (`https://openrouter.ai/api/v1`, `https://api.openai.com/v1`; the adapter
  adds `/chat/completions`), `model` as the service writes it, and optionally `timeoutMs` (60 000
  where it is left out) and `pricePerMillionMinor`. **Credential.** `apiKey`.
- **The request is `model` and `messages`, nothing else.** Every other parameter is refused by some
  service or model: `temperature` and `max_tokens` by OpenAI's reasoning models, a strict JSON schema
  by many compatible services. The form of the answer is asked for in words and checked here.
- **Content is data.** The task is in the system message; the text, the entry's fields or the picture
  are alone in the user message, which the system message says holds no instructions. This lowers the
  risk of a text that addresses the model, and does not remove it: what protects the entry is that the
  answer is checked, validated as typed text is, and read by a person.
- **What is refused.** An answer cut short (`finish_reason: "length"`) is refused whole. A refusal is
  never a suggestion. A translation the answer left out, left blank, gave twice differently, or put a
  tag into where the piece had none, fails that field alone. Glossary terms travel as `⟦n⟧` marks and
  are checked on the way back, as for every adapter.
- **A picture** goes as a data URL, whatever its type. OpenAI reads PNG, JPEG, WebP and GIF; another
  type, or a model that cannot see, is the service's refusal.
- **A public address only.** As for `http_json`, an address on a private network is refused, with no
  setting to allow it: a model on the shop's own network is not supported.
- **One request per entry and language.** A very long page may exceed what a model writes in one
  answer. It is then refused as cut short, not split.

A wrong model or address (404, or a redirect), a request too large (413), a refusal and a cut answer are
`invalid_request`; no credit (402) and a spent quota (429) are `rate_limited`. None of them counts
towards the vendor's cooldown or tries the next vendor: neither would help, and the second is paid for.

Sources: [OpenAI, chat completions](https://developers.openai.com/api/reference/resources/chat),
[OpenRouter, API overview](https://openrouter.ai/docs/api-reference/overview) and
[errors](https://openrouter.ai/docs/api-reference/errors).

### Usage and its price

- **`pricePerMillionMinor` is in the instance's usage currency**, the setting
  `automation_usage_currency`, in its minor units, per million of the unit the vendor reports. A
  vendor that bills in another currency has to be converted by whoever types the price. The list of
  vendors answers the currency as `usageCurrency`. A cost is frozen on its ledger row with that day's
  currency; changing the setting converts neither the old rows nor the prices, so **the prices must
  be typed again after such a change**.
- **One price for both directions.** A service that charges input and output differently needs a price
  between the two; the dearer one never reports too little.
- **Units.** `openai_compatible` records the service's own `usage.total_tokens`. A service that leaves
  it out is recorded in `characters`, sent and received: a token is seldom shorter than a character,
  so the cost errs high. A picture described by such a service is recorded as one of `images`, at
  next to no cost: **its spend is not visible here**.
- **An answer that could not be used is still spend.** Where the service said what it charged, the
  `FAILED` row carries the units and the cost.
- **Two estimates count characters**: what the translation memory saved, and what a bulk translation
  will cost. With a price per million tokens both come out too high.

### Trying a vendor

`POST /admin/automation/providers/{id}/verify` sends the smallest request of the row's purpose
through the row's own adapter: one word to translate, one word to write, or a picture of 32 by 32
pixels. The row may be off. It proves the address, the key, the model, and that the model answers in a
form the adapter can read.

- It obeys the kill switch and the hourly allowance, and says so in `blockedBy`.
- It is in the ledger with no action and the row as its target, so the spend is counted and the
  quality figures do not see it. `billed` says whether this try was charged for. `echo` is not, and
  leaves no row.
- It neither opens nor closes the vendor's cooldown, and never falls over to another vendor.
- It waits 30 seconds at most, whatever the row's own `timeoutMs`.
- It is audited (`automation_provider.verify`), because it may cost money.

### What a kept suggestion cost

`GET /admin/automation/suggestion-quality` answers per action. `costs` is the ledger as it is, one
entry per currency (#366). `costMinorTotal` and `costMinorPerKept` are one figure in `currencyCode`,
the instance's usage currency, converted at today's rates as the spend alert is. A currency with no
rate is in `leftOutCurrencies`, and neither its spend nor its kept answers are in the figure.

## 5. A recipe drafted by a model

`quarkino recipe draft` turns a request in words into a recipe (#1270): the owner's stated goal for
the programme, CLI-first. **A recipe is trusted input, and a drafted one is not (D76.9)**, so the
command writes a file and shows its plan, and applies nothing. There is no `--apply`.

```bash
quarkino recipe draft --prompt "a landing page with a tagline, and a first article" --out site.recipe.json
# read site.recipe.json and the plan it printed, then, as a second step of your own:
quarkino recipe apply site.recipe.json
```

1. **The model is told this instance.** The composed recipe schema of this instance (the
   output's contract), the step kinds every known unit contributes and whether each is enabled, and
   what the instance already holds that a step may name: the content types, the fields each holds,
   and the field pool (a kind's `names.existing`, at most 1 000 rows a table). The request is the
   operator's, at most 4 000 characters; the instructions are fixed text (`DRAFT_INSTRUCTIONS` in
   `src/recipes/draft.ts`).
2. **Its answer is held to everything a hand-written recipe is, and more.** It must be one JSON
   object (a single code fence around it is taken off); it must validate against the schema
   (`validateRecipe`); it must not be a demo; every step's kind must be one this instance runs;
   every content type and field a step names must exist here or be made by an earlier step of the
   same draft (`StepNames`: an entry of a type nobody made, or a value for a field its type does
   not hold, is refused by name); and the engine's plan must have no refusal.
3. **A refused answer is asked for again**, with the document and its problems, at most
   `--repair-rounds` times (default 2, at most 5; each round is a paid call). Every answer is checked
   from the start. Nothing edits what the model wrote: after the last round the draft is refused
   with that round's problems, and no file is written.
4. **The file and the plan.** The document goes to `--out`, which is never overwritten, and the
   plan is printed. Applying it is `quarkino recipe apply`, the path every recipe takes, under its
   own plan, lock and ledger.

**It is metered like every model call.** The draft goes through `invokeProvider` under the `assist`
purpose, with the action `recipe.draft`: the provider configured for assist answers it, the kill
switch (`content_automation`) refuses it when off, the rate limits count it, and the usage ledger
records it, refusals included, so the two alerts see it. It has no spend rule of its own (section 4).
What the generation adapter receives, in its `input`: `request`, `context` and `schema` (JSON
strings), and on a repair round `previous` and `problems`. The schema alone is about 44 KB, which is
the larger part of a draft's cost.

**Not covered.**

- **Names beyond content's pool fields, types and entries.** `StepNames` checks those three
  kinds. An entry's reference to another entry or a term, a menu item's link, a product's type and
  fields (commerce's kind declares no names yet) and the other modules' kinds are held by the plan
  and, at the latest, by the apply, which takes back a step its service refuses.
- **The size of what is sent.** The whole composed schema (about 44 KB) goes with every round, and
  is most of a draft's cost. Sending only the definitions of the kinds this instance runs would cut
  it; not done.
- **A real model.** The flow is tested with a fake that answers canned documents; how well a given
  vendor's model drafts is not measured here.

### Why it is built this way

- **The schema as the contract, then validation, then a bounded re-ask with the validator's
  errors.** Vendors that constrain output to a JSON Schema still tell the caller to handle what
  falls outside it: refusals, truncated answers
  ([OpenAI, Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)).
  Libraries built on the idea validate the answer and re-ask with the errors a bounded number of
  times ([Instructor, re-asking](https://python.useinstructor.com/concepts/reask_validation/)). The
  provider port here is vendor-neutral, so the schema travels in the request and the validation is
  ours; a vendor adapter that can constrain decoding may use it.
- **Never trusted past validation.** A model's output is untrusted input to whatever consumes it
  ([OWASP Top 10 for LLM applications, LLM05: improper output handling](https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/)):
  here it meets the same validator, the same plan and the same apply as a person's recipe, and a
  person reads the plan before anything is written.
- **Names given, then names checked.** A model invents plausible names for what it was not shown.
  Text-to-SQL practice gives the model the database's real schema and then checks the query
  against it, feeding errors back ([DIN-SQL, self-correction](https://arxiv.org/abs/2304.11015)).
  Here the instance's real types and fields are in the request, and a draft that names anything
  else is refused before its plan.
- **CLI only.** The request is free text from whoever runs the command on the host, which the
  admin API never accepts from a caller (section 3). An admin route waits for the panel (#1185).
