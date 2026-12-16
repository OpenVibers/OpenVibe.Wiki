-- phase: migrate
-- A wiki's description never carries a writer's source numbers (12-16, Codex's UI note #1285: Kim Possible's ended
-- "… 87 episodes) [1, 4, 5]."; a description lists no sources, so the numbers pointed nowhere). Vibe's research run
-- now strips them as it does from page text (server/wiki/vibe.js stripMarkers); this cleans the one stored before.
-- Data only, idempotent: a description without "[n]" / "[n, m]" markers is untouched.
UPDATE wiki_spaces
   SET description = regexp_replace(
           regexp_replace(description, '\s?\[[0-9]{1,2}(\s*[,–-]\s*[0-9]{1,2})*\](?![(:])', '', 'g'),
           '[ \t]+([.,;:!?])', '\1', 'g')
 WHERE description ~ '\[[0-9]{1,2}(\s*[,–-]\s*[0-9]{1,2})*\]';
