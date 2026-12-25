---
kind: migration
action: none
---

One migration, `20270208090300_helpdesk__redact_files`, deletes the attachment rows of every
helpdesk message already redacted. A redaction now takes the message's files with it (D-011 §4.5);
an earlier one left them listed and openable. From the upgrade, no requester, visitor, guest or
operator opens such a file. Its stored bytes go when its conversation is purged by retention, unless
another message still holds the same asset. No row is rewritten; the helpdesk served nothing before
this release, so on most instances there is nothing to delete.
