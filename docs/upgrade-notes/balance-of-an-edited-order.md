---
kind: module
action: none
---

The customer can pay online the balance of an order that was paid and then edited until it owes. Such an order has
two payments at the gateway, and the release before knows only the one the order names. After going back to it, a
refund or a cancel of an order whose balance was paid online asks the first payment for the whole amount, which the
gateway refuses: refund each payment at the gateway instead. A balance that is still open and is paid after going back becomes
the one payment that release knows, and the first must then be refunded at the gateway: cancel open ones there first. No other order is affected, and nothing in the database
has to change.
