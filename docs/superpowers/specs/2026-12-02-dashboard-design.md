# Dashboard: new web UI at /dashboard

Date: 2026-12-02. Status: approved by the owner (design, stack, scope, path).

## Goal

Replace the script-free web UI at `/ui` with a proper app at `/dashboard`: React + Vercel UI SDK, light and dark mode, the
combined "Studio + Carbon" design. Everything the old UI can do stays, plus checking off and adding todos and a Ctrl+K search.

Reference look: [mockup](2026-12-02-dashboard-mockup.html) (open in a browser; four screens: light dashboard, light
project, dark dashboard, dark project). Take tokens, spacing and structure from it. It is a static sketch, not code to copy.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Path | `/dashboard`, `GET /ui...` redirects (303) to the matching `/dashboard...` path | owner's wish; old bookmarks keep working |
| Sign-in callback | `/dashboard/callback` | Owner adds this redirect URL to the Cloudflare Access app before deploy (deploy step) |
| Stack | Vite + React 19 + TypeScript + `@ui-sdk/react`/`@ui-sdk/core` (exact pin, latest beta at build time) + Tailwind v4 + `lucide-react` + react-router | Global rule says Next.js for web; a static Vite SPA served by the existing Worker is simpler here (no Node server, dynamic routes without generateStaticParams, one deploy) |
| Hosting | Workers Static Assets in the same Worker, `run_worker_first: true` | The Worker checks the session before anything of the app is served |
| Fonts | Hanken Grotesk + JetBrains Mono self-hosted via `@fontsource-variable/*` (exact pins) | CSP `font-src 'self'`, no Google requests |
| Data | JSON API under `/dashboard/api/*`, same session cookie (`__Host-brain`) | |
| Write scope | Old actions + todo add/check/drop/reopen/edit text. Roadmap, work state, notes stay read-only in the UI | Owner chose this scope; Claude maintains roadmap and work state |
| Theme | Follows the system; toggle in the sidebar footer (light / dark), stored in `localStorage` (`brain-theme`) | No inline script needed: CSS uses `prefers-color-scheme` unless `data-theme` is set |
| Language | UI text English (like the rest of brain) | |

## Design tokens (from the mockup)

One layout for both modes: sidebar 248 px (logo, Ctrl+K search field, nav: Dashboard, Projects, Todos, Roadmaps, Notes,
Files; "Admin" section: People, Secrets, Keys, Log, Trash; footer: name, role, theme toggle), top bar 56 px (breadcrumb,
status tags, actions), content padding 32/40 px. Font Hanken Grotesk 14 px body, JetBrains Mono for meta, counts, labels (uppercase
11.5 px, letter-spacing .08em), timestamps and tags. Radius 12 px cards, 8 px controls, 6 px tags.

| Token | Light | Dark |
|---|---|---|
| `--bg` | `#faf9f5` | `#0c0b09` (+ ochre radial glow top right, `rgba(197,143,42,.10)`) |
| `--panel` | `#ffffff` | `#13120f` |
| `--sunk` | `#f3f1ea` | `#1a1915` |
| `--ink` / `--ink2` / `--muted` | `#16140f` / `#46413a` / `#78726a` | `#ecebe5` / `#c8c4b9` / `#8f897d` |
| `--line` / `--line2` | `#e8e4da` / `#f2efe8` | `#27251f` / `#1a1915` |
| `--acc` (ochre, the one accent) | `#9a6410` | `#d6a347` |
| `--acc-soft` / `--acc-line` / `--acc-ink` | `#fbf3e2` / `#efd9a8` / `#7a4f08` | `rgba(197,143,42,.15)` / `rgba(214,163,71,.32)` / `#f3dfb4` |
| `--ok` / `--ok-soft` | `#2f7a58` / `#e7f2ec` | `#62b08a` / `rgba(79,154,118,.14)` |
| `--warn` / `--warn-soft` | `#b4472f` / `#fbece7` | `#e07a5f` / `rgba(224,122,95,.14)` |
| `--bad` | `#b3261e` | `#ec6e6e` |
| `--inv` / `--inv-ink` (primary button, text on filled accent) | `#16140f` / `#fff` | `#ecebe5` / `#0f0d08` |

2026-12-04: the owner replaced the violet palette (it looked like another product) with this ochre family, a sibling of
the Tessera identity provider, took Tessera's fonts, and chose the mosaic mark (`web/src/assets/brain-mark.svg`, generated
by `web/scripts/gen-logo.mjs` together with `worker/src/logo.ts` for the server-rendered pages). Light `--acc` is
`#9a6410`, slightly darker than the Tessera ochre `#a66d10`, so text in it reaches WCAG AA (4.7:1 on `--bg`). Filled
accent controls use `--inv-ink` as foreground, because white on the dark-mode accent is only 2.3:1.

Tokens live once in `web/src/styles/globals.css` (`@layer ui-sdk;` first, then `@import "tailwindcss"`, `@theme`).
Project colour: a small square per project, colour picked deterministically from the slug (8-colour palette from the mockup).

## Pages

| Route | Content | Who |
|---|---|---|
| `/dashboard` | greeting + date, 4 KPI cells (active projects, open todos, roadmap in progress/done, notes), "Work in progress" (projects with work state, newest first: doing, next step, age, open todos), "Next up" (open todos, newest first, checkable), "Activity" (latest history rows), backup/secrets status tags in the top bar (owner), backup warnings as callouts (owner), "Connect" dialog (MCP address, Claude Code command) | all |
| `/dashboard/projects` | all visible projects grouped by status, search filter | all |
| `/dashboard/projects/:slug` | header (colour square, name, status, purpose, remotes as tags), tabs: Overview (work state with highlighted next step, roadmap timeline by phase, open todos, notes and files), Todos, Roadmap, Notes, Files, History (project and work state history links). `:slug` = `-` shows entries without a project (managers only) | per rights |
| `/dashboard/todos` | all todos, filter by status (segmented: open/done/dropped) and project; add todo (text + project select); check off, drop, reopen, edit text inline | per rights; write needs write access |
| `/dashboard/roadmaps` | roadmap of every project, timeline per project | all |
| `/dashboard/notes`, `/dashboard/files` | lists with project filter; note opens entry view; file offers a 5-minute download link | per rights |
| `/dashboard/entry/:kind/:id` | one entry: fields, body (preformatted), delete / restore, history link, purge (owner, type PURGE) | per rights |
| `/dashboard/history/:entity/:key` | states before each change, "go back to this state" (owner), purge history (owner, text tables) | as today |
| `/dashboard/people`, `/secrets`, `/keys`, `/trash`, `/log` | same content and actions as the old pages | as today |

Every page: skeleton while loading (> 400 ms), empty states, errors from the API shown as callouts with the API text,
success as toast. Destructive actions use the SDK alert dialog. Mobile: sidebar becomes a drawer below 900 px.
Ctrl+K: SDK command palette over `/dashboard/api/search` plus jump-to-page entries.

## API

All under `/dashboard/api/`, JSON only, `Cache-Control: no-store`. No session: `401 {"error":"sign in"}` (the app then
goes to `/dashboard/login`). `ToolError` and other public errors: `400 {"error": text}`. Unknown or forbidden things answer
like missing ones (`400 "No such ..."`), as today.

POST requests (all writes): `Origin` must equal `PUBLIC_URL` (403 otherwise), `Content-Type: application/json` required
(415 otherwise; stops form-based CSRF), rate limit `ui:<userId>`, `looksSecret` check on every string value. Bodies use the
same field names as the old forms.

| Method + path | Returns / does | Rights |
|---|---|---|
| `GET me` | `{name, role, brain, publicUrl, secrets: bool}` | all |
| `GET overview` | `{projects:[{slug,name,status,purpose,doing,next_step,work_updated_at,open_todos}], counts:{active,paused,done,open_todos,notes,roadmap_doing,roadmap_done}, todos:[{id,text,project,project_name,created_at,version}] (open, newest 8), activity:[{at,who,entity,key,project}] (latest 10 visible history rows), backup: null or {at,failed,canary,late,scrub_pending} (owner only)}` | all, filtered by rights |
| `GET projects` | list with counts | filtered |
| `GET project/:slug` (`-` = none) | `{project, work_state, roadmap:[...all statuses, ordered by phase position], todos:[open + last 20 done], notes:[{id,key,title,updated_at}], files:[{id,name,size,updated_at}], writable}` | read |
| `GET todos?status=&project=` | todos | read, filtered |
| `POST todos` `{text, project}` | creates via the same code as MCP `todo_add` | write on project |
| `POST todos/:id` `{status?, text?}` | same code as MCP `todo_set`; the project is read from the row, then `needProject(write)` | write on the todo's project |
| `GET roadmaps` | items grouped by project | filtered |
| `GET notes?project=`, `GET files?project=` | lists (no bodies for notes) | filtered |
| `POST files/:id/link` | `downloadLink` result | read |
| `GET entry/:kind/:id`, `GET history/:entity/:key` | as the old pages, plus `writes` flag | as today |
| `GET search?q=` | same query as MCP `search`, limit 20 | filtered |
| `GET people`, `secrets`, `keys`, `trash`, `log` | data of the old pages | as today |
| `POST delete`, `restore`, `purge`, `purge-history`, `revert`, `invite`, `person`, `remove-person`, `reset-sign-in`, `unlock-person`, `drop-person`, `new-key`, `revoke-key`, `confirm-grants`, `logout` | same behaviour as the old `/ui/*` posts; JSON `{ok:true, ...}` with `summary`, `warning`, `rotate_these_secrets`, `key` (new key, shown once) where the old page showed them | as today |

Shared logic (todo add/set, search, overview counts) moves out of `tools.ts` into small exported functions so MCP and the
dashboard run the same code. No copy-pasted SQL.

## Serving and security

- `wrangler.example.jsonc`: `"assets": { "directory": "../web/dist", "binding": "ASSETS", "run_worker_first": true }`.
  Vite `base: "/dashboard/"`, `outDir: "dist/dashboard"`, so files sit at `dist/dashboard/...` and `env.ASSETS.fetch` serves
  them unchanged.
- `/dashboard/assets/*` (hashed): served without a session, `Cache-Control: public, max-age=31536000, immutable`.
  Every other `GET /dashboard...` (not `api`, `login`, `callback`): session required (else 303 to `/dashboard/login`),
  then `dashboard/index.html` with `no-store`.
- CSP on the HTML: `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:;
  connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`. Add `'unsafe-inline'` to `style-src`
  only if the UI SDK provably injects `<style>` elements, and say so in the code. Keep HSTS, nosniff, X-Frame-Options,
  Referrer-Policy.
- Session, login (OIDC), sign-out and the 12 h cookie stay as they are, only the paths change.
- React escapes all text; no `dangerouslySetInnerHTML`.

## Tests and docs

- `worker/tests/test_brain.py`: the `/ui` tests become `/dashboard` tests (sign-in flow, the rights matrix over the API,
  Origin and Content-Type checks, logout, keys, XSS: API returns JSON and the HTML has the CSP), plus todo add/set rights
  (member read vs write), `/ui` redirect.
- `worker/tests/dev_dashboard.py`: starts the local stack like the tests, seeds sample projects/todos/roadmap/notes,
  prints the URL and an owner session cookie, keeps running. Used for screenshots and by the agents.
- `docs/development.md` (build the web app before deploy, file table), `README.md`, `docs/setup.md` (callback URL),
  and `claude-hub/docs/brain.md` (address `/dashboard`).

## Out of scope

Editing roadmap items, work state, notes or projects in the UI; uploads from the browser; realtime updates.
