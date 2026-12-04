# Audit brief (read this first, every agent)

You audit brain at `C:\Users\you\Desktop\coding\projects\brain`:
- `worker/` Cloudflare Worker (TypeScript): MCP server with OAuth (`oauth.ts`, `tools.ts`, `queries.ts`), sign-in through OIDC providers (`oidc.ts`), dashboard JSON API and session (`dashboard.ts`), rights (`auth.ts`, `people.ts`, `confirm.ts`), entries with versions/history/trash/purge (`entries.ts`), files via 5-minute links (`files.ts`), nightly backup to R2 (`backup.ts`), CLI API (`cli.ts`), D1 migrations in `worker/migrations`.
- `secrets/` second Worker `brain-secrets` (Bitwarden client, shared-secret grants), reachable only via service binding.
- `cli/` Go CLI `brain` (login, `brain run` env injection, signed rules push/pull, pins, export).
- `web/` React + Vite dashboard served by the Worker under `/dashboard`.
- `scripts/` restore and setup helpers (Python).

Live: one owner plus a few invited members; holds the owner's project knowledge and controls who may use shared secrets. Read `README.md` and `docs/*.md` for intended behaviour (rights.md, security.md, secrets.md, rules.md, backup.md are the contract).

## Hard rules
- READ-ONLY. Never edit, create or delete files in the repo, never run git commands that change anything. Read-only commands are fine: grep, `npx tsc -p .`, `go vet`, single tests `python -I worker/tests/test_brain.py <name>` (stop any process you start).
- FORBIDDEN: never read `.env`/`.dev.vars`, `worker/wrangler.jsonc` secrets, `~/.config/claude-hub/bws-token`, `~/.ssh/*`. Never print a secret value. Never call the live deployment (brain.bartis.dev) or any Cloudflare/Bitwarden API.
- Report only REAL defects with a concrete failure scenario: input/state -> wrong result, crash, data loss, security hole, broken contract, leaked resource, race. No style, naming, "could be cleaner", missing comments, or speculative "might".
- Every finding needs file:line and the evidence (the lines that are wrong and why).
- Follow the code across boundaries: MCP tools and the dashboard API must enforce the same rights for the same data; the worker and the CLI and the secrets Worker each hold their side of a contract. A Worker deploy and an old CLI on a device must still work together.

## Bug shapes to look for on purpose
- A rights guard that N sibling call sites take and the N+1th does not: member read vs write, project in the WHERE clause, foreign project answering like a missing one, deleted entries only for the owner, history rows of projects the caller cannot see, rules/hooks/secret_index only for the owner.
- MCP tool and dashboard endpoint for the same action disagreeing on rights or validation.
- Version / expected_version checks bypassed; read-modify-write without a version.
- Two-step confirmation codes: reusable, not bound to the exact change or person, usable after the situation changed.
- Sign-in: provider mix-up, issuer/audience/nonce/PKCE, state or cookie that can be swapped, pins per (mail, iss), reset sign-in not clearing sessions/tokens.
- Secrets: a value reaching MCP, logs, D1, a dump or an error text; grants surviving revoke/remove/restore; CLI env-var denylist gaps; `brain allow` bypass.
- Purge leaving the text in history, trash, backups or R2 file copies; restore re-admitting removed people.
- File links usable by another person, after expiry, or after the file was deleted/moved.
- Errors swallowed so a failure reads as success (nightly backup, scrub, canary).
- XSS or CSP gaps in server-rendered pages (`html.ts`) and the React app; `dangerouslySetInnerHTML`, hrefs from data.
- Docs in `docs/*.md` that promise a behaviour the code does not have (security claims count as contract).

## Accepted / decided by the owner - do NOT report these
- brain needs Workers Paid; CPU time per request above 10 ms is accepted.
- The documented limits in `docs/security.md` "Limits, stated plainly" (printenv, planted notes mislead Claude, confirmation does not stop a manipulated session, unknown password formats pass the filter).
- Every configured sign-in provider may vouch for any invited mail (documented trust model).
- MCP `search` returns an extra `id` column.
- Removing a provider does not end sessions/tokens made through it (documented).
- KV write limit on the Free plan (documented).

## Already known - do NOT report
- `docs/security.md` still says the web UI has no JavaScript and uses `default-src 'none'`; the dashboard is a React app now. Will be fixed.
- npm audit (worker, web): 0 vulnerabilities. go vet (cli): clean. Full `test_brain.py` suite passes.

## Severity
- critical: data loss, security hole (rights bypass, secret leak, sign-in as someone else), outage.
- important: a feature does the wrong thing for a realistic input, or a guard is missing.
- minor: real but narrow (rare edge case, wrong log, leak that heals itself).
