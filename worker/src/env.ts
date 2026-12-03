import type { SecretsApi } from "./secrets";

export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  AUTH_LIMIT: RateLimit;
  /** Much lower: for requests that anybody can make and that write something. */
  SIGNIN_LIMIT: RateLimit;
  /** The built web app (web/dist), served only after the session was checked. */
  ASSETS: Fetcher;
  FILES: R2Bucket;
  BACKUP: R2Bucket;
  /** Service binding to the brain-secrets Worker. Absent: this brain runs without secrets. */
  SECRETS?: SecretsApi;
  PUBLIC_URL: string;
  BRAIN_NAME: string;
  OWNER_NAME: string;
  /** Worker secret. Unset: nobody can sign in as the owner. */
  OWNER_EMAILS?: string;
  /** The list of sign-in providers, as a JSON value in wrangler.jsonc or as JSON text; each one's secret is the Worker secret OIDC_SECRET_<ID>. See docs/setup.md. */
  OIDC_PROVIDERS?: string | object[];
  /** The old single-provider setup, used only while OIDC_PROVIDERS is unset (provider id `default`). */
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  /** "1" only for a provider that never issues an unproven mail (Cloudflare Access with mail PIN). Old setup only. */
  OIDC_TRUST_EMAIL?: string;
}

/** An error whose text is meant for the user or the model; everything else is reported as an internal error. */
export class ToolError extends Error {}

/** The part of an error a person may see, or null. brain-secrets marks its own texts with a prefix, because classes do not survive RPC. */
export const publicText = (e: unknown): string | null =>
  e instanceof ToolError ? e.message : e instanceof Error && e.message.startsWith("secrets: ") ? e.message.slice(9) : null;

export const KINDS = ["notes", "todos", "roadmap_items", "files"] as const;
export type Kind = (typeof KINDS)[number];

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

export const normMail = (m: string) => m.trim().toLowerCase();
export const ownerMails = (env: Env) => (env.OWNER_EMAILS ?? "").split(/[\s,]+/).filter(Boolean).map(normMail);
