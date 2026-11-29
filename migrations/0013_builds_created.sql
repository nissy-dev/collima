-- MAX_SNAPSHOTS_PER_DAY counts the snapshots of the builds created today each time a build is planned.
CREATE INDEX builds_created ON builds (created_at);
