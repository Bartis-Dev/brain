import { purge, TEXT_TABLES } from "./entries";
import { type Env, type Kind, KINDS } from "./env";

// Left out on purpose: api_keys, web_sessions, pending_changes, file_links (they help authenticate) and settings (per deployment).
const TABLES = ["users", "user_mails", "sign_ins", "user_projects", "projects", "roadmap_items", "todos", "notes", "rules", "hooks",
  "secret_index", "work_state", "files", "history", "audit", "purges"];

type Dump = { exported_at: string; tables: Record<string, Record<string, unknown>[]>; secrets: Record<string, unknown[]> | null };

export async function dump(env: Env): Promise<Dump> {
  // One batch is one transaction, so the dump is consistent.
  const res = await env.DB.batch([...TABLES.map((t) => env.DB.prepare(`SELECT * FROM ${t}`)), env.DB.prepare("SELECT datetime('now') AS at")]);
  const tables = Object.fromEntries(TABLES.map((t, i) => [t, res[i].results as Record<string, unknown>[]]));
  const exported_at = (res[TABLES.length].results[0] as { at: string }).at;
  // Knowledge must still be saved when brain-secrets is down or not configured.
  const secrets = env.SECRETS ? await env.SECRETS.dump().catch((e) => (console.error("secrets dump", e), null)) : null;
  return { exported_at, tables, secrets };
}

type Purge = { entity: string; entity_key: string; at: string };

function scrub(d: Dump, p: Purge): void {
  const drop = (t: string, f: (r: Record<string, unknown>) => boolean) => { d.tables[t] = (d.tables[t] ?? []).filter((r) => !f(r)); };
  const [entity, only] = p.entity.startsWith("history:") ? [p.entity.slice(8), true] : [p.entity, false];
  drop("history", (r) => r.entity === entity && String(r.entity_key) === p.entity_key);
  if (!only) drop(entity, (r) => String(r.id) === p.entity_key);
  else if (entity === "projects") { // other rows depend on it, so only its texts go
    for (const r of d.tables.projects ?? []) if (r.slug === p.entity_key) Object.assign(r, { purpose: "", stack: "", paths: "", links: "" });
  } else if (Object.hasOwn(TEXT_TABLES, entity)) drop(entity, (r) => String(r[TEXT_TABLES[entity]]) === p.entity_key);
}

/** Takes purged entries out of the stored dumps, a few dumps per run to stay within the limits of the free plan.
 *  A dump remembers the time up to which it has seen purges (not a rowid: restore.py renumbers those). Returns how many dumps are left. */
export async function scrubDumps(env: Env): Promise<number> {
  const [rows, clock] = await env.DB.batch([
    env.DB.prepare("SELECT entity, entity_key, at FROM purges WHERE at > datetime('now', '-32 days') ORDER BY at"),
    env.DB.prepare("SELECT datetime('now') AS at"),
  ]);
  const purges = rows.results as Purge[];
  const now = (clock.results[0] as { at: string }).at;
  const last = purges.at(-1)?.at ?? "";
  // A purge in the same second as the mark may have come after the dump or the run, so it counts as unseen (applying twice is harmless).
  // Older dumps carry a purge rowid instead of a time; "5" would sort after "2026-…", so anything that is not a date counts as unseen.
  const seen = (o: { customMetadata?: Record<string, string> }) => (o.customMetadata?.scrubbed ?? "").includes("-") ? o.customMetadata!.scrubbed : "";
  const todo = last ? (await env.BACKUP.list({ prefix: "db/", include: ["customMetadata"] })).objects.filter((o) => seen(o) <= last) : [];
  for (const o of todo.slice(0, 2)) {
    const d = await (await env.BACKUP.get(o.key))?.json<Dump>();
    if (!d) continue;
    for (const p of purges.filter((p) => p.at >= seen(o) && p.at >= d.exported_at)) scrub(d, p);
    await env.BACKUP.put(o.key, JSON.stringify(d), { customMetadata: { scrubbed: now } });
  }
  const left = Math.max(0, todo.length - 2);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('scrub_pending', ?)").bind(String(left)).run();
  return left;
}

const DAY = 86400_000;

export async function nightly(env: Env): Promise<void> {
  const failed: string[] = [];
  const step = async (name: string, f: () => Promise<unknown>) => {
    try { await f(); } catch (e) { failed.push(name); console.error("nightly", name, e); }
  };
  // First the backup: nothing below may use up the limits before it.
  await step("dump", async () => {
    const d = await dump(env);
    await env.BACKUP.put(`db/${d.exported_at.slice(0, 10)}.json`, JSON.stringify(d), { customMetadata: { scrubbed: d.exported_at } });
    if (env.SECRETS && !d.secrets) failed.push("secrets dump");
  });
  await step("old dumps", async () => {
    // By name: rewriting a dump changes its upload date.
    const limit = `db/${new Date(Date.now() - 31 * DAY).toISOString().slice(0, 10)}`;
    const old = (await env.BACKUP.list({ prefix: "db/" })).objects.map((o) => o.key).filter((k) => k < limit);
    if (old.length) await env.BACKUP.delete(old);
  });
  await step("expired rows", () => env.DB.batch([
    env.DB.prepare("DELETE FROM web_sessions WHERE expires_at < datetime('now')"),
    env.DB.prepare("DELETE FROM pending_changes WHERE expires_at < datetime('now')"),
    env.DB.prepare("DELETE FROM file_links WHERE expires_at < datetime('now')"),
  ]));
  await step("purge deleted", async () => {
    // ponytail: ten per night; whoever deletes more gets them purged later, never lost.
    const old = await env.DB.prepare(
      `${KINDS.map((k) => `SELECT '${k}' AS kind, id FROM ${k} WHERE deleted_at < datetime('now', '-30 days')`).join(" UNION ALL ")}
       UNION ALL SELECT 'files', id FROM files WHERE size IS NULL AND deleted_at IS NULL AND created_at < datetime('now', '-1 day') LIMIT 10`,
    ).all<{ kind: Kind; id: number }>();
    for (const r of old.results) await purge(env, r.kind, r.id);
  });
  await step("file copies", async () => {
    // ponytail: five new files per night on the free plan's request limit; raise it on a paid plan.
    const rows = (await env.DB.prepare("SELECT id, r2_key FROM files WHERE size IS NOT NULL AND backed_up = 0 ORDER BY id LIMIT 5").all<{ id: number; r2_key: string }>()).results;
    for (const r of rows) {
      const o = await env.FILES.get(r.r2_key);
      if (!o) { failed.push(`file ${r.id} is missing`); continue; }
      await env.BACKUP.put(`files/${r.r2_key}`, o.body);
      // A purge between the read and the put has already deleted the copy; drop the one just written.
      if (!await env.DB.prepare("SELECT 1 FROM files WHERE id = ?").bind(r.id).first()) { await env.BACKUP.delete(`files/${r.r2_key}`); continue; }
      await env.DB.prepare("UPDATE files SET backed_up = 1 WHERE id = ?").bind(r.id).run();
    }
  });
  await step("scrub dumps", () => scrubDumps(env));
  let canary = "off";
  if (env.SECRETS) await step("secrets canary", async () => { canary = await env.SECRETS!.canary(); if (canary.startsWith("error")) failed.push("secrets canary"); });
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('nightly', ?)")
    .bind(JSON.stringify({ at: new Date().toISOString(), failed, canary })).run();
}
