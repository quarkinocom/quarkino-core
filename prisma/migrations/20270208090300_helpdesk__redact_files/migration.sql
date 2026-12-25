-- depends-on: 20270208090200_helpdesk__bans
-- D-011 §4.5: a redaction unlinks the message's files. Until now it left them
-- filed under the redacted message, listed and openable; a redaction now takes
-- them in its own transaction. This removes what an earlier redaction left: the
-- attachment rows of every redacted message. No reader opens such a file again
-- (the helpdesk's door finds no message carrying it). The asset itself stays
-- until its conversation's purge, which takes it by the conversation it was
-- uploaded for, unless another message still holds it. Nothing is rewritten.
DELETE FROM "attachments"
 WHERE "owner_type" = 'helpdesk_message'
   AND "owner_id" IN (SELECT "id" FROM "helpdesk_messages" WHERE "redacted_at" IS NOT NULL);
