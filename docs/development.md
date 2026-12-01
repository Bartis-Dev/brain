# Development

```bash
cd worker && npm ci && cp wrangler.example.jsonc wrangler.check.jsonc
npx wrangler types worker-configuration.d.ts --config wrangler.check.jsonc --include-env=false && rm wrangler.check.jsonc
npx tsc -p . && (cd ../secrets && ../worker/node_modules/.bin/tsc -p .)
python -I tests/test_brain.py            # about 2 minutes: both Workers, D1, KV, R2, a fake OIDC provider and a fake Bitwarden
python -I tests/test_brain.py test_name  # single tests; TRUST=1 runs with OIDC_TRUST_EMAIL on; KEEP=1 keeps the state
cd ../cli && go vet ./... && go test ./...
cd ../scripts && python test_restore.py
```

| File | Responsibility |
|---|---|
| `index.ts` | keys, files, rate limits, cron; everything else goes to the OAuth library |
| `oauth.ts`, `oidc.ts` | sign-in, consent, who gets which scope |
| `auth.ts` | who is calling and what they may do |
| `people.ts`, `confirm.ts` | changes to people and grants, two-step confirmation |
| `entries.ts` | saving with versions, delete, restore, purge, revert, move |
| `tools.ts`, `texts.ts` | MCP tools per role, instructions, the migrate prompt |
| `ui.ts`, `html.ts` | web UI without scripts |
| `files.ts`, `backup.ts`, `cli.ts` | file links, nightly run, CLI API |
| `secrets/src/` | Bitwarden client and grants |

## Rules for changes

- The schema changes only through a new migration. A table with content needs history triggers; `test_history_on_update_and_delete_for_every_table` and the export test fail if it is forgotten.
- A new tool declares `read`, `write` or `confirm`. Anything that takes a project calls `needProject` and keeps the project in its WHERE clause.
- Table and column names come from source code, never from a request.
- `html` escapes every value; `new Html()` only for text from this repository.
- Dependencies are pinned exactly.
