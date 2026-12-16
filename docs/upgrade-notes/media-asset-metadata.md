---
kind: migration
action: none
---

`20261201112312_media_asset_metadata` adds four columns to `assets`: `alt_text`, `title` and
`caption` (each a map of locale to text, default `{}`) and `folder` (nullable text). A constant
default and a nullable column rewrite no row, so nothing is asked of an instance that upgrades.

An asset answers `altText`, `title` and `caption` as maps and `folder` as text or null; none of
them was there before. `PUT /admin/media/{id}/metadata` writes them and `GET /admin/media` filters
by `q`, `folder` and `mimeFamily`.
