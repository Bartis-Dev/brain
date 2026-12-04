# Findings run 2 (batched verification)

## R2-01 [confirmed, minor] Dropping a locked person reports an error when the secrets revoke fails, although the drop is already committed, and leaves no way to retry (the sibling of R1-01 that the fix missed)

`worker/src/people.ts:157` (B1-mcp-rights)

**Scenario:** After a restore, the owner clicks 'drop' on a locked person at /dashboard/people (POST drop-person). The D1 batch commits: user_projects, sign_ins and user_mails are deleted. Then env.SECRETS.revoke(id, null, ...) throws (service binding error or secrets D1 error). The exception propagates to dashboard.ts:392 and api() answers 400/500 'Something went wrong', so the owner thinks nothing happened. On reload the person is gone from the locked list: lockedPeople JOINs user_mails, which were deleted. A retry gives 'No such person.', and secret_revoke/person() cannot find them either because they have no mail any more. Their grants stay in the secrets DB for good, shown as 'person N' on /dashboard/secrets and un-suspended by the next confirm-grants. On success the list of fetched secrets that revoke returns is thrown away, so the owner gets no rotate_these_secrets list, unlike removePerson. Real harm is limited: a dropped user id cannot sign in again (callerByMail needs a user_mails row, and a re-invite creates a new id).

**Evidence:** people.ts:153-157: `await env.DB.batch(back ? [...] : [DELETE user_projects, DELETE sign_ins, DELETE user_mails, audit]); if (!back && env.SECRETS) await env.SECRETS.revoke(id, null, by.userId);` The revoke is neither caught nor reported, and its return value (the fetched names) is ignored. Compare removePerson (people.ts:120-121), which catches the error and returns a warning plus rotate_these_secrets, and setPerson after 0430dba (people.ts:90-97). dashboard.ts:392 returns only {ok:true}.

**Fix:** Treat it like removePerson: `const fetched = !back && env.SECRETS ? await env.SECRETS.revoke(id, null, by.userId).catch((e) => (console.error('revoke', e), null)) : [];` Return { rotate_these_secrets, warning? } from settleLocked and pass it on in dashboard.ts:392 (for example through done(), or json with the same fields).

**Verifier:** people.ts:157 calls env.SECRETS.revoke after the D1 batch has committed, with no try/catch, and ignores its return value. If it throws, dashboard.ts:392 answers with an error even though the person is already gone: lockedPeople JOINs user_mails, which were deleted. A retry then gives 'No such person.', and the grants stay behind, shown as 'person N' and un-suspended by the next confirmGrants (secrets/src/index.ts:92). On success the rotate list is dropped, unlike removePerson and setPerson. The trigger is narrow: a drop after a restore while the secrets binding fails. The dropped id can never sign in again, so there is no rights bypass.

## R2-02 [confirmed, minor] Nightly file copy can still outlive a purge: the copy check runs before purge's D1 batch now that objects are deleted first

`worker/src/backup.ts:97` (B3-secrets-files-backup-cli)

**Scenario:** The owner purges a live file that is not yet backed up (dashboard purge needs no prior delete) while the nightly 'file copies' step is working on it. Copy step: FILES.get starts (line 93). Purge: FILES.delete, then BACKUP.delete(files/<key>) (entries.ts 95-96). Copy step: BACKUP.put(files/<key>) finishes (line 95), then the SELECT 1 FROM files check (line 97) still finds the row because purge's DB.batch (entries.ts 98-102) has not committed yet, so it sets backed_up=1. Purge's batch then deletes the row. The purged file content stays at brain-backup/files/<key> for good: nothing else ever deletes files/ objects (no sweep, the old-dumps step only touches db/), and no row is left that knows the key.

**Evidence:** entries.ts 93-102: `if (file) { await env.FILES.delete(file.r2_key); await env.BACKUP.delete(`files/${file.r2_key}`); } await env.DB.batch([... DELETE FROM files ...])`. backup.ts 95-98: `await env.BACKUP.put(`files/${r.r2_key}`, o.body); if (!await env.DB.prepare("SELECT 1 FROM files WHERE id = ?")...first()) { await env.BACKUP.delete(...); continue; }`. The re-check added in ad2e6aa only catches a purge whose batch committed before the check. Because the same commit moved the object deletes ahead of the batch, a put that lands between purge's BACKUP.delete and its batch passes the check. The window is one D1 round trip, but a 100 MB stream finishes at a random moment, so it can fall inside it.

**Fix:** In purge(), after the D1 batch commits, delete `files/${file.r2_key}` from BACKUP again. Keep the deletes before the batch so a retry after a failed batch still works. A copy that passed the check before the batch is then removed, and one written after the batch fails the row check.

**Verifier:** entries.ts:93-102 now deletes FILES and BACKUP files/<key> before the DB batch. backup.ts:95-98 re-checks whether the row exists only after BACKUP.put. If that put finishes between purge's BACKUP.delete and its batch commit, the check still finds the row, sets backed_up=1, and the batch then deletes the row. The copy stays in brain-backup/files/ for good, because nothing sweeps files/. The window is one D1 round trip during the nightly run, on a file not yet backed up, so it is very rare but reachable. Purged content surviving in a backup is a broken purge contract.

## R2-03 [confirmed, important] R1-10 fix makes managers always land on 'No project' (default evaluated before the project list loads)

`web/src/pages/Todos.tsx:22` (B4-web)

**Scenario:** An owner or admin who has projects opens /dashboard/todos without ?project=. On the first render list.data is still null, so projects is [] and `projects[0]?.slug` is undefined. The new fallback `?? (canNone ? NONE : "")` then yields "-". The effect on line 23 runs straight away and writes project=- into the URL (replace). When the list arrives, params.get("project") is already set, so the intended default (the most recently worked-on project, projects[0]) is never used. The page shows 'No project' and fires a todos?project=- request instead. Before 4f25579 project stayed "" until the list loaded, so this is a regression for every manager with projects. Members are unaffected ("").

**Evidence:** const project = params.get("project") ?? projects[0]?.slug ?? (canNone ? NONE : "");
useEffect(() => { if (!params.get("project") && project) set("project", project); }, [project]);
projects is derived from list.data?.projects ?? [], which is empty until the fetch resolves, so the NONE fallback applies during loading and the effect persists it.

**Fix:** Apply the NONE fallback only once the list has loaded: `?? (list.data && canNone ? NONE : "")`. Keep the effect as it is.

**Verifier:** useApi starts with data null (ui.tsx:27, data counts only when state.path===path), so on the first render projects is [] and, for owners and admins, project falls back to NONE ('-') at Todos.tsx:22. The effect at line 23 runs after that first render and writes project=- into the URL. When the list arrives, params.get('project') is already set, so the most-recent-project default is never used. Every manager who opens /dashboard/todos without ?project= lands on 'No project'.

## R2-04 [confirmed, minor] Per-todo rollback re-inserts into whatever list is current, including a different status or project view

`web/src/ui.tsx:96` (B4-web)

**Scenario:** On Todos in the 'open' view, the user ticks a todo done. keep() removes it and the POST is slow. The user switches to the 'done' view, or to another project, and that data loads. The POST then fails. latest.current now holds the other list. cur.some(id) is false, so the old open todo is spliced into the done or other-project list at before.indexOf(old). A wrong row stays visible until the next reload, and setData writes it into the current view's data. Related: if two changes to the same todo are in flight and the second fails, old is taken from `before`, which already contains the first optimistic change, so the UI ends up showing the first (possibly failed) change.

**Evidence:** const cur = latest.current ?? [];
const back = cur.some((t) => t.id === id) ? cur.map(...) : [...cur.slice(0, before.indexOf(old)), old, ...cur.slice(before.indexOf(old))];
There is no check that cur still belongs to the same view (path/status) as `before`, and `old` is read from the per-call snapshot, not from the confirmed server state.

**Fix:** On failure, only re-insert if the current view still matches (for example pass keep(old) and the view key into the hook, or skip re-insert and call reload). A safer alternative is to reload the list from the server after any failed change.

**Verifier:** Changing status or project changes the useApi path, and once the new view loads, latest.current holds that view's todos. If the earlier POST then fails, ui.tsx:96 does not find the id in cur and splices the old todo into the new view's list through setData (q.setData updates whatever state is current). So a wrong row shows until reload. This needs a slow request that then fails, plus a view switch in between, so it is rare and fixes itself on reload.
