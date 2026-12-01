-- Spike schema: API keys (hashed) and notes. The full brain schema follows in later migrations.
CREATE TABLE api_keys (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  key_sha256  TEXT NOT NULL UNIQUE,   -- hex sha256 of the bearer key; the key itself is never stored
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at  TEXT
);

CREATE TABLE notes (
  key         TEXT PRIMARY KEY,
  body        TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO notes (key, body) VALUES ('welcome', 'brain spike is alive. If you can read this through the connector, auth and D1 work.');
