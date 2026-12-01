import { createRemoteJWKSet, jwtVerify } from "jose";
import { type Caller, callerByMail } from "./auth";
import { type Env, normMail, randomToken } from "./env";

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
export interface Upstream { verifier: string; nonce: string }

let cached: { at: number; d: Discovery } | null = null;

async function discover(env: Env): Promise<Discovery> {
  if (cached && Date.now() - cached.at < 3600_000) return cached.d;
  const r = await fetch(`${env.OIDC_ISSUER.replace(/\/$/, "")}/.well-known/openid-configuration`);
  if (!r.ok) throw new Error(`OIDC discovery HTTP ${r.status}`);
  const d = await r.json<Discovery>();
  if (d.issuer !== env.OIDC_ISSUER) throw new Error("OIDC issuer mismatch");
  cached = { at: Date.now(), d };
  return d;
}

export const newUpstream = (): Upstream => ({ verifier: randomToken(48), nonce: randomToken() });

export async function authorizeUrl(env: Env, redirect: string, state: string, u: Upstream): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(u.verifier)));
  const challenge = btoa(String.fromCharCode(...h)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  return `${(await discover(env)).authorization_endpoint}?` + new URLSearchParams({
    response_type: "code", client_id: env.OIDC_CLIENT_ID, redirect_uri: redirect, scope: "openid email",
    state, nonce: u.nonce, code_challenge_method: "S256", code_challenge: challenge,
  });
}

export type SignIn = { caller: Caller } | { refused: string };

/** Exchanges the code, verifies the identity and decides whether this person is in the brain. */
export async function finish(env: Env, redirect: string, code: string, u: Upstream): Promise<SignIn> {
  const d = await discover(env);
  const t = await fetch(d.token_endpoint, { method: "POST", body: new URLSearchParams({
    grant_type: "authorization_code", code, redirect_uri: redirect,
    client_id: env.OIDC_CLIENT_ID, client_secret: env.OIDC_CLIENT_SECRET, code_verifier: u.verifier,
  }) });
  if (!t.ok) {
    console.error("token exchange", t.status);
    return { refused: "The sign-in provider did not accept the sign-in. Please try again." };
  }
  const { payload } = await jwtVerify((await t.json<{ id_token: string }>()).id_token, createRemoteJWKSet(new URL(d.jwks_uri)), {
    audience: env.OIDC_CLIENT_ID, issuer: d.issuer, requiredClaims: ["sub", "exp"],
  });
  if (payload.nonce !== u.nonce || typeof payload.email !== "string" || !payload.sub) return { refused: "The sign-in provider returned an incomplete identity." };
  if (payload.email_verified !== true && !(env.OIDC_TRUST_EMAIL === "1" && payload.email_verified === undefined)) {
    return { refused: "The sign-in provider has not verified this mail address." };
  }
  const mail = normMail(payload.email);
  const caller = await callerByMail(env, mail);
  if (!caller) return { refused: `${mail} is not invited to this brain. Ask its owner for an invitation.` };
  await env.DB.prepare("INSERT OR IGNORE INTO sign_ins (mail, iss, sub) VALUES (?, ?, ?)").bind(mail, d.issuer, payload.sub).run();
  const pin = await env.DB.prepare("SELECT iss, sub FROM sign_ins WHERE mail = ?").bind(mail).first<{ iss: string; sub: string }>();
  if (pin?.iss !== d.issuer || pin.sub !== payload.sub) {
    return { refused: "This mail was used before with a different identity. The owner can reset the sign-in." };
  }
  return { caller };
}
