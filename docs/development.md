# Development

```bash
cd worker && npm ci && cp wrangler.example.jsonc wrangler.check.jsonc
npx wrangler types worker-configuration.d.ts --config wrangler.check.jsonc --include-env=false && rm wrangler.check.jsonc
npx tsc -p . && (cd ../secrets && ../worker/node_modules/.bin/tsc -p .)
python -I tests/test_brain.py            # about 2 minutes: both Workers, D1, KV, R2, two fake OIDC providers and a fake Bitwarden; the sign-in tests start extra Workers with `OIDC_PROVIDERS`
python -I tests/test_brain.py test_name  # single tests; TRUST=1 runs the main Worker with OIDC_TRUST_EMAIL on; KEEP=1 keeps the state
python -I tests/dev_dashboard.py         # local stack with sample data for the dashboard; prints the URL and an owner cookie, Ctrl+C stops it
cd ../web && npm ci && npm run build    # the dashboard app into web/dist/dashboard; run it before every wrangler deploy
npm run typecheck                        # tsc -b; npm run dev starts Vite on its own (no API, use the built app through the Worker)
cd ../cli && go vet ./... && go test ./...
cd ../scripts && python test_restore.py
```

| File | Responsibility |
|---|---|
| `index.ts` | keys, files, rate limits, cron; everything else goes to the OAuth library |
| `oauth.ts`, `oidc.ts` | sign-in, consent, who gets which scope; `oidc.ts` reads `OIDC_PROVIDERS` (or the old single-provider vars), talks to each provider and pins `(mail, issuer, sub)` in `sign_ins` |
| `auth.ts` | who is calling and what they may do |
| `people.ts`, `confirm.ts` | changes to people and grants, two-step confirmation |
| `entries.ts` | saving with versions, delete, restore, purge, revert, move |
| `tools.ts`, `texts.ts` | MCP tools per role, instructions, the migrate prompt |
| `dashboard.ts` | web UI at `/dashboard`: session, sign-in, JSON API under `/dashboard/api/`, app shell and assets, `/ui` redirects |
| `queries.ts` | todo add/set, search and project overview, run by both the MCP tools and the dashboard |
| `html.ts` | the few server-rendered pages (consent, sign-in errors) |
| `files.ts`, `backup.ts`, `cli.ts` | file links, nightly run, CLI API |
| `secrets/src/` | Bitwarden client and grants |
| `web/src/main.tsx`, `App.tsx` | entry and routes (base `/dashboard`) |
| `web/src/styles/globals.css` | all design tokens (light, dark via `prefers-color-scheme` or `data-theme`), `@layer ui-sdk`, SDK token mapping, component CSS |
| `web/src/shell/Shell.tsx` | sidebar, top bar, drawer below 900 px, Ctrl+K palette, Connect dialog, theme toggle, toasts |
| `web/src/api.ts`, `lib.ts` | JSON client (401 goes to sign-in) and response types; project colour, time and size helpers |
| `web/src/ui.tsx` | `useApi` (skeleton after 400 ms), callouts, empty states, todo row and add form with optimistic changes, `Confirm` (alert dialog, optional typed word), `CopyBox`, list filters |
| `web/src/pages/`, `Roadmap.tsx` | every page (Dashboard, Projects, Project, Todos, Roadmaps, Notes, Files, Entry, History, People, Secrets, Keys, Trash, Log); the roadmap timeline |

The Worker serves the web app from `web/dist` (assets binding, `run_worker_first`). The test harness creates a placeholder there when no
build exists; real builds (`npm run build` in `web/`) are never overwritten, and `web/dist` is not committed.

## Rules for changes

- The schema changes only through a new migration. A table with content needs history triggers; `test_history_on_update_and_delete_for_every_table` and the export test fail if it is forgotten.
- A new tool declares `read`, `write` or `confirm`. Anything that takes a project calls `needProject` and keeps the project in its WHERE clause.
- Table and column names come from source code, never from a request.
- `html` escapes every value; `new Html()` only for text from this repository.
- Dashboard writes go through `POST /dashboard/api/*` only: Origin, `application/json`, rate limit and the secret check are done once in `dashboard.ts`. Logic shared with an MCP tool lives in `queries.ts`.
- Dependencies are pinned exactly, in `web/` too (the UI SDK is a beta: `@ui-sdk/react` and `@ui-sdk/core` share one version).
- The page CSP has no `unsafe-inline` for styles. `web/index.html` carries `<meta property="csp-nonce">` without a nonce on purpose: that makes the SDK write its runtime styles as constructed sheets instead of `<style>` elements, which the CSP would block. Keep it, and check the browser console for CSP violations after a UI SDK bump. Fonts must stay files (`assetsInlineLimit: 0`): `font-src 'self'` has no `data:`.
