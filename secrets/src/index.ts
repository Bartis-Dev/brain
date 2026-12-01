import { WorkerEntrypoint } from "cloudflare:workers";
import type { SecretsApi } from "../../worker/src/secrets";
import { login } from "./bitwarden";

interface Env {
  DB: D1Database;
  /** Access token of a machine account that can read one Bitwarden project and nothing else. Entered by the owner. */
  BWS_TOKEN?: string;
  BW_IDENTITY_URL: string;
  BW_API_URL: string;
}

// Without this binding to a name there is no way in: no route, no workers.dev, and fetch answers 404.
export default { fetch: () => new Response("not found", { status: 404 }) };

/** The text after "secrets:" is shown to users, so it never contains details of a failure. */
const fail = (text: string) => new Error(`secrets: ${text}`);

export class Secrets extends WorkerEntrypoint<Env> implements SecretsApi {
  private async bw() {
    if (!this.env.BWS_TOKEN) throw fail("The owner has not connected Bitwarden yet.");
    try {
      return await login(this.env.BWS_TOKEN.trim(), this.env.BW_IDENTITY_URL, this.env.BW_API_URL);
    } catch (e) {
      console.error("bitwarden login", String(e));
      throw fail("Bitwarden is not reachable or refused the sign-in.");
    }
  }
  private logRow(user: number, action: string, id: string, name: string) {
    return this.env.DB.prepare("INSERT INTO log (user_id, action, secret_id, name) VALUES (?, ?, ?, ?)").bind(user, action, id, name);
  }

  async list() {
    const all = await (await this.bw()).list();
    const links = new Map((await this.env.DB.prepare("SELECT secret_id, project FROM links").all<{ secret_id: string; project: string }>()).results.map((l) => [l.secret_id, l.project]));
    return all.map((s) => ({ ...s, project: links.get(s.id) ?? null })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A secret that changes project loses its grants: they were given for another project. */
  async link(id: string, project: string | null, by: number) {
    // Detaching must also work when the secret is gone from Bitwarden.
    const s = project ? (await (await this.bw()).list()).find((x) => x.id === id)
      : await this.env.DB.prepare("SELECT name FROM links WHERE secret_id = ?").bind(id).first<{ name: string }>();
    if (!s) throw fail("No such shared secret.");
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM grants WHERE secret_id = ?").bind(id),
      this.env.DB.prepare("DELETE FROM links WHERE secret_id = ?").bind(id),
      ...(project ? [this.env.DB.prepare("INSERT INTO links (secret_id, name, project) VALUES (?, ?, ?)").bind(id, s.name, project)] : []),
      this.logRow(by, `link ${project ?? "none"}`, id, s.name),
    ]);
    return (await this.env.DB.prepare("SELECT DISTINCT user_id FROM log WHERE secret_id = ? AND action = 'fetched'").bind(id)
      .all<{ user_id: number }>()).results.map((r) => r.user_id);
  }

  async links(project: string | null) {
    return (await this.env.DB.prepare("SELECT secret_id AS id, name, project FROM links WHERE (?1 IS NULL OR project = ?1) ORDER BY name").bind(project)
      .all<{ id: string; name: string; project: string }>()).results;
  }

  async grant(user: number, ids: string[], by: number) {
    const arg = JSON.stringify([...new Set(ids)]);
    const n = await this.env.DB.prepare("SELECT COUNT(*) AS n FROM links WHERE secret_id IN (SELECT value FROM json_each(?))").bind(arg).first<{ n: number }>();
    if (n?.n !== new Set(ids).size) throw fail("No such shared secret.");
    await this.env.DB.batch([
      this.env.DB.prepare("INSERT OR REPLACE INTO grants (user_id, secret_id, granted_by) SELECT ?1, value, ?2 FROM json_each(?3)").bind(user, by, arg),
      this.env.DB.prepare("INSERT INTO log (user_id, action, secret_id, name) SELECT ?1, ?2, secret_id, name FROM links WHERE secret_id IN (SELECT value FROM json_each(?3))")
        .bind(user, `granted by ${by}`, arg),
    ]);
  }

  async revoke(user: number, ids: string[] | null, by: number) {
    const arg = ids && JSON.stringify(ids);
    const which = "user_id = ?1 AND (?2 IS NULL OR secret_id IN (SELECT value FROM json_each(?2)))";
    await this.env.DB.batch([
      this.env.DB.prepare(`INSERT INTO log (user_id, action, secret_id, name) SELECT g.user_id, ?3, g.secret_id, l.name FROM grants g JOIN links l ON l.secret_id = g.secret_id
        WHERE ${which.replace("user_id", "g.user_id").replace("secret_id IN", "g.secret_id IN")}`).bind(user, arg, `revoked by ${by}`),
      this.env.DB.prepare(`DELETE FROM grants WHERE ${which}`).bind(user, arg),
    ]);
    // Everything ever fetched counts, also from grants that ended earlier.
    return (await this.env.DB.prepare(
      "SELECT DISTINCT name FROM log WHERE user_id = ?1 AND action = 'fetched' AND (?2 IS NULL OR secret_id IN (SELECT value FROM json_each(?2))) ORDER BY name",
    ).bind(user, arg).all<{ name: string }>()).results.map((r) => r.name);
  }

  async grants(user: number | null) {
    return (await this.env.DB.prepare(
      "SELECT g.user_id, g.secret_id, l.name, l.project, g.suspended FROM grants g JOIN links l ON l.secret_id = g.secret_id WHERE (?1 IS NULL OR g.user_id = ?1) ORDER BY g.user_id, l.name",
    ).bind(user).all<{ user_id: number; secret_id: string; name: string; project: string; suspended: number }>()).results;
  }

  async confirmGrants(by: number) {
    const r = await this.env.DB.prepare("UPDATE grants SET suspended = 0 WHERE suspended = 1").run();
    await this.logRow(by, "confirmed grants", "", "").run();
    return r.meta.changes;
  }

  async log(limit: number) {
    return (await this.env.DB.prepare("SELECT at, user_id, action, name FROM log ORDER BY id DESC LIMIT ?").bind(limit)
      .all<{ at: string; user_id: number; action: string; name: string }>()).results;
  }

  async fetchValues(user: number, project: string, owner: boolean) {
    const rows = (await this.env.DB.prepare(
      `SELECT l.secret_id AS id, l.name FROM links l WHERE l.project = ?1 AND (?3 OR EXISTS
         (SELECT 1 FROM grants g WHERE g.secret_id = l.secret_id AND g.user_id = ?2 AND g.suspended = 0)) ORDER BY l.name LIMIT 41`,
    ).bind(project, user, Number(owner)).all<{ id: string; name: string }>()).results;
    if (!rows.length) throw fail("You were not granted any secret of this project.");
    // A Worker on the free plan may make 50 requests; a program with some variables missing would be worse than an error.
    if (rows.length > 40) throw fail("More than 40 secrets at once are not supported. Split the project or grant fewer.");
    const bw = await this.bw();
    // Logged before the values leave, so a fetch can be too much in the log but never missing.
    await this.env.DB.batch(rows.map((r) => this.logRow(user, "fetched", r.id, r.name)));
    try {
      return await Promise.all(rows.map((r) => bw.secret(r.id)));
    } catch (e) {
      console.error("bitwarden read", String(e));
      throw fail("Bitwarden did not return a value.");
    }
  }

  async dump() {
    const t = ["links", "grants", "log"];
    const r = await this.env.DB.batch(t.map((x) => this.env.DB.prepare(`SELECT * FROM ${x}`)));
    return Object.fromEntries(t.map((x, i) => [x, r[i].results]));
  }

  /** Daily proof that the protocol still works. Returns a state, never a value. */
  async canary() {
    if (!this.env.BWS_TOKEN) return "off: no Bitwarden token yet";
    try {
      const bw = await this.bw(), all = await bw.list();
      if (!all.length) return "ok, the shared project is empty";
      await bw.secret(all[0].id);
      return "ok";
    } catch (e) {
      console.error("canary", String(e));
      return "error";
    }
  }
}
