-- phase: expand
-- OpenVibe.AI answers a key it has seen with that same run until it prunes it (AI_RUN_RETENTION_DAYS, 30), a failed
-- one too. A review run that ended failed for a reason not the page's (OpenVibe.AI restarted under it, no provider
-- answered, a quota) has spent its key, but it is no try of the page's: `spent` counts those keys, so the next try is
-- asked under a new one (r{failures + spent}) without counting towards "could not finish". 0 for every row before
-- this one; the release before this one neither reads nor writes it.
ALTER TABLE wiki_ai_editor_retries ADD COLUMN IF NOT EXISTS spent integer NOT NULL DEFAULT 0;
