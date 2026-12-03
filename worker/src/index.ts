import { ipOf, keyPurpose, limited, ownerCaller, tooMany } from "./auth";
import { dump, nightly, scrubDumps } from "./backup";
import type { Env } from "./env";
import { serveFile } from "./files";
import { mcp, oauth } from "./oauth";

// Must match the second entry of triggers.crons in wrangler.jsonc.
const SCRUB_CRON = "*/10 * * * *";
const noStore = { "Cache-Control": "no-store" };

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(req.url).pathname;

    if (/^Bearer\s+brain_/i.test(req.headers.get("Authorization") ?? "")) {
      const purpose = await keyPurpose(req, env, ctx);
      // Only failures are counted, so a flood of bad keys never locks out a valid one.
      if (!purpose) return (await limited(env, ipOf(req))) ? tooMany() : new Response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      const need = { "/mcp": "knowledge", "/rules": "rules-read", "/export": "export" }[path];
      if (!need) return new Response("not found", { status: 404 });
      if (need !== purpose) return new Response("forbidden", { status: 403 });
      if (path === "/mcp") return mcp(req, env, ownerCaller(env));
      if (req.method !== "GET") return new Response("method not allowed", { status: 405, headers: { Allow: "GET" } });
      if (path === "/export") return Response.json(await dump(env), { headers: noStore });
      const rules = await env.DB.prepare("SELECT key, body, version, sig FROM rules WHERE sig <> '' ORDER BY key").all();
      return Response.json({ rules: rules.results }, { headers: noStore });
    }
    if (path === "/rules" || path === "/export") {
      return (await limited(env, ipOf(req))) ? tooMany() : new Response("unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
    }
    if (path.startsWith("/files/")) {
      const r = await serveFile(req, env, path.slice("/files/".length));
      return r.status === 404 && (await limited(env, ipOf(req))) ? tooMany() : r;
    }
    if (path === "/oauth/register" || path === "/oauth/token") {
      const l = path === "/oauth/register" ? env.SIGNIN_LIMIT : env.AUTH_LIMIT;
      if (!(await l.limit({ key: `${path}:${ipOf(req)}` })).success) return tooMany();
    }
    const r = await oauth(env).fetch(req, env as any, ctx);
    // An expired dashboard session answers 401 to several calls at once; those must not eat the IP's sign-in budget.
    return r.status === 401 && !path.startsWith("/dashboard/") && (await limited(env, ipOf(req))) ? tooMany() : r;
  },

  async scheduled(c: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    // The frequent run only continues an unfinished purge; locally and by hand everything runs.
    if (c.cron === SCRUB_CRON) return void (await scrubDumps(env));
    await nightly(env);
    await oauth(env).purgeExpiredData(env as any).catch((e) => console.error("oauth purge", e));
  },
} satisfies ExportedHandler<Env>;
