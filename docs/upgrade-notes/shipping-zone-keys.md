---
kind: migration
action: none
---

One migration, `20270125090000_commerce__shipping_zone_key`, adds `shipping_zones.key`, unique. Every
stored zone gets a key written from its name: "European Union" becomes `european_union`. A second zone of
the same name, and a name with no latin letter or digit, take the zone's id after it. It rewrites the table
once and builds one unique index, on a table of a few rows; the column has a default in the database, so
the version before it can still make a zone while the new one rolls out.

A zone made from now on may be given a `key` (`POST /admin/shipping/zones`); left out, it is written from
the name. A key is not changed afterwards.
