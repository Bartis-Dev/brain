import { type Env, normMail, ownerMails, sha256Hex, ToolError } from "./env";

export type Role = "owner" | "admin" | "member";
export type Access = "read" | "write";
export type Purpose = "knowledge" | "rules-read" | "export";
export const OWNER_ID = 1;

export interface Caller {
  userId: number;
  name: string;
  role: Role;
  mail: string;
  /** Only for members. Owner and admins may do everything. */
  projects: Map<string, Access>;
}

export const manages = (c: Caller) => c.role !== "member";

/** Rights are read here on every request; nothing is ever taken from a token. */
export async function callerByMail(env: Env, rawMail: string): Promise<(Caller & { tokensAfter: number }) | null> {
  const mail = normMail(rawMail);
  if (ownerMails(env).includes(mail)) {
    const u = await env.DB.prepare("SELECT tokens_after FROM users WHERE id = ?").bind(OWNER_ID).first<{ tokens_after: number }>();
    return { userId: OWNER_ID, name: env.OWNER_NAME, role: "owner", mail, projects: new Map(), tokensAfter: u?.tokens_after ?? 0 };
  }
  const u = await env.DB.prepare(
    "SELECT u.id, u.name, u.role, u.tokens_after FROM user_mails m JOIN users u ON u.id = m.user_id WHERE m.mail = ? AND u.removed_at IS NULL AND u.role <> 'owner'",
  ).bind(mail).first<{ id: number; name: string; role: Role; tokens_after: number }>();
  if (!u) return null;
  const rows = u.role === "member"
    ? (await env.DB.prepare("SELECT project, access FROM user_projects WHERE user_id = ?").bind(u.id).all<{ project: string; access: Access }>()).results
    : [];
  return { userId: u.id, name: u.name, role: u.role, mail, projects: new Map(rows.map((r) => [r.project, r.access])), tokensAfter: u.tokens_after };
}

export const ownerCaller = (env: Env): Caller => ({ userId: OWNER_ID, name: env.OWNER_NAME, role: "owner", mail: "", projects: new Map() });

/** A project the caller may use, or an error. A foreign project answers exactly like a missing one. */
export async function needProject(env: Env, c: Caller, slug: string | null | undefined, access: Access): Promise<void> {
  if (!slug) {
    if (manages(c)) return;
    throw new ToolError("Name the project this belongs to.");
  }
  if (!manages(c)) {
    const have = c.projects.get(slug);
    if (!have) throw new ToolError(`No project '${slug}'.`);
    if (access === "write" && have !== "write") throw new ToolError(`You may read project '${slug}', but not change it.`);
    return;
  }
  if (!(await env.DB.prepare("SELECT 1 FROM projects WHERE slug = ?").bind(slug).first())) {
    throw new ToolError(`No project '${slug}'.`);
  }
}

/** JSON array of the projects a member may read; null means no restriction. */
export const readable = (c: Caller): string | null => (manages(c) ? null : JSON.stringify([...c.projects.keys()]));

export async function limited(env: Env, key: string): Promise<boolean> {
  return !(await env.AUTH_LIMIT.limit({ key })).success;
}
export const ipOf = (req: Request) => req.headers.get("CF-Connecting-IP") ?? "local";
export const tooMany = () => new Response("too many attempts", { status: 429, headers: { "Retry-After": "60" } });

/** Keys belong to the owner and have exactly one purpose each. */
export async function keyPurpose(req: Request, env: Env, ctx: ExecutionContext): Promise<Purpose | null> {
  const m = /^Bearer\s+(brain_\S+)$/i.exec(req.headers.get("Authorization") ?? "");
  if (!m) return null;
  const row = await env.DB.prepare("SELECT id, purpose FROM api_keys WHERE key_sha256 = ? AND revoked_at IS NULL")
    .bind(await sha256Hex(m[1])).first<{ id: number; purpose: Purpose }>();
  if (!row) return null;
  // At most one write per key and hour, so reads do not turn into D1 writes.
  ctx.waitUntil(env.DB.prepare(
    "UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ? AND (last_used_at IS NULL OR last_used_at < datetime('now', '-1 hour'))",
  ).bind(row.id).run());
  return row.purpose;
}

export const audit = (env: Env, by: Caller, action: string, detail: string) =>
  env.DB.prepare("INSERT INTO audit (user_id, action, detail) VALUES (?, ?, ?)").bind(by.userId, action, detail);
