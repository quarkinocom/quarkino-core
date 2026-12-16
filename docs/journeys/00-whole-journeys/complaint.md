# A complaint: from the telephone to the answer

"I paid, and your site says I did not, and nobody answers." An operator looks with the person's eyes, writes
down what they promise, somebody else does it, and the person hears. The tools for it are in six folders.

## Who, and what must be true first

- **The person**, with an account or without. **First line**: may find people and open a support visit (a
  fresh step-up). **Officer**: cases. **Supervisor**: audit and visits. **Desk or reviewer**: whoever can mend it.
- A content type that takes cases, for "complaint" (the case is born from an entry). Without one, a
  [form](../08-engagement/building-forms.md) and its [inbox](../08-engagement/submissions-inbox.md) are what there is.

## The walk in one picture

```mermaid
sequenceDiagram
  participant P as Person
  participant F as First line
  participant A as API
  participant O as Officer
  participant X as Desk
  participant I as Inbox
  P-->>F: telephones
  F->>A: "GET /admin/users/?q="
  F->>A: "GET /admin/notifications/deliveries/, orders, payments"
  F->>A: "POST /admin/users/{id}/impersonate/readonly"
  A->>I: "account.support_access, if set"
  F->>A: "POST /auth/impersonate/stop"
  P->>A: "POST /me/cases/, /submit"
  A->>O: case.submitted.ops
  O->>A: "POST /admin/cases/{id}/assign"
  O->>A: "POST /admin/remarks/{targetType}/{targetId} (mentions the desk)"
  A->>X: remark.mention
  X->>A: mends it
  O->>A: "PATCH /admin/cases/{id}/status"
  A->>I: "case.status_changed (without the note)"
  P->>A: "GET /me/cases/{id} (reads the note)"
```

## The walk

1. **Find them.** By address, telephone, order number or tracking code
   ([find a person](../02-people/find-and-open-a-person.md), [global search](../04-instance/panel-shell.md) J3).
   Make sure it is they: there is no "verify the caller" in the panel.
2. **Look from outside first.** Sign-ins and devices
   ([sessions and activity](../02-people/sessions-and-activity.md)), messages sent
   ([delivery log](../14-messaging/delivery-log-and-tracking.md) J1), the order
   ([working an order](../11-order-desk/working-an-order.md)), the payment by its code
   ([payment review](../13-money/payment-review.md) J3), the wallet's entry
   ([wallet desk](../13-money/wallet-desk.md) J1). Most complaints end here.
3. **Look with their eyes.** `POST /admin/users/{id}/impersonate/readonly`: ten minutes, audited, and the person
   may be told ([support visits](../02-people/support-visits.md) J1). "Act as" (J2) for what they cannot do
   themselves: the act stands as theirs, with the operator beside it.
4. **Back**: `POST /auth/impersonate/stop` ([sessions](../01-access/sessions.md) J6).
5. **Write it down.** A case is the person's own: they open it (`POST /me/cases/`, then submit,
   [own cases](../15-data-support/own-cases.md) J1). **An officer cannot open one for them**; in an "act as"
   visit the first line can do it in their name. Without an account: a form, or a telephone note as a
   [remark](../03-governance/remarks.md) on the order.
6. **Take it.** `POST /admin/cases/{id}/assign` ([case desk](../15-data-support/case-desk.md) J1). Papers by a
   link of two minutes ([case documents](../15-data-support/case-documents.md)).
7. **Ask the one who can mend.** A remark with a mention on the case or the order → `remark.mention`, in the inbox and by mail. **Acting in an organisation other than the root, nobody can be called** ([remarks](../03-governance/remarks.md), Found 2).
   [Labels](../03-governance/labels.md) for "waiting for the bank".
8. **Mend.** [Refund](return-and-refund.md), [confirm](paid-by-transfer.md), credit, resend by a new request of
   the person, correct an address.
9. **Answer.** `PATCH /admin/cases/{id}/status` with a `note`. The mail says the new status, **not the note**;
   the person must open the case to read it.
10. **They answer back**: edit and submit again (own cases J2). **No notice goes to the officer**: the key of
    the first submission swallows the second.
11. **Close**, label the cause, and once a month let the supervisor read the visits
    (`GET /admin/support-visits/`, J3) and the causes ([monthly care](monthly-care.md)).

## Decision points

- **Look or act?** Look. Acting makes the operator a party; it is for the person on the telephone.
- **Refund, credit or explanation?** Credit needs no gateway, its reason is read by the customer.
- **Case, form or remark?** Case: has a state and the person sees it. Form: one answer by mail. Remark: they
  see nothing.
- **Is it a right?** "Delete me" and "what do you have about me" are [another walk](data-copy-and-erasure.md).

## Where it breaks off, and how it is picked up

| Where                                 | What is left                                                                                    | How to go on                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| The visit ended by its ten minutes    | The operator's own session, after a refresh                                                     | Begin another, step-up again                                           |
| The browser was closed during a visit | The visit's cookie ends by itself; the refresh then signs the storefront in as the **operator** | [Sessions](../01-access/sessions.md) J6                                |
| The person has no account             | No case                                                                                         | Form or remark; `POST /cases/track` reads an existing case by its code |
| Officer on holiday                    | The case is theirs, and anybody may move it                                                     | Assign; there is no filter for "unassigned"                            |
| Two officers                          | Both moves, both mails                                                                          | Read the timeline                                                      |
| The status goes back and forth        | The mail for the same status does not go twice                                                  | Telephone                                                              |
| The person was erased                 | The case stays, nameless                                                                        | Close it                                                               |

## What others see at the same moment

- **The person**, during a visit: perhaps a mail, and their own page as before. Both may write the same record.
- **Operations**: `case.submitted.ops`. **Colleagues**: remarks and labels on the record.
- **Auditor**: `impersonation.start` and stop, each act with the impersonator, `case.assigned`,
  `case.status_changed`, `case_document.*`. Reads during a look are counted and kept 90 days.

## Hand-overs

Person → first line (telephone; nothing is written unless somebody writes it); first line → officer (the case, or
a remark); officer → desk (a mention); desk → officer (a remark; no message unless it mentions); officer →
person (status mail + a note to be fetched).

## Seen as a product

1. **The chain drops the ball in two known places**: the note is not in the mail, and the second submission is
   silent. Both sides then wait for each other.
2. The first contact is outside the system: an officer cannot make a case; a remark can stand on an order, an entry, a person or a case, and an anonymous caller leaves nothing.
3. The officer's badge counts by state and not by "mine" (_unverified_ for the widget).
