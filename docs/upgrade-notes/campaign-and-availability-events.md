---
kind: migration
action: none
---

Two new webhook events for a shop front that keeps rendered pages: a campaign's window opening and closing
(`commerce.campaign.started`, `commerce.campaign.ended`), and what a product's units offer
(`commerce.unit.availabilityChanged`). The migration adds two columns to `campaigns`, a small table, and two
triggers on `product_units`; creating them makes writes to stock wait for a moment. Campaigns that are running or
over when it runs count as told. Subscribe to the events you want after the upgrade. The release before runs on the
upgraded database: it fills the small table, at most one row for each unit, and tells nobody.
