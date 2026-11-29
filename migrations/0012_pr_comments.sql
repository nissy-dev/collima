-- The pull request comment collima posted, by GitHub's id for it. A comment is updated only through
-- this id: anyone can post a comment on a pull request, so its text never shows that collima wrote it.
CREATE TABLE pr_comments (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pr_number INTEGER NOT NULL,
  comment_id INTEGER NOT NULL,
  PRIMARY KEY (project_id, pr_number)
);
