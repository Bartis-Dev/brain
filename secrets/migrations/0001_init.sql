-- Who may use which shared secret, and who did. Names and ids only, never a value.
CREATE TABLE links (
  secret_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project TEXT NOT NULL
);

CREATE TABLE grants (
  user_id INTEGER NOT NULL,
  secret_id TEXT NOT NULL REFERENCES links(secret_id),
  granted_by INTEGER NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  suspended INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, secret_id)
);

CREATE TABLE log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  secret_id TEXT NOT NULL,
  name TEXT NOT NULL
);

CREATE INDEX log_by_user ON log (user_id, secret_id);
