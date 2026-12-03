# Plan: dashboard

Spec: [2026-12-02-dashboard-design](../specs/2026-12-02-dashboard-design.md). Work on `main`, no commits by agents
(the lead commits after review). One heavy local run at a time.

## Task 1: Worker side (API, serving, tests)

1. Move shared logic out of `tools.ts` (todo add/set, search) into exported functions; MCP tools call them.
2. New `worker/src/dashboard.ts`: routing for `/dashboard`, `/dashboard/login`, `/dashboard/callback`, `/dashboard/api/*`,
   assets, `GET /ui*` redirect. Reuse session/login code from `ui.ts`; then delete `ui.ts` and the page parts of `html.ts`
   that nothing uses any more (`html.ts` is still used by `oauth.ts` consent/message pages: keep what they need).
3. Wire it in `oauth.ts` where `ui()` is called today. Assets binding + CSP as in the spec. `wrangler.example.jsonc`.
4. Until Task 2 exists, `web/dist/dashboard/index.html` may be a tiny placeholder produced by a script, not committed.
5. Tests: port the `/ui` tests in `test_brain.py`, add the new ones from the spec. Add `tests/dev_dashboard.py`.
6. Verify: `npx tsc -p .`, full `python -I tests/test_brain.py` green, show the output.

## Task 2: Web app, shell and main pages

1. `web/` with Vite + React + TS + Tailwind v4 + UI SDK (exact pins), fonts, tokens, light/dark.
2. Shell: sidebar, top bar, drawer on mobile, Ctrl+K command, theme toggle, Connect dialog, API client with 401 handling.
3. Pages: Dashboard, Projects, Project (all tabs), Todos (with add/check/drop/reopen/edit).
4. Verify with `dev_dashboard.py` + Playwright screenshots (light and dark, 1440 and 390 px), `npm run build`, typecheck.

## Task 3: Remaining pages and polish

Roadmaps, Notes, Files (download link), Entry, History, People, Secrets, Keys, Trash, Log; error/empty/loading states;
mobile check of every page. Same verification as Task 2.

## Task 4: Review (Opus)

Security and behaviour review of the whole diff against the spec and the old `ui.ts` (rights, CSRF, purge/revert gates,
secret checks, XSS, CSP, session handling). Lead fixes, reruns tests, screenshots for the owner.

## Deploy (after the owner's go)

Add `https://<host>/dashboard/callback` to the Access app, `npm ci && npm run build` in `web`, assets entry in the real
`wrangler.jsonc`, `wrangler d1 export` backup, `wrangler deploy`, check sign-in and pages live.
