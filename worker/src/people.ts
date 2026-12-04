import { type Access, type Caller, audit, manages, OWNER_ID, type Role } from "./auth";
import { type Env, normMail, ownerMails, ToolError } from "./env";

export interface ProjectAccess { project: string; access: Access }
interface Person { id: number; name: string; role: Role; mails: string[]; projects: ProjectAccess[] }

export async function listPeople(env: Env): Promise<Person[]> {
  const [u, m, p] = await env.DB.batch([
    env.DB.prepare("SELECT id, name, role FROM users WHERE removed_at IS NULL ORDER BY id"),
    env.DB.prepare("SELECT user_id, mail FROM user_mails ORDER BY mail"),
    env.DB.prepare("SELECT user_id, project, access FROM user_projects ORDER BY project"),
  ]);
  return (u.results as { id: number; name: string; role: Role }[]).map((x) => ({
    ...x,
    name: x.id === OWNER_ID ? env.OWNER_NAME : x.name,
    mails: x.id === OWNER_ID ? ownerMails(env) : (m.results as { user_id: number; mail: string }[]).filter((r) => r.user_id === x.id).map((r) => r.mail),
    projects: (p.results as ({ user_id: number } & ProjectAccess)[]).filter((r) => r.user_id === x.id).map(({ project, access }) => ({ project, access })),
  }));
}

export async function person(env: Env, mail: string): Promise<Person> {
  const p = (await listPeople(env)).find((x) => x.mails.includes(normMail(mail)));
  if (!p) throw new ToolError(`Nobody with the mail ${normMail(mail)} is in this brain.`);
  return p;
}

const needManager = (c: Caller) => { if (!manages(c)) throw new ToolError("Only the owner and admins manage people."); };

async function checkProjects(env: Env, projects: ProjectAccess[]) {
  if (new Set(projects.map((p) => p.project)).size !== projects.length) throw new ToolError("A project is listed twice.");
  for (const p of projects) {
    if (!(await env.DB.prepare("SELECT 1 FROM projects WHERE slug = ?").bind(p.project).first())) throw new ToolError(`No project '${p.project}'.`);
  }
}

/** Throws unless `by` may change `target` (or appoint `role`). Nobody changes the owner. */
function mayChange(by: Caller, target: Person | null, role: Role | undefined) {
  needManager(by);
  if (target?.role === "owner" || role === "owner") throw new ToolError("The owner is set in the deployment config.");
  if (by.role !== "owner" && (target?.role === "admin" || role === "admin")) throw new ToolError("Only the owner appoints or changes admins.");
}

const cleanName = (n?: string) => {
  if (n && n.trim().length > 100) throw new ToolError("The name is at most 100 characters.");
  return n?.trim();
};

const fmt = (ps: ProjectAccess[]) => ps.map((p) => `${p.project} (${p.access})`).join(", ") || "none";

export interface Change { summary: string; run: () => Promise<unknown> }

export async function invite(env: Env, by: Caller, a: { mail: string; name?: string; role?: "admin" | "member"; projects?: ProjectAccess[] }): Promise<Change> {
  const mail = normMail(a.mail), role = a.role ?? "member", projects = role === "admin" ? [] : a.projects ?? [];
  mayChange(by, null, role);
  if (ownerMails(env).includes(mail)) throw new ToolError("This mail belongs to the owner.");
  if (await env.DB.prepare("SELECT 1 FROM user_mails WHERE mail = ?").bind(mail).first()) throw new ToolError(`${mail} is already in this brain.`);
  await checkProjects(env, projects);
  const name = cleanName(a.name) || mail;
  return {
    summary: `Invite ${mail} (${name}) as ${role}. Projects: ${role === "admin" ? "all, as admin" : fmt(projects)}.`,
    run: async () => {
      const u = await env.DB.prepare("INSERT INTO users (name, role) VALUES (?, ?) RETURNING id").bind(name, role).first<{ id: number }>();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO user_mails (mail, user_id) VALUES (?, ?)").bind(mail, u!.id),
        ...projects.map((p) => env.DB.prepare("INSERT INTO user_projects (user_id, project, access) VALUES (?, ?, ?)").bind(u!.id, p.project, p.access)),
        audit(env, by, "invite", `${mail} as ${role}: ${fmt(projects)}`),
      ]);
      return { invited: mail, connect: `${env.PUBLIC_URL}/mcp` };
    },
  };
}

export async function setPerson(env: Env, by: Caller, a: { mail: string; name?: string; role?: "admin" | "member"; projects?: ProjectAccess[] }): Promise<Change> {
  const t = await person(env, a.mail);
  mayChange(by, t, a.role);
  const name = cleanName(a.name) || t.name;
  const role = a.role ?? t.role, projects = role === "admin" ? [] : a.projects ?? t.projects;
  await checkProjects(env, projects);
  return {
    summary: `Change ${t.mails[0]} (${t.name}): role ${t.role} -> ${role}; projects ${fmt(t.projects)} -> ${role === "admin" ? "all, as admin" : fmt(projects)}${a.name ? `; name -> ${a.name}` : ""}.`,
    run: async () => {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET role = ?, name = ? WHERE id = ?").bind(role, name, t.id),
        env.DB.prepare("DELETE FROM user_projects WHERE user_id = ?").bind(t.id),
        ...projects.map((p) => env.DB.prepare("INSERT INTO user_projects (user_id, project, access) VALUES (?, ?, ?)").bind(t.id, p.project, p.access)),
        audit(env, by, "change person", `${t.mails[0]}: ${role}, ${fmt(projects)}`),
      ]);
      // Otherwise a later re-assignment would silently bring old grants back.
      // The batch is committed, so a failure here is a warning, never "nothing was changed".
      try {
        const lost = role === "admin" || !env.SECRETS ? [] : (await env.SECRETS.grants(t.id)).filter((g) => !projects.some((p) => p.project === g.project));
        const rotate = lost.length ? await env.SECRETS!.revoke(t.id, lost.map((g) => g.secret_id), by.userId) : [];
        return { changed: t.mails[0], rotate_these_secrets: rotate };
      } catch (e) {
        console.error("revoke", e);
        return { changed: t.mails[0], rotate_these_secrets: [], warning: "The change is saved, but the old secret grants of this person could not be revoked. Run secret_revoke for the projects they lost." };
      }
    },
  };
}

const dropSessions = (env: Env, p: Person) =>
  env.DB.prepare("DELETE FROM web_sessions WHERE mail IN (SELECT value FROM json_each(?))").bind(JSON.stringify(p.mails));

export async function removePerson(env: Env, by: Caller, a: { mail: string }): Promise<Change> {
  const t = await person(env, a.mail);
  mayChange(by, t, undefined);
  return {
    summary: `Remove ${t.mails.join(", ")} (${t.name}, ${t.role}) from this brain. Entries they wrote stay. Secret grants are revoked.`,
    run: async () => {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET removed_at = datetime('now'), tokens_after = ? WHERE id = ?").bind(Date.now(), t.id),
        env.DB.prepare("DELETE FROM user_projects WHERE user_id = ?").bind(t.id),
        dropSessions(env, t),
        env.DB.prepare("DELETE FROM sign_ins WHERE mail IN (SELECT mail FROM user_mails WHERE user_id = ?)").bind(t.id),
        env.DB.prepare("DELETE FROM user_mails WHERE user_id = ?").bind(t.id),
        audit(env, by, "remove person", t.mails.join(", ")),
      ]);
      // After the person is locked out, so a failure here never leaves them in.
      const fetched = env.SECRETS ? await env.SECRETS.revoke(t.id, null, by.userId).catch((e) => (console.error("revoke", e), null)) : [];
      return { removed: t.mails, rotate_these_secrets: fetched ?? [], ...(fetched ? {} : { warning: "The person is out, but the list of fetched secrets is not available. Check the access log." }) };
    },
  };
}

/** Lets a new identity claim the mail, and signs the person out everywhere. */
export async function resetSignIn(env: Env, by: Caller, a: { mail: string }): Promise<Change> {
  if (by.role !== "owner") throw new ToolError("Only the owner resets a sign-in.");
  const t = await person(env, a.mail);
  return {
    summary: `Reset the sign-in of ${t.name} (${t.mails.join(", ")}): signed out everywhere, the next sign-in pins a new identity.`,
    run: async () => {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET tokens_after = ? WHERE id = ?").bind(Date.now(), t.id),
        env.DB.prepare("DELETE FROM sign_ins WHERE mail IN (SELECT value FROM json_each(?))").bind(JSON.stringify(t.mails)),
        dropSessions(env, t),
        audit(env, by, "reset sign-in", t.mails.join(", ")),
      ]);
      return { reset: t.mails };
    },
  };
}

/** People from a restored backup. They have a mail but cannot sign in until the owner lets them back in. */
export const lockedPeople = async (env: Env) =>
  (await env.DB.prepare("SELECT u.id, u.name, u.role, group_concat(m.mail, ', ') AS mails FROM users u JOIN user_mails m ON m.user_id = u.id WHERE u.removed_at IS NOT NULL GROUP BY u.id")
    .all<{ id: number; name: string; role: Role; mails: string }>()).results;

export async function settleLocked(env: Env, by: Caller, id: number, back: boolean): Promise<{ rotate_these_secrets: string[]; warning?: string }> {
  if (by.role !== "owner") throw new ToolError("Only the owner decides this.");
  const p = (await lockedPeople(env)).find((x) => x.id === id);
  if (!p) throw new ToolError("No such person.");
  await env.DB.batch(back
    ? [env.DB.prepare("UPDATE users SET removed_at = NULL WHERE id = ?").bind(id), audit(env, by, "let back in", p.mails)]
    : [env.DB.prepare("DELETE FROM user_projects WHERE user_id = ?").bind(id), env.DB.prepare("DELETE FROM sign_ins WHERE mail IN (SELECT mail FROM user_mails WHERE user_id = ?)").bind(id),
      env.DB.prepare("DELETE FROM user_mails WHERE user_id = ?").bind(id), audit(env, by, "remove person", p.mails)]);
  if (back || !env.SECRETS) return { rotate_these_secrets: [] };
  // The person is already gone; a failure here must not read as "nothing happened", as in removePerson.
  const fetched = await env.SECRETS.revoke(id, null, by.userId).catch((e) => (console.error("revoke", e), null));
  return { rotate_these_secrets: fetched ?? [], ...(fetched ? {} : { warning: "The person is removed, but their secret grants could not be revoked. Revoke them on the Secrets page and check the access log." }) };
}

const secrets = (env: Env) => {
  if (!env.SECRETS) throw new ToolError("This brain runs without secrets.");
  return env.SECRETS;
};

async function pick(env: Env, project: string, names: string[] | undefined) {
  const all = await secrets(env).links(project);
  const unknown = (names ?? []).filter((n) => !all.some((s) => s.name === n));
  if (unknown.length) throw new ToolError(`Not linked to '${project}': ${unknown.join(", ")}.`);
  const chosen = names ? all.filter((s) => names.includes(s.name)) : all;
  if (!chosen.length) throw new ToolError(`No shared secret is linked to '${project}'.`);
  return chosen;
}

export async function grantSecrets(env: Env, by: Caller, a: { mail: string; project: string; names?: string[] }): Promise<Change> {
  needManager(by);
  const t = await person(env, a.mail);
  if (t.role === "owner") throw new ToolError("The owner may use every shared secret already.");
  if (t.role === "member" && !t.projects.some((p) => p.project === a.project)) throw new ToolError(`${t.mails[0]} is not assigned to '${a.project}'.`);
  const chosen = await pick(env, a.project, a.names);
  return {
    summary: `Let ${t.mails[0]} (${t.name}) use these secrets of '${a.project}': ${chosen.map((s) => s.name).join(", ")}.`,
    run: async () => {
      await secrets(env).grant(t.id, chosen.map((s) => s.id), by.userId);
      await audit(env, by, "grant secrets", `${t.mails[0]}: ${chosen.map((s) => s.name).join(", ")}`).run();
      return { granted: chosen.map((s) => s.name), to: t.mails[0] };
    },
  };
}

export async function revokeSecrets(env: Env, by: Caller, a: { mail: string; project: string; names?: string[] }): Promise<Change> {
  needManager(by);
  const t = await person(env, a.mail);
  const chosen = await pick(env, a.project, a.names);
  return {
    summary: `Take these secrets of '${a.project}' away from ${t.mails[0]} (${t.name}): ${chosen.map((s) => s.name).join(", ")}.`,
    run: async () => {
      const fetched = await secrets(env).revoke(t.id, chosen.map((s) => s.id), by.userId);
      await audit(env, by, "revoke secrets", `${t.mails[0]}: ${chosen.map((s) => s.name).join(", ")}`).run();
      return { revoked: chosen.map((s) => s.name), rotate_these_secrets: fetched };
    },
  };
}

/** Linking decides which project's people can be granted a secret, so it is a change like a grant. */
export async function linkSecret(env: Env, by: Caller, a: { name: string; project: string | null }): Promise<Change> {
  needManager(by);
  if (a.project) await checkProjects(env, [{ project: a.project, access: "read" }]);
  const hits = (a.project ? await secrets(env).list() : (await secrets(env).links(null)).map((s) => ({ ...s, project: s.project as string | null })))
    .filter((s) => s.name === a.name);
  if (hits.length !== 1) throw new ToolError(hits.length ? `Several shared secrets are named '${a.name}'; rename one.` : a.project ? `The shared project has no secret named '${a.name}'.` : `No secret named '${a.name}' is assigned to a project.`);
  return {
    summary: a.project ? `Assign the shared secret '${a.name}' to project '${a.project}' (now: ${hits[0].project ?? "none"}). Existing grants of it are removed.`
      : `Detach the shared secret '${a.name}' from its project (now: ${hits[0].project ?? "none"}). Grants of it are removed.`,
    run: async () => {
      const users = await secrets(env).link(hits[0].id, a.project, by.userId);
      const known = (await env.DB.prepare("SELECT name FROM users WHERE id <> ? AND id IN (SELECT value FROM json_each(?))").bind(OWNER_ID, JSON.stringify(users)).all<{ name: string }>()).results;
      await audit(env, by, "link secret", `${a.name} -> ${a.project ?? "none"}`).run();
      return { linked: a.name, project: a.project, already_fetched_by: known.map((k) => k.name) };
    },
  };
}
