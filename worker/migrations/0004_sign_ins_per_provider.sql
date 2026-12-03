-- One pinned identity per mail and provider (issuer), so several sign-in providers can run side by side.
-- Existing rows keep their issuer and sub.

CREATE TABLE sign_ins_new (
  mail TEXT NOT NULL,
  iss TEXT NOT NULL,
  sub TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (mail, iss)
);
INSERT INTO sign_ins_new (mail, iss, sub, at) SELECT mail, iss, sub, at FROM sign_ins;
DROP TABLE sign_ins;
ALTER TABLE sign_ins_new RENAME TO sign_ins;
