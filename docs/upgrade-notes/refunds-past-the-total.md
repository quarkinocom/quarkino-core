---
kind: migration
action: none
---

`20270217090000_commerce__refund_past_total` adds `past_total_minor` to `order_refund_attempts`, 0 on every row:
the part of a refund that gave back an overpayment left by an edit of the order. A constant default, so no table is
rewritten. The release before ignores the column, and its reports then count such a refund whole.
