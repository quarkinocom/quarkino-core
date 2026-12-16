---
kind: module
action: none
---

An order now records what it was taxed as. Until this release every order's tax snapshot was the
goods', whatever it sold: an order of downloads read as a physical supply, and the tax and sales
reports could show no other supply kind.

- An order that ships nothing records the supply its lines were taxed as (`DIGITAL`, `SERVICE`),
  with the evidence that placed it.
- An order that mixes supplies (a bag and a download) keeps the goods' snapshot as its own and lists
  every supply beside it, each with its own place, treatment, net, tax and total.
- The tax report puts each supply of a mixed order in its own jurisdiction and bucket, and the sales
  report under its own supply kind. An order is still counted once in each row it has a part in. A
  later refund is shared between the supplies by what each was worth, and a credit note's tax by the
  tax each carried.
- An invoice for a mixed order lists each jurisdiction it was taxed in.

**Orders placed before this release are not rewritten.** Their snapshot stays the goods', so in the
reports they stay where they were: a period that is already filed does not move.
