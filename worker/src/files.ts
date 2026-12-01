import { type Caller, callerByMail, manages } from "./auth";
import { type Env, ownerMails, randomToken, sha256Hex, ToolError } from "./env";

export const MAX_FILE = 100_000_000;

interface FileRow { id: number; project: string | null; name: string; size: number | null; type: string; r2_key: string }

async function link(env: Env, c: Caller, file: number, kind: "get" | "put"): Promise<string> {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM file_links WHERE expires_at < datetime('now')"),
    env.DB.prepare("INSERT INTO file_links (token_sha256, file_id, mail, kind, expires_at) VALUES (?, ?, ?, ?, datetime('now', '+5 minutes'))")
      .bind(await sha256Hex(token), file, c.mail || (ownerMails(env)[0] ?? ""), kind),
  ]);
  return `${env.PUBLIC_URL}/files/${token}`;
}

export async function createUpload(env: Env, c: Caller, project: string | null, f: { name: string; type?: string; note?: string }) {
  const row = await env.DB.prepare(
    "INSERT INTO files (project, name, type, note, r2_key, created_by, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) RETURNING id",
  ).bind(project, f.name, f.type ?? "application/octet-stream", f.note ?? "", crypto.randomUUID(), c.userId).first<{ id: number }>();
  const url = await link(env, c, row!.id, "put");
  return { id: row!.id, upload: url, how: `curl -T <file> ${url}`, valid_minutes: 5 };
}

export async function downloadLink(env: Env, c: Caller, id: number, project: string | undefined) {
  const f = await env.DB.prepare("SELECT * FROM files WHERE id = ?1 AND (?2 IS NULL OR project = ?2) AND deleted_at IS NULL AND size IS NOT NULL")
    .bind(id, project ?? null).first<FileRow>();
  if (!f) throw new ToolError("No such file.");
  return { name: f.name, size: f.size, download: await link(env, c, id, "get"), valid_minutes: 5 };
}

/** /files/<token>: the link is bound to a person, and their rights are checked again when it is used. */
export async function serveFile(req: Request, env: Env, token: string): Promise<Response> {
  const gone = () => new Response("link unknown or expired\n", { status: 404 });
  const kind = req.method === "PUT" ? "put" : req.method === "GET" ? "get" : null;
  if (!kind) return new Response("method not allowed", { status: 405, headers: { Allow: "GET, PUT" } });
  const hash = await sha256Hex(token);
  const l = await env.DB.prepare(
    `SELECT l.file_id, l.mail, f.* FROM file_links l JOIN files f ON f.id = l.file_id
     WHERE l.token_sha256 = ? AND l.kind = ? AND l.expires_at >= datetime('now') AND f.deleted_at IS NULL`,
  ).bind(hash, kind).first<FileRow & { mail: string }>();
  const c = l && (await callerByMail(env, l.mail));
  if (!l || !c) return gone();
  const have = l.project ? c.projects.get(l.project) : undefined;
  if (!manages(c) && !(have === "write" || (kind === "get" && have === "read"))) return gone();

  if (kind === "get") {
    const o = l.size === null ? null : await env.FILES.get(l.r2_key);
    if (!o) return gone();
    return new Response(o.body, { headers: {
      "Content-Type": "application/octet-stream", "Content-Length": String(o.size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(l.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`,
      "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "no-store",
    } });
  }
  const size = Number(req.headers.get("Content-Length") ?? NaN);
  if (!Number.isInteger(size) || size < 0) return new Response("Content-Length required\n", { status: 411 });
  if (size > MAX_FILE) return new Response("files are limited to 100 MB\n", { status: 413 });
  const won = await env.DB.prepare("DELETE FROM file_links WHERE token_sha256 = ? RETURNING 1").bind(hash).first();
  if (!won || l.size !== null) return gone();
  const o = (await env.FILES.put(l.r2_key, req.body ?? ""))!;
  await env.DB.prepare("UPDATE files SET size = ?, updated_at = datetime('now'), version = version + 1 WHERE id = ?").bind(o.size, l.id).run();
  return Response.json({ id: l.id, size: o.size }, { status: 201 });
}
