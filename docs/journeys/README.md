# User journeys and work flows

What a person does, step by step, and what the system does under each step: every operation of the
API, told inside the journey it belongs to. One folder per big feature, one file per feature. A
feature is told from all its sides together: the visitor, the signed-in customer, the operator.

These are journeys, not user stories and not a reference. What an operation takes and answers, field
by field, is in its scenario document (`docs/endpoints/scenarios/`); which screen it is on is in
[the admin panel's screens](../admin-panel/screens.md). Read this folder to know **what happens
around the call**: what came before, what if it is refused, what else it changes, what may overtake it.

[`manifest.json`](manifest.json) says which folder every operation belongs to, and
`node scripts/check-journeys.mjs` fails when one is told nowhere or in two places.

The journeys that cross folders are in [`00-whole-journeys/`](00-whole-journeys/README.md): one person's
whole job from start to end, what each act sets off ([the matrix](00-whole-journeys/side-effects.md)),
and what expires and overtakes what ([order and time](00-whole-journeys/order-and-time.md)).

## The folders

| Folder                                                               | What it tells                                   | Operations |
| -------------------------------------------------------------------- | ----------------------------------------------- | ---------- |
| [`01-access`](01-access/README.md)                                   | Signing in and account security                 | 56         |
| [`02-people`](02-people/README.md)                                   | People and profiles                             | 61         |
| [`03-governance`](03-governance/README.md)                           | Roles, organisations and the record             | 70         |
| [`04-instance`](04-instance/README.md)                               | The shell, settings, languages and the instance | 84         |
| [`05-content-model`](05-content-model/README.md)                     | Content modelling                               | 61         |
| [`06-editorial`](06-editorial/README.md)                             | Writing and publishing                          | 69         |
| [`07-site`](07-site/README.md)                                       | Media, menus, links and SEO                     | 79         |
| [`08-engagement`](08-engagement/README.md)                           | Community, forms, newsletter and collections    | 57         |
| [`09-catalogue`](09-catalogue/README.md)                             | Catalogue, prices and stock                     | 61         |
| [`10-promotions-tax-shipping`](10-promotions-tax-shipping/README.md) | Promotions, tax and shipping                    | 68         |
| [`11-order-desk`](11-order-desk/README.md)                           | The order desk                                  | 50         |
| [`12-buying`](12-buying/README.md)                                   | Buying, returning and documents                 | 58         |
| [`13-money`](13-money/README.md)                                     | Payments, wallets and memberships               | 73         |
| [`14-messaging`](14-messaging/README.md)                             | Notifications, broadcasts and webhooks          | 66         |
| [`15-data-support`](15-data-support/README.md)                       | Exports, imports, reports and support cases     | 65         |

## Folder

Each folder has a `README.md`: what the big feature is, who takes part, the map of its features (a
Mermaid diagram), the states its records move through, the links to the neighbouring folders, and
the list of its files.

## Feature file

Named for the feature, in kebab case: `roles.md`, `two-factor.md`, `product-option-images.md`. Split
by what a person sets out to do, not by route prefix. About 4 to 10 operations each.

```markdown
# <Feature>

Two or three sentences: what it is for, for whom, and why a product has it.

## Who, and what must be true first

Actors (visitor, customer, operator with which permission, developer, the system), the feature
switch, the settings that change it, the records that must exist.

## The map

A Mermaid flowchart or state diagram of the whole feature: states, decisions and dead ends.

## Journeys

### J1. <What the person sets out to do, as a sentence>

**Where they are.** The screen or page, and what is already on it.

1. What they see and do → `METHOD /path` with the inputs that matter → what comes back and what the
   screen does with it.
2. …

**Result.** What is now true, in the record and on the screen.

**If, and else.** A table: what is different · what the answer is (status and key) · what the person
sees · what they can do next. Every refusal a person can meet, empty states, half-filled forms, lost
network after the call was made, a second click, an expired session or step-up, another language,
right to left, money in another currency where it applies. A refusal with no way out is called a
**dead end**.

**What else changes.** Side effects: audit rows, events, notifications (to whom, on which channel),
queue jobs, cache and search, stock holds, money, other screens that now show something else, what
is told to third parties.

**Order and time.** What may happen before or after, or at the same moment: two people on one
record, a retry, an import or a scheduled job in between, a webhook before its page. Who wins, and
what the loser sees. What expires, and when. What is idempotent.

**Can it be taken back.** Undo, restore, or not at all; what stays behind.

### J2. …

## Seen as a product

What works well, what a person will trip on, what is missing, what to decide before a screen is
built: numbered, each concrete enough to become an issue. Mark which are checked in the code.

## Operations told here

| Operation           | Journey | Scenario document                                      |
| ------------------- | ------- | ------------------------------------------------------ |
| `POST /admin/roles` | J2      | [scenario](../../endpoints/scenarios/admin-roles/….md) |
```

## What was found on the way

[`FINDINGS.md`](FINDINGS.md) gathers the **Found** items of every folder, ranked, with the serious ones
opened a second time in the code. CONFIRMED there means read twice and not run: a finding is reproduced
by a failing test before it is fixed. The fix turns the journey's **Found (F-nnn)** line into **Fixed
(F-nnn)**, with what the code does now, and corrects the steps that told the old behaviour; the register's
row stays as the first reading. A finding still open is told as **Found (F-nnn)**: this folder still
describes open weaknesses, and is not for publishing outside the team.

## Rules

- Every operation of the folder's list is told in a journey, and is in exactly one "Operations told
  here" table. Another folder's operation may be named in a step, and is then linked, not retold.
- A claim about behaviour is read in the code (route, schema, service, worker) and not guessed from
  a name. What was not checked is marked _unverified_.
- A contradiction between the code and a document, or a likely bug, goes to "Seen as a product" with
  **Found:** and the file and line. Nothing is fixed from here.
- The path is written as `docs/endpoints/openapi.json` spells it, trailing slash included.
- Plain, concrete English. No names of real products, clients or people.
