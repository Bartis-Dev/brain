import { type Caller, manages } from "./auth";
import { type Env, type Kind, ToolError } from "./env";

export type Value = string | number | null;
export type Fields = Record<string, Value | undefined>;
type Row = Record<string, Value>;

const SOFT = ["notes", "todos", "roadmap_items", "files"];
/** Columns a revert may write back. */
const CONTENT: Record<string, string[]> = {
  projects: ["name", "purpose", "stack", "paths", "status", "links", "remotes"],
  roadmap_items: ["phase", "outcome", "status", "position"],
  todos: ["text", "status", "done_at"],
  notes: ["key", "title", "body", "tags", "archived"],
  work_state: ["doing", "next_step"],
  files: ["name", "note", "archived"],
};

const where = (table: string, id: Fields) => {
  const cols = Object.keys(id);
  return cols.map((c) => `${c} IS ?`).join(" AND ") + (SOFT.includes(table) ? " AND deleted_at IS NULL" : "");
};
const vals = (f: Fields): Value[] => Object.values(f).map((v) => v ?? null);

/** Create or change one row. `id` is the full identity, including the project the caller may write in.
 *  Table and column names come from source files only, never from a request. */
export async function save(
  db: D1Database, table: string, id: Fields, fields: Fields, expected: number | undefined, required: string[], by: Caller, returning: string,
): Promise<Row> {
  const set = Object.entries(fields).filter((e): e is [string, Value] => e[1] !== undefined);
  const label = `${table} '${[...vals(id)].reverse().find((v) => v !== null) ?? ""}'`;
  const isNew = expected === undefined;
  if (isNew) {
    const missing = required.filter((f) => fields[f] === undefined);
    const existing = "id" in id || Object.keys(id).length === 0 || (Object.keys(id).length === 1 && "project" in id && table !== "work_state") ? null
      : await db.prepare(`SELECT version FROM ${table} WHERE ${where(table, id)}`).bind(...vals(id)).first<{ version: number }>();
    if (existing) throw new ToolError(`${label} already exists at version ${existing.version}; read it and pass expected_version.`);
    if (missing.length) throw new ToolError(`Missing for a new entry in ${table}: ${missing.join(", ")}.`);
    const cols = [...Object.entries(id).map(([k, v]) => [k, v ?? null] as [string, Value]), ...set, ["created_by", by.userId], ["updated_by", by.userId]] as [string, Value][];
    const row = await db.prepare(
      `INSERT INTO ${table} (${cols.map((c) => c[0]).join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) ON CONFLICT DO NOTHING RETURNING ${returning}, version`,
    ).bind(...cols.map((c) => c[1])).first<Row>();
    if (!row) throw new ToolError(`${label} was created by someone else just now; read it and pass expected_version.`);
    return row;
  }
  const row = await db.prepare(
    `UPDATE ${table} SET ${set.map((c) => `${c[0]} = ?, `).join("")}version = version + 1, updated_at = datetime('now'), updated_by = ?
     WHERE ${where(table, id)} AND version = ? RETURNING ${returning}, version`,
  ).bind(...set.map((c) => c[1]), by.userId, ...vals(id), expected).first<Row>();
  if (row) return row;
  const now = await db.prepare(`SELECT version FROM ${table} WHERE ${where(table, id)}`).bind(...vals(id)).first<{ version: number }>();
  throw new ToolError(now
    ? `${label} is at version ${now.version}, not ${expected}. Read it again and merge your change.`
    : `${table} has no such entry. Omit expected_version to create it.`);
}

const find = async (env: Env, kind: Kind, id: number): Promise<Row> => {
  const row = await env.DB.prepare(`SELECT * FROM ${kind} WHERE id = ?`).bind(id).first<Row>();
  if (!row) throw new ToolError("No such entry.");
  return row;
};

const mayWrite = (c: Caller, project: Value) => manages(c) || (typeof project === "string" && c.projects.get(project) === "write");

/** Hidden at once, purged after 30 days. A member may only delete what nobody else has touched. */
export async function remove(env: Env, c: Caller, kind: Kind, id: number): Promise<void> {
  const row = await find(env, kind, id);
  if (!mayWrite(c, row.project) || row.deleted_at) throw new ToolError("No such entry.");
  if (!manages(c)) {
    const others = await env.DB.prepare("SELECT 1 FROM history WHERE entity = ? AND entity_key = ? AND changed_by IS NOT ? LIMIT 1")
      .bind(kind, String(id), c.userId).first();
    if (row.created_by !== c.userId || row.updated_by !== c.userId || others) {
      throw new ToolError("Only entries that nobody else has changed can be deleted.");
    }
  }
  const r = await env.DB.prepare(`UPDATE ${kind} SET deleted_at = datetime('now'), deleted_by = ?1, updated_by = ?1, version = version + 1 WHERE id = ?2 AND version = ?3`)
    .bind(c.userId, id, row.version).run();
  if (!r.meta.changes) throw new ToolError("It was changed just now; reload and try again.");
}

export async function restore(env: Env, c: Caller, kind: Kind, id: number): Promise<void> {
  if (c.role !== "owner") throw new ToolError("Only the owner can restore.");
  const row = await find(env, kind, id);
  if (kind === "notes" && await env.DB.prepare("SELECT 1 FROM notes WHERE project IS ? AND key = ? AND deleted_at IS NULL").bind(row.project, row.key).first()) {
    throw new ToolError("A newer note uses this key. Move or rename it first.");
  }
  await env.DB.prepare(`UPDATE ${kind} SET deleted_at = NULL, deleted_by = NULL, updated_by = ?, version = version + 1 WHERE id = ?`).bind(c.userId, id).run();
}

/** Removes an entry and its history for good. Exports drop it through the purges table. */
export async function purge(env: Env, kind: Kind, id: number): Promise<void> {
  const file = kind === "files" ? await env.DB.prepare("SELECT r2_key FROM files WHERE id = ?").bind(id).first<{ r2_key: string }>() : null;
  // Objects first: the row is the only place that knows the key, and deleting twice does no harm if the batch fails.
  if (file) {
    await env.FILES.delete(file.r2_key);
    await env.BACKUP.delete(`files/${file.r2_key}`);
  }
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ${kind} WHERE id = ?`).bind(id),
    env.DB.prepare("DELETE FROM history WHERE entity = ? AND entity_key = ?").bind(kind, String(id)),
    env.DB.prepare("INSERT OR REPLACE INTO purges (entity, entity_key) VALUES (?, ?)").bind(kind, String(id)),
  ]);
  if (file) {
    // Again after the batch: a nightly copy that passed its row check just before the batch must not outlive the purge.
    await env.BACKUP.delete(`files/${file.r2_key}`);
    await env.DB.prepare("DELETE FROM file_links WHERE file_id = ?").bind(id).run();
  }
}

export const TEXT_TABLES: Record<string, string> = { projects: "slug", work_state: "project", rules: "key", hooks: "key", secret_index: "key" };

/** For texts that are not entries of their own: forgets the history; the current text was cleaned by hand before. */
export async function purgeHistory(env: Env, entity: string, key: string): Promise<void> {
  if (!Object.hasOwn(TEXT_TABLES, entity)) throw new ToolError("No such entry.");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM history WHERE entity = ? AND entity_key = ?").bind(entity, key),
    env.DB.prepare("INSERT OR REPLACE INTO purges (entity, entity_key) VALUES (?, ?)").bind(`history:${entity}`, key),
  ]);
}

/** Writes an old state back as a new version. */
export async function revert(env: Env, c: Caller, historyId: number): Promise<void> {
  if (c.role !== "owner") throw new ToolError("Only the owner can revert.");
  const h = await env.DB.prepare("SELECT entity, entity_key, old_json FROM history WHERE id = ?").bind(historyId)
    .first<{ entity: string; entity_key: string; old_json: string }>();
  const cols = h && CONTENT[h.entity];
  if (!h || !cols) throw new ToolError("This entry cannot be reverted here.");
  const old = JSON.parse(h.old_json) as Row;
  const use = cols.filter((k) => k in old);
  const pk = h.entity === "projects" ? "slug" : h.entity === "work_state" ? "project" : "id";
  const r = await env.DB.prepare(
    `UPDATE ${h.entity} SET ${use.map((k) => `${k} = ?, `).join("")}version = version + 1, updated_at = datetime('now'), updated_by = ? WHERE ${pk} = ?`,
  ).bind(...use.map((k) => old[k]), c.userId, h.entity_key).run();
  if (!r.meta.changes) throw new ToolError("The entry no longer exists.");
}

export async function move(env: Env, c: Caller, kind: Kind, id: number, to: string | null): Promise<void> {
  if (!manages(c)) throw new ToolError("Only owner and admins move entries between projects.");
  const row = await find(env, kind, id);
  if (row.deleted_at) throw new ToolError("No such entry.");
  if (to === null && kind === "roadmap_items") throw new ToolError("A roadmap item needs a project.");
  if (kind === "notes" && await env.DB.prepare("SELECT 1 FROM notes WHERE project IS ? AND key = ? AND deleted_at IS NULL AND id <> ?").bind(to, row.key, id).first()) {
    throw new ToolError("The target project already has a note with this key.");
  }
  await env.DB.prepare(`UPDATE ${kind} SET project = ?, updated_by = ?, updated_at = datetime('now'), version = version + 1 WHERE id = ?`).bind(to, c.userId, id).run();
}
