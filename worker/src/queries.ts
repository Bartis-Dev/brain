import { type Caller, needProject, readable } from "./auth";
import { save, type Value } from "./entries";
import { type Env, ToolError } from "./env";

/** Logic that MCP tools and the dashboard run alike, so the two cannot drift apart. */

export type TodoStatus = "open" | "done" | "dropped";

export async function addTodo(env: Env, c: Caller, project: string | undefined, text: string) {
  await needProject(env, c, project, "write");
  return save(env.DB, "todos", { project: project ?? null }, { text }, undefined, ["text"], c, "id");
}

/** `project` narrows the UPDATE to that project; the caller has been checked for write access to it. */
export async function setTodo(env: Env, c: Caller, a: { id: number; project?: string; status?: TodoStatus; text?: string }) {
  await needProject(env, c, a.project, "write");
  const row = await env.DB.prepare(
    `UPDATE todos SET status = COALESCE(?1, status), text = COALESCE(?2, text), done_at = CASE WHEN COALESCE(?1, status) = 'done' THEN COALESCE(done_at, datetime('now')) END,
            version = version + 1, updated_at = datetime('now'), updated_by = ?5
     WHERE id = ?3 AND (?4 IS NULL OR project = ?4) AND deleted_at IS NULL RETURNING id, status, text, version`,
  ).bind(a.status ?? null, a.text ?? null, a.id, a.project ?? null, c.userId).first();
  if (!row) throw new ToolError("No such todo.");
  return row;
}

// ponytail: full scan with instr, fine for a few MB; LIKE patterns are capped at 50 bytes in D1, FTS5 tables block d1 export.
export async function search(env: Env, c: Caller, a: { query: string; project?: string; archived: boolean; limit: number }) {
  if (a.project) await needProject(env, c, a.project, "read");
  const vis = "(?3 IS NULL OR project IN (SELECT value FROM json_each(?3))) AND (?4 IS NULL OR project = ?4)";
  return (await env.DB.prepare(
    `SELECT 'note' AS kind, id, project, key, title, substr(body, max(1, instr(lower(body), lower(?1)) - 80), 240) AS excerpt FROM notes
       WHERE instr(lower(key || ' ' || title || ' ' || tags || ' ' || body), lower(?1)) > 0 AND ${vis} AND deleted_at IS NULL AND (?5 OR archived = 0)
     UNION ALL SELECT 'project', NULL, slug, slug, name, substr(purpose, 1, 240) FROM projects
       WHERE instr(lower(slug || ' ' || name || ' ' || purpose || ' ' || stack), lower(?1)) > 0 AND ${vis.replace(/\bproject\b/g, "slug")}
     UNION ALL SELECT 'todo', id, project, CAST(id AS TEXT), status, substr(text, 1, 240) FROM todos
       WHERE instr(lower(text), lower(?1)) > 0 AND ${vis} AND deleted_at IS NULL
     UNION ALL SELECT 'file', id, project, CAST(id AS TEXT), name, substr(note, 1, 240) FROM files
       WHERE instr(lower(name || ' ' || note), lower(?1)) > 0 AND ${vis} AND deleted_at IS NULL AND size IS NOT NULL AND (?5 OR archived = 0)
     LIMIT ?2`,
  ).bind(a.query, a.limit, readable(c), a.project ?? null, Number(a.archived)).all()).results;
}

/** Projects the caller may see, with the state of their work and the number of open todos. */
export async function workProjects(env: Env, c: Caller, statuses: string[]) {
  return (await env.DB.prepare(
    `SELECT p.slug, p.name, p.status, p.purpose, p.remotes, w.doing, w.next_step, w.updated_at AS work_updated_at,
            (SELECT COUNT(*) FROM todos t WHERE t.project = p.slug AND t.status = 'open' AND t.deleted_at IS NULL) AS open_todos
     FROM projects p LEFT JOIN work_state w ON w.project = p.slug
     WHERE p.status IN (SELECT value FROM json_each(?2)) AND (?1 IS NULL OR p.slug IN (SELECT value FROM json_each(?1)))
     ORDER BY p.status, w.updated_at DESC, p.slug`,
  ).bind(readable(c), JSON.stringify(statuses)).all<Record<string, Value>>()).results;
}
