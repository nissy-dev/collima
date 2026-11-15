CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo TEXT,
  default_branch TEXT NOT NULL DEFAULT 'main',
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- Content-addressed Storybook files already present in R2, so the CLI only uploads what is missing.
CREATE TABLE files (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (project_id, hash)
);

CREATE TABLE builds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  branch TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  commit_message TEXT,
  pr_number INTEGER,
  base_branch TEXT NOT NULL,
  baseline_build_id TEXT,
  -- uploading | capturing | comparing | passed | pending | accepted | rejected | failed
  status TEXT NOT NULL,
  viewports TEXT NOT NULL,
  origin TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (project_id, number)
);

CREATE INDEX builds_project_branch ON builds (project_id, branch, created_at);

CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  build_id TEXT NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  story_id TEXT NOT NULL,
  title TEXT NOT NULL,
  name TEXT NOT NULL,
  viewport INTEGER NOT NULL,
  -- queued | captured | unchanged | changed | new | removed | error
  status TEXT NOT NULL,
  image_hash TEXT,
  width INTEGER,
  height INTEGER,
  baseline_hash TEXT,
  diff_hash TEXT,
  diff_pixels INTEGER,
  -- NULL | accepted | rejected
  review TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  error TEXT,
  UNIQUE (build_id, story_id, viewport)
);

CREATE INDEX snapshots_build_status ON snapshots (build_id, status);
