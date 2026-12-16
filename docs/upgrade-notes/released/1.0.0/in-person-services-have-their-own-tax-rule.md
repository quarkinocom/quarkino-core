---
kind: module
action: none
---

A line kind may name a fourth place-of-supply rule, `SERVICE_IN_PERSON`: a service the customer
receives in person (an appointment, a class, admission to an event). It is taxed where the supplier
is established for a consumer (Directive 2006/112/EC Art. 45), where the customer is established for
a business whose VAT id is confirmed (Art. 44, and so reverse-charged across a border), and where it
is performed when the caller says where that is (Art. 53 and 54).

Nothing an instance sells today changes: goods, downloads and memberships keep their rules, and
`SERVICE` stays the rule for a service supplied at a distance, taxed where the customer is.

For a module author: declare `supply: "SERVICE_IN_PERSON"` on a kind sold in person. Until now such
a kind had only `SERVICE` to name, and was taxed at the customer's country. An order does not yet
carry where each line is performed, so a kind sold in one member state and performed in another is
taxed by the general rule (Art. 44 and 45); the tax preview answers for a place with `performedIn`.

Which rule your services fall under, and whether you must register where they are performed, is
your accountant's reading; the core applies the rule the kind names.
