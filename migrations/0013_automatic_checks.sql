-- phase: expand
ALTER TABLE wiki_page_reviews ADD COLUMN IF NOT EXISTS automatic_check jsonb;
ALTER TABLE wiki_ai_editor_retries ADD COLUMN IF NOT EXISTS repairs integer NOT NULL DEFAULT 0;
ALTER TABLE wiki_ai_editor_retries ADD COLUMN IF NOT EXISTS expires_at bigint;
