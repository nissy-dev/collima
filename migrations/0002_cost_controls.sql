-- Hash of the uploaded Storybook plus viewports: identical builds reuse snapshots instead of
-- paying for a second capture.
ALTER TABLE builds ADD COLUMN content_hash TEXT;
ALTER TABLE builds ADD COLUMN reused_from TEXT;
-- Browser time this build consumed, for the daily budget and for visibility.
ALTER TABLE builds ADD COLUMN browser_ms INTEGER NOT NULL DEFAULT 0;
CREATE INDEX builds_content ON builds (project_id, content_hash);

-- Browser time per UTC day (YYYY-MM-DD).
CREATE TABLE usage (
  day TEXT PRIMARY KEY,
  browser_ms INTEGER NOT NULL DEFAULT 0
);

-- When a Storybook file was last part of a build; files unused for the retention period are deleted.
ALTER TABLE files ADD COLUMN last_used_at INTEGER NOT NULL DEFAULT 0;
UPDATE files SET last_used_at = unixepoch() * 1000;

-- Retention has to ask "is this image still referenced by another build?" quickly.
CREATE INDEX snapshots_image ON snapshots (image_hash);
CREATE INDEX snapshots_baseline ON snapshots (baseline_hash);
CREATE INDEX snapshots_diff ON snapshots (diff_hash);
