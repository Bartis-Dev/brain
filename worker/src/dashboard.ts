import { audit, type Caller, callerByMail, ipOf, limited, manages, needProject, type Purpose, readable, tooMany } from "./auth";
import { scrubDumps } from "./backup";
import * as entries from "./entries";
import { type Env, KINDS, type Kind, publicText, randomToken, sha256Hex, ToolError } from "./env";
import { downloadLink } from "./files";
import { looksSecret } from "./guard";
import { html, page } from "./html";
import { authorizeUrl, finish, newUpstream, providers, signedInWith } from "./oidc";
import * as people from "./people";
import { addTodo, search, setTodo, workProjects } from "./queries";

const DELETED = `SELECT d.e, d.id FROM (
  SELECT 'notes' AS e, id FROM notes WHERE deleted_at IS NOT NULL UNION ALL SELECT 'todos', id FROM todos WHERE deleted_at IS NOT NULL
  UNION ALL SELECT 'roadmap_items', id FROM roadmap_items WHERE deleted_at IS NOT NULL UNION ALL SELECT 'files', id FROM files WHERE deleted_at IS NOT NULL) d`;

const SESSION = "__Host-brain", LOGIN = "__Host-brain-login";
const cookie = (req: Request, name: string) =>
  (req.headers.get("Cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const setCookie = (name: string, value: string, age: number) => `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const go = (to: string, cookies: string[] = []) => {
  const h = new Headers({ Location: to, "Cache-Control": "no-store" });
  for (const c of cookies) h.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers: h });
};

// style-src has no 'unsafe-inline'. Add it only if the UI SDK provably injects <style> elements at runtime.
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const SECURITY = { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin", "Strict-Transport-Security": "max-age=31536000" };
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });

const isKind = (k: string): k is Kind => (KINDS as readonly string[]).includes(k);
type Row = Record<string, string | number | null>;
type Fields = Record<string, string>;
const STATUSES = ["open", "done", "dropped"];

export async function dashboard(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url), path = url.pathname;
  if (path === "/") return go("/dashboard");
  if (path === "/ui" || path.startsWith("/ui/")) return req.method === "GET" ? go(legacy(path) + url.search) : new Response("not found", { status: 404 });
  if (path !== "/dashboard" && !path.startsWith("/dashboard/")) return new Response("not found", { status: 404 });
  if (path.startsWith("/dashboard/assets/")) return asset(req, env);
  if (req.method === "GET" && (path === "/dashboard/login" || path === "/dashboard/callback")) return login(req, env, url);
  if (path === "/dashboard/api" || path.startsWith("/dashboard/api/")) return api(req, env, ctx, url);
  return app(req, env);
}

/** Old bookmarks: /ui/project/x became /dashboard/projects/x, a project-less list /dashboard/projects/-, the rest keeps its name. */
function legacy(path: string): string {
  const p = /^\/ui\/project\/([a-z0-9-]*)$/.exec(path);
  return p ? `/dashboard/projects/${p[1] || "-"}` : `/dashboard${path.slice("/ui".length)}`;
}

async function login(req: Request, env: Env, url: URL): Promise<Response> {
  if (await limited(env, `sign-in:${ipOf(req)}`)) return tooMany();
  const redirect = `${env.PUBLIC_URL}/dashboard/callback`;
  if (url.pathname === "/dashboard/login") {
    const ps = providers(env), id = url.searchParams.get("p"), p = id === null ? (ps.length === 1 ? ps[0] : null) : ps.find((x) => x.id === id);
    if (id !== null && !p) return page("Unknown provider", html`<h1>Unknown sign-in provider</h1><p><a href="/dashboard/login">Choose again</a>.</p>`, { status: 400 });
    if (!p) return page("Sign in", html`<h1>Sign in to ${env.BRAIN_NAME}</h1><form method="get" action="/dashboard/login">${ps.map((x) => html`<p><button name="p" value="${x.id}">Sign in with ${x.name}</button></p>`)}</form>`);
    const u = newUpstream(p.id), state = randomToken();
    return go(await authorizeUrl(p, redirect, state, u), [setCookie(LOGIN, `${state}.${u.nonce}.${u.verifier}.${p.id}`, 600)]);
  }
  const [state, nonce, verifier, provider] = (cookie(req, LOGIN) ?? "").split(".");
  const clear = setCookie(LOGIN, "", 0), code = url.searchParams.get("code");
  if (!state || !provider || url.searchParams.get("state") !== state || !code) return page("Sign-in failed", html`<h1>Sign-in failed</h1><p>Please <a href="/dashboard/login">sign in again</a>.</p>`, { status: 400, headers: new Headers({ "Set-Cookie": clear }) });
  const s = await finish(env, redirect, code, { nonce, verifier, provider });
  if ("refused" in s) return page("Not signed in", html`<h1>Not signed in</h1><p>${s.refused}</p>`, { status: 403, headers: new Headers({ "Set-Cookie": clear }) });
  const token = randomToken();
  await env.DB.prepare("INSERT INTO web_sessions (token_sha256, mail, expires_at) VALUES (?, ?, datetime('now', '+12 hours'))").bind(await sha256Hex(token), s.caller.mail).run();
  return go("/dashboard", [clear, setCookie(SESSION, token, 12 * 3600)]);
}

async function session(req: Request, env: Env): Promise<Caller | null> {
  const t = cookie(req, SESSION);
  if (!t) return null;
  const s = await env.DB.prepare("SELECT mail FROM web_sessions WHERE token_sha256 = ? AND expires_at >= datetime('now')").bind(await sha256Hex(t)).first<{ mail: string }>();
  return s ? callerByMail(env, s.mail) : null;
}

/** Hashed build files hold no data, so they need no session and can be cached for good. */
async function asset(req: Request, env: Env): Promise<Response> {
  if (req.method !== "GET") return new Response("method not allowed", { status: 405, headers: { Allow: "GET" } });
  const r = await env.ASSETS.fetch(new Request(req.url));
  if (!r.ok) return new Response("not found", { status: 404 });
  return new Response(r.body, { headers: {
    "Content-Type": r.headers.get("Content-Type") ?? "application/octet-stream", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable",
  } });
}

/** Every other page is the same app shell; the session is checked before any of it is served. */
async function app(req: Request, env: Env): Promise<Response> {
  if (!(await session(req, env))) return go("/dashboard/login");
  if (req.method !== "GET") return new Response("method not allowed", { status: 405, headers: { Allow: "GET" } });
  const r = await env.ASSETS.fetch(new Request(new URL("/dashboard/", req.url)));
  if (!r.ok) return new Response("the dashboard is not built", { status: 503, headers: { "Cache-Control": "no-store" } });
  return new Response(r.body, { headers: { ...SECURITY, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": CSP, "Cache-Control": "no-store" } });
}

async function api(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const c = await session(req, env);
  if (!c) return json({ error: "sign in" }, 401);
  const path = url.pathname.slice("/dashboard/api/".length);
  try {
    if (req.method === "POST") {
      // The session cookie is SameSite=Lax already; this also covers sibling hosts and old browsers.
      if (req.headers.get("Origin") !== env.PUBLIC_URL) return json({ error: "This request was not sent from this site." }, 403);
      if (!/^application\/json\s*(;|$)/i.test(req.headers.get("Content-Type") ?? "")) return json({ error: "Send JSON." }, 415);
      // Signing out must work even when the limit is used up.
      if (path !== "logout" && await limited(env, `ui:${c.userId}`)) return json({ error: "Too many requests. Wait a moment." }, 429, { "Retry-After": "60" });
      const f = await fields(req);
      if (Object.values(f).some(looksSecret)) throw new ToolError("This looks like it contains a secret value. Secrets belong in Bitwarden.");
      return await post(req, env, ctx, c, path, f);
    }
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405, { Allow: "GET, POST" });
    return json(await get(env, c, path, url));
  } catch (e) {
    const text = publicText(e);
    if (text) return json({ error: text }, 400);
    console.error("dashboard", path, e);
    return json({ error: "Something went wrong. Please try again. If it happens again, look at the Worker's logs." }, 500);
  }
}

/** A flat JSON object of text, numbers and booleans, like the old forms: null counts as absent, numbers become text. */
async function fields(req: Request): Promise<Fields> {
  if (Number(req.headers.get("Content-Length")) > 200_000) throw new ToolError("This request is too large.");
  const raw = await req.text();
  if (raw.length > 200_000) throw new ToolError("This request is too large.");
  let v: unknown = {};
  if (raw.trim()) try { v = JSON.parse(raw); } catch { throw new ToolError("Send a JSON object."); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ToolError("Send a JSON object.");
  const f: Fields = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === null || x === undefined) continue;
    if (typeof x !== "string" && typeof x !== "number" && typeof x !== "boolean") throw new ToolError("Send only text, numbers and booleans.");
    f[k] = String(x);
  }
  return f;
}

const owner = (c: Caller) => { if (c.role !== "owner") throw new ToolError("No such page."); };
const manager = (c: Caller) => { if (!manages(c)) throw new ToolError("No such page."); };
const may = (c: Caller, p: unknown) => manages(c) || (typeof p === "string" && c.projects.has(p));
const mayWrite = (c: Caller, p: unknown) => manages(c) || (typeof p === "string" && c.projects.get(p) === "write");
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { throw new ToolError("No such entry."); } };
/** project of a stored row, as the API shows it: a slug, or null for entries without a project. */
const slugOf = (s: string) => (s === "-" ? null : s);
const who = (env: Env, id: unknown, name: unknown) => (id === 1 ? env.OWNER_NAME : name ?? "unknown");
// Rows the caller may see: members only in their projects, owner and admins everywhere (?1 is `readable(c)`).
const vis = (col: string) => `(?1 IS NULL OR ${col} IN (SELECT value FROM json_each(?1)))`;
const TITLE: Record<Kind, string> = { notes: "title", todos: "text", roadmap_items: "outcome", files: "name" };

/** `?project=`: absent means everything visible, `-` the entries without a project, else that project. */
async function projectFilter(env: Env, c: Caller, url: URL): Promise<{ on: number; project: string | null }> {
  const p = url.searchParams.get("project");
  if (!p) return { on: 0, project: null };
  const project = slugOf(p);
  await needProject(env, c, project, "read");
  return { on: 1, project };
}

async function get(env: Env, c: Caller, path: string, url: URL): Promise<unknown> {
  const all = async (sql: string, ...a: (string | number | null)[]) => (await env.DB.prepare(sql).bind(...a).all<Row>()).results;
  const mine = readable(c);

  if (path === "me") return { name: c.name, role: c.role, brain: env.BRAIN_NAME, publicUrl: env.PUBLIC_URL, secrets: manages(c) && !!env.SECRETS };

  if (path === "overview") {
    const projects = await workProjects(env, c, ["active", "paused", "done"]);
    const [n] = await all(
      `SELECT (SELECT COUNT(*) FROM todos WHERE status = 'open' AND deleted_at IS NULL AND ${vis("project")}) AS open_todos,
              (SELECT COUNT(*) FROM notes WHERE archived = 0 AND deleted_at IS NULL AND ${vis("project")}) AS notes,
              (SELECT COUNT(*) FROM roadmap_items WHERE status = 'doing' AND deleted_at IS NULL AND ${vis("project")}) AS roadmap_doing,
              (SELECT COUNT(*) FROM roadmap_items WHERE status = 'done' AND deleted_at IS NULL AND ${vis("project")}) AS roadmap_done`, mine);
    const todos = (await all(`SELECT t.id, t.text, t.project, p.name AS project_name, t.created_at, t.version FROM todos t LEFT JOIN projects p ON p.slug = t.project
      WHERE t.status = 'open' AND t.deleted_at IS NULL AND ${vis("t.project")} ORDER BY t.id DESC LIMIT 8`, mine)).map((t) => ({ ...t, writable: mayWrite(c, t.project) }));
    // Rules, hooks, secret names and deleted entries are the owner's.
    const activity = (await all(`SELECT h.at, h.changed_by, u.name, h.entity, h.entity_key, h.project FROM history h LEFT JOIN users u ON u.id = h.changed_by
      WHERE ${vis("h.project")} AND (?2 OR (h.entity NOT IN ('rules', 'hooks', 'secret_index') AND NOT EXISTS (${DELETED} WHERE d.e = h.entity AND CAST(d.id AS TEXT) = h.entity_key)))
      ORDER BY h.id DESC LIMIT 10`, mine, Number(c.role === "owner")))
      .map((h) => ({ at: h.at, who: who(env, h.changed_by, h.name), entity: h.entity, key: h.entity_key, project: h.project }));
    const nightly = c.role === "owner" ? (await all("SELECT (SELECT value FROM settings WHERE key = 'nightly') AS value, (SELECT value FROM settings WHERE key = 'scrub_pending') AS scrub"))[0] : null;
    const last = nightly?.value ? JSON.parse(String(nightly.value)) as { at: string; failed: string[]; canary: string } : null;
    return {
      projects: projects.map((p) => ({ ...p, remotes: String(p.remotes).split("\n").filter(Boolean) })),
      counts: { active: projects.filter((p) => p.status === "active").length, paused: projects.filter((p) => p.status === "paused").length, done: projects.filter((p) => p.status === "done").length, ...n },
      todos, activity,
      backup: nightly && { ran: !!last, at: last?.at ?? null, failed: last?.failed ?? [], canary: last?.canary ?? "", late: !!last && Date.parse(last.at) < Date.now() - 36 * 3600_000, scrub_pending: Number(nightly.scrub) || 0 },
    };
  }

  if (path === "projects") {
    return { projects: await all(
      `SELECT p.slug, p.name, p.status, p.purpose, w.doing,
              (SELECT COUNT(*) FROM todos t WHERE t.project = p.slug AND t.status = 'open' AND t.deleted_at IS NULL) AS open_todos,
              (SELECT COUNT(*) FROM notes n WHERE n.project = p.slug AND n.archived = 0 AND n.deleted_at IS NULL) AS notes,
              (SELECT COUNT(*) FROM files f WHERE f.project = p.slug AND f.archived = 0 AND f.size IS NOT NULL AND f.deleted_at IS NULL) AS files,
              (SELECT COUNT(*) FROM roadmap_items r WHERE r.project = p.slug AND r.deleted_at IS NULL) AS roadmap_total,
              (SELECT COUNT(*) FROM roadmap_items r WHERE r.project = p.slug AND r.status = 'done' AND r.deleted_at IS NULL) AS roadmap_done
       FROM projects p LEFT JOIN work_state w ON w.project = p.slug WHERE ${vis("p.slug")} ORDER BY p.status, p.name`, mine) };
  }

  const proj = /^project\/([a-z0-9-]+)$/.exec(path);
  if (proj) {
    const slug = slugOf(proj[1]);
    if (!may(c, slug)) throw new ToolError("No such project.");
    const project = slug ? (await all("SELECT slug, name, status, purpose, stack, paths, links, remotes, version, created_at, updated_at FROM projects WHERE slug = ?", slug))[0] : null;
    if (slug && !project) throw new ToolError("No such project.");
    const todo = "SELECT id, text, status, created_at, updated_at, done_at, version FROM todos WHERE project IS ?1 AND status = ?2 AND deleted_at IS NULL";
    return {
      project: project && { ...project, remotes: String(project.remotes).split("\n").filter(Boolean) },
      work_state: slug ? (await all("SELECT doing, next_step, version, updated_at FROM work_state WHERE project = ?", slug))[0] ?? null : null,
      roadmap: slug ? await all("SELECT id, phase, outcome, status, position, version, updated_at FROM roadmap_items WHERE project = ? AND deleted_at IS NULL ORDER BY position, id", slug) : [],
      todos: [...await all(`${todo} ORDER BY id`, slug, "open"), ...await all(`${todo} ORDER BY done_at DESC, id DESC LIMIT 20`, slug, "done")],
      notes: await all("SELECT id, key, title, tags, archived, updated_at FROM notes WHERE project IS ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 500", slug),
      files: await all("SELECT id, name, size, type, note, archived, updated_at FROM files WHERE project IS ? AND size IS NOT NULL AND deleted_at IS NULL ORDER BY name LIMIT 500", slug),
      writable: mayWrite(c, slug),
    };
  }

  if (path === "todos") {
    const status = url.searchParams.get("status") || null, f = await projectFilter(env, c, url);
    if (status && !STATUSES.includes(status)) throw new ToolError("The status is open, done or dropped.");
    const todos = (await all(
      `SELECT t.id, t.text, t.status, t.project, p.name AS project_name, t.created_at, t.updated_at, t.done_at, t.version FROM todos t LEFT JOIN projects p ON p.slug = t.project
       WHERE t.deleted_at IS NULL AND ${vis("t.project")} AND (?2 IS NULL OR t.status = ?2) AND (?3 = 0 OR t.project IS ?4) ORDER BY t.id DESC LIMIT 500`,
      mine, status, f.on, f.project)).map((t) => ({ ...t, writable: mayWrite(c, t.project) }));
    const projects = (await all(`SELECT slug, name FROM projects p WHERE ${vis("p.slug")} AND p.status <> 'archived' ORDER BY name`, mine)).map((p) => ({ ...p, writable: mayWrite(c, p.slug) }));
    return { todos, projects, can_add_without_project: manages(c) };
  }

  if (path === "roadmaps") {
    const items = await all(`SELECT id, project, phase, outcome, status, position, version FROM roadmap_items WHERE deleted_at IS NULL AND ${vis("project")} ORDER BY position, id`, mine);
    return { projects: (await all(`SELECT slug, name, status FROM projects WHERE ${vis("slug")} ORDER BY status, name`, mine)).map((p) => ({ ...p, items: items.filter((i) => i.project === p.slug) })) };
  }

  if (path === "notes") {
    const f = await projectFilter(env, c, url);
    return { notes: await all(`SELECT n.id, n.key, n.title, n.tags, n.archived, n.project, p.name AS project_name, n.updated_at FROM notes n LEFT JOIN projects p ON p.slug = n.project
      WHERE n.deleted_at IS NULL AND ${vis("n.project")} AND (?2 = 0 OR n.project IS ?3) ORDER BY n.updated_at DESC LIMIT 500`, mine, f.on, f.project) };
  }

  if (path === "files") {
    const f = await projectFilter(env, c, url);
    return { files: await all(`SELECT x.id, x.name, x.size, x.type, x.note, x.archived, x.project, p.name AS project_name, x.updated_at FROM files x LEFT JOIN projects p ON p.slug = x.project
      WHERE x.deleted_at IS NULL AND x.size IS NOT NULL AND ${vis("x.project")} AND (?2 = 0 OR x.project IS ?3) ORDER BY x.name LIMIT 500`, mine, f.on, f.project) };
  }

  if (path === "search") {
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
    return { results: q ? await search(env, c, { query: q, archived: false, limit: 20 }) : [] };
  }

  const entry = /^entry\/([a-z_]+)\/(\d+)$/.exec(path);
  if (entry && isKind(entry[1])) {
    const kind = entry[1], id = Number(entry[2]);
    const r = (await all(`SELECT * FROM ${kind} WHERE id = ?`, id))[0];
    if (!r || !may(c, r.project) || (r.deleted_at && c.role !== "owner")) throw new ToolError("No such entry.");
    return {
      kind, id, title: r.title ?? r.text ?? r.name ?? r.outcome, body: r.body ?? null, deleted: !!r.deleted_at, writes: mayWrite(c, r.project),
      fields: Object.fromEntries(Object.entries(r).filter(([k, v]) => !["title", "body", "r2_key"].includes(k) && v !== null && v !== "")),
    };
  }

  const hist = /^history\/([a-z_]+)\/([^/]+)$/.exec(path);
  if (hist) {
    const entity = hist[1], k = safeDecode(hist[2]);
    const text = Object.hasOwn(entries.TEXT_TABLES, entity);
    if (!isKind(entity) && !text) throw new ToolError("No such entry.");
    if (text && entity !== "projects" && entity !== "work_state") owner(c);
    const cur = isKind(entity) ? (await all(`SELECT project, deleted_at FROM ${entity} WHERE id = ?`, Number(k)))[0] : { project: k, deleted_at: null };
    if (!cur || !may(c, cur.project) || (cur.deleted_at && c.role !== "owner")) throw new ToolError("No such entry.");
    const rows = (await all(`SELECT h.id, h.at, h.old_json, h.changed_by, h.project, u.name FROM history h LEFT JOIN users u ON u.id = h.changed_by
      WHERE h.entity = ? AND h.entity_key = ? ORDER BY h.id DESC LIMIT 100`, entity, k)).filter((r) => may(c, r.project)); // an entry may have lived in a project this person cannot see
    return {
      entity, key: k, text, can_revert: c.role === "owner", can_purge: text && c.role === "owner",
      rows: rows.map((r) => ({ id: r.id, at: r.at, who: who(env, r.changed_by, r.name), state: JSON.parse(String(r.old_json)) })),
    };
  }

  if (path === "people") {
    manager(c);
    const ps = await people.listPeople(env), via = await signedInWith(env);
    return {
      people: ps.map((p) => ({ ...p, signed_in_with: [...new Set(p.mails.flatMap((m) => via.get(m) ?? []))], editable: p.role !== "owner" && !(p.role === "admin" && c.role !== "owner") })),
      locked: c.role === "owner" ? await people.lockedPeople(env) : [],
      projects: await all("SELECT slug, name FROM projects ORDER BY name"),
      roles: c.role === "owner" ? ["member", "admin"] : ["member"], connect: `${env.PUBLIC_URL}/mcp`,
    };
  }

  if (path === "secrets" && env.SECRETS) {
    manager(c);
    const s = await env.SECRETS.list(), g = await env.SECRETS.grants(null), ps = await people.listPeople(env);
    const name = (id: number) => ps.find((p) => p.id === id)?.name ?? `person ${id}`;
    return {
      secrets: s.map((x) => ({ name: x.name, project: x.project, users: g.filter((y) => y.secret_id === x.id).map((y) => ({ name: name(y.user_id), suspended: !!y.suspended })) })),
      suspended: g.filter((x) => x.suspended).length,
      log: (await env.SECRETS.log(200)).map((l) => ({ at: l.at, who: name(l.user_id), action: l.action, name: l.name })),
    };
  }

  if (path === "keys") {
    owner(c);
    return { keys: await all("SELECT id, name, purpose, created_at, last_used_at, revoked_at FROM api_keys ORDER BY revoked_at IS NOT NULL, id"), purposes: ["knowledge", "rules-read", "export"] };
  }

  if (path === "trash") {
    owner(c);
    const rows = (await Promise.all(KINDS.map(async (k) => (await all(`SELECT id, project, ${TITLE[k]} AS label, deleted_at FROM ${k} WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 200`)).map((r) => ({ ...r, kind: k }) as Row & { kind: Kind })))).flat();
    return {
      entries: rows.sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at))),
      texts: (await all("SELECT DISTINCT entity, entity_key AS key FROM history WHERE entity IN ('rules', 'hooks', 'secret_index') ORDER BY 1, 2 LIMIT 300")),
    };
  }

  if (path === "log") {
    manager(c);
    return { log: (await all("SELECT a.at, a.user_id, u.name, a.action, a.detail FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 500")).map((r) => ({ at: r.at, who: who(env, r.user_id, r.name), action: r.action, detail: r.detail })) };
  }
  throw new ToolError("No such page.");
}

/** The answer of a change to people: what was done, and what the owner has to do next. */
async function done(ch: people.Change) {
  const r = await ch.run() as { rotate_these_secrets?: string[]; warning?: string };
  return json({ ok: true, summary: ch.summary, rotate_these_secrets: r.rotate_these_secrets ?? [], ...(r.warning ? { warning: r.warning } : {}) });
}

const bounded = (v: string | undefined, what: string) => {
  if (!v || v.length > 2000) throw new ToolError(`Enter ${what} (1 to 2000 characters).`);
  return v;
};

async function post(req: Request, env: Env, ctx: ExecutionContext, c: Caller, path: string, f: Fields): Promise<Response> {
  if (path === "logout") {
    await env.DB.prepare("DELETE FROM web_sessions WHERE token_sha256 = ?").bind(await sha256Hex(cookie(req, SESSION) ?? "")).run();
    return json({ ok: true }, 200, { "Set-Cookie": setCookie(SESSION, "", 0) });
  }
  if (path === "todos") {
    const project = f.project && f.project !== "-" ? f.project : undefined;
    return json({ ok: true, todo: await addTodo(env, c, project, bounded(f.text, "the todo")) });
  }
  const todo = /^todos\/(\d+)$/.exec(path);
  if (todo) {
    const id = Number(todo[1]);
    if (f.status === undefined && f.text === undefined) throw new ToolError("Nothing to change.");
    if (f.status !== undefined && !STATUSES.includes(f.status)) throw new ToolError("The status is open, done or dropped.");
    const cur = await env.DB.prepare("SELECT project, status FROM todos WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ project: string | null; status: "open" | "done" | "dropped" }>();
    // A todo of a project the caller cannot see answers like a missing one; the write right is checked by setTodo.
    if (!cur || !may(c, cur.project)) throw new ToolError("No such todo.");
    return json({ ok: true, todo: await setTodo(env, c, { id, project: cur.project ?? undefined, status: (f.status as typeof cur.status | undefined) ?? cur.status, text: f.text === undefined ? undefined : bounded(f.text, "the todo") }) });
  }
  const file = /^files\/(\d+)\/link$/.exec(path);
  if (file) {
    const row = await env.DB.prepare("SELECT project FROM files WHERE id = ? AND deleted_at IS NULL AND size IS NOT NULL").bind(Number(file[1])).first<{ project: string | null }>();
    if (!row || !may(c, row.project)) throw new ToolError("No such file.");
    return json({ ok: true, ...await downloadLink(env, c, Number(file[1]), row.project ?? undefined) });
  }

  const id = Number(f.id);
  if (["revert", "revoke-key", "unlock-person", "drop-person"].includes(path) && !(Number.isInteger(id) && id > 0)) throw new ToolError("No such entry.");
  const projects = Object.entries(f).filter(([k, v]) => k.startsWith("p:") && (v === "read" || v === "write")).map(([k, v]) => ({ project: k.slice(2), access: v as "read" | "write" }));
  const role = f.role === "admin" ? "admin" as const : "member" as const;
  const kind = f.kind ?? "";
  switch (path) {
    case "delete": case "restore": case "purge": {
      if (!isKind(kind) || !Number.isInteger(id)) throw new ToolError("No such entry.");
      if (path === "delete") {
        const r = await env.DB.prepare(`SELECT project FROM ${kind} WHERE id = ?`).bind(id).first<{ project: string | null }>();
        await entries.remove(env, c, kind, id);
        return json({ ok: true, project: r?.project ?? null });
      }
      if (path === "restore") {
        await entries.restore(env, c, kind, id);
        return json({ ok: true });
      }
      owner(c);
      if (f.sure !== "PURGE") throw new ToolError("Type PURGE to confirm.");
      await entries.purge(env, kind, id);
      await audit(env, c, "purge", `${kind} ${id}`).run();
      ctx.waitUntil(scrubDumps(env));
      return json({ ok: true });
    }
    case "purge-history": {
      owner(c);
      if (f.sure !== "PURGE") throw new ToolError("Type PURGE to confirm.");
      await entries.purgeHistory(env, f.entity ?? "", f.key ?? "");
      await audit(env, c, "purge history", `${f.entity} ${f.key}`).run();
      ctx.waitUntil(scrubDumps(env));
      return json({ ok: true });
    }
    case "unlock-person": case "drop-person": await people.settleLocked(env, c, id, path === "unlock-person"); return json({ ok: true });
    case "revert": await entries.revert(env, c, id); return json({ ok: true });
    case "invite": {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.mail ?? "") || f.mail.length > 200) throw new ToolError("Enter a valid mail address.");
      return done(await people.invite(env, c, { mail: f.mail, name: f.name, role, projects }));
    }
    case "person": return done(await people.setPerson(env, c, { mail: f.mail, name: f.name, role, projects }));
    case "remove-person": return done(await people.removePerson(env, c, { mail: f.mail }));
    case "reset-sign-in": return done(await people.resetSignIn(env, c, { mail: f.mail }));
    case "new-key": {
      owner(c);
      const purpose = f.purpose as Purpose;
      if (!["knowledge", "rules-read", "export"].includes(purpose) || !f.name?.trim()) throw new ToolError("Name and purpose are needed.");
      const key = `brain_${randomToken()}`;
      await env.DB.batch([
        env.DB.prepare("INSERT INTO api_keys (name, key_sha256, purpose) VALUES (?, ?, ?)").bind(f.name.trim().slice(0, 100), await sha256Hex(key), purpose),
        audit(env, c, "new key", `${f.name.trim().slice(0, 100)}: ${purpose}`),
      ]);
      return json({ ok: true, key });
    }
    case "revoke-key": {
      owner(c);
      await env.DB.batch([env.DB.prepare("UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").bind(id), audit(env, c, "revoke key", String(id))]);
      return json({ ok: true });
    }
    case "confirm-grants": {
      owner(c);
      const n = await env.SECRETS?.confirmGrants(c.userId);
      await audit(env, c, "confirm grants", String(n)).run();
      return json({ ok: true, confirmed: n ?? 0 });
    }
  }
  throw new ToolError("No such page.");
}
