-- 0003_repo_link_author.sql - WHO MADE EACH `/repo use` LINK, for links made before it was stored.
--
-- WHY IT MATTERS NOW. Builds may be started only from a server the operator allowed, and one way
-- to allow a server is for the application owner to link it with `/repo use`. A link made by
-- anybody else does not count, because a server manager can grant themselves `repos.manage`. So
-- the link has to say who made it, and rows written before this release say only `{"key": ...}`.
--
-- THE EVIDENCE IS THE AUDIT LOG: every changed link was recorded as `repos.use` with its actor and
-- the key it moved to. The LATEST such row for the guild is the one that wrote the current link,
-- and it is used only when it names the key the link still has. Anything else - no audit row, a
-- different key, a value that is not JSON - is left without an author, which reads as "not the
-- operator" and refuses. Nothing here decides who the operator is; that is DISCORD_OWNER_ID, read
-- when the question is asked.
--
-- WHY `CASE` AND NOT `AND`: SQLite does not promise to evaluate AND left to right, and a JSON
-- function over a hand-edited row that is not JSON would fail the migration and stop the boot.
--
-- NEVER EDIT THIS FILE once it has shipped: its sha256 is in `core_migrations`.

UPDATE core_settings
SET value_json = json_set(value_json, '$.linkedBy', (
  SELECT a.actor_id FROM core_audit a
  WHERE a.module_id = 'repos' AND a.action = 'repos.use' AND a.guild_id = core_settings.guild_id
  ORDER BY a.id DESC LIMIT 1
))
WHERE key = 'repo.target'
  AND CASE WHEN json_valid(value_json) THEN json_extract(value_json, '$.key') END = (
    SELECT CASE WHEN json_valid(a.detail_json) THEN json_extract(a.detail_json, '$.to') END FROM core_audit a
    WHERE a.module_id = 'repos' AND a.action = 'repos.use' AND a.guild_id = core_settings.guild_id
    ORDER BY a.id DESC LIMIT 1
  );
