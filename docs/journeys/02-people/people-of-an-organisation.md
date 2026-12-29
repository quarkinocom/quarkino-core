# The people of an organisation

An instance may hold several organisations, and a person has one account in it. This is how the operators
of one organisation find the people who dealt with **them**: who each is, how and since when they are
related, and where to write to them. The accounts themselves are
[another page](find-and-open-a-person.md), of the instance's own operators.
The rule and its reasons: [D-013](../../decisions/D-013-whose-people-an-operator-sees.md).

## Who, and what must be true first

- `users.list` for the list, `users.view` for one person, held in the acting organisation.
  `users:manage` and `users:read` both give the two.
- No feature switch. A module that is off adds no relations.
- **A person is here because of what they did**, signed in as themselves: placed or paid an order, kept a
  piece in their basket, asked to be told when one is back, sent a form, opened a case, wrote a review or a comment, wrote to the helpdesk,
  accepted an invitation. And because an operator here entered them as a new account.
- **What an operator does ties nobody**: a draft, a desk order nobody paid online, a payment recorded by
  hand, a ticket opened for somebody, a membership granted, one that is suspended or past its date, an invitation not accepted.

## The map

```mermaid
flowchart TD
  M["The menu: GET /admin/navigation"] -->|"people.users"| U["The accounts: /admin/users"]
  M -->|"people.people"| L["GET /admin/people/"]
  L -->|"a row"| D["GET /admin/people/{id}"]
  L -->|"an address nobody here holds"| Z["Empty, as for one nobody has"]
  D -->|"did nothing here, or never existed"| N["404 user.not_found"]
  L -->|"a filter worth keeping"| V["POST /admin/saved-views/, resource people"]
  L -->|"as a file"| X["POST /admin/exports/, people.of_organization"]
  D --> O["Their orders, forms, tickets, notes: this organisation's"]
```

## Journeys

### J1. An operator of one organisation finds a customer

**Where they are.** `people.people` in the panel, "People": a table and a search box.

1. The page opens → `GET /admin/people/` → who dealt with the organisation, the latest first, with a total.
   A row has the first and last name, the email and the phone **this organisation's records hold** (the newest,
   from an order, a form, a ticket, or what was typed when they were entered), when they first and last did
   something here, and `relations`: a list of keys (`commerce.orders`, `helpdesk.messages`), each with its first
   and last time. For an operator who may read orders it has how many there are (`summaries`).
2. They type → `?q=`. It is looked for in the name, and in the emails and phones of this organisation's records.
3. They sort by `name` or `lastRelationAt`, either way, and page with `page` and `pageSize` (at most 100).

**Result.** The customer is on the screen, or it is known that nobody here answers to what was typed.

**If, and else.**

| What is different                                         | The answer                               | What the person sees                     | What next                                                                                 |
| --------------------------------------------------------- | ---------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| The person gave the shop no address                       | 200, `email: null`                       | A name and no way to write               | Look at their order or ticket                                                             |
| The address is on the account and in no record here       | 200, empty, as for an address nobody has | Nothing                                  | Nothing. Saying more would say who has an account                                         |
| The person has no name                                    | 200, both names null                     | An empty name                            | Show the email held here, else "No name"                                                  |
| They bought as a guest and signed in from another browser | 200, absent                              | Nothing, though the order is in the list | They appear when they do something signed in; from the same browser they are here at once |
| A filter of the accounts' list, such as `status`          | 400 with the field                       | The filter's own message                 | There is none here: the account is not the shop's                                         |
| The operator speaks for the instance                      | 200, the acting organisation's people    | The same rows, not more                  | The accounts are at `people.users`                                                        |

**What else changes.** Nothing. Reading the list is not audited.

**Order and time.** Read from the records each time: an order placed a second ago is counted. A person leaves the
list when the last record that ties them is purged.

**Can it be taken back.** Nothing to take back.

### J2. An operator opens one of their people

**Where they are.** A row of the list, a hit of the global search, the customer of an order, a form or a ticket.

1. → `GET /admin/people/{id}` → what the list says of them, with each module's full figures in `summaries`: how many
   orders here, when the last was paid and what was spent, a row per currency.
2. The panel links the organisation's own lists for the rest: orders, submissions, tickets, and the
   [notes](../03-governance/remarks.md) on the person, of which an organisation reads its own.

**Result.** What this organisation knows of the person, and nothing of the account behind them.

**If, and else.**

| What is different                                      | The answer                                   | What the person sees       | What next                                                          |
| ------------------------------------------------------ | -------------------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| They did nothing here, or never existed, or are erased | 404 `user.not_found`, the same for all three | "Not one of your people"   | Deliberate                                                         |
| The panel opened `/admin/users/{id}` instead           | 403 `user.instance_only`                     | A page that ends in a wall | A panel's mistake: lead there only with `people.users` in the menu |
| They ask for a new address, a merge or an erasure      | No operation here                            | No such button             | The person does it, or an operator of the instance                 |

**What else changes.** Nothing is written and nothing is audited.

**Order and time.** As the list.

**Can it be taken back.** Nothing to take back.

### J3. An operator takes the organisation's people out, or keeps a search of them

**Where they are.** The list, with a search in it or without one.

1. They keep the search → `POST /admin/saved-views/` with `resource: "people"` and `query: {filters: {q}, sort}` → 201. It is
   in the menu of views next time ([saved views](../03-governance/saved-views.md)).
2. They ask for a file → `POST /admin/exports/` with `definitionKey: "people.of_organization"`, and `filters: {q}` or the
   view's `savedViewId` → 202, and the file comes as every other does ([exporting a list](../15-data-support/exporting-a-list.md)).
   A row says how each is related and since when, first and last, and how many orders they have here.

**Result.** The people of the page, all of them, as a file. It is read from the same records, so it holds no address the page
does not show: two organisations that share a customer each take out the address they were given.

**If, and else.**

| What is different                                 | The answer                        | What the person sees        | What next                               |
| ------------------------------------------------- | --------------------------------- | --------------------------- | --------------------------------------- |
| They may not take personal data out               | 202, without name, email or phone | A file of dates and figures | An owner grants `users.personal.export` |
| They ask for one of those columns all the same    | 403                               | The refusal's message       | The same                                |
| They may, and give no reason                      | 400 `transfer.reason_required`    | A field for the reason      | They write one                          |
| They may not read orders                          | 202, without the column of orders | A file without it           | Nothing                                 |
| They do not hold `users.export`                   | 404 `transfer.unknown_definition` | The exporter is not offered | Nothing                                 |
| A view with a filter of the accounts, as `status` | 422 at `query.filters.status`     | The filter's own message    | There is none here                      |

**What else changes.** The export is a job, audited with who asked and why.

**Order and time.** The rows are read page by page while the job runs; somebody who becomes a customer meanwhile may be in it or not.

**Can it be taken back.** The file goes after seven days; a copy somebody downloaded does not.

## Seen as a product

1. An organisation cannot bring its people in from a file yet (quarkinocom/quarkino-core#296).
2. Nor can it write to them together: broadcasts and newsletter subscribers are the instance's.
3. Nothing tells the operator that a guest's order belongs to somebody who signed in elsewhere since. The order is seen, the
   person is not.

## Operations told here

| Operation                | Journey | Scenario document                                                         |
| ------------------------ | ------- | ------------------------------------------------------------------------- |
| `GET /admin/people/`     | J1      | [scenario](../../endpoints/scenarios/admin-people/GET_admin_people.md)    |
| `GET /admin/people/{id}` | J2      | [scenario](../../endpoints/scenarios/admin-people/GET_admin_people_id.md) |
