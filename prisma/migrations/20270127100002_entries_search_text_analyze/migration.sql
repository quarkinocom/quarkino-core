-- depends-on: 20270127100001_entries_search_text_index
-- The planner's statistics for the new index's expression, which only ANALYZE
-- gathers: without them it guesses how many rows a search matches.
ANALYZE "entries";
