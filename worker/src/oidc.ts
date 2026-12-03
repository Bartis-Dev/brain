import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";
import { type Caller, callerByMail } from "./auth";
import { type Env, normMail, randomToken } from "./env";

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
export interface Provider { id: string; name: string; issuer: string; clientId: string; secret: string; trustEmail: boolean }
/** `provider` is an id from the config; it only ever comes from state the Worker stored or signed, never from a callback query. */
export interface Upstream { verifier: string; nonce: string; provider: string }

/** The sign-in config is wrong. The text names variables, never values, and may be shown on the sign-in pages. */
export class SignInConfigError extends Error {}

const ID = /^[a-z0-9-]{1,32}$/;

function parse(env: Env, raw: unknown): Provider[] {
  let list = raw;
  // wrangler passes a JSON value in `vars` as it is; a var set in the dashboard is text.
  if (typeof raw === "string") try { list = JSON.parse(raw); } catch { throw new SignInConfigError("OIDC_PROVIDERS is not valid JSON."); }
  if (!Array.isArray(list) || !list.length) throw new SignInConfigError("OIDC_PROVIDERS must be a list with at least one provider.");
  const out: Provider[] = [];
  for (const [i, x] of list.entries()) {
    const at = `OIDC_PROVIDERS entry ${i + 1}`, str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
    const id = str(x?.id), name = str(x?.name), issuer = str(x?.issuer), clientId = str(x?.client_id);
    if (!id || !ID.test(id)) throw new SignInConfigError(`${at}: "id" must match ${ID.source}.`);
    if (!name || name.length > 60) throw new SignInConfigError(`${at} (${id}): "name" is missing or longer than 60 characters.`);
    if (!clientId) throw new SignInConfigError(`${at} (${id}): "client_id" is missing.`);
    if (x.trust_email !== undefined && typeof x.trust_email !== "boolean") throw new SignInConfigError(`${at} (${id}): "trust_email" must be true or false.`);
    out.push({ id, name, issuer: checkIssuer(issuer, `${at} (${id})`), clientId, secret: "", trustEmail: x.trust_email === true });
  }
  for (const [k, what] of [["id", "id"], ["issuer", "issuer"]] as const) {
    if (new Set(out.map((p) => p[k])).size !== out.length) throw new SignInConfigError(`OIDC_PROVIDERS: two providers share the same ${what}.`);
  }
  return out.map((p) => {
    const name = `OIDC_SECRET_${p.id.toUpperCase().replace(/-/g, "_")}`, secret = (env as unknown as Record<string, string | undefined>)[name];
    if (!secret) throw new SignInConfigError(`Provider ${p.id}: the secret ${name} is not set.`);
    return { ...p, secret };
  });
}

const checkIssuer = (v: string | null, at: string) => {
  let u: URL | null = null;
  try { u = new URL(v ?? ""); } catch { /* reported below */ }
  // Plain http only for a provider on this machine (tests, local setups).
  if (!v || !u || (u.protocol !== "https:" && !(u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname)))) throw new SignInConfigError(`${at}: "issuer" must be an https address.`);
  return v;
};

/** The configured providers in chooser order. Without OIDC_PROVIDERS the old single-provider variables form the provider `default`. */
export function providers(env: Env): Provider[] {
  if (env.OIDC_PROVIDERS !== undefined && env.OIDC_PROVIDERS !== "") return parse(env, env.OIDC_PROVIDERS);
  if (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) throw new SignInConfigError("No sign-in provider is configured (OIDC_PROVIDERS).");
  return [{ id: "default", name: "Default provider", issuer: checkIssuer(env.OIDC_ISSUER, "OIDC_ISSUER"), clientId: env.OIDC_CLIENT_ID, secret: env.OIDC_CLIENT_SECRET, trustEmail: env.OIDC_TRUST_EMAIL === "1" }];
}

const cache = new Map<string, { at: number; d: Discovery }>();

async function discover(p: Provider): Promise<Discovery> {
  const c = cache.get(p.issuer);
  if (c && Date.now() - c.at < 3600_000) return c.d;
  const r = await fetch(`${p.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
  if (!r.ok) throw new Error(`OIDC discovery HTTP ${r.status}`);
  const d = await r.json<Discovery>();
  if (d.issuer !== p.issuer) throw new Error("OIDC issuer mismatch");
  cache.set(p.issuer, { at: Date.now(), d });
  return d;
}

export const newUpstream = (provider: string): Upstream => ({ verifier: randomToken(48), nonce: randomToken(), provider });

export async function authorizeUrl(p: Provider, redirect: string, state: string, u: Upstream): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(u.verifier)));
  const challenge = btoa(String.fromCharCode(...h)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  return `${(await discover(p)).authorization_endpoint}?` + new URLSearchParams({
    response_type: "code", client_id: p.clientId, redirect_uri: redirect, scope: "openid email",
    state, nonce: u.nonce, code_challenge_method: "S256", code_challenge: challenge,
  });
}

export type SignIn = { caller: Caller } | { refused: string };

/** Exchanges the code, verifies the identity against the provider chosen at the start and decides whether this person is in the brain. */
export async function finish(env: Env, redirect: string, code: string, u: Upstream): Promise<SignIn> {
  const p = providers(env).find((x) => x.id === u.provider);
  if (!p) return { refused: "This sign-in provider is not available any more. Please start again." };
  const d = await discover(p);
  const t = await fetch(d.token_endpoint, { method: "POST", body: new URLSearchParams({
    grant_type: "authorization_code", code, redirect_uri: redirect,
    client_id: p.clientId, client_secret: p.secret, code_verifier: u.verifier,
  }) });
  if (!t.ok) {
    console.error("token exchange", p.id, t.status);
    return { refused: "The sign-in provider did not accept the sign-in. Please try again." };
  }
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify((await t.json<{ id_token: string }>()).id_token, createRemoteJWKSet(new URL(d.jwks_uri)), {
      audience: p.clientId, issuer: p.issuer, requiredClaims: ["sub", "exp"],
    }));
  } catch (e) {
    // A token of another provider or client ends here: wrong issuer, audience or signature.
    console.error("id token", p.id, e instanceof Error ? e.name : "error");
    return { refused: "The identity from the sign-in provider could not be verified." };
  }
  if (payload.nonce !== u.nonce || typeof payload.email !== "string" || !payload.sub) return { refused: "The sign-in provider returned an incomplete identity." };
  if (payload.email_verified !== true && !(p.trustEmail && payload.email_verified === undefined)) {
    return { refused: "The sign-in provider has not verified this mail address." };
  }
  const mail = normMail(payload.email);
  const caller = await callerByMail(env, mail);
  if (!caller) return { refused: `${mail} is not invited to this brain. Ask its owner for an invitation.` };
  // One identity per mail and provider: the first sign-in through a provider pins its sub.
  await env.DB.prepare("INSERT OR IGNORE INTO sign_ins (mail, iss, sub) VALUES (?, ?, ?)").bind(mail, p.issuer, payload.sub).run();
  const pin = await env.DB.prepare("SELECT sub FROM sign_ins WHERE mail = ? AND iss = ?").bind(mail, p.issuer).first<{ sub: string }>();
  if (pin?.sub !== payload.sub) return { refused: "This mail was used before with a different identity. The owner can reset the sign-in." };
  return { caller };
}

/** Per mail, the names of the configured providers it has signed in through, in config order. Never a sub. A broken config shows none. */
export async function signedInWith(env: Env): Promise<Map<string, string[]>> {
  let ps: Provider[] = [];
  try { ps = providers(env); } catch { /* the sign-in pages report it */ }
  const seen = new Map<string, Set<string>>();
  for (const r of (await env.DB.prepare("SELECT mail, iss FROM sign_ins").all<{ mail: string; iss: string }>()).results) seen.set(r.mail, (seen.get(r.mail) ?? new Set()).add(r.iss));
  return new Map([...seen].map(([mail, iss]) => [mail, ps.filter((p) => iss.has(p.issuer)).map((p) => p.name)]));
}
