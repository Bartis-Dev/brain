import { z } from "zod";
import { audit, type Caller, limited, needProject, tooMany } from "./auth";
import { type Env, publicText, ToolError } from "./env";
import { looksSecret } from "./guard";

const Rule = z.object({ key: z.string().min(1).max(200), body: z.string().min(1).max(200_000), version: z.number().int().positive(), sig: z.string().regex(/^[0-9a-f]{64}$/) });
const Hook = z.object({ key: z.string().min(1).max(200), body: z.string().min(1).max(200_000), purpose: z.string().max(2000).default("") });

/** Only reachable with a token of the CLI client (scope `secrets`). */
export async function cliApi(req: Request, env: Env, c: Caller, path: string): Promise<Response> {
  const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { "Cache-Control": "no-store" } });
  try {
    if (await limited(env, `cli:${c.userId}`)) return tooMany();
    if (path === "/me" && req.method === "GET") {
      return json({ brain: env.BRAIN_NAME, owner: env.OWNER_NAME, name: c.name, role: c.role, projects: [...c.projects.keys()], secrets: !!env.SECRETS });
    }
    if (path === "/secrets" && req.method === "POST") {
      const { project } = z.object({ project: z.string().min(1).max(63) }).parse(await req.json());
      await needProject(env, c, project, "read");
      if (!env.SECRETS) throw new ToolError("This brain runs without secrets.");
      return json({ values: await env.SECRETS.fetchValues(c.userId, project, c.role === "owner") });
    }
    if (c.role !== "owner") return json({ error: "Only the owner can do this." }, 403);
    if (path === "/rules" && req.method === "GET") {
      return json({ rules: (await env.DB.prepare("SELECT key, version FROM rules ORDER BY key").all()).results });
    }
    if (path === "/rules" && req.method === "PUT") {
      const r = Rule.parse(await req.json());
      if (looksSecret(r.body) || looksSecret(r.key)) throw new ToolError("This looks like it contains a secret value.");
      const old = await env.DB.prepare("SELECT version FROM rules WHERE key = ?").bind(r.key).first<{ version: number }>();
      const res = old
        ? await env.DB.prepare("UPDATE rules SET body = ?, version = ?, sig = ?, updated_at = datetime('now'), updated_by = ? WHERE key = ? AND version < ?")
          .bind(r.body, r.version, r.sig, c.userId, r.key, r.version).run()
        : await env.DB.prepare("INSERT OR IGNORE INTO rules (key, body, version, sig, created_by, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?5)")
          .bind(r.key, r.body, r.version, r.sig, c.userId).run();
      if (!res.meta.changes) throw new ToolError(`brain already has version ${old?.version ?? "?"}. Pull first.`);
      await audit(env, c, "push rules", `${r.key} version ${r.version}`).run();
      return json({ key: r.key, version: r.version });
    }
    if (path === "/hooks" && req.method === "PUT") {
      const h = Hook.parse(await req.json());
      if (looksSecret(h.body) || looksSecret(h.key) || looksSecret(h.purpose)) throw new ToolError("This looks like it contains a secret value.");
      await env.DB.prepare(`INSERT INTO hooks (key, body, purpose, created_by, updated_by) VALUES (?1, ?2, ?3, ?4, ?4)
        ON CONFLICT (key) DO UPDATE SET body = ?2, purpose = ?3, updated_by = ?4, updated_at = datetime('now'), version = version + 1`).bind(h.key, h.body, h.purpose, c.userId).run();
      await audit(env, c, "push hook", h.key).run();
      return json({ key: h.key });
    }
    return json({ error: "not found" }, 404);
  } catch (e) {
    const text = publicText(e);
    if (text) return json({ error: text }, 400);
    if (e instanceof z.ZodError || e instanceof SyntaxError) return json({ error: "Invalid request." }, 400);
    console.error("cli", path, e);
    return json({ error: "Not available right now." }, 503);
  }
}
