-- depends-on: 20270128100003_entries_title_search_index
-- The planner's statistics for the new index's expression, which only ANALYZE
-- gathers: without them it guesses how many rows a title search matches.
ANALYZE "entries";
