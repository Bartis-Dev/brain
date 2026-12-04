import { AuthorizationError, authorizationErrorRedirect, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { type Caller, callerByMail, ipOf, tooMany } from "./auth";
import { cliApi } from "./cli";
import { dashboard } from "./dashboard";
import type { Env } from "./env";
import { html, page } from "./html";
import { authorizeUrl, finish, newUpstream, providers, SignInConfigError, type Upstream } from "./oidc";
import { createServer } from "./tools";

type OAuthEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };
interface Props { mail: string; userId: number; at: number }

/** The only client that may hold the scope `secrets`. Created once; its redirect is loopback only. */
export async function cliClientId(env: OAuthEnv): Promise<string> {
  const have = () => env.DB.prepare("SELECT value FROM settings WHERE key = 'cli_client_id'").first<{ value: string }>();
  const old = await have();
  if (old) return old.value;
  const c = await env.OAUTH_PROVIDER.createClient({ clientName: "brain CLI", redirectUris: ["http://127.0.0.1/callback"], tokenEndpointAuthMethod: "none" });
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('cli_client_id', ?)").bind(c.clientId).run();
  return (await have())!.value;
}

/** Token -> person, read per request, so a removed person or a reset sign-in is out at once. */
async function callerOf(env: Env, p: Props): Promise<Caller | null> {
  const c = await callerByMail(env, p.mail);
  return c && c.userId === p.userId && p.at >= c.tokensAfter ? c : null;
}

// brain sends nothing unprompted, so the optional GET stream is refused (the spec allows 405); clients held it open for nothing.
export const mcp = (req: Request, env: Env, c: Caller) => req.method === "GET"
  ? Promise.resolve(new Response("method not allowed", { status: 405, headers: { Allow: "POST" } }))
  : createMcpHandler(() => createServer(env, c)).fetch(req);

// A fresh isolate spends ~20 ms of CPU initialising the MCP SDK and zod on its first request, which alone breaks the
// Free plan's 10 ms per request. Running one request at load time moves that into startup, which has its own 1 s limit.
// It touches no binding; if the runtime refuses anything here, the error is ignored and requests just stay slower.
try {
  const warm = { BRAIN_NAME: "", OWNER_NAME: "", PUBLIC_URL: "https://warm.invalid" } as Env;
  const who: Caller = { userId: 1, name: "", role: "owner", mail: "", projects: new Map() };
  void mcp(new Request("https://warm.invalid/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
  }), warm, who).then((r) => r.text()).catch(() => undefined);
} catch { /* see above */ }

const api = {
  async fetch(req: Request, env: OAuthEnv, ctx: ExecutionContext & { props: Props; auth?: { scope: string[]; clientId: string } }): Promise<Response> {
    const path = new URL(req.url).pathname;
    const isCli = path.startsWith("/mcp/cli/");
    const c = await callerOf(env, ctx.props);
    if (!c) return new Response("not a member of this brain (any more)", { status: 403 });
    const need = isCli ? "secrets" : "brain";
    // The client id is checked too: whatever else may ever grant scopes, values only go to the CLI.
    if (!ctx.auth?.scope.includes(need) || (isCli && ctx.auth.clientId !== (await cliClientId(env)))) {
      return new Response("this token has no access here", { status: 403 });
    }
    if (isCli) return cliApi(req, env, c, path.slice("/mcp/cli".length));
    if (path !== "/mcp") return new Response("not found", { status: 404 });
    return mcp(req, env, c);
  },
};

const message = (status: number, title: string, text: string, headers?: Headers) =>
  page(title, html`<h1>${title}</h1><p>${text}</p>`, { status, headers });

const pages = {
  async fetch(req: Request, env: OAuthEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url), oauth = env.OAUTH_PROVIDER;
    try {
      if (url.pathname === "/cli/config") return Response.json({ client_id: await cliClientId(env), resource: `${env.PUBLIC_URL}/mcp`, brain: env.BRAIN_NAME });
      if (url.pathname === "/authorize" || url.pathname === "/callback") {
        // Each new sign-in writes to KV, whose daily quota is small on the free plan.
        if (!(await env.SIGNIN_LIMIT.limit({ key: ipOf(req) })).success) return tooMany();
      }
      if (url.pathname === "/authorize" && req.method === "GET") {
        const ps = providers(env), r = await oauth.parseAuthRequest(req), d = await oauth.describeConsent(r), c = await oauth.beginConsent(r);
        const cli = r.clientId === (await cliClientId(env));
        return page("Connect", html`<h1>Connect to ${env.BRAIN_NAME}?</h1>
<p><b>${d.clientName}</b>${d.clientDomain ? html` from <b>${d.clientDomain}</b>` : ""} wants to ${cli ? "use the shared secrets you were granted on this device" : "read and write what you may see in this brain"}.</p>
<dl><dt>It sends you back to</dt><dd><code>${d.redirectHost}</code>${d.redirectIsLoopback ? " (a program on this device)" : ""}</dd></dl>
<p class="muted">Only continue if you started this yourself just now.</p>
<form method="post" action="${url.pathname + url.search}"><input type="hidden" name="handle" value="${c.handle}">
${ps.length === 1 ? html`<button name="do" value="yes">Connect</button>` : ps.map((x) => html`<button name="p" value="${x.id}">Connect with ${x.name}</button> `)}<button name="do" value="no" class="quiet">Cancel</button></form>`, { headers: c.headers, formTargets: true });
      }
      if (url.pathname === "/authorize" && req.method === "POST") {
        if (req.headers.get("Origin") !== env.PUBLIC_URL) return message(403, "Refused", "This form was not sent from this site.");
        const form = await req.formData(), handle = String(form.get("handle")), ps = providers(env), pid = form.get("p");
        const chosen = pid === null ? (form.get("do") === "yes" && ps.length === 1 ? ps[0] : null) : ps.find((x) => x.id === pid);
        if (form.get("do") !== "no" && !chosen) return message(400, "Unknown provider", "Please start connecting again from your Claude app.");
        if (form.get("do") === "no") {
          const no = await oauth.denyConsent(req, handle);
          return new Response(null, { status: 302, headers: no.headers });
        }
        const ok = await oauth.approveConsent(req, handle);
        const data = newUpstream(chosen!.id);
        const { state, headers } = await oauth.beginUpstream(ok.request, { data, headers: ok.headers });
        headers.set("Location", await authorizeUrl(chosen!, `${env.PUBLIC_URL}/callback`, state, data));
        return new Response(null, { status: 302, headers });
      }
      if (url.pathname === "/callback") {
        const { request: orig, data, headers } = await oauth.finishUpstream<Upstream>(req);
        const code = url.searchParams.get("code");
        if (!code) {
          headers.set("Location", authorizationErrorRedirect(orig, "access_denied"));
          return new Response(null, { status: 302, headers });
        }
        const s = await finish(env, `${env.PUBLIC_URL}/callback`, code, data);
        if ("refused" in s) return message(403, "Not signed in", s.refused, headers);
        const cli = orig.clientId === (await cliClientId(env));
        const { redirectTo } = await oauth.completeAuthorization({
          // Every device shares the CLI client; signing in on one must not sign the others out.
          revokeExistingGrants: false,
          request: orig, userId: String(s.caller.userId), metadata: { client: orig.clientId },
          scope: [cli ? "secrets" : "brain", ...orig.scope.filter((x) => x === "offline_access")],
          props: { mail: s.caller.mail, userId: s.caller.userId, at: Date.now() } satisfies Props,
        });
        headers.set("Location", redirectTo);
        return new Response(null, { status: 302, headers });
      }
      return await dashboard(req, env, ctx);
    } catch (e) {
      if (e instanceof SignInConfigError) {
        // The reason names variables only, but strangers reach this page: details go to the log.
        console.error("sign-in config", e.message);
        return message(500, "Sign-in is not set up correctly", "The owner has to fix the sign-in configuration. The Worker's log has the reason.");
      }
      if (e instanceof AuthorizationError) return message(400, "This page has expired", "Please start connecting again from your Claude app.");
      console.error(e);
      return message(400, "That did not work", "The request was not valid or the sign-in provider is not reachable. Please try again.");
    }
  },
};

let provider: OAuthProvider<OAuthEnv> | null = null;

export function oauth(env: Env): OAuthProvider<OAuthEnv> {
  return (provider ??= new OAuthProvider<OAuthEnv>({
    apiRoute: "/mcp", apiHandler: api as any, defaultHandler: pages as any,
    authorizeEndpoint: "/authorize", tokenEndpoint: "/oauth/token", clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: ["brain", "secrets", "offline_access"], requiredScopes: ["brain"], clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 3600, refreshTokenTTL: 90 * 86400, refreshTokenIdleTTL: 90 * 86400,
    resourceMetadata: { resource: `${env.PUBLIC_URL}/mcp`, authorization_servers: [env.PUBLIC_URL], resource_name: env.BRAIN_NAME },
  }));
}
