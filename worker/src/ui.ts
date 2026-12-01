import { audit, type Caller, callerByMail, ipOf, limited, manages, type Purpose, tooMany } from "./auth";
import { scrubDumps } from "./backup";
import * as entries from "./entries";
import { type Env, KINDS, type Kind, publicText, randomToken, sha256Hex, ToolError } from "./env";
import { html, type Html, page } from "./html";
import { looksSecret } from "./guard";
import { authorizeUrl, finish, newUpstream } from "./oidc";
import * as people from "./people";

const SESSION = "__Host-brain", LOGIN = "__Host-brain-login";
const cookie = (req: Request, name: string) =>
  (req.headers.get("Cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const setCookie = (name: string, value: string, age: number) => `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const go = (to: string, cookies: string[] = []) => {
  const h = new Headers({ Location: to, "Cache-Control": "no-store" });
  for (const c of cookies) h.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers: h });
};

const LABEL: Record<Kind, string> = { notes: "Note", todos: "Todo", roadmap_items: "Roadmap", files: "File" };
const isKind = (k: string): k is Kind => (KINDS as readonly string[]).includes(k);
type Row = Record<string, string | number | null>;

async function login(req: Request, env: Env, url: URL): Promise<Response> {
  if (await limited(env, `sign-in:${ipOf(req)}`)) return tooMany();
  const redirect = `${env.PUBLIC_URL}/ui/callback`;
  if (url.pathname === "/ui/login") {
    const u = newUpstream(), state = randomToken();
    return go(await authorizeUrl(env, redirect, state, u), [setCookie(LOGIN, `${state}.${u.nonce}.${u.verifier}`, 600)]);
  }
  const [state, nonce, verifier] = (cookie(req, LOGIN) ?? "").split(".");
  const clear = setCookie(LOGIN, "", 0), code = url.searchParams.get("code");
  if (!state || url.searchParams.get("state") !== state || !code) return page("Sign-in failed", html`<h1>Sign-in failed</h1><p>Please <a href="/ui/login">sign in again</a>.</p>`, { status: 400, headers: new Headers({ "Set-Cookie": clear }) });
  const s = await finish(env, redirect, code, { nonce, verifier });
  if ("refused" in s) return page("Not signed in", html`<h1>Not signed in</h1><p>${s.refused}</p>`, { status: 403, headers: new Headers({ "Set-Cookie": clear }) });
  const token = randomToken();
  await env.DB.prepare("INSERT INTO web_sessions (token_sha256, mail, expires_at) VALUES (?, ?, datetime('now', '+12 hours'))").bind(await sha256Hex(token), s.caller.mail).run();
  return go("/ui", [clear, setCookie(SESSION, token, 12 * 3600)]);
}

async function session(req: Request, env: Env): Promise<Caller | null> {
  const t = cookie(req, SESSION);
  if (!t) return null;
  const s = await env.DB.prepare("SELECT mail FROM web_sessions WHERE token_sha256 = ? AND expires_at >= datetime('now')").bind(await sha256Hex(t)).first<{ mail: string }>();
  return s ? callerByMail(env, s.mail) : null;
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { throw new ToolError("No such entry."); } };
const hidden = (f: Record<string, string | number>) => Object.entries(f).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
const button = (action: string, f: Record<string, string | number>, text: string, cls = "quiet") =>
  html`<form method="post" action="${action}">${hidden(f)}<button class="${cls}">${text}</button></form>`;
const table = (head: string[], rows: Html[], empty: string) =>
  rows.length ? html`<div class="scroll"><table><thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>` : html`<p class="muted">${empty}</p>`;

function nav(env: Env, c: Caller): Html {
  return html`<header><b>${env.BRAIN_NAME}</b><a href="/ui">Projects</a>${manages(c) ? html`<a href="/ui/people">People</a>` : ""}${manages(c) && env.SECRETS ? html`<a href="/ui/secrets">Secrets</a>` : ""}${c.role === "owner" ? html`<a href="/ui/keys">Keys</a><a href="/ui/trash">Trash</a>` : ""}${manages(c) ? html`<a href="/ui/log">Log</a>` : ""}<span class="muted">${c.name}, ${c.role}</span>${button("/ui/logout", {}, "Sign out")}</header>`;
}

export async function ui(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url), path = url.pathname;
  if (path === "/") return go("/ui");
  if (path !== "/ui" && !path.startsWith("/ui/")) return new Response("not found", { status: 404 });
  if (req.method === "GET" && (path === "/ui/login" || path === "/ui/callback")) return login(req, env, url);
  const c = await session(req, env);
  if (!c) return req.method === "GET" ? go("/ui/login") : new Response("sign in again", { status: 401 });
  const show = (title: string, body: Html, status = 200) => page(title, body, { status, nav: nav(env, c) });
  try {
    if (req.method === "POST") {
      // The session cookie is SameSite=Lax already; this also covers sibling hosts and old browsers.
      if (req.headers.get("Origin") !== env.PUBLIC_URL) return new Response("this form was not sent from this site", { status: 403 });
      if (await limited(env, `ui:${c.userId}`)) return tooMany();
      const f = Object.fromEntries([...(await req.formData())].map(([k, v]) => [k, String(v)])) as Record<string, string>;
      if (Object.values(f).some(looksSecret)) throw new ToolError("This looks like it contains a secret value. Secrets belong in Bitwarden.");
      return await post(req, env, ctx, c, path, f, show);
    }
    if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
    return await get(env, c, path, url, show);
  } catch (e) {
    const text = publicText(e);
    if (text) return show("Not possible", html`<h1>Not possible</h1><p class="card err">${text}</p><p><a href="/ui">Back</a></p>`, 400);
    console.error("ui", path, e);
    return show("Error", html`<h1>Something went wrong</h1><p>Please try again. If it happens again, look at the Worker's logs.</p>`, 500);
  }
}

type Show = (title: string, body: Html, status?: number) => Promise<Response>;
const owner = (c: Caller) => { if (c.role !== "owner") throw new ToolError("No such page."); };
const manager = (c: Caller) => { if (!manages(c)) throw new ToolError("No such page."); };

async function get(env: Env, c: Caller, path: string, url: URL, show: Show): Promise<Response> {
  const all = async (sql: string, ...a: (string | number | null)[]) => (await env.DB.prepare(sql).bind(...a).all<Row>()).results;
  const may = (p: unknown) => manages(c) || (typeof p === "string" && c.projects.has(p));

  if (path === "/ui") {
    const ps = (await all("SELECT slug, name, status, purpose FROM projects ORDER BY status, name")).filter((p) => may(p.slug));
    const n = c.role === "owner" ? (await all("SELECT value, (SELECT value FROM settings WHERE key = 'scrub_pending') AS scrub FROM settings WHERE key = 'nightly'"))[0] : null;
    const last = n ? JSON.parse(String(n.value)) as { at: string; failed: string[]; canary: string } : null;
    const late = !!last && Date.parse(last.at) < Date.now() - 36 * 3600_000;
    return show("Projects", html`<h1>Projects</h1>
${c.role === "owner" && !last ? html`<p class="card note">The nightly backup has not run yet.</p>` : ""}
${n && Number(n.scrub) > 0 ? html`<p class="card note">A purge is still being applied to ${n.scrub} backups. It continues every ten minutes.</p>` : ""}
${last && (last.failed.length || late) ? html`<p class="card err">Last nightly run ${last.at}${late ? ", which is too long ago" : ""}. Failed: ${last.failed.join(", ") || "nothing"}. Secrets check: ${last.canary}.</p>` : ""}
${table(["Project", "Status", "Purpose"], ps.map((p) => html`<tr><td><a href="/ui/project/${p.slug}">${p.name}</a></td><td>${p.status}</td><td>${p.purpose}</td></tr>`), "No projects yet. Ask Claude to create one.")}
${manages(c) ? html`<p><a href="/ui/project/">Without a project</a></p>` : ""}
<h2>Connect</h2><section><p>Claude: add a custom connector with this address and sign in with your mail.</p><pre>${env.PUBLIC_URL}/mcp</pre><p class="muted">Claude Code: <code>claude mcp add --transport http --scope user brain ${env.PUBLIC_URL}/mcp</code>, then <code>/mcp</code> to sign in.</p></section>`);
  }

  const proj = /^\/ui\/project\/([a-z0-9-]*)$/.exec(path);
  if (proj) {
    const slug = proj[1] || null;
    if (!may(slug)) throw new ToolError("No such project.");
    const p = slug ? (await all("SELECT * FROM projects WHERE slug = ?", slug))[0] : null;
    if (slug && !p) throw new ToolError("No such project.");
    const list = async (kind: Kind, label: string) => {
      const rows = await all(`SELECT id, ${label} AS label, updated_at, created_by FROM ${kind} WHERE project IS ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 500`, slug);
      return html`<h2>${LABEL[kind]}s</h2>${table(["", "Changed"], rows.map((r) => html`<tr><td><a href="/ui/entry/${kind}/${r.id}">${r.label || "(empty)"}</a></td><td class="muted">${r.updated_at}</td></tr>`), "None.")}`;
    };
    return show(p ? String(p.name) : "Without a project", html`<h1>${p ? p.name : "Without a project"}</h1>
${p ? html`<p>${p.purpose}</p><dl><dt>Status</dt><dd>${p.status}</dd><dt>Stack</dt><dd>${p.stack}</dd><dt>Git remotes</dt><dd>${p.remotes}</dd></dl><p><a href="/ui/history/projects/${p.slug}">History of the project</a> &middot; <a href="/ui/history/work_state/${p.slug}">History of the work state</a></p>` : ""}
${await list("notes", "title")}${await list("todos", "text")}${slug ? await list("roadmap_items", "phase || ': ' || outcome") : ""}${await list("files", "name")}`);
  }

  const entry = /^\/ui\/entry\/([a-z_]+)\/(\d+)$/.exec(path);
  if (entry && isKind(entry[1])) {
    const kind = entry[1], id = Number(entry[2]);
    const r = (await all(`SELECT * FROM ${kind} WHERE id = ?`, id))[0];
    if (!r || !may(r.project) || (r.deleted_at && c.role !== "owner")) throw new ToolError("No such entry.");
    const writes = manages(c) || c.projects.get(String(r.project)) === "write";
    return show(LABEL[kind], html`<h1>${r.title ?? r.text ?? r.name ?? r.outcome}</h1>
<dl>${Object.entries(r).filter(([k, v]) => !["title", "body", "r2_key"].includes(k) && v !== null && v !== "").map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
${r.body ? html`<section><pre>${r.body}</pre></section>` : ""}
<div class="row">${writes && !r.deleted_at ? button("/ui/delete", { kind, id }, "Delete", "bad") : ""}${c.role === "owner" && r.deleted_at ? button("/ui/restore", { kind, id }, "Restore") : ""}
<a href="/ui/history/${kind}/${id}">History</a></div>
${c.role === "owner" ? html`<h2>Purge</h2><section><p>Removes this entry and its whole history from brain and its backups, for example because a secret slipped in. Copies made with <code>brain export</code> and Cloudflare's D1 time travel (up to 30 days) are not reached.</p><form method="post" action="/ui/purge">${hidden({ kind, id })}<label for="sure">Type PURGE to confirm</label><input id="sure" name="sure" autocomplete="off"><button class="bad">Purge for good</button></form></section>` : ""}`);
  }

  const hist = /^\/ui\/history\/([a-z_]+)\/([^/]+)$/.exec(path);
  if (hist) {
    const entity = hist[1], k = safeDecode(hist[2]);
    const text = Object.hasOwn(entries.TEXT_TABLES, entity);
    if (!isKind(entity) && !text) throw new ToolError("No such entry.");
    if (text && entity !== "projects" && entity !== "work_state") owner(c);
    const cur = isKind(entity) ? (await all(`SELECT project, deleted_at FROM ${entity} WHERE id = ?`, Number(k)))[0] : { project: k, deleted_at: null };
    if (!cur || !may(cur.project) || (cur.deleted_at && c.role !== "owner")) throw new ToolError("No such entry.");
    const rows = (await all(`SELECT h.id, h.at, h.old_json, h.changed_by, h.project, u.name FROM history h LEFT JOIN users u ON u.id = h.changed_by
      WHERE h.entity = ? AND h.entity_key = ? ORDER BY h.id DESC LIMIT 100`, entity, k)).filter((r) => may(r.project)); // an entry may have lived in a project this person cannot see
    return show("History", html`<h1>History</h1><p class="muted">Each entry is the state before the change.</p>
${rows.length ? rows.map((r) => html`<section><h2>${r.at}, changed by ${r.changed_by === 1 ? env.OWNER_NAME : r.name ?? "unknown"}</h2><pre>${JSON.stringify(JSON.parse(String(r.old_json)), null, 1)}</pre>${c.role === "owner" ? button("/ui/revert", { id: Number(r.id) }, "Go back to this state") : ""}</section>`) : html`<p>Never changed.</p>`}
${text && c.role === "owner" ? html`<h2>Purge the history</h2><section><p>Forgets all older states, also in the backups. Change the current text first, if the secret is still in it.</p><form method="post" action="/ui/purge-history">${hidden({ entity, key: k })}<label for="sure">Type PURGE to confirm</label><input id="sure" name="sure" autocomplete="off"><button class="bad">Purge for good</button></form></section>` : ""}`);
  }

  if (path === "/ui/people") {
    manager(c);
    const ps = await people.listPeople(env);
    const projects = await all("SELECT slug, name FROM projects ORDER BY name");
    const access = (have: people.ProjectAccess[]) => projects.map((p) => {
      const a = have.find((x) => x.project === p.slug)?.access;
      return html`<label class="row"><select name="p:${p.slug}">${["", "read", "write"].map((v) => html`<option value="${v}"${(a ?? "") === v ? html` selected` : ""}>${v || "no access"}</option>`)}</select>${p.name}</label>`;
    });
    const roles = (r: string) => c.role === "owner" ? html`<label>Role<select name="role">${["member", "admin"].map((v) => html`<option${r === v ? html` selected` : ""}>${v}</option>`)}</select></label>` : html`<input type="hidden" name="role" value="member">`;
    return show("People", html`<h1>People</h1>${ps.map((p) => html`<section><h2>${p.name} <span class="muted">${p.role}</span></h2><p>${p.mails.join(", ")}</p>
${p.role === "owner" ? html`<p class="muted">The owner's mails are set in the deployment config.</p>` : p.role === "admin" && c.role !== "owner" ? "" : html`<details><summary>Change</summary><form method="post" action="/ui/person">${hidden({ mail: p.mails[0] })}<label>Name<input name="name" value="${p.name}" maxlength="100"></label>${roles(p.role)}${access(p.projects)}<button>Save</button></form>
<form method="post" action="/ui/remove-person">${hidden({ mail: p.mails[0] })}<button class="bad">Remove from this brain</button></form></details>`}
${c.role === "owner" ? button("/ui/reset-sign-in", { mail: p.mails[0] }, "Sign out everywhere and reset sign-in") : ""}</section>`)}
${c.role === "owner" ? (await people.lockedPeople(env)).map((p) => html`<section class="note"><h2>${p.name} <span class="muted">${p.role}, locked</span></h2><p>${p.mails} came back with a restored backup and cannot sign in until you decide.</p><div class="row">${button("/ui/unlock-person", { id: p.id }, "Let back in")}${button("/ui/drop-person", { id: p.id }, "Remove", "bad")}</div></section>`) : ""}
<h2>Invite</h2><section><form method="post" action="/ui/invite"><label>Mail<input name="mail" type="email" required></label><label>Name<input name="name" maxlength="100"></label>${roles("member")}${access([])}<button>Invite</button></form>
<p class="muted">brain sends no mail. Tell the person to add <code>${env.PUBLIC_URL}/mcp</code> as a connector and to sign in with this address.</p></section>`);
  }

  if (path === "/ui/secrets" && env.SECRETS) {
    manager(c);
    const s = await env.SECRETS.list(), g = await env.SECRETS.grants(null), ps = await people.listPeople(env);
    const who = (id: number) => ps.find((p) => p.id === id)?.name ?? `person ${id}`;
    const susp = g.filter((x) => x.suspended).length;
    return show("Secrets", html`<h1>Shared secrets</h1><p class="muted">Names only. Values stay in Bitwarden and reach people only through <code>brain run</code>. Ask Claude to link, grant or revoke.</p>
${susp ? html`<section class="note"><p>${susp} grants are suspended after a restore.</p>${c.role === "owner" ? button("/ui/confirm-grants", {}, "Confirm all of them") : ""}</section>` : ""}
${table(["Secret", "Project", "May use it"], s.map((x) => html`<tr><td>${x.name}</td><td>${x.project ?? "not linked"}</td><td>${g.filter((y) => y.secret_id === x.id).map((y) => who(y.user_id) + (y.suspended ? " (suspended)" : "")).join(", ")}</td></tr>`), "The shared Bitwarden project is empty.")}
<h2>Access log</h2>${table(["When", "Who", "What", "Secret"], (await env.SECRETS.log(200)).map((l) => html`<tr><td>${l.at}</td><td>${who(l.user_id)}</td><td>${l.action}</td><td>${l.name}</td></tr>`), "Nothing yet.")}`);
  }

  if (path === "/ui/keys") {
    owner(c);
    const ks = await all("SELECT id, name, purpose, created_at, last_used_at, revoked_at FROM api_keys ORDER BY revoked_at IS NOT NULL, id");
    return show("Keys", html`<h1>Keys</h1><p class="muted">For scripts of the owner. Each key does exactly one thing. Claude apps sign in and need no key.</p>
${table(["Name", "Purpose", "Created", "Last used", ""], ks.map((k) => html`<tr><td>${k.name}</td><td>${k.purpose}</td><td>${k.created_at}</td><td>${k.last_used_at ?? "never"}</td><td>${k.revoked_at ? "revoked" : button("/ui/revoke-key", { id: Number(k.id) }, "Revoke", "bad")}</td></tr>`), "No keys.")}
<h2>New key</h2><section><form method="post" action="/ui/new-key"><label>Name<input name="name" required maxlength="100"></label><label>Purpose<select name="purpose"><option value="knowledge">knowledge: like a Claude connection</option><option value="rules-read">rules-read: the session start hook</option><option value="export">export: full backup</option></select></label><button>Create</button></form></section>`);
  }

  if (path === "/ui/trash") {
    owner(c);
    const rows = (await Promise.all(KINDS.map(async (k) => (await all(`SELECT id, project, deleted_at FROM ${k} WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 200`)).map((r) => ({ ...r, kind: k }) as Row & { kind: Kind })))).flat();
    return show("Trash", html`<h1>Trash</h1><p class="muted">Deleted entries are removed for good after 30 days.</p>${table(["Entry", "Project", "Deleted", ""], rows.map((r) => html`<tr><td><a href="/ui/entry/${r.kind}/${r.id}">${LABEL[r.kind]} ${r.id}</a></td><td>${r.project}</td><td>${r.deleted_at}</td><td>${button("/ui/restore", { kind: r.kind, id: Number(r.id) }, "Restore")}</td></tr>`), "Empty.")}
<h2>History of rules, hooks and secret names</h2>${table(["", ""], (await all("SELECT DISTINCT entity, entity_key FROM history WHERE entity IN ('rules', 'hooks', 'secret_index') ORDER BY 1, 2 LIMIT 300")).map((r) => html`<tr><td>${r.entity}</td><td><a href="/ui/history/${r.entity}/${encodeURIComponent(String(r.entity_key))}">${r.entity_key}</a></td></tr>`), "None.")}`);
  }

  if (path === "/ui/log") {
    manager(c);
    const rows = await all("SELECT a.at, a.user_id, u.name, a.action, a.detail FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 500");
    return show("Log", html`<h1>Log</h1><p class="muted">Changes to people, rights, grants, keys and rules.</p>${table(["When", "Who", "What", ""], rows.map((r) => html`<tr><td>${r.at}</td><td>${r.user_id === 1 ? env.OWNER_NAME : r.name}</td><td>${r.action}</td><td>${r.detail}</td></tr>`), "Nothing yet.")}`);
  }
  throw new ToolError("No such page.");
}

async function post(req: Request, env: Env, ctx: ExecutionContext, c: Caller, path: string, f: Record<string, string>, show: Show): Promise<Response> {
  if (path === "/ui/logout") {
    await env.DB.prepare("DELETE FROM web_sessions WHERE token_sha256 = ?").bind(await sha256Hex(cookie(req, SESSION) ?? "")).run();
    return page("Signed out", html`<h1>Signed out</h1><p><a href="/ui/login">Sign in again</a></p>`, { headers: new Headers({ "Set-Cookie": setCookie(SESSION, "", 0) }) });
  }
  const id = Number(f.id);
  const projects = Object.entries(f).filter(([k, v]) => k.startsWith("p:") && (v === "read" || v === "write")).map(([k, v]) => ({ project: k.slice(2), access: v as "read" | "write" }));
  const role = f.role === "admin" ? "admin" as const : "member" as const;
  const done = async (title: string, ch: people.Change, back: string) => {
    const r = await ch.run() as { rotate_these_secrets?: string[]; warning?: string };
    if (r.warning) return show(title, html`<h1>${title}</h1><p>${ch.summary}</p><p class="card err">${r.warning}</p><p><a href="${back}">Back</a></p>`);
    return r.rotate_these_secrets?.length
      ? show(title, html`<h1>${title}</h1><p>${ch.summary}</p><p class="card err">This person has fetched these values. Rotate them: ${r.rotate_these_secrets.join(", ")}</p><p><a href="${back}">Back</a></p>`)
      : go(back);
  };
  const kind = f.kind ?? "";
  switch (path) {
    case "/ui/delete": case "/ui/restore": case "/ui/purge": {
      if (!isKind(kind) || !Number.isInteger(id)) throw new ToolError("No such entry.");
      if (path === "/ui/delete") {
        const r = await env.DB.prepare(`SELECT project FROM ${kind} WHERE id = ?`).bind(id).first<{ project: string | null }>();
        await entries.remove(env, c, kind, id);
        return go(`/ui/project/${r?.project ?? ""}`);
      }
      if (path === "/ui/restore") {
        await entries.restore(env, c, kind, id);
        return go(`/ui/entry/${kind}/${id}`);
      }
      owner(c);
      if (f.sure !== "PURGE") throw new ToolError("Type PURGE to confirm.");
      await entries.purge(env, kind, id);
      await audit(env, c, "purge", `${kind} ${id}`).run();
      ctx.waitUntil(scrubDumps(env));
      return go("/ui");
    }
    case "/ui/purge-history": {
      owner(c);
      if (f.sure !== "PURGE") throw new ToolError("Type PURGE to confirm.");
      await entries.purgeHistory(env, f.entity ?? "", f.key ?? "");
      await audit(env, c, "purge history", `${f.entity} ${f.key}`).run();
      ctx.waitUntil(scrubDumps(env));
      return go("/ui");
    }
    case "/ui/unlock-person": case "/ui/drop-person": await people.settleLocked(env, c, id, path === "/ui/unlock-person"); return go("/ui/people");
    case "/ui/revert": await entries.revert(env, c, id); return show("Done", html`<h1>Done</h1><p>The old state is the current one again. Nothing was lost: the state before is in the history.</p><p><a href="/ui">Back</a></p>`);
    case "/ui/invite": {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.mail ?? "") || f.mail.length > 200) throw new ToolError("Enter a valid mail address.");
      return done("Invited", await people.invite(env, c, { mail: f.mail, name: f.name, role, projects }), "/ui/people");
    }
    case "/ui/person": return done("Changed", await people.setPerson(env, c, { mail: f.mail, name: f.name, role, projects }), "/ui/people");
    case "/ui/remove-person": return done("Removed", await people.removePerson(env, c, { mail: f.mail }), "/ui/people");
    case "/ui/reset-sign-in": return done("Reset", await people.resetSignIn(env, c, { mail: f.mail }), "/ui/people");
    case "/ui/new-key": {
      owner(c);
      const purpose = f.purpose as Purpose;
      if (!["knowledge", "rules-read", "export"].includes(purpose) || !f.name?.trim()) throw new ToolError("Name and purpose are needed.");
      const key = `brain_${randomToken()}`;
      await env.DB.batch([
        env.DB.prepare("INSERT INTO api_keys (name, key_sha256, purpose) VALUES (?, ?, ?)").bind(f.name.trim().slice(0, 100), await sha256Hex(key), purpose),
        audit(env, c, "new key", `${f.name.trim().slice(0, 100)}: ${purpose}`),
      ]);
      return show("New key", html`<h1>New key</h1><p class="card note">Copy it now into Bitwarden. It is shown only this once, and brain stores only its hash.</p><section><pre>${key}</pre></section><p><a href="/ui/keys">Back</a></p>`);
    }
    case "/ui/revoke-key": {
      owner(c);
      await env.DB.batch([env.DB.prepare("UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").bind(id), audit(env, c, "revoke key", String(id))]);
      return go("/ui/keys");
    }
    case "/ui/confirm-grants": {
      owner(c);
      const n = await env.SECRETS?.confirmGrants(c.userId);
      await audit(env, c, "confirm grants", String(n)).run();
      return go("/ui/secrets");
    }
  }
  throw new ToolError("No such page.");
}
