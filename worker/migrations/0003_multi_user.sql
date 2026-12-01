-- Several people per brain: rights per project, authorship, per-project keys, files.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  tokens_after INTEGER NOT NULL DEFAULT 0, -- ms; sign-ins before this are void
  removed_at TEXT
);

-- The one owner. The owner's mails come from OWNER_EMAILS, not from user_mails.
INSERT INTO users (id, name, role) VALUES (1, 'owner', 'owner');

CREATE TABLE user_mails (
  mail TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id)
);

-- Identity pinned at the first sign-in of a mail. Also holds the owner's mails.
CREATE TABLE sign_ins (
  mail TEXT PRIMARY KEY,
  iss TEXT NOT NULL,
  sub TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE user_projects (
  user_id INTEGER NOT NULL REFERENCES users(id),
  project TEXT NOT NULL REFERENCES projects(slug),
  access TEXT NOT NULL CHECK (access IN ('read','write')),
  PRIMARY KEY (user_id, project)
);

-- Who changed people, rights, grants, keys and rules. Never a secret value.
CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);

CREATE TABLE pending_changes (
  code_sha256 TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  change_json TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE web_sessions (
  token_sha256 TEXT PRIMARY KEY,
  mail TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Entries the owner removed for good. Exports and restores leave them out.
CREATE TABLE purges (
  entity TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (entity, entity_key)
);

CREATE TABLE file_links (
  token_sha256 TEXT PRIMARY KEY,
  file_id INTEGER NOT NULL,
  mail TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('get','put')),
  expires_at TEXT NOT NULL
);

CREATE TABLE files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT REFERENCES projects(slug),
  name TEXT NOT NULL,
  size INTEGER,
  type TEXT NOT NULL DEFAULT 'application/octet-stream',
  r2_key TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  backed_up INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  deleted_by INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER,
  updated_by INTEGER
);

-- A key has exactly one purpose; today's write and admin keys become knowledge keys.
CREATE TABLE api_keys_new (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  key_sha256 TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('knowledge','rules-read','export')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  last_used_at TEXT
);

INSERT INTO api_keys_new SELECT id, name, key_sha256, 'knowledge', created_at, revoked_at, last_used_at FROM api_keys;

DROP TABLE api_keys;

ALTER TABLE api_keys_new RENAME TO api_keys;

DROP TRIGGER projects_update_history;

DROP TRIGGER projects_delete_history;

DROP TRIGGER roadmap_items_update_history;

DROP TRIGGER roadmap_items_delete_history;

DROP TRIGGER todos_update_history;

DROP TRIGGER todos_delete_history;

DROP TRIGGER notes_update_history;

DROP TRIGGER notes_delete_history;

DROP TRIGGER rules_update_history;

DROP TRIGGER rules_delete_history;

DROP TRIGGER hooks_update_history;

DROP TRIGGER hooks_delete_history;

DROP TRIGGER secret_index_update_history;

DROP TRIGGER secret_index_delete_history;

DROP TRIGGER work_state_update_history;

DROP TRIGGER work_state_delete_history;

CREATE TABLE notes_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT REFERENCES projects(slug),
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  deleted_by INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO notes_new (project, key, title, body, tags, version, created_at, updated_at)
  SELECT project, key, title, body, tags, version, created_at, updated_at FROM notes;

UPDATE history SET entity_key = (SELECT id FROM notes_new n WHERE n.key = history.entity_key)
  WHERE entity = 'notes' AND EXISTS (SELECT 1 FROM notes_new n WHERE n.key = history.entity_key);

DROP TABLE notes;

ALTER TABLE notes_new RENAME TO notes;

CREATE UNIQUE INDEX notes_by_key ON notes (ifnull(project, ''), key) WHERE deleted_at IS NULL;

ALTER TABLE history ADD COLUMN project TEXT;

ALTER TABLE history ADD COLUMN changed_by INTEGER;

ALTER TABLE projects ADD COLUMN remotes TEXT NOT NULL DEFAULT '';

ALTER TABLE rules ADD COLUMN sig TEXT NOT NULL DEFAULT '';

ALTER TABLE roadmap_items ADD COLUMN deleted_at TEXT;

ALTER TABLE roadmap_items ADD COLUMN deleted_by INTEGER;

ALTER TABLE todos ADD COLUMN deleted_at TEXT;

ALTER TABLE todos ADD COLUMN deleted_by INTEGER;

ALTER TABLE projects ADD COLUMN created_by INTEGER;

ALTER TABLE projects ADD COLUMN updated_by INTEGER;

UPDATE projects SET created_by = 1, updated_by = 1;

ALTER TABLE roadmap_items ADD COLUMN created_by INTEGER;

ALTER TABLE roadmap_items ADD COLUMN updated_by INTEGER;

UPDATE roadmap_items SET created_by = 1, updated_by = 1;

ALTER TABLE todos ADD COLUMN created_by INTEGER;

ALTER TABLE todos ADD COLUMN updated_by INTEGER;

UPDATE todos SET created_by = 1, updated_by = 1;

ALTER TABLE notes ADD COLUMN created_by INTEGER;

ALTER TABLE notes ADD COLUMN updated_by INTEGER;

UPDATE notes SET created_by = 1, updated_by = 1;

ALTER TABLE rules ADD COLUMN created_by INTEGER;

ALTER TABLE rules ADD COLUMN updated_by INTEGER;

UPDATE rules SET created_by = 1, updated_by = 1;

ALTER TABLE hooks ADD COLUMN created_by INTEGER;

ALTER TABLE hooks ADD COLUMN updated_by INTEGER;

UPDATE hooks SET created_by = 1, updated_by = 1;

ALTER TABLE secret_index ADD COLUMN created_by INTEGER;

ALTER TABLE secret_index ADD COLUMN updated_by INTEGER;

UPDATE secret_index SET created_by = 1, updated_by = 1;

ALTER TABLE work_state ADD COLUMN created_by INTEGER;

ALTER TABLE work_state ADD COLUMN updated_by INTEGER;

UPDATE work_state SET created_by = 1, updated_by = 1;

CREATE TRIGGER projects_update_history AFTER UPDATE ON projects BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('projects', OLD.slug, OLD.slug, NEW.updated_by, json_object('slug', OLD.slug, 'name', OLD.name, 'purpose', OLD.purpose, 'stack', OLD.stack, 'paths', OLD.paths, 'status', OLD.status, 'links', OLD.links, 'remotes', OLD.remotes, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER projects_delete_history AFTER DELETE ON projects BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('projects', OLD.slug, OLD.slug, NULL, json_object('slug', OLD.slug, 'name', OLD.name, 'purpose', OLD.purpose, 'stack', OLD.stack, 'paths', OLD.paths, 'status', OLD.status, 'links', OLD.links, 'remotes', OLD.remotes, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER roadmap_items_update_history AFTER UPDATE ON roadmap_items BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('roadmap_items', OLD.id, OLD.project, NEW.updated_by, json_object('id', OLD.id, 'project', OLD.project, 'phase', OLD.phase, 'outcome', OLD.outcome, 'status', OLD.status, 'position', OLD.position, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER roadmap_items_delete_history AFTER DELETE ON roadmap_items BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('roadmap_items', OLD.id, OLD.project, NULL, json_object('id', OLD.id, 'project', OLD.project, 'phase', OLD.phase, 'outcome', OLD.outcome, 'status', OLD.status, 'position', OLD.position, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER todos_update_history AFTER UPDATE ON todos BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('todos', OLD.id, OLD.project, NEW.updated_by, json_object('id', OLD.id, 'project', OLD.project, 'text', OLD.text, 'status', OLD.status, 'done_at', OLD.done_at, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER todos_delete_history AFTER DELETE ON todos BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('todos', OLD.id, OLD.project, NULL, json_object('id', OLD.id, 'project', OLD.project, 'text', OLD.text, 'status', OLD.status, 'done_at', OLD.done_at, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER notes_update_history AFTER UPDATE ON notes BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('notes', OLD.id, OLD.project, NEW.updated_by, json_object('id', OLD.id, 'project', OLD.project, 'key', OLD.key, 'title', OLD.title, 'body', OLD.body, 'tags', OLD.tags, 'archived', OLD.archived, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER notes_delete_history AFTER DELETE ON notes BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('notes', OLD.id, OLD.project, NULL, json_object('id', OLD.id, 'project', OLD.project, 'key', OLD.key, 'title', OLD.title, 'body', OLD.body, 'tags', OLD.tags, 'archived', OLD.archived, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER rules_update_history AFTER UPDATE ON rules BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('rules', OLD.key, NULL, NEW.updated_by, json_object('key', OLD.key, 'body', OLD.body, 'sig', OLD.sig, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER rules_delete_history AFTER DELETE ON rules BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('rules', OLD.key, NULL, NULL, json_object('key', OLD.key, 'body', OLD.body, 'sig', OLD.sig, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER hooks_update_history AFTER UPDATE ON hooks BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('hooks', OLD.key, NULL, NEW.updated_by, json_object('key', OLD.key, 'body', OLD.body, 'purpose', OLD.purpose, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER hooks_delete_history AFTER DELETE ON hooks BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('hooks', OLD.key, NULL, NULL, json_object('key', OLD.key, 'body', OLD.body, 'purpose', OLD.purpose, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER secret_index_update_history AFTER UPDATE ON secret_index BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('secret_index', OLD.key, NULL, NEW.updated_by, json_object('key', OLD.key, 'bw_project', OLD.bw_project, 'purpose', OLD.purpose, 'used_by', OLD.used_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER secret_index_delete_history AFTER DELETE ON secret_index BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('secret_index', OLD.key, NULL, NULL, json_object('key', OLD.key, 'bw_project', OLD.bw_project, 'purpose', OLD.purpose, 'used_by', OLD.used_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER work_state_update_history AFTER UPDATE ON work_state BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('work_state', OLD.project, OLD.project, NEW.updated_by, json_object('project', OLD.project, 'doing', OLD.doing, 'next_step', OLD.next_step, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER work_state_delete_history AFTER DELETE ON work_state BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('work_state', OLD.project, OLD.project, NULL, json_object('project', OLD.project, 'doing', OLD.doing, 'next_step', OLD.next_step, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER files_update_history AFTER UPDATE ON files WHEN NEW.backed_up IS OLD.backed_up BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('files', OLD.id, OLD.project, NEW.updated_by, json_object('id', OLD.id, 'project', OLD.project, 'name', OLD.name, 'size', OLD.size, 'type', OLD.type, 'r2_key', OLD.r2_key, 'note', OLD.note, 'archived', OLD.archived, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;

CREATE TRIGGER files_delete_history AFTER DELETE ON files BEGIN
  INSERT INTO history (entity, entity_key, project, changed_by, old_json) VALUES ('files', OLD.id, OLD.project, NULL, json_object('id', OLD.id, 'project', OLD.project, 'name', OLD.name, 'size', OLD.size, 'type', OLD.type, 'r2_key', OLD.r2_key, 'note', OLD.note, 'archived', OLD.archived, 'deleted_at', OLD.deleted_at, 'deleted_by', OLD.deleted_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'created_by', OLD.created_by, 'updated_by', OLD.updated_by));
END;
