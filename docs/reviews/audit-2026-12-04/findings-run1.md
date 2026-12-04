# Findings run 1 (batched verification)

## R1-01 [confirmed, minor] person_set commits the role/project change, then a failed secret revoke is reported as 'nothing was changed' and the lost grants stay

`worker/src/people.ts:83` (B1-mcp-rights)

**Scenario:** Owner or admin removes project X from member M with person_set (code step). run() commits the D1 batch (users/user_projects changed, audit written), then calls env.SECRETS.grants()/revoke(). If that RPC throws (brain-secrets D1 error, brain-secrets deployed without the method, binding hiccup), the tool wrapper catches a non-public error and answers 'Internal error in brain; nothing was changed.' In fact M has already lost X, but M's grants for X's secrets are still in brain-secrets. The user believes nothing happened and does not retry. The next time X is assigned to M again, the old grants are back with no new grant step, which is exactly what the comment on line 82 says must not happen. grantSecrets (grant, then audit .run()) has the same 'nothing was changed' lie if the audit insert fails after the grant.

**Evidence:** people.ts:76-81 env.DB.batch([... UPDATE users ..., DELETE FROM user_projects ..., INSERT ...]) runs first; people.ts:83-84 `const lost = ... await env.SECRETS.grants(t.id) ...; const rotate = lost.length ? await env.SECRETS!.revoke(...)` has no catch. tools.ts:72-76 turns any non-ToolError into fail("Internal error in brain; nothing was changed."). By contrast removePerson (people.ts:108) catches the revoke failure and returns a warning.

**Fix:** Handle the revoke the way removePerson does: catch the failure and return a result with a warning such as 'role/projects changed, but grants for <projects> could not be revoked; run secret_revoke'. Or revoke the lost grants before committing the D1 batch, so a failure really leaves nothing changed.

**Verifier:** setPerson.run commits the D1 batch (role, projects, audit) first and then calls SECRETS.grants/revoke without a catch (people.ts:76-84). The secrets Worker only adds the 'secrets: ' prefix to errors it raises itself through fail() (secrets/src/index.ts:17). A raw D1 or RPC failure therefore reaches tools.ts:72-76, and publicText returns null for it, so MCP answers 'Internal error in brain; nothing was changed.' even though the person already lost the project. Their old grants stay and would come back when the project is assigned again. removePerson catches the same failure on purpose (people.ts:108). The trigger is a failure of the secrets Worker, so this is rare.

## R1-02 [confirmed, minor] Delete reports success although nothing was deleted when the entry changed meanwhile

`worker/src/entries.ts:76` (B1-mcp-rights)

**Scenario:** Member or owner clicks Delete on a note or todo in the dashboard while someone else (or a Claude session) saves that entry at the same moment. remove() reads version N and runs its checks. The concurrent save moves the row to N+1. The UPDATE ... WHERE id = ? AND version = N then touches 0 rows, but remove() returns normally and the dashboard answers {ok: true}. The user thinks the entry is in the trash; it is still live and visible to everyone.

**Evidence:** entries.ts:76-77 `await env.DB.prepare(`UPDATE ${kind} SET deleted_at = ... WHERE id = ?2 AND version = ?3`).bind(c.userId, id, row.version).run();`: the result's meta.changes is never checked. Compare revert (entries.ts:128), which throws when meta.changes is 0. dashboard.ts:370-371 returns ok:true right after remove().

**Fix:** Check r.meta.changes and throw ToolError("It was changed just now; reload and try again.") when it is 0.

**Verifier:** remove() reads the row, runs its checks and then runs UPDATE ... WHERE id = ? AND version = ? without checking meta.changes (entries.ts:76-77). dashboard.ts:370-371 then returns ok:true. If a save lands between the read and the UPDATE, nothing is deleted but the user is told it worked. revert() checks meta.changes, so this is an inconsistency. The time window is milliseconds, so it is rare.

## R1-03 [rejected, none] Admins can read the owner's secret index over MCP, while the dashboard treats secret names as owner-only

`worker/src/tools.ts:203` (B1-mcp-rights)

**Scenario:** An admin connects Claude and calls secret_index_list. They get every key, bw_project, purpose and used_by from the owner's Bitwarden index (the names and locations of all infra secrets). In the dashboard the same admin is kept out of this data: the activity feed and the history view filter out secret_index ('Rules, hooks, secret names and deleted entries are the owner's'), and history/secret_index requires owner(). rights.md grants admins read access only to 'Rules and hooks'. The two ways in disagree on who may see secret names.

**Evidence:** tools.ts:189 registers everything below for any manager (`if (!boss) return server;`). tools.ts:203-204 `tool("secret_index_list", ..., () => all("SELECT key, bw_project, purpose, used_by, version FROM secret_index ..."))` has no role check. Only secret_index_save (tools.ts:205) is guarded by `c.role === "owner"`. dashboard.ts:176-178 excludes 'secret_index' for non-owners, and dashboard.ts:281 calls owner(c) for history of secret_index.

**Fix:** Put secret_index_list inside the `if (c.role === "owner")` block, next to secret_index_save. Alternatively, if admins are meant to see it, document it in rights.md and drop the dashboard restriction, so both sides agree.

**Verifier:** secret_index_list sits in the manager-only section on purpose; only secret_index_save is restricted to the owner. secret_index holds names, never values. rights.md does not reserve secret names for the owner. The dashboard activity filter also hides rules and hooks from admins, which rights.md lets admins read, so that filter is a conservative display choice and does not show an owner-only rule for secret names. No written contract is broken.

## R1-04 [rejected, none] todo_set overwrites the todo text without a version check (lost update)

`worker/src/queries.ts:17` (B1-mcp-rights)

**Scenario:** Two sessions (for example a member's Claude and the owner in the dashboard) both edit the text of todo 12. Each sends its new text and the second write silently replaces the first. Nobody gets the 'at version N, not M' conflict that notes, roadmap items, work state and files give. The first edit survives only in history.

**Evidence:** queries.ts:17-21 `UPDATE todos SET status = ?1, text = COALESCE(?2, text), ..., version = version + 1 ... WHERE id = ?3 AND (?4 IS NULL OR project = ?4) AND deleted_at IS NULL`: there is no `AND version = ?`, and neither tools.ts:139 (todo_set schema) nor dashboard.ts:351 accepts expected_version. Every other content write goes through save() with an expected_version (entries.ts:46-54).

**Fix:** Accept an optional expected_version in todo_set and the dashboard and add `AND (?6 IS NULL OR version = ?6)`. At least require it when text is given.

**Verifier:** setTodo is a shared function that sets a status and text without a version check. The MCP tool and the dashboard use it the same way, and no doc promises version checks for todos. A concurrent edit of the same short todo text is rare, and the overwritten text stays in history. This is a design choice, not a broken contract.

## R1-05 [confirmed, minor] Dashboard invite/person accept unbounded names, MCP caps them at 100

`worker/src/dashboard.ts:396` (B2-signin-dashboard)

**Scenario:** An owner or admin sends POST /dashboard/api/invite or /dashboard/api/person with a name of up to about 200 KB (the only limit is the 200,000-byte body cap in fields()). people.invite and people.setPerson store `a.name?.trim()` without any length check. The MCP tools person_invite and person_set declare `name: z.string().max(100)`. The same action therefore accepts different input depending on the path, and an oversized name is then rendered everywhere a person's name appears (people list, activity, secrets log, audit log).

**Evidence:** dashboard.ts:396 `people.invite(env, c, { mail: f.mail, name: f.name, role, projects })` and :398 `people.setPerson(env, c, { mail: f.mail, name: f.name, ... })` pass f.name straight through. people.ts invite: `const name = a.name?.trim() || mail;`. setPerson: `.bind(role, a.name?.trim() || t.name, t.id)`. Neither checks the length. tools.ts:220 `name: z.string().max(100).optional()`. The 100-character limit exists only as the web form's `maxLength={100}` (People.tsx), which a direct API call skips.

**Fix:** Enforce the limit on the shared path: in people.invite and people.setPerson, reject names longer than 100 characters, or in dashboard.ts reject `f.name.length > 100` before calling them.

**Verifier:** Same action, different validation. MCP person_invite and person_set limit name to 100 characters (tools.ts:220). dashboard.ts:396/398 pass f.name to people.invite and people.setPerson, and neither function checks the length. Only the client-side maxLength in People.tsx limits it there. A direct API call by the owner or an admin can store a name of up to about 200 KB, which then shows in the people list, the activity feed and the log. Only trusted managers can do this, so the impact is low.

## R1-06 [confirmed, minor] Dashboard todo text edit writes back a status read moments earlier and can undo a concurrent status change

`worker/src/dashboard.ts:351` (B2-signin-dashboard)

**Scenario:** In the dashboard, person A edits only the text of todo 7, so the web UI sends `{text}`. The handler first SELECTs the current status ('open'). Before A's UPDATE runs, person B marks the todo 'done' (through MCP or the dashboard). A's setTodo call then writes `status = 'open'` along with the new text, which silently reopens the todo and clears its done_at. Nothing uses a version, so neither side sees a conflict.

**Evidence:** dashboard.ts:348 `SELECT project, status FROM todos WHERE id = ?`, then :351 `status: (f.status as ...) ?? cur.status`. queries.ts setTodo always runs `SET status = ?1, ... done_at = CASE WHEN ?1 = 'done' THEN ... END`, so the stale status from the earlier read is written unconditionally. ui.tsx:110 sends `{ text: t }` alone for text edits.

**Fix:** When f.status is absent, let the UPDATE keep the stored status: make setTodo's status optional and use `status = COALESCE(?1, status)` with a done_at CASE based on the resulting status. Alternatively, pass the version read in the SELECT and add `AND version = ?` to the UPDATE.

**Verifier:** dashboard.ts:348-351 reads status, then setTodo (queries.ts:17-21) unconditionally writes `status = ?1` and recomputes done_at, with no version check. A text-only edit ({text}, ui.tsx) that lands between another writer's done-change and its own UPDATE reopens the todo. The window is only the time between two D1 round trips, so this is narrow but nothing prevents it.

## R1-07 [confirmed, minor] A purged file's R2 object and its backup copy stay forever when the R2 delete fails after the DB batch

`worker/src/entries.ts:90` (B3-secrets-files-backup-cli)

**Scenario:** The owner purges a file (dashboard purge, or the nightly 'purge deleted' step). The D1 batch commits first: it deletes the files row and its history and records the purge. Then `env.FILES.delete(file.r2_key)` or `env.BACKUP.delete(`files/${r2_key}`)` throws on a transient R2 error. A retry finds no row, so `file` is null and nothing deletes the objects again. The purged content stays in the files bucket and in brain-backup/files/<r2_key> with no reference left. The same leftover copy can come from a narrow race: if the nightly 'file copies' step reads the object before a dashboard purge and PUTs `files/<r2_key>` to BACKUP after purge() deleted it, the copy comes back with nothing pointing at it.

**Evidence:** entries.ts:91-101: `const file = ... SELECT r2_key ...; await env.DB.batch([DELETE FROM files ..., DELETE FROM history ..., INSERT purges ...]); if (file) { ...; await env.FILES.delete(file.r2_key); await env.BACKUP.delete(`files/${file.r2_key}`); }`. The key exists only in the deleted row. backup.ts:343-348 copies files from rows read before the copy, with no check that the row still exists after the PUT. docs/backup.md promises copies only 'until the file is purged' and that a purge removes the content.

**Fix:** Delete the R2 objects before the D1 batch (deleting twice does no harm), or record the r2_key in the purges row or a pending table and retry the deletes in the nightly run until they succeed. In 'file copies', check after `BACKUP.put` that the files row still exists, and delete the copy if it does not.

**Verifier:** entries.ts purge(): the D1 batch deletes the files row (the only place r2_key is stored) before env.FILES.delete and env.BACKUP.delete run. If either R2 call throws, a retry finds no row, so file is null, and no sweeper exists in backup.ts. The purged content then stays in brain-files and brain-backup/files/, against the backup.md promise 'until the file is purged'. This needs a transient R2 failure or a tight race with the nightly copy, so it is rare.

## R1-08 [confirmed, minor] After a restore, purges get new rowids, so old R2 dumps can skip new purges

`worker/src/backup.ts:296` (B3-secrets-files-backup-cli)

**Scenario:** purges is a rowid table, and purgeHistory uses INSERT OR REPLACE. Purging the same project or work_state history twice deletes the old row and gives the key a new rowid, which leaves a gap. The stored dumps record `scrubbed = MAX(rowid)`, for example 12, while the table holds only 10 rows. restore.py re-inserts the 10 rows without their rowid, numbered 1..10. The brain-backup bucket in the same account still holds the old dumps with scrubbed=12. The first new purges after the restore get rowids 11 and 12. scrubDumps keeps only dumps with `scrubbed < last` and applies only purges with `p.n > scrubbed`, so for those old dumps the new purges are never applied. The purged text stays in up to 31 days of dumps, against the docs/backup.md promise.

**Evidence:** backup.ts:294-300 orders purges by rowid and compares them with the dump's customMetadata.scrubbed. backup.ts:317-319 writes `scrubbed: MAX(rowid)`. entries.ts:111 uses `INSERT OR REPLACE INTO purges` (a delete and insert, so the rowid moves). restore.py:17-18/94 restores purges from `SELECT *`, which has no rowid, so the rowids are renumbered.

**Fix:** Mark dumps with a value that survives a restore, such as the `at` of the last purge seen, compared as text. Alternatively, give purges an explicit INTEGER id column (or AUTOINCREMENT) that the dump carries and restore.py re-inserts, and make purgeHistory update the row in a way that raises the id monotonically.

**Verifier:** scrubDumps (backup.ts:35-42) skips a dump when scrubbed >= last and applies only purges with rowid > scrubbed. purges has a composite primary key, so it is a rowid table. restore.py inserts rows without rowid, which renumbers them from 1. The restore procedure in backup.md reuses the same brain-backup bucket, so its old dumps still carry the old scrubbed values. Gaps from INSERT OR REPLACE re-purges are one cause. Even without gaps, restoring an older dump while newer dumps still exist (with higher scrubbed values) is enough: purges made after the restore get rowids <= those values and never reach those dumps for up to 31 days.

## R1-09 [confirmed, minor] Failed optimistic todo change rolls back to a snapshot that predates other in-flight changes

`web/src/ui.tsx:86` (B4-web)

**Scenario:** On the Todos or Project page the user ticks todo A, then todo B before A's POST has returned. If A's request fails (429 from the dashboard rate limit, network error, 400), the catch block calls setList(before), where `before` is the list from before A and so also before B. B's optimistic change disappears from the UI although the server applied it, and the row shows the old state until the next reload.

**Evidence:** `const before = latest.current; ... catch { latest.current = before; setList(before); }` restores the whole list instead of reverting only the one todo that failed. No reload happens on failure.

**Fix:** On failure, revert only that todo (map over latest.current and put back the old row for `id`), or call reload() after the error toast.

**Verifier:** ui.tsx useTodoChange captures `before = latest.current` and on failure restores that whole snapshot. A second optimistic change made while the first request is still running is dropped from the UI, although the server applied it. Nothing reloads the list after a failure.

## R1-10 [confirmed, minor] Todos page shows nothing for an owner or admin who has no projects

`web/src/pages/Todos.tsx:266` (B4-web)

**Scenario:** A manager (canNone is true) opens Todos while no non-archived project exists, and the URL has no ?project=. `project` falls back to `projects[0]?.slug ?? ""`, which is "". The effect does not set the param, useApi gets null so no request is made, and Load renders nothing. The 'No project' button is not marked current, the heading is empty, and the add form never appears until the user clicks 'No project'.

**Evidence:** `const project = params.get("project") ?? projects[0]?.slug ?? "";` followed by `useApi(project ? ... : null)`. The default never falls back to NONE when canNone is true and projects is empty.

**Fix:** `?? projects[0]?.slug ?? (canNone ? NONE : "")`.

**Verifier:** Todos.tsx:22 sets `project` to '' when there is no param and no non-archived project. The useEffect only sets the param when project is truthy, and useApi(null) never fetches, so Load renders nothing. With canNone the layout still renders (line 39 only shows the Empty state for !canNone): the heading is empty, 'No project' is not selected and there is no add form until the user clicks. This only affects a manager on a brain with no projects.
