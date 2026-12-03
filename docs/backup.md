# Backup and restore

| What | Where | How long |
|---|---|---|
| Every change | history in D1 | until purged |
| Deleted entries | trash in the web UI | 30 days |
| Full dump, nightly | R2 bucket `brain-backup`, `db/<day>.json` | 31 days |
| Copies of files, five per night | `brain-backup`, `files/<id>` | until the file is purged |
| Full dump on a device | `brain export <directory>` | as you like |

The dump holds knowledge, people, rights, history, the log, file names and secret grants. It holds no keys, tokens or sessions. **It is not encrypted**, so store the device copy accordingly. The device copy is what helps if you lose the Cloudflare account.

The start page of the web UI tells the owner when the nightly run failed or is too old.

## Undo

- One change: web UI, entry, History, "Go back to this state".
- A deleted entry: web UI, Trash.
- A secret slipped in: rotate it first, then Purge the entry. That removes it with its history from brain and, two dumps per run every ten minutes, from the nightly dumps; the start page shows what is left. For project texts, work state, rules, hooks and secret names: clean the current text, then purge its history (links on the project page and in the trash). Device copies and Cloudflare's D1 time travel (up to 30 days) are not reached.

## Restore

1. New D1 databases, `wrangler d1 migrations apply` for both.
2. `python scripts/restore.py <dump.json> out`
3. `wrangler d1 execute <db> --remote --file out/brain.sql`, and `out/secrets.sql` for brain-secrets.
4. Files: copy `brain-backup/files/*` to the same names without `files/` in the files bucket, for example with rclone.
5. Deploy. Keys are created again and everybody signs in again. **Everyone but the owner is locked** until the owner lets them back in at `/dashboard/people`, so nobody who was removed after the dump comes back by itself. **All secret grants are suspended** until the owner confirms them at `/dashboard/secrets`, so nothing that was revoked after the dump comes back by itself.
6. Rules: devices refuse rules older than their own. `brain rules push` from a device puts the newest ones back.
