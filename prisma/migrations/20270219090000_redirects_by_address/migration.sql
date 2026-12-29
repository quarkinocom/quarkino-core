-- #304: a redirect rule for a whole path pattern of a content type or a vocabulary. `address` joins
-- the two kinds a rule may have. A release before this one skips a rule of a kind it does not know.
ALTER TABLE "redirects" DROP CONSTRAINT "redirects_match_kind_check";
-- lock-ok: one row per redirect rule, written by hand or on a rename; the check reads one short text column, and it only widens.
ALTER TABLE "redirects" ADD CONSTRAINT "redirects_match_kind_check"
    CHECK ("match_kind" = ANY (ARRAY['exact'::text, 'pattern'::text, 'address'::text]));
