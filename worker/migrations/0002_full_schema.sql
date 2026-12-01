-- Full brain schema. secret_index holds names and purpose only, never values.

ALTER TABLE api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'write' CHECK (scope IN ('write','admin'));

ALTER TABLE api_keys ADD COLUMN last_used_at TEXT;

ALTER TABLE notes RENAME TO notes_spike;

CREATE TABLE projects (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  stack TEXT NOT NULL DEFAULT '',
  paths TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','done','archived')),
  links TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE roadmap_items (
  id INTEGER PRIMARY KEY,
  project TEXT NOT NULL REFERENCES projects(slug),
  phase TEXT NOT NULL,
  outcome TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','doing','done','dropped')),
  position INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE todos (
  id INTEGER PRIMARY KEY,
  project TEXT REFERENCES projects(slug),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dropped')),
  done_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE notes (
  key TEXT PRIMARY KEY,
  project TEXT REFERENCES projects(slug),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE rules (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE hooks (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE secret_index (
  key TEXT PRIMARY KEY,
  bw_project TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  used_by TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE work_state (
  project TEXT PRIMARY KEY REFERENCES projects(slug),
  doing TEXT NOT NULL,
  next_step TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO notes (key, title, body, updated_at) SELECT key, key, body, updated_at FROM notes_spike;

DROP TABLE notes_spike;

CREATE INDEX todos_by_status ON todos (status, project);

CREATE INDEX roadmap_by_project ON roadmap_items (project, position);

CREATE TABLE history (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  old_json TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX history_by_entity ON history (entity, entity_key);

CREATE TRIGGER projects_update_history AFTER UPDATE ON projects BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('projects', OLD.slug, json_object('slug', OLD.slug, 'name', OLD.name, 'purpose', OLD.purpose, 'stack', OLD.stack, 'paths', OLD.paths, 'status', OLD.status, 'links', OLD.links, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER projects_delete_history AFTER DELETE ON projects BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('projects', OLD.slug, json_object('slug', OLD.slug, 'name', OLD.name, 'purpose', OLD.purpose, 'stack', OLD.stack, 'paths', OLD.paths, 'status', OLD.status, 'links', OLD.links, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER roadmap_items_update_history AFTER UPDATE ON roadmap_items BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('roadmap_items', OLD.id, json_object('id', OLD.id, 'project', OLD.project, 'phase', OLD.phase, 'outcome', OLD.outcome, 'status', OLD.status, 'position', OLD.position, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER roadmap_items_delete_history AFTER DELETE ON roadmap_items BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('roadmap_items', OLD.id, json_object('id', OLD.id, 'project', OLD.project, 'phase', OLD.phase, 'outcome', OLD.outcome, 'status', OLD.status, 'position', OLD.position, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER todos_update_history AFTER UPDATE ON todos BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('todos', OLD.id, json_object('id', OLD.id, 'project', OLD.project, 'text', OLD.text, 'status', OLD.status, 'done_at', OLD.done_at, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER todos_delete_history AFTER DELETE ON todos BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('todos', OLD.id, json_object('id', OLD.id, 'project', OLD.project, 'text', OLD.text, 'status', OLD.status, 'done_at', OLD.done_at, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER notes_update_history AFTER UPDATE ON notes BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('notes', OLD.key, json_object('key', OLD.key, 'project', OLD.project, 'title', OLD.title, 'body', OLD.body, 'tags', OLD.tags, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER notes_delete_history AFTER DELETE ON notes BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('notes', OLD.key, json_object('key', OLD.key, 'project', OLD.project, 'title', OLD.title, 'body', OLD.body, 'tags', OLD.tags, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER rules_update_history AFTER UPDATE ON rules BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('rules', OLD.key, json_object('key', OLD.key, 'body', OLD.body, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER rules_delete_history AFTER DELETE ON rules BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('rules', OLD.key, json_object('key', OLD.key, 'body', OLD.body, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER hooks_update_history AFTER UPDATE ON hooks BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('hooks', OLD.key, json_object('key', OLD.key, 'body', OLD.body, 'purpose', OLD.purpose, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER hooks_delete_history AFTER DELETE ON hooks BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('hooks', OLD.key, json_object('key', OLD.key, 'body', OLD.body, 'purpose', OLD.purpose, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER secret_index_update_history AFTER UPDATE ON secret_index BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('secret_index', OLD.key, json_object('key', OLD.key, 'bw_project', OLD.bw_project, 'purpose', OLD.purpose, 'used_by', OLD.used_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER secret_index_delete_history AFTER DELETE ON secret_index BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('secret_index', OLD.key, json_object('key', OLD.key, 'bw_project', OLD.bw_project, 'purpose', OLD.purpose, 'used_by', OLD.used_by, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER work_state_update_history AFTER UPDATE ON work_state BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('work_state', OLD.project, json_object('project', OLD.project, 'doing', OLD.doing, 'next_step', OLD.next_step, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

CREATE TRIGGER work_state_delete_history AFTER DELETE ON work_state BEGIN
  INSERT INTO history (entity, entity_key, old_json) VALUES ('work_state', OLD.project, json_object('project', OLD.project, 'doing', OLD.doing, 'next_step', OLD.next_step, 'version', OLD.version, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;
