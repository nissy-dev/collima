-- Values the deployment generates for itself, such as the key that signs sessions.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Tokens for MCP clients. Created by a signed-in user and acting in that user's name.
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  -- 1 when the token may accept and reject changes, 0 when it can only read.
  can_review INTEGER NOT NULL DEFAULT 0,
  owner_sub TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
