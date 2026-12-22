-- phase: expand
-- A claim expires if a worker exits before recording a verdict. Keep the last claim
-- after completion so a queued copy from a previous sweep cannot claim it again.
CREATE TABLE IF NOT EXISTS wiki_ai_editor_retries (
    page_id text COLLATE "C" NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
    revision integer NOT NULL,
    failures integer NOT NULL DEFAULT 0,
    not_before bigint NOT NULL,
    claim_id text NOT NULL,
    PRIMARY KEY (page_id, revision)
);
